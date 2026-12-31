-- =============================================================================
-- pgTAP Tests for Migration 005: Locked Payroll Guardrail, Maker-Checker & RLS
-- =============================================================================
BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap;

SELECT plan(7);

DO $$
DECLARE
    t_a   constant uuid := '61000000-0000-0000-0000-000000000001';
    t_b   constant uuid := '61000000-0000-0000-0000-000000000002';
    c_a1  constant uuid := '62000000-0000-0000-0000-0000000000a1';
    ay_a  constant uuid := '63000000-0000-0000-0000-000000000001';
    u_hr  constant uuid := '64000000-0000-0000-0000-000000000001';
    u_cfo constant uuid := '64000000-0000-0000-0000-000000000002';
    u_b   constant uuid := '64000000-0000-0000-0000-000000000003';
    s_a1  constant uuid := '65000000-0000-0000-0000-0000000000a1';
    r_lk  constant uuid := '66000000-0000-0000-0000-0000000000a1';
BEGIN
    INSERT INTO public.tenants (id, slug, name) VALUES
        (t_a, 'hr-a', 'HR Trust A'),
        (t_b, 'hr-b', 'HR Trust B');
    INSERT INTO public.campuses (id, tenant_id, code, name, state_code) VALUES
        (c_a1, t_a, 'HR1', 'HR Campus 1', 'KA');
    INSERT INTO public.academic_years (id, tenant_id, code, name, starts_on, ends_on, is_active) VALUES
        (ay_a, t_a, '2026-27', 'AY 2026-27', DATE '2026-06-01', DATE '2027-03-31', true);
    INSERT INTO auth.users (id, email) VALUES
        (u_hr,  'hr@hra.test'),
        (u_cfo, 'cfo@hra.test'),
        (u_b,   'cfo@hrb.test');
    INSERT INTO public.tenant_memberships (tenant_id, user_id, role_code, status, campus_ids) VALUES
        (t_a, u_hr,  'HR_ADMIN',  'ACTIVE', NULL),
        (t_a, u_cfo, 'TRUST_CFO', 'ACTIVE', NULL),
        (t_b, u_b,   'TRUST_CFO', 'ACTIVE', NULL);
    INSERT INTO public.staff (id, tenant_id, campus_id, employee_code, first_name, full_name, status, base_monthly_paise) VALUES
        (s_a1, t_a, c_a1, 'STF-T1', 'Karthik', 'Karthik Test', 'ACTIVE', 6800000);
    INSERT INTO public.payroll_runs (id, tenant_id, campus_id, academic_year_id, financial_year, run_code, pay_period_month, status, maker_user_id, maker_role_code, checker_user_id, checker_role_code, checker_step_up, locked_at)
    VALUES (r_lk, t_a, c_a1, ay_a, '2026-27', 'PAY-T-2026-12', '2026-12', 'CALCULATED', u_hr, 'HR_ADMIN', NULL, NULL, NULL, NULL);
    INSERT INTO public.payroll_items (tenant_id, payroll_run_id, staff_id, base_gross_paise, net_pay_paise)
    VALUES (t_a, r_lk, s_a1, 6800000, 6500000);
END;
$$;

-- 1. Self-lock by maker blocked by DB CHECK constraint
SELECT throws_ok(
    $$UPDATE public.payroll_runs SET status = 'LOCKED', checker_user_id = '64000000-0000-0000-0000-000000000001', locked_at = now()
      WHERE id = '66000000-0000-0000-0000-0000000000a1'$$,
    '23514', NULL, 'Maker cannot lock their own payroll run'
);

-- 2. Valid distinct checker locks run
SELECT lives_ok(
    $$UPDATE public.payroll_runs SET status = 'LOCKED', checker_user_id = '64000000-0000-0000-0000-000000000002', checker_role_code = 'TRUST_CFO', checker_step_up = 'AAL2_TOTP', locked_at = now()
      WHERE id = '66000000-0000-0000-0000-0000000000a1'$$,
    'Distinct TRUST_CFO checker locks payroll run'
);

-- 3. Mutating payroll_items on LOCKED run is rejected by trigger
SELECT throws_ok(
    $$UPDATE public.payroll_items SET net_pay_paise = 100 WHERE payroll_run_id = '66000000-0000-0000-0000-0000000000a1'$$,
    '23514', NULL, 'UPDATE on payroll_items of LOCKED run is rejected'
);

-- 4. Deleting payroll_items on LOCKED run is rejected by trigger
SELECT throws_ok(
    $$DELETE FROM public.payroll_items WHERE payroll_run_id = '66000000-0000-0000-0000-0000000000a1'$$,
    '23514', NULL, 'DELETE on payroll_items of LOCKED run is rejected'
);

-- 5-7. RLS isolation & starter Karnataka statutory rules seeded
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"64000000-0000-0000-0000-000000000003","role":"authenticated"}', true);
SELECT is((SELECT count(*)::int FROM public.payroll_runs), 0, 'Tenant B CFO sees zero Tenant A payroll runs');
SELECT is((SELECT count(*)::int FROM public.statutory_rule_versions WHERE jurisdiction_state = 'KA' AND tenant_id IS NULL), 4, 'Starter Karnataka EPF/ESIC/PT/TDS rule templates readable');
SELECT throws_ok(
    $$INSERT INTO public.staff_leave_requests (tenant_id, campus_id, academic_year_id, staff_id, leave_type, starts_on, ends_on, days_count, reason, pay_period_month)
      VALUES ('61000000-0000-0000-0000-000000000001', '62000000-0000-0000-0000-0000000000a1', '63000000-0000-0000-0000-000000000001', '65000000-0000-0000-0000-0000000000a1', 'CASUAL', DATE '2026-12-10', DATE '2026-12-10', 1, 'x', '2026-12')$$,
    '42501', NULL, 'authenticated cannot INSERT staff_leave_requests directly'
);

SELECT * FROM finish();
ROLLBACK;
