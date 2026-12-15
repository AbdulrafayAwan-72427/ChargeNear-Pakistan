-- =============================================================================
-- Migration: Phase 3 Host-Approved Charging Bookings & Availability
-- File: supabase/migrations/20261118_phase3_bookings.sql
-- Description:
--   1. Enables btree_gist extension for PostgreSQL range exclusion.
--   2. Creates public.can_view_charger_availability() helper function (SECURITY DEFINER)
--      for leak-free availability window reads without exposing private chargers.
--   3. Creates public.charger_availability_windows table with RLS and management RPCs.
--   4. Creates public.bookings table with snapshot rates, serialized idempotency,
--      strict driver/host-only RLS, and GiST exclusion on active/retained intervals.
--   5. Implements hardened SECURITY DEFINER RPCs with universal lock hierarchy
--      (parent charger first, then bookings ordered by ID) and clock_timestamp():
--      - set_charger_availability
--      - remove_charger_availability
--      - request_booking (serialized driver idempotency, post-lock timing revalidation,
--        30m-8h duration, null-safe fee estimation)
--      - respond_to_booking (persists expiration without rollback; auto-declines overlapping pending)
--      - cancel_booking (pre-start standard/late & host cancellation)
--      - check_in_booking (persists ended_unconfirmed without rollback when elapsed)
--      - complete_booking (user-reported completion; reservation retained)
--      - abort_booking_after_checkin (user-reported abort after check-in; reservation retained)
--      - get_booking_location (narrow confidential GPS/address disclosure to driver only until end_time + 2h)
--   6. Replaces Phase 2B update_charger, withdraw_charger, delete_charger_draft
--      with active reservation guards to prevent mutation bypass.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Required PostgreSQL Extension
-- -----------------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- -----------------------------------------------------------------------------
-- 2. Availability Visibility Helper (Leak-free check on private chargers)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.can_view_charger_availability(p_charger_id UUID)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.chargers
    WHERE id = p_charger_id
      AND (state = 'approved' OR owner_id = (SELECT auth.uid()))
  );
$$;

REVOKE ALL ON FUNCTION public.can_view_charger_availability(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.can_view_charger_availability(UUID) TO anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. Charger Availability Windows Table
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.charger_availability_windows (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  charger_id UUID NOT NULL REFERENCES public.chargers(id) ON DELETE CASCADE,
  start_time TIMESTAMPTZ NOT NULL,
  end_time TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),

  CONSTRAINT availability_start_before_end CHECK (start_time < end_time),
  CONSTRAINT availability_min_duration CHECK (end_time - start_time >= INTERVAL '30 minutes'),
  CONSTRAINT availability_no_overlapping_windows EXCLUDE USING gist (
    charger_id WITH =,
    tstzrange(start_time, end_time, '[)') WITH &&
  )
);

ALTER TABLE public.charger_availability_windows ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS availability_windows_select_policy ON public.charger_availability_windows;
CREATE POLICY availability_windows_select_policy ON public.charger_availability_windows
  FOR SELECT TO anon, authenticated
  USING (public.can_view_charger_availability(charger_id));

REVOKE ALL ON public.charger_availability_windows FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.charger_availability_windows TO anon, authenticated;
GRANT ALL ON public.charger_availability_windows TO service_role;

-- -----------------------------------------------------------------------------
-- 4. Bookings Table with Snapshot Rates & Exclusion Safeguard
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.bookings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  charger_id UUID NOT NULL REFERENCES public.chargers(id) ON DELETE RESTRICT,
  charger_version INTEGER NOT NULL,
  driver_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  host_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),

  -- Idempotency key scoped strictly to the requesting driver
  idempotency_key UUID NOT NULL,

  -- Reservation Interval [start_time, end_time)
  start_time TIMESTAMPTZ NOT NULL,
  end_time TIMESTAMPTZ NOT NULL,

  -- Comprehensive Lifecycle States
  state TEXT NOT NULL DEFAULT 'requested' CHECK (
    state IN (
      'requested',
      'accepted',
      'declined',
      'cancelled_by_driver',
      'cancelled_by_driver_late',
      'cancelled_by_host',
      'cancelled_after_checkin',
      'expired',
      'checked_in',
      'completed',
      'ended_unconfirmed'
    )
  ),

  -- Snapshot Rates & Fee Terms
  pricing_currency TEXT NOT NULL DEFAULT 'PKR' CHECK (pricing_currency = 'PKR'),
  pricing_rate NUMERIC(8, 2) NOT NULL CHECK (pricing_rate >= 0.00),
  pricing_unit TEXT NOT NULL CHECK (pricing_unit IN ('kWh', 'hour')),
  parking_fee TEXT DEFAULT NULL,
  session_fee TEXT DEFAULT NULL,
  estimated_total NUMERIC(10, 2) DEFAULT NULL,

  -- Deadlines & State Timestamps
  expires_at TIMESTAMPTZ NOT NULL,
  cancellation_reason TEXT DEFAULT NULL,
  checked_in_at TIMESTAMPTZ DEFAULT NULL,
  completed_at TIMESTAMPTZ DEFAULT NULL,

  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),

  CONSTRAINT bookings_start_before_end CHECK (start_time < end_time),
  CONSTRAINT bookings_duration_limits CHECK (
    end_time - start_time >= INTERVAL '30 minutes' AND
    end_time - start_time <= INTERVAL '8 hours'
  ),
  CONSTRAINT bookings_prevent_self_booking CHECK (driver_id != host_id),
  CONSTRAINT bookings_driver_idempotency_unique UNIQUE (driver_id, idempotency_key),
  CONSTRAINT bookings_no_overlapping_active_sessions EXCLUDE USING gist (
    charger_id WITH =,
    tstzrange(start_time, end_time, '[)') WITH &&
  ) WHERE (state IN ('accepted', 'checked_in', 'completed', 'ended_unconfirmed', 'cancelled_after_checkin'))
);

ALTER TABLE public.bookings ENABLE ROW LEVEL SECURITY;

