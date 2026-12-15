-- =============================================================================
-- Rollback Migration: Phase 3 Bookings & Availability Teardown
-- File: supabase/rollbacks/20261118_phase3_rollback.sql
-- Description:
--   Safely tears down Phase 3 objects and restores previous Phase 2B RPCs.
--   Enforces strict dependency order: drops tables and dependent policies
--   before dropping referenced security definer helper functions.
--   Preserves Phase 2B chargers, public view, user_roles, and auth schema.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Drop Phase 3 Tables & Associated RLS Policies First
--    (Must drop charger_availability_windows before can_view_charger_availability
--     because availability_windows_select_policy references that helper function)
-- -----------------------------------------------------------------------------
DROP TABLE IF EXISTS public.bookings CASCADE;
DROP TABLE IF EXISTS public.charger_availability_windows CASCADE;

-- -----------------------------------------------------------------------------
-- 2. Drop Phase 3 Specific Mutation, Location & Helper RPCs
-- -----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.get_booking_location(UUID);
DROP FUNCTION IF EXISTS public.abort_booking_after_checkin(UUID, INTEGER, TEXT);
DROP FUNCTION IF EXISTS public.complete_booking(UUID, INTEGER);
DROP FUNCTION IF EXISTS public.check_in_booking(UUID, INTEGER);
DROP FUNCTION IF EXISTS public.cancel_booking(UUID, INTEGER, TEXT);
DROP FUNCTION IF EXISTS public.respond_to_booking(UUID, INTEGER, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.request_booking(UUID, TIMESTAMPTZ, TIMESTAMPTZ, UUID);
DROP FUNCTION IF EXISTS public.remove_charger_availability(UUID);
DROP FUNCTION IF EXISTS public.set_charger_availability(UUID, TIMESTAMPTZ, TIMESTAMPTZ);
DROP FUNCTION IF EXISTS public.can_view_charger_availability(UUID);

-- -----------------------------------------------------------------------------
-- 3. Restore Exact Phase 2B RPCs
-- -----------------------------------------------------------------------------

-- 3a. Restore Exact Phase 2B update_charger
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
  v_is_material_edit boolean := false;
  v_new_state TEXT;
  v_new_status TEXT;
  v_approx_lat NUMERIC(7, 4);
  v_approx_lng NUMERIC(7, 4);
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  -- Fail-closed expected_version validation: strictly non-null and positive
  IF p_expected_version IS NULL OR p_expected_version < 1 THEN
    RAISE EXCEPTION 'A valid, non-null expected_version is required for updates.';
  END IF;

  SELECT * INTO v_charger
  FROM public.chargers
  WHERE id = p_charger_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Charger not found.';
  END IF;

  -- Authorization: strictly owner only (reviewers editing own listings follow identical rules)
  IF v_charger.owner_id != v_user_id THEN
    RAISE EXCEPTION 'Access denied: you do not own this charger.';
  END IF;

  -- Optimistic Concurrency Control (fail-closed)
  IF v_charger.version != p_expected_version THEN
    RAISE EXCEPTION 'Version mismatch: listing was modified concurrently (expected %, found %).',
      p_expected_version, v_charger.version;
  END IF;

  -- Fail-closed input validations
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

  v_approx_lat := pg_catalog.round(p_exact_lat::numeric, 2)::numeric(7, 4);
  v_approx_lng := pg_catalog.round(p_exact_lng::numeric, 2)::numeric(7, 4);

  -- Detect material edits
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
  -- Auto-demote approved listing to pending_review on material edit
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

-- 3b. Restore Exact Phase 2B withdraw_charger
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
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  IF p_expected_version IS NULL OR p_expected_version < 1 THEN
    RAISE EXCEPTION 'A valid, non-null expected_version is required for withdrawal.';
  END IF;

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

-- 3c. Restore Exact Phase 2B delete_charger_draft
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

  SELECT * INTO v_charger FROM public.chargers WHERE id = p_charger_id FOR UPDATE;

  IF NOT FOUND THEN RAISE EXCEPTION 'Charger not found.'; END IF;
  IF v_charger.owner_id != v_user_id THEN RAISE EXCEPTION 'Access denied.'; END IF;

  IF v_charger.version != p_expected_version THEN
    RAISE EXCEPTION 'Version mismatch: listing was modified concurrently.';
  END IF;

  IF v_charger.state != 'draft' THEN
    RAISE EXCEPTION 'Only draft listings can be deleted.';
  END IF;

  DELETE FROM public.chargers WHERE id = p_charger_id;
  RETURN pg_catalog.jsonb_build_object('success', true);
END;
$$;

REVOKE ALL ON FUNCTION public.delete_charger_draft FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.delete_charger_draft TO authenticated, service_role;

COMMIT;
