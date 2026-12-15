-- =============================================================================
-- Rollback Migration: Phase 2B Database-Backed Charger Listings & Host Management
-- File: supabase/rollbacks/20261117_phase2b_rollback.sql
-- Description:
--   Safely tears down Phase 2B objects in reverse dependency order.
--   Preserves auth schema and Supabase-managed tables.
-- =============================================================================

BEGIN;

-- Drop mutation RPC functions
DROP FUNCTION IF EXISTS public.delete_charger_draft(UUID, INTEGER);
DROP FUNCTION IF EXISTS public.review_charger_submission(UUID, INTEGER, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.withdraw_charger(UUID, INTEGER);
DROP FUNCTION IF EXISTS public.submit_charger_for_review(UUID, INTEGER);
DROP FUNCTION IF EXISTS public.update_charger(UUID, INTEGER, TEXT, TEXT, TEXT, NUMERIC, NUMERIC, TEXT, TEXT, TEXT, NUMERIC, TEXT, NUMERIC, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.create_charger_draft(TEXT, TEXT, TEXT, NUMERIC, NUMERIC, TEXT, TEXT, TEXT, NUMERIC, TEXT, NUMERIC, TEXT, TEXT, TEXT, TEXT, TEXT);

-- Drop public view
DROP VIEW IF EXISTS public.public_chargers;

-- Drop RLS policies on chargers
DROP POLICY IF EXISTS chargers_select_policy ON public.chargers;

-- Drop chargers table
DROP TABLE IF EXISTS public.chargers CASCADE;

-- Drop reviewer helper function
DROP FUNCTION IF EXISTS public.is_reviewer();

-- Drop RLS policy and user_roles table
DROP POLICY IF EXISTS user_roles_select_own ON public.user_roles;
DROP TABLE IF EXISTS public.user_roles CASCADE;

COMMIT;

