-- =============================================================================
-- Migration: Phase 2B Database-Backed Charger Listings & Host Management
-- File: supabase/migrations/20261117_phase2b_chargers.sql
-- Description:
--   1. Creates public.user_roles for reviewer authorization.
--   2. Defines public.is_reviewer() helper with empty search_path.
--   3. Creates public.chargers master table with optimistic versioning.
--   4. Creates public.public_chargers sanitized view (security_invoker = false).
--   5. REVOKES direct INSERT, UPDATE, DELETE on chargers from API roles (fail-closed).
--   6. Implements narrowly scoped, hardened mutation RPCs with non-null version checks:
--      - create_charger_draft
--      - update_charger
--      - submit_charger_for_review
--      - withdraw_charger
--      - review_charger_submission
--      - delete_charger_draft
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Reviewer Authorization Table
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.user_roles (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('reviewer', 'admin')),
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  assigned_by UUID REFERENCES auth.users(id)
);

ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS user_roles_select_own ON public.user_roles;
CREATE POLICY user_roles_select_own ON public.user_roles
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

REVOKE ALL ON public.user_roles FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.user_roles TO authenticated;
GRANT ALL ON public.user_roles TO service_role;

-- -----------------------------------------------------------------------------
-- 2. Reviewer Authorization Helper (Empty search_path)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_reviewer()
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = (SELECT auth.uid()) AND role IN ('reviewer', 'admin')
  );
$$;

REVOKE ALL ON FUNCTION public.is_reviewer() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_reviewer() TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. Master Chargers Table
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.chargers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),

  -- Basic Information
  name TEXT NOT NULL CHECK (pg_catalog.length(pg_catalog.btrim(name)) >= 3 AND pg_catalog.length(name) <= 100),
  city TEXT NOT NULL CHECK (city IN ('Islamabad', 'Rawalpindi')),
  area TEXT NOT NULL CHECK (pg_catalog.length(pg_catalog.btrim(area)) >= 2 AND pg_catalog.length(area) <= 100),

  -- Public Approximate Location (generated exclusively by database from exact coordinates)
  approx_lat NUMERIC(7, 4) NOT NULL CHECK (approx_lat >= 33.4000 AND approx_lat <= 33.9000),
  approx_lng NUMERIC(7, 4) NOT NULL CHECK (approx_lng >= 72.8000 AND approx_lng <= 73.3000),

  -- Private Exact Location (never exposed to public discovery or unrelated users)
  exact_lat NUMERIC(9, 6) NOT NULL CHECK (exact_lat >= 33.400000 AND exact_lat <= 33.900000),
  exact_lng NUMERIC(9, 6) NOT NULL CHECK (exact_lng >= 72.800000 AND exact_lng <= 73.300000),
  exact_address TEXT NOT NULL CHECK (pg_catalog.length(pg_catalog.btrim(exact_address)) >= 5 AND pg_catalog.length(exact_address) <= 300),

  -- Hardware Specifications
  connector TEXT NOT NULL CHECK (connector IN ('CCS2', 'Type 2', 'CHAdeMO', 'GB/T')),
  current_type TEXT NOT NULL CHECK (current_type IN ('AC', 'DC')),
  power_kw NUMERIC(5, 1) NOT NULL CHECK (power_kw >= 1.0 AND power_kw <= 350.0),
  access_type TEXT NOT NULL CHECK (access_type IN ('public', 'customer-only', 'appointment')),

  -- Pricing Structure
  pricing_currency TEXT NOT NULL DEFAULT 'PKR' CHECK (pricing_currency = 'PKR'),
  pricing_rate NUMERIC(8, 2) NOT NULL CHECK (pricing_rate >= 0.00),
  pricing_unit TEXT NOT NULL CHECK (pricing_unit IN ('kWh', 'hour')),
  parking_fee TEXT DEFAULT NULL,
  session_fee TEXT DEFAULT NULL,

  -- Access Instructions
  public_access_instructions TEXT NOT NULL DEFAULT '',
  private_access_instructions TEXT NOT NULL DEFAULT '',

  -- Equipment Status & Freshness
  status TEXT NOT NULL DEFAULT 'unknown' CHECK (status IN ('operational', 'degraded', 'maintenance', 'unknown')),
  status_source TEXT NOT NULL DEFAULT 'Host self-report' CHECK (pg_catalog.length(pg_catalog.btrim(status_source)) > 0),
  status_reported_at TIMESTAMPTZ DEFAULT pg_catalog.now(),

  -- Lifecycle States: draft -> pending_review -> approved | withdrawn
  state TEXT NOT NULL DEFAULT 'draft' CHECK (state IN ('draft', 'pending_review', 'approved', 'withdrawn')),
  rejection_reason TEXT DEFAULT NULL,
  reviewed_by UUID REFERENCES auth.users(id),
  reviewed_at TIMESTAMPTZ,

  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now()
);