-- Strict driver/host-only SELECT policy (NO reviewer-wide access)
DROP POLICY IF EXISTS bookings_select_policy ON public.bookings;
CREATE POLICY bookings_select_policy ON public.bookings
  FOR SELECT TO authenticated
  USING (
    driver_id = (SELECT auth.uid()) OR
    host_id = (SELECT auth.uid())
  );

REVOKE ALL ON public.bookings FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.bookings TO authenticated;
GRANT ALL ON public.bookings TO service_role;

-- -----------------------------------------------------------------------------
-- 5. Mutation RPC: set_charger_availability (Host only)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_charger_availability(
  p_charger_id UUID,
  p_start_time TIMESTAMPTZ,
  p_end_time TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID := (SELECT auth.uid());
  v_charger public.chargers%ROWTYPE;
  v_new_id UUID;
BEGIN
  IF v_user_id IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  IF p_start_time >= p_end_time THEN RAISE EXCEPTION 'start_time must be strictly before end_time.'; END IF;
  IF p_end_time - p_start_time < INTERVAL '30 minutes' THEN
    RAISE EXCEPTION 'Availability window must be at least 30 minutes.';
  END IF;
  IF p_end_time <= clock_timestamp() THEN
    RAISE EXCEPTION 'Availability window cannot end in the past.';
  END IF;

  -- Lock parent charger row first (Universal lock hierarchy)
  SELECT * INTO v_charger FROM public.chargers WHERE id = p_charger_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Charger not found.'; END IF;
  IF v_charger.owner_id != v_user_id THEN RAISE EXCEPTION 'Access denied: you do not own this charger.'; END IF;
  IF v_charger.state != 'approved' THEN
    RAISE EXCEPTION 'Availability can only be scheduled for approved listings (current state: %).', v_charger.state;
  END IF;

  INSERT INTO public.charger_availability_windows (charger_id, start_time, end_time)
  VALUES (p_charger_id, p_start_time, p_end_time)
  RETURNING id INTO v_new_id;

  RETURN pg_catalog.jsonb_build_object('success', true, 'id', v_new_id, 'charger_id', p_charger_id);
END;
$$;

REVOKE ALL ON FUNCTION public.set_charger_availability FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_charger_availability TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 6. Mutation RPC: remove_charger_availability (Host only)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.remove_charger_availability(
  p_window_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID := (SELECT auth.uid());
  v_window public.charger_availability_windows%ROWTYPE;
  v_charger public.chargers%ROWTYPE;
BEGIN
  IF v_user_id IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;

  SELECT * INTO v_window FROM public.charger_availability_windows WHERE id = p_window_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Availability window not found.'; END IF;

  -- Lock parent charger row first
  SELECT * INTO v_charger FROM public.chargers WHERE id = v_window.charger_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Charger not found.'; END IF;
  IF v_charger.owner_id != v_user_id THEN RAISE EXCEPTION 'Access denied: you do not own this charger.'; END IF;

  -- Must respect reservations retained after early completion or abort until original end time
  IF EXISTS (
    SELECT 1 FROM public.bookings
    WHERE charger_id = v_window.charger_id
      AND state IN ('accepted', 'checked_in', 'completed', 'ended_unconfirmed', 'cancelled_after_checkin')
      AND end_time > clock_timestamp()
      AND tstzrange(start_time, end_time, '[)') && tstzrange(v_window.start_time, v_window.end_time, '[)')
  ) THEN
    RAISE EXCEPTION 'Cannot remove availability window covering confirmed active or retained reservations.';
  END IF;

  DELETE FROM public.charger_availability_windows WHERE id = p_window_id;

  RETURN pg_catalog.jsonb_build_object('success', true, 'id', p_window_id);
END;
$$;

REVOKE ALL ON FUNCTION public.remove_charger_availability FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.remove_charger_availability TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 7. Mutation RPC: request_booking (Driver only, Serialized Idempotency)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.request_booking(
  p_charger_id UUID,
  p_start_time TIMESTAMPTZ,
  p_end_time TIMESTAMPTZ,
  p_idempotency_key UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID := (SELECT auth.uid());
  v_existing public.bookings%ROWTYPE;
  v_charger public.chargers%ROWTYPE;
  v_expires_at TIMESTAMPTZ;
  v_estimated_total NUMERIC(10, 2) := NULL;
  v_duration_hours NUMERIC;
  v_session_fee_num NUMERIC := NULL;
  v_parking_fee_num NUMERIC := NULL;
  v_new_id UUID;
BEGIN
  IF v_user_id IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  IF p_idempotency_key IS NULL THEN RAISE EXCEPTION 'An idempotency key is required.'; END IF;

  -- Phase 1: Serialize on driver + idempotency_key BEFORE lookup to eliminate race conditions
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext(v_user_id::text),
    pg_catalog.hashtext(p_idempotency_key::text)
  );

  -- Phase 2: Check idempotent retries under lock
  SELECT * INTO v_existing
  FROM public.bookings
  WHERE driver_id = v_user_id AND idempotency_key = p_idempotency_key;

  IF FOUND THEN
    -- Compare stored typed request fields directly
    IF v_existing.charger_id = p_charger_id AND
       v_existing.start_time = p_start_time AND
       v_existing.end_time = p_end_time THEN
      RETURN pg_catalog.jsonb_build_object(
        'success', true,
        'id', v_existing.id,
        'state', v_existing.state,
        'idempotent_replay', true,
        'version', v_existing.version
      );
    ELSE
      RAISE EXCEPTION 'Idempotency key collision: different booking parameters with identical idempotency key.';
    END IF;
  END IF;

  -- Phase 3: Lock parent charger row first (Universal lock hierarchy)
  SELECT * INTO v_charger FROM public.chargers WHERE id = p_charger_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Charger not found.'; END IF;
  IF v_charger.state != 'approved' THEN
    RAISE EXCEPTION 'Bookings are only permitted on approved listings (current state: %).', v_charger.state;
  END IF;
  IF v_charger.owner_id = v_user_id THEN
    RAISE EXCEPTION 'Drivers cannot book their own charger listings.';
  END IF;

  -- Phase 4: Revalidate request timing and boundaries POST-LOCK using clock_timestamp()
  IF p_start_time >= p_end_time THEN
    RAISE EXCEPTION 'start_time must be strictly before end_time.';
  END IF;
  IF p_end_time - p_start_time < INTERVAL '30 minutes' THEN
    RAISE EXCEPTION 'Minimum session duration is 30 minutes.';
  END IF;
  IF p_end_time - p_start_time > INTERVAL '8 hours' THEN
    RAISE EXCEPTION 'Maximum session duration is 8 hours.';
  END IF;

  -- Explicitly enforce the 35-minute request lead time after acquiring lock
  IF p_start_time < clock_timestamp() + INTERVAL '35 minutes' THEN
    RAISE EXCEPTION 'Booking requests must be submitted at least 35 minutes before start time.';
  END IF;

  v_expires_at := LEAST(clock_timestamp() + INTERVAL '2 hours', p_start_time - INTERVAL '30 minutes');
  IF v_expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'Request lead time is insufficient to allow host decision.';
  END IF;

  -- Phase 5: Verify timeslot is completely covered by an active host availability window
  IF NOT EXISTS (
    SELECT 1 FROM public.charger_availability_windows
    WHERE charger_id = p_charger_id
      AND start_time <= p_start_time
      AND end_time >= p_end_time
  ) THEN
    RAISE EXCEPTION 'Requested timeslot is not covered by any host availability window.';
  END IF;

  -- Phase 6: Calculate estimated total (Strictly return NULL when complete total cannot be determined)
  IF v_charger.pricing_unit = 'hour' THEN
    v_duration_hours := EXTRACT(EPOCH FROM (p_end_time - p_start_time)) / 3600.0;

    -- Parse session fee
    IF v_charger.session_fee IS NULL OR pg_catalog.btrim(v_charger.session_fee) = '' THEN
      v_session_fee_num := 0.0;
    ELSIF pg_catalog.btrim(v_charger.session_fee) ~ '^[0-9]+(\.[0-9]{1,2})?$' THEN
      v_session_fee_num := pg_catalog.btrim(v_charger.session_fee)::numeric;
    ELSE
      -- Unparseable session fee -> complete total cannot be determined
      v_session_fee_num := NULL;
    END IF;

    -- Parse parking fee
    IF v_charger.parking_fee IS NULL OR pg_catalog.btrim(v_charger.parking_fee) = '' OR pg_catalog.lower(pg_catalog.btrim(v_charger.parking_fee)) = 'free' THEN
      v_parking_fee_num := 0.0;
    ELSIF pg_catalog.btrim(v_charger.parking_fee) ~ '^[0-9]+(\.[0-9]{1,2})?$' THEN
      v_parking_fee_num := pg_catalog.btrim(v_charger.parking_fee)::numeric;
    ELSE
      -- Unparseable or rate-based parking fee -> complete total cannot be determined
      v_parking_fee_num := NULL;
    END IF;

    -- Only produce estimated_total if all fees could be determined completely
    IF v_session_fee_num IS NOT NULL AND v_parking_fee_num IS NOT NULL THEN
      v_estimated_total := pg_catalog.round((v_charger.pricing_rate * v_duration_hours + v_session_fee_num + v_parking_fee_num)::numeric, 2);
    ELSE
      v_estimated_total := NULL;
    END IF;
  ELSE
    -- Never invent a per-kWh total without an energy estimate; store NULL
    v_estimated_total := NULL;
  END IF;

  -- Phase 7: Insert booking record (pending requests do NOT trigger GiST exclusion)
  INSERT INTO public.bookings (
    charger_id,
    charger_version,
    driver_id,
    host_id,
    idempotency_key,
    start_time,
    end_time,
    state,
    pricing_currency,
    pricing_rate,
    pricing_unit,
    parking_fee,
    session_fee,
    estimated_total,
    expires_at
  )
  VALUES (
    p_charger_id,
    v_charger.version,
    v_user_id,
    v_charger.owner_id,
    p_idempotency_key,
    p_start_time,
    p_end_time,
    'requested',
    v_charger.pricing_currency,
    v_charger.pricing_rate,
    v_charger.pricing_unit,
    v_charger.parking_fee,
    v_charger.session_fee,
    v_estimated_total,
    v_expires_at
  )
  RETURNING id INTO v_new_id;

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'id', v_new_id,
    'state', 'requested',
    'idempotent_replay', false,
    'version', 1
  );
END;
$$;

REVOKE ALL ON FUNCTION public.request_booking FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.request_booking TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 8. Mutation RPC: respond_to_booking (Host decision, Persisted Expiration)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.respond_to_booking(
  p_booking_id UUID,
  p_expected_version INTEGER,
  p_decision TEXT,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID := (SELECT auth.uid());
  v_charger_id UUID;
  v_charger public.chargers%ROWTYPE;
  v_booking public.bookings%ROWTYPE;
BEGIN
  IF v_user_id IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  IF p_expected_version IS NULL OR p_expected_version < 1 THEN
    RAISE EXCEPTION 'A valid, non-null expected_version is required.';
  END IF;
  IF p_decision IS NULL OR p_decision NOT IN ('accept', 'decline') THEN
    RAISE EXCEPTION 'Decision must be explicitly "accept" or "decline".';
  END IF;

  -- Phase 1: Derive charger_id from database (never trust caller input)
  SELECT charger_id INTO v_charger_id FROM public.bookings WHERE id = p_booking_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Booking not found.'; END IF;

  -- Phase 2: Lock parent charger row first (Universal lock hierarchy)
  SELECT * INTO v_charger FROM public.chargers WHERE id = v_charger_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Charger not found.'; END IF;
  IF v_charger.owner_id != v_user_id THEN RAISE EXCEPTION 'Access denied: you are not the host.'; END IF;

  -- Phase 3: Lock target booking row under parent lock
  SELECT * INTO v_booking FROM public.bookings WHERE id = p_booking_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Booking not found.'; END IF;

  -- Phase 4: Post-Lock Revalidations
  IF v_booking.charger_id != v_charger_id THEN
    RAISE EXCEPTION 'Concurrency anomaly: booking charger relationship altered.';
  END IF;
  IF v_booking.version != p_expected_version THEN
    RAISE EXCEPTION 'Version mismatch: booking was modified concurrently (expected v%, found v%).',
      p_expected_version, v_booking.version;
  END IF;
  IF v_booking.state != 'requested' THEN
    RAISE EXCEPTION 'Booking is no longer pending host response (current state: %).', v_booking.state;
  END IF;

  -- Check expiration using clock_timestamp() after lock acquisition.
  -- Persist expired state and return structured result without exception rollback!
  IF clock_timestamp() >= v_booking.expires_at THEN
    UPDATE public.bookings
    SET state = 'expired',
        version = v_booking.version + 1,
        updated_at = clock_timestamp()
    WHERE id = p_booking_id;

    RETURN pg_catalog.jsonb_build_object(
      'success', false,
      'error', 'expired',
      'message', 'Booking request has expired and can no longer be accepted.',
      'state', 'expired',
      'version', v_booking.version + 1
    );
  END IF;

  IF p_decision = 'decline' THEN
    UPDATE public.bookings
    SET state = 'declined',
        cancellation_reason = pg_catalog.btrim(COALESCE(p_reason, 'Declined by host')),
        version = v_booking.version + 1,
        updated_at = clock_timestamp()
    WHERE id = p_booking_id;

    RETURN pg_catalog.jsonb_build_object(
      'success', true,
      'state', 'declined',
      'version', v_booking.version + 1
    );

  ELSIF p_decision = 'accept' THEN
    -- Revalidate listing approval
    IF v_charger.state != 'approved' THEN
      RAISE EXCEPTION 'Cannot accept booking: listing is no longer approved (current state: %).', v_charger.state;
    END IF;

    -- Revalidate listing revision: terms must not have changed since request submission
    IF v_charger.version != v_booking.charger_version THEN
      RAISE EXCEPTION 'Listing terms were modified after this request was submitted. Stale requests cannot be accepted; driver must submit a new request.';
    END IF;

    -- Revalidate availability window coverage
    IF NOT EXISTS (
      SELECT 1 FROM public.charger_availability_windows
      WHERE charger_id = v_charger_id
        AND start_time <= v_booking.start_time
        AND end_time >= v_booking.end_time
    ) THEN
      RAISE EXCEPTION 'Availability window for this timeslot was modified or removed.';
    END IF;

    -- Accept booking (Exclusion constraint enforces overlap safeguard upon commit)
    UPDATE public.bookings
    SET state = 'accepted',
        version = v_booking.version + 1,
        updated_at = clock_timestamp()
    WHERE id = p_booking_id;

    -- Auto-decline competing pending requests overlapping this window
    UPDATE public.bookings
    SET state = 'declined',
        cancellation_reason = 'Timeslot was reserved by another confirmed driver',
        version = version + 1,
        updated_at = clock_timestamp()
    WHERE charger_id = v_charger_id
      AND id != p_booking_id
      AND state = 'requested'
      AND tstzrange(start_time, end_time, '[)') && tstzrange(v_booking.start_time, v_booking.end_time, '[)');

    RETURN pg_catalog.jsonb_build_object(
      'success', true,
      'state', 'accepted',
      'version', v_booking.version + 1
    );
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.respond_to_booking FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.respond_to_booking TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 9. Mutation RPC: cancel_booking (Pre-start cancellation rules)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cancel_booking(
  p_booking_id UUID,
  p_expected_version INTEGER,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID := (SELECT auth.uid());
  v_charger_id UUID;
  v_booking public.bookings%ROWTYPE;
  v_new_state TEXT;
BEGIN
  IF v_user_id IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  IF p_expected_version IS NULL OR p_expected_version < 1 THEN
    RAISE EXCEPTION 'A valid, non-null expected_version is required.';
  END IF;

  -- Phase 1: Derive charger_id from database
  SELECT charger_id INTO v_charger_id FROM public.bookings WHERE id = p_booking_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Booking not found.'; END IF;

  -- Phase 2: Lock parent charger row first
  PERFORM 1 FROM public.chargers WHERE id = v_charger_id FOR UPDATE;

  -- Phase 3: Lock target booking row under parent lock
  SELECT * INTO v_booking FROM public.bookings WHERE id = p_booking_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Booking not found.'; END IF;

  -- Phase 4: Post-Lock Revalidations
  IF v_booking.version != p_expected_version THEN
    RAISE EXCEPTION 'Version mismatch: booking was modified concurrently (expected v%, found v%).',
      p_expected_version, v_booking.version;
  END IF;

  IF v_booking.driver_id != v_user_id AND v_booking.host_id != v_user_id THEN
    RAISE EXCEPTION 'Access denied: you are neither the driver nor the host of this booking.';
  END IF;

  -- Driver Cancellation Flow
  IF v_user_id = v_booking.driver_id THEN
    IF v_booking.state = 'requested' THEN
      v_new_state := 'cancelled_by_driver';
    ELSIF v_booking.state = 'accepted' THEN
      IF clock_timestamp() >= v_booking.start_time THEN
        RAISE EXCEPTION 'Session has started; cancellations prior to start are no longer permitted.';
      ELSIF clock_timestamp() <= v_booking.start_time - INTERVAL '2 hours' THEN
        v_new_state := 'cancelled_by_driver';
      ELSE
        -- Within 2 hours of start time: flagged as late cancellation
        v_new_state := 'cancelled_by_driver_late';
      END IF;
    ELSE
      RAISE EXCEPTION 'Booking in state "%" cannot be cancelled.', v_booking.state;
    END IF;

  -- Host Cancellation Flow
  ELSIF v_user_id = v_booking.host_id THEN
    IF v_booking.state != 'accepted' THEN
      RAISE EXCEPTION 'Host cancellation is only valid for accepted bookings (current state: %).', v_booking.state;
    END IF;
    IF clock_timestamp() >= v_booking.start_time THEN
      RAISE EXCEPTION 'Session has started; host cancellation prior to start is no longer permitted.';
    END IF;
    IF p_reason IS NULL OR pg_catalog.length(pg_catalog.btrim(p_reason)) < 10 THEN
      RAISE EXCEPTION 'A cancellation reason of at least 10 characters is required for host cancellations.';
    END IF;
    v_new_state := 'cancelled_by_host';
  END IF;

  UPDATE public.bookings
  SET state = v_new_state,
      cancellation_reason = pg_catalog.btrim(COALESCE(p_reason, 'Cancelled by user')),
      version = v_booking.version + 1,
      updated_at = clock_timestamp()
  WHERE id = p_booking_id;

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'state', v_new_state,
    'version', v_booking.version + 1
  );
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_booking FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cancel_booking TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 10. Mutation RPC: check_in_booking ([start, end) check-in window)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.check_in_booking(
  p_booking_id UUID,
  p_expected_version INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID := (SELECT auth.uid());
  v_charger_id UUID;
  v_booking public.bookings%ROWTYPE;
BEGIN
  IF v_user_id IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  IF p_expected_version IS NULL OR p_expected_version < 1 THEN
    RAISE EXCEPTION 'A valid, non-null expected_version is required.';
  END IF;

  -- Phase 1: Derive charger_id from database
  SELECT charger_id INTO v_charger_id FROM public.bookings WHERE id = p_booking_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Booking not found.'; END IF;

  -- Phase 2: Lock parent charger row first
  PERFORM 1 FROM public.chargers WHERE id = v_charger_id FOR UPDATE;

  -- Phase 3: Lock target booking row under parent lock
  SELECT * INTO v_booking FROM public.bookings WHERE id = p_booking_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Booking not found.'; END IF;

  -- Phase 4: Post-Lock Revalidations
  IF v_booking.driver_id != v_user_id THEN
    RAISE EXCEPTION 'Access denied: only the driver can check in.';
  END IF;
  IF v_booking.version != p_expected_version THEN
    RAISE EXCEPTION 'Version mismatch: booking was modified concurrently (expected v%, found v%).',
      p_expected_version, v_booking.version;
  END IF;
  IF v_booking.state != 'accepted' THEN
    RAISE EXCEPTION 'Only accepted bookings can be checked in (current state: %).', v_booking.state;
  END IF;

  -- Check-in timing boundaries
  IF clock_timestamp() < v_booking.start_time THEN
    RAISE EXCEPTION 'Check-in is permitted only after start time has arrived.';
  END IF;

  -- If end_time has passed, persist ended_unconfirmed and RETURN without rolling back
  IF clock_timestamp() >= v_booking.end_time THEN
    UPDATE public.bookings
    SET state = 'ended_unconfirmed',
        version = v_booking.version + 1,
        updated_at = clock_timestamp()
    WHERE id = p_booking_id;

    RETURN pg_catalog.jsonb_build_object(
      'success', false,
      'error', 'session_ended_unconfirmed',
      'message', 'Check-in window has elapsed; session has ended unconfirmed.',
      'state', 'ended_unconfirmed',
      'version', v_booking.version + 1
    );
  END IF;

  UPDATE public.bookings
  SET state = 'checked_in',
      checked_in_at = clock_timestamp(),
      version = v_booking.version + 1,
      updated_at = clock_timestamp()
  WHERE id = p_booking_id;

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'state', 'checked_in',
    'checked_in_at', clock_timestamp(),
    'version', v_booking.version + 1
  );
END;
$$;

REVOKE ALL ON FUNCTION public.check_in_booking FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_in_booking TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 11. Mutation RPC: complete_booking (User-reported completion)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.complete_booking(
  p_booking_id UUID,
  p_expected_version INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID := (SELECT auth.uid());
  v_charger_id UUID;
  v_booking public.bookings%ROWTYPE;
BEGIN
  IF v_user_id IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  IF p_expected_version IS NULL OR p_expected_version < 1 THEN
    RAISE EXCEPTION 'A valid, non-null expected_version is required.';
  END IF;

  -- Phase 1: Derive charger_id from database
  SELECT charger_id INTO v_charger_id FROM public.bookings WHERE id = p_booking_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Booking not found.'; END IF;

  -- Phase 2: Lock parent charger row first
  PERFORM 1 FROM public.chargers WHERE id = v_charger_id FOR UPDATE;

  -- Phase 3: Lock target booking row under parent lock
  SELECT * INTO v_booking FROM public.bookings WHERE id = p_booking_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Booking not found.'; END IF;

  -- Phase 4: Post-Lock Revalidations
  IF v_booking.driver_id != v_user_id AND v_booking.host_id != v_user_id THEN
    RAISE EXCEPTION 'Access denied: you are neither the driver nor the host of this booking.';
  END IF;
  IF v_booking.version != p_expected_version THEN
    RAISE EXCEPTION 'Version mismatch: booking was modified concurrently (expected v%, found v%).',
      p_expected_version, v_booking.version;
  END IF;
  IF v_booking.state != 'checked_in' THEN
    RAISE EXCEPTION 'Only checked-in sessions can be marked completed (current state: %).', v_booking.state;
  END IF;

  -- Early completion allowed after at least 15 minutes into scheduled session
  IF clock_timestamp() < v_booking.start_time + INTERVAL '15 minutes' THEN
    RAISE EXCEPTION 'Completion cannot be confirmed within the first 15 minutes of scheduled session.';
  END IF;

  -- The exclusion constraint retains the original [start_time, end_time) interval under 'completed'
  UPDATE public.bookings
  SET state = 'completed',
      completed_at = clock_timestamp(),
      version = v_booking.version + 1,
      updated_at = clock_timestamp()
  WHERE id = p_booking_id;

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'state', 'completed',
    'completed_at', clock_timestamp(),
    'version', v_booking.version + 1
  );
END;
$$;

REVOKE ALL ON FUNCTION public.complete_booking FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.complete_booking TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 12. Mutation RPC: abort_booking_after_checkin (User-reported abort)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.abort_booking_after_checkin(
  p_booking_id UUID,
  p_expected_version INTEGER,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID := (SELECT auth.uid());
  v_charger_id UUID;
  v_booking public.bookings%ROWTYPE;
BEGIN
  IF v_user_id IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  IF p_expected_version IS NULL OR p_expected_version < 1 THEN
    RAISE EXCEPTION 'A valid, non-null expected_version is required.';
  END IF;
  IF p_reason IS NULL OR pg_catalog.length(pg_catalog.btrim(p_reason)) < 10 THEN
    RAISE EXCEPTION 'An explanation of at least 10 characters is required to terminate an active session.';
  END IF;

  -- Phase 1: Derive charger_id from database
  SELECT charger_id INTO v_charger_id FROM public.bookings WHERE id = p_booking_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Booking not found.'; END IF;

  -- Phase 2: Lock parent charger row first
  PERFORM 1 FROM public.chargers WHERE id = v_charger_id FOR UPDATE;

  -- Phase 3: Lock target booking row under parent lock
  SELECT * INTO v_booking FROM public.bookings WHERE id = p_booking_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Booking not found.'; END IF;

  -- Phase 4: Post-Lock Revalidations
  IF v_booking.driver_id != v_user_id AND v_booking.host_id != v_user_id THEN
    RAISE EXCEPTION 'Access denied: you are neither the driver nor the host of this booking.';
  END IF;
  IF v_booking.version != p_expected_version THEN
    RAISE EXCEPTION 'Version mismatch: booking was modified concurrently (expected v%, found v%).',
      p_expected_version, v_booking.version;
  END IF;
  IF v_booking.state != 'checked_in' THEN
    RAISE EXCEPTION 'Only active checked-in sessions can be aborted (current state: %).', v_booking.state;
  END IF;

  -- The exclusion constraint retains the original [start_time, end_time) interval under 'cancelled_after_checkin'
  UPDATE public.bookings
  SET state = 'cancelled_after_checkin',
      cancellation_reason = pg_catalog.btrim(p_reason),
      version = v_booking.version + 1,
      updated_at = clock_timestamp()
  WHERE id = p_booking_id;

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'state', 'cancelled_after_checkin',
    'version', v_booking.version + 1
  );
END;
$$;

REVOKE ALL ON FUNCTION public.abort_booking_after_checkin FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.abort_booking_after_checkin TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 13. Location Disclosure RPC: get_booking_location (Narrow, Privacy-Guarded)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_booking_location(
  p_booking_id UUID
)
RETURNS TABLE (
  exact_lat NUMERIC(9, 6),
  exact_lng NUMERIC(9, 6),
  exact_address TEXT,
  public_access_instructions TEXT,
  disclosure_valid_until TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID := (SELECT auth.uid());
  v_booking public.bookings%ROWTYPE;
  v_charger public.chargers%ROWTYPE;
BEGIN
  IF v_user_id IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;

  SELECT * INTO v_booking FROM public.bookings WHERE id = p_booking_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Booking not found.'; END IF;

  -- Caller identity verification: driver only
  IF v_booking.driver_id != v_user_id THEN
    RAISE EXCEPTION 'Access denied: caller is not the driver of this booking.';
  END IF;

  -- Outcome check: location revealed only for accepted or checked-in reservations
  IF v_booking.state NOT IN ('accepted', 'checked_in') THEN
    RAISE EXCEPTION 'Access denied: exact location is revealed only for confirmed bookings (current state: %).', v_booking.state;
  END IF;

  -- Deadline check: location access ends 2 hours after scheduled session end
  IF clock_timestamp() > v_booking.end_time + INTERVAL '2 hours' THEN
    RAISE EXCEPTION 'Access expired: location disclosure window ended 2 hours after scheduled session end.';
  END IF;

  SELECT * INTO v_charger FROM public.chargers WHERE id = v_booking.charger_id;

  -- Return confidential GPS and address. STRICTLY EXCLUDE private_access_instructions (gate codes/PINs).
  RETURN QUERY
  SELECT
    v_charger.exact_lat,
    v_charger.exact_lng,
    v_charger.exact_address,
    v_charger.public_access_instructions,
    v_booking.end_time + INTERVAL '2 hours';
END;
$$;

REVOKE ALL ON FUNCTION public.get_booking_location FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_booking_location TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 14. Replaced Phase 2B Mutation RPCs with Active Booking Safeguards
-- -----------------------------------------------------------------------------

-- 14a. Replaced update_charger: Blocks spec/location changes when active bookings exist
CREATE OR REPLACE FUNCTION public.update_charger(
  p_charger_id UUID,
  p_expected_version INTEGER,
  p_name TEXT,
  p_city TEXT,
  p_area TEXT,
  p_exact_lat NUMERIC,
  p_exact_lng NUMERIC,
  p_exact_address TEXT,
  p_connector TEXT,
  p_current_type TEXT,
  p_power_kw NUMERIC,
  p_access_type TEXT,
  p_pricing_rate NUMERIC,
  p_pricing_unit TEXT,
  p_parking_fee TEXT DEFAULT NULL,
  p_session_fee TEXT DEFAULT NULL,
  p_public_access_instructions TEXT DEFAULT '',
  p_private_access_instructions TEXT DEFAULT '',
  p_status TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID := (SELECT auth.uid());
  v_charger public.chargers%ROWTYPE;
  v_approx_lat NUMERIC(7, 4);
  v_approx_lng NUMERIC(7, 4);
  v_is_material_edit BOOLEAN;
  v_new_state TEXT;
  v_new_status TEXT;
  v_has_active_bookings BOOLEAN;
BEGIN
  IF v_user_id IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  IF p_expected_version IS NULL OR p_expected_version < 1 THEN
    RAISE EXCEPTION 'A valid, non-null expected_version is required for updates.';
  END IF;

  -- Universal lock hierarchy: lock charger row first
  SELECT * INTO v_charger FROM public.chargers WHERE id = p_charger_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Charger not found.'; END IF;
  IF v_charger.owner_id != v_user_id THEN RAISE EXCEPTION 'Access denied: you do not own this charger.'; END IF;
  IF v_charger.version != p_expected_version THEN
    RAISE EXCEPTION 'Version mismatch: listing was modified concurrently (expected %, found %).',
      p_expected_version, v_charger.version;
  END IF;

  -- Input validations
  IF p_name IS NULL OR pg_catalog.length(pg_catalog.btrim(p_name)) < 3 OR pg_catalog.length(p_name) > 100 THEN
    RAISE EXCEPTION 'Invalid name: must be between 3 and 100 characters.';
  END IF;
  IF p_city IS NULL OR p_city NOT IN ('Islamabad', 'Rawalpindi') THEN
    RAISE EXCEPTION 'Invalid city: must be Islamabad or Rawalpindi.';
  END IF;
  IF p_area IS NULL OR pg_catalog.length(pg_catalog.btrim(p_area)) < 2 OR pg_catalog.length(p_area) > 100 THEN
    RAISE EXCEPTION 'Invalid area: must be between 2 and 100 characters.';
  END IF;
  IF p_exact_lat IS NULL OR p_exact_lat < 33.400000 OR p_exact_lat > 33.900000 THEN
    RAISE EXCEPTION 'Invalid exact_lat: must be within Islamabad/Rawalpindi coordinate bounds.';
  END IF;
  IF p_exact_lng IS NULL OR p_exact_lng < 72.800000 OR p_exact_lng > 73.300000 THEN
    RAISE EXCEPTION 'Invalid exact_lng: must be within Islamabad/Rawalpindi coordinate bounds.';
  END IF;
  IF p_exact_address IS NULL OR pg_catalog.length(pg_catalog.btrim(p_exact_address)) < 5 OR pg_catalog.length(p_exact_address) > 300 THEN
    RAISE EXCEPTION 'Invalid exact_address: must be between 5 and 300 characters.';
  END IF;
  IF p_connector IS NULL OR p_connector NOT IN ('CCS2', 'Type 2', 'CHAdeMO', 'GB/T') THEN
    RAISE EXCEPTION 'Invalid connector type.';
  END IF;
  IF p_current_type IS NULL OR p_current_type NOT IN ('AC', 'DC') THEN
    RAISE EXCEPTION 'Invalid current type.';
  END IF;
  IF p_power_kw IS NULL OR p_power_kw < 1.0 OR p_power_kw > 350.0 THEN
    RAISE EXCEPTION 'Invalid power_kw: must be between 1.0 and 350.0 kW.';
  END IF;
  IF p_access_type IS NULL OR p_access_type NOT IN ('public', 'customer-only', 'appointment') THEN
    RAISE EXCEPTION 'Invalid access type.';
  END IF;
  IF p_pricing_rate IS NULL OR p_pricing_rate < 0.00 THEN
    RAISE EXCEPTION 'Invalid pricing_rate.';
  END IF;
  IF p_pricing_unit IS NULL OR p_pricing_unit NOT IN ('kWh', 'hour') THEN
    RAISE EXCEPTION 'Invalid pricing_unit: must be kWh or hour.';
  END IF;

  v_new_status := COALESCE(p_status, v_charger.status);
  IF v_new_status NOT IN ('operational', 'degraded', 'maintenance', 'unknown') THEN
    RAISE EXCEPTION 'Invalid equipment status.';
  END IF;

  -- Check if active or future confirmed bookings exist
  SELECT EXISTS (
    SELECT 1 FROM public.bookings
    WHERE charger_id = p_charger_id
      AND state IN ('accepted', 'checked_in')
      AND end_time > clock_timestamp()
  ) INTO v_has_active_bookings;

  -- If active bookings exist, block changes to location, hardware specs, and access conditions
  IF v_has_active_bookings THEN
    IF v_charger.exact_address IS DISTINCT FROM pg_catalog.btrim(p_exact_address) OR
       v_charger.exact_lat IS DISTINCT FROM p_exact_lat OR
       v_charger.exact_lng IS DISTINCT FROM p_exact_lng OR
       v_charger.connector IS DISTINCT FROM p_connector OR
       v_charger.current_type IS DISTINCT FROM p_current_type OR
       v_charger.power_kw IS DISTINCT FROM p_power_kw OR
       v_charger.access_type IS DISTINCT FROM p_access_type THEN
      RAISE EXCEPTION 'Cannot modify location, connector, power, or access conditions while active or future accepted bookings exist.';
    END IF;
  END IF;

  v_approx_lat := pg_catalog.round(p_exact_lat::numeric, 2)::numeric(7, 4);
  v_approx_lng := pg_catalog.round(p_exact_lng::numeric, 2)::numeric(7, 4);

  v_is_material_edit := (
    v_charger.name IS DISTINCT FROM pg_catalog.btrim(p_name) OR
    v_charger.city IS DISTINCT FROM p_city OR
    v_charger.area IS DISTINCT FROM pg_catalog.btrim(p_area) OR
    v_charger.exact_lat IS DISTINCT FROM p_exact_lat OR
    v_charger.exact_lng IS DISTINCT FROM p_exact_lng OR
    v_charger.exact_address IS DISTINCT FROM pg_catalog.btrim(p_exact_address) OR
    v_charger.connector IS DISTINCT FROM p_connector OR
    v_charger.current_type IS DISTINCT FROM p_current_type OR
    v_charger.power_kw IS DISTINCT FROM p_power_kw OR
    v_charger.access_type IS DISTINCT FROM p_access_type OR
    v_charger.pricing_rate IS DISTINCT FROM p_pricing_rate OR
    v_charger.pricing_unit IS DISTINCT FROM p_pricing_unit OR
    v_charger.parking_fee IS DISTINCT FROM p_parking_fee OR
    v_charger.session_fee IS DISTINCT FROM p_session_fee OR
    v_charger.public_access_instructions IS DISTINCT FROM COALESCE(p_public_access_instructions, '') OR
    v_charger.private_access_instructions IS DISTINCT FROM COALESCE(p_private_access_instructions, '')
  );

  v_new_state := v_charger.state;
  IF v_charger.state = 'approved' AND v_is_material_edit THEN
    v_new_state := 'pending_review';
  END IF;

  UPDATE public.chargers
  SET name = pg_catalog.btrim(p_name),
      city = p_city,
      area = pg_catalog.btrim(p_area),
      approx_lat = v_approx_lat,
      approx_lng = v_approx_lng,
      exact_lat = p_exact_lat,
      exact_lng = p_exact_lng,
      exact_address = pg_catalog.btrim(p_exact_address),
      connector = p_connector,
      current_type = p_current_type,
      power_kw = p_power_kw,
      access_type = p_access_type,
      pricing_rate = p_pricing_rate,
      pricing_unit = p_pricing_unit,
      parking_fee = p_parking_fee,
      session_fee = p_session_fee,
      public_access_instructions = COALESCE(p_public_access_instructions, ''),
      private_access_instructions = COALESCE(p_private_access_instructions, ''),
      status = v_new_status,
      status_reported_at = (CASE WHEN v_new_status IS DISTINCT FROM v_charger.status THEN pg_catalog.now() ELSE v_charger.status_reported_at END),
      state = v_new_state,
      reviewed_by = (CASE WHEN v_charger.state = 'approved' AND v_is_material_edit THEN NULL ELSE v_charger.reviewed_by END),
      reviewed_at = (CASE WHEN v_charger.state = 'approved' AND v_is_material_edit THEN NULL ELSE v_charger.reviewed_at END),
      rejection_reason = (CASE WHEN v_charger.state = 'approved' AND v_is_material_edit THEN NULL ELSE v_charger.rejection_reason END),
      version = v_charger.version + 1,
      updated_at = pg_catalog.now()
  WHERE id = p_charger_id;

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'id', p_charger_id,
    'version', v_charger.version + 1,
    'state', v_new_state,
    'demoted', (v_charger.state = 'approved' AND v_is_material_edit)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.update_charger FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.update_charger TO authenticated, service_role;

-- 14b. Replaced withdraw_charger: Blocks withdrawal when active bookings exist; auto-declines pending
CREATE OR REPLACE FUNCTION public.withdraw_charger(
  p_charger_id UUID,
  p_expected_version INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID := (SELECT auth.uid());
  v_charger public.chargers%ROWTYPE;
BEGIN
  IF v_user_id IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  IF p_expected_version IS NULL OR p_expected_version < 1 THEN
    RAISE EXCEPTION 'A valid, non-null expected_version is required for withdrawal.';
  END IF;

  -- Lock parent charger row first
  SELECT * INTO v_charger FROM public.chargers WHERE id = p_charger_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Charger not found.'; END IF;
  IF v_charger.owner_id != v_user_id THEN RAISE EXCEPTION 'Access denied: you do not own this charger.'; END IF;
  IF v_charger.version != p_expected_version THEN
    RAISE EXCEPTION 'Version mismatch: listing was modified concurrently (expected %, found %).',
      p_expected_version, v_charger.version;
  END IF;
  IF v_charger.state NOT IN ('approved', 'pending_review') THEN
    RAISE EXCEPTION 'Only approved or pending-review listings can be withdrawn (current state: %).', v_charger.state;
  END IF;

  -- Check if active accepted or checked-in bookings exist
  IF EXISTS (
    SELECT 1 FROM public.bookings
    WHERE charger_id = p_charger_id
      AND state IN ('accepted', 'checked_in')
      AND end_time > clock_timestamp()
  ) THEN
    RAISE EXCEPTION 'Cannot withdraw listing while active or future accepted bookings exist. Fulfill or cancel reservations first.';
  END IF;

  -- Auto-decline any lingering pending requests
  UPDATE public.bookings
  SET state = 'declined',
      cancellation_reason = 'Listing withdrawn by host',
      version = version + 1,
      updated_at = clock_timestamp()
  WHERE charger_id = p_charger_id AND state = 'requested';

  UPDATE public.chargers
  SET state = 'withdrawn',
      version = v_charger.version + 1,
      updated_at = pg_catalog.now()
  WHERE id = p_charger_id;

  RETURN pg_catalog.jsonb_build_object('success', true, 'state', 'withdrawn', 'version', v_charger.version + 1);
END;
$$;

REVOKE ALL ON FUNCTION public.withdraw_charger FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.withdraw_charger TO authenticated, service_role;

-- 14c. Replaced delete_charger_draft: Preserves audit history by blocking deletion if any booking references it
CREATE OR REPLACE FUNCTION public.delete_charger_draft(
  p_charger_id UUID,
  p_expected_version INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID := (SELECT auth.uid());
  v_charger public.chargers%ROWTYPE;
BEGIN
  IF v_user_id IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  IF p_expected_version IS NULL OR p_expected_version < 1 THEN
    RAISE EXCEPTION 'A valid, non-null expected_version is required for deletion.';
  END IF;

  -- Lock parent charger row first
  SELECT * INTO v_charger FROM public.chargers WHERE id = p_charger_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Charger not found.'; END IF;
  IF v_charger.owner_id != v_user_id THEN RAISE EXCEPTION 'Access denied.'; END IF;
  IF v_charger.version != p_expected_version THEN
    RAISE EXCEPTION 'Version mismatch: listing was modified concurrently.';
  END IF;
  IF v_charger.state != 'draft' THEN
    RAISE EXCEPTION 'Only draft listings can be deleted.';
  END IF;

  -- Explicit booking audit history check
  IF EXISTS (
    SELECT 1 FROM public.bookings WHERE charger_id = p_charger_id
  ) THEN
    RAISE EXCEPTION 'Cannot delete charger: historical booking records reference this listing.';
  END IF;

  DELETE FROM public.chargers WHERE id = p_charger_id;
  RETURN pg_catalog.jsonb_build_object('success', true);
END;
$$;

REVOKE ALL ON FUNCTION public.delete_charger_draft FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.delete_charger_draft TO authenticated, service_role;

COMMIT;