ALTER TABLE public.chargers ENABLE ROW LEVEL SECURITY;

-- Row-Level Security:
-- Direct SELECT is allowed only for the listing owner (own rows) or authorized reviewers (audit).
-- Unrelated users receive 0 rows from chargers table.
DROP POLICY IF EXISTS chargers_select_policy ON public.chargers;
CREATE POLICY chargers_select_policy ON public.chargers
  FOR SELECT TO authenticated
  USING (
    owner_id = (SELECT auth.uid()) OR public.is_reviewer() = true
  );

-- Direct INSERT, UPDATE, DELETE are REVOKED from all API roles.
-- All mutations must execute through the hardened SECURITY DEFINER RPCs below.
REVOKE ALL ON public.chargers FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.chargers TO authenticated;
GRANT ALL ON public.chargers TO service_role;

-- -----------------------------------------------------------------------------
-- 4. Public Discovery Sanitized View
-- -----------------------------------------------------------------------------
-- Executes with security_invoker = false (view owner privileges) to bypass
-- table-level direct denial while exposing ONLY approved rows and non-sensitive columns.
CREATE OR REPLACE VIEW public.public_chargers
WITH (security_invoker = false) AS
SELECT
  id,
  name,
  city,
  area,
  approx_lat,
  approx_lng,
  connector,
  current_type,
  power_kw,
  access_type,
  pricing_currency,
  pricing_rate,
  pricing_unit,
  parking_fee,
  session_fee,
  public_access_instructions,
  status,
  status_source,
  status_reported_at,
  updated_at
FROM public.chargers
WHERE state = 'approved';

REVOKE ALL ON public.public_chargers FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.public_chargers TO anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 5. Mutation RPC: create_charger_draft
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_charger_draft(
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
  p_private_access_instructions TEXT DEFAULT ''
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID := (SELECT auth.uid());
  v_new_id UUID;
  v_approx_lat NUMERIC(7, 4);
  v_approx_lng NUMERIC(7, 4);
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  -- Fail-closed validation of required fields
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

  -- Generate fixed grid-centre approximate coordinates (~1km cell rounding)
  v_approx_lat := pg_catalog.round(p_exact_lat::numeric, 2)::numeric(7, 4);
  v_approx_lng := pg_catalog.round(p_exact_lng::numeric, 2)::numeric(7, 4);

  INSERT INTO public.chargers (
    owner_id, version, name, city, area,
    approx_lat, approx_lng, exact_lat, exact_lng, exact_address,
    connector, current_type, power_kw, access_type,
    pricing_currency, pricing_rate, pricing_unit, parking_fee, session_fee,
    public_access_instructions, private_access_instructions,
    status, status_source, status_reported_at,
    state, rejection_reason, reviewed_by, reviewed_at,
    created_at, updated_at
  ) VALUES (
    v_user_id, 1, pg_catalog.btrim(p_name), p_city, pg_catalog.btrim(p_area),
    v_approx_lat, v_approx_lng, p_exact_lat, p_exact_lng, pg_catalog.btrim(p_exact_address),
    p_connector, p_current_type, p_power_kw, p_access_type,
    'PKR', p_pricing_rate, p_pricing_unit, p_parking_fee, p_session_fee,
    COALESCE(p_public_access_instructions, ''), COALESCE(p_private_access_instructions, ''),
    'unknown', 'Host self-report', pg_catalog.now(),
    'draft', NULL, NULL, NULL,
    pg_catalog.now(), pg_catalog.now()
  )
  RETURNING id INTO v_new_id;

  RETURN v_new_id;
END;
$$;

REVOKE ALL ON FUNCTION public.create_charger_draft FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_charger_draft TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 6. Mutation RPC: update_charger (with strict non-null OCC version check)
-- -----------------------------------------------------------------------------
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

-- -----------------------------------------------------------------------------
-- 7. Mutation RPC: submit_charger_for_review
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.submit_charger_for_review(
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
    RAISE EXCEPTION 'A valid, non-null expected_version is required for submission.';
  END IF;

  SELECT * INTO v_charger FROM public.chargers WHERE id = p_charger_id FOR UPDATE;

  IF NOT FOUND THEN RAISE EXCEPTION 'Charger not found.'; END IF;
  IF v_charger.owner_id != v_user_id THEN RAISE EXCEPTION 'Access denied: you do not own this charger.'; END IF;

  IF v_charger.version != p_expected_version THEN
    RAISE EXCEPTION 'Version mismatch: listing was modified concurrently (expected %, found %).',
      p_expected_version, v_charger.version;
  END IF;

  IF v_charger.state NOT IN ('draft', 'withdrawn') THEN
    RAISE EXCEPTION 'Only draft or withdrawn listings can be submitted for review (current state: %).', v_charger.state;
  END IF;

  UPDATE public.chargers
  SET state = 'pending_review',
      rejection_reason = NULL,
      version = v_charger.version + 1,
      updated_at = pg_catalog.now()
  WHERE id = p_charger_id;

  RETURN pg_catalog.jsonb_build_object('success', true, 'state', 'pending_review', 'version', v_charger.version + 1);
END;
$$;

REVOKE ALL ON FUNCTION public.submit_charger_for_review FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_charger_for_review TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 8. Mutation RPC: withdraw_charger
-- -----------------------------------------------------------------------------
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

-- -----------------------------------------------------------------------------
-- 9. Mutation RPC: review_charger_submission (Reviewer Only)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.review_charger_submission(
  p_charger_id UUID,
  p_expected_version INTEGER,
  p_decision TEXT,
  p_rejection_reason TEXT DEFAULT NULL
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
  -- 1. Authentication check
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  -- 2. Fail-closed decision validation: reject NULL, empty, or unexpected decision
  IF p_decision IS NULL OR p_decision NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION 'Invalid review decision: must be explicitly "approve" or "reject".';
  END IF;

  -- 3. Fail-closed expected_version validation: reject NULL or non-positive
  IF p_expected_version IS NULL OR p_expected_version < 1 THEN
    RAISE EXCEPTION 'A valid, non-null expected_version is required for review.';
  END IF;

  -- 4. Authorization check: caller must be an authorized reviewer
  IF NOT public.is_reviewer() THEN
    RAISE EXCEPTION 'Access denied: caller does not possess reviewer privileges.';
  END IF;

  -- 5. Lock target row
  SELECT * INTO v_charger
  FROM public.chargers
  WHERE id = p_charger_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Charger not found.';
  END IF;

  -- 6. Reviewers cannot approve or reject their own listings (no self-approval)
  IF v_charger.owner_id = v_user_id THEN
    RAISE EXCEPTION 'Security violation: reviewers cannot approve or reject their own listings.';
  END IF;

  -- 7. Validate listing state
  IF v_charger.state != 'pending_review' THEN
    RAISE EXCEPTION 'Listing is not pending review (current state: %).', v_charger.state;
  END IF;

  -- 8. Optimistic concurrency check (null-safe)
  IF v_charger.version != p_expected_version THEN
    RAISE EXCEPTION 'Version mismatch: listing was modified after review began (expected %, found %).',
      p_expected_version, v_charger.version;
  END IF;

  -- 9. Apply decision
  IF p_decision = 'approve' THEN
    UPDATE public.chargers
    SET state = 'approved',
        reviewed_by = v_user_id,
        reviewed_at = pg_catalog.now(),
        rejection_reason = NULL,
        version = v_charger.version + 1,
        updated_at = pg_catalog.now()
    WHERE id = p_charger_id;

    RETURN pg_catalog.jsonb_build_object('success', true, 'state', 'approved', 'version', v_charger.version + 1);

  ELSIF p_decision = 'reject' THEN
    IF p_rejection_reason IS NULL OR pg_catalog.length(pg_catalog.btrim(p_rejection_reason)) < 5 THEN
      RAISE EXCEPTION 'A specific rejection reason of at least 5 characters is required.';
    END IF;

    UPDATE public.chargers
    SET state = 'draft',
        reviewed_by = v_user_id,
        reviewed_at = pg_catalog.now(),
        rejection_reason = pg_catalog.btrim(p_rejection_reason),
        version = v_charger.version + 1,
        updated_at = pg_catalog.now()
    WHERE id = p_charger_id;

    RETURN pg_catalog.jsonb_build_object('success', true, 'state', 'draft', 'rejection_reason', p_rejection_reason, 'version', v_charger.version + 1);
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.review_charger_submission FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.review_charger_submission TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 10. Mutation RPC: delete_charger_draft
-- -----------------------------------------------------------------------------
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

