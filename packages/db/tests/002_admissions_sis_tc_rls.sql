-- =============================================================================
-- pgTAP Tests for Migration 002: Slice 1 Admissions, TC Holds & Maker-Checker
-- =============================================================================
BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap;

SELECT plan(10);

DO $$
DECLARE
    t_a       constant uuid := '91000000-0000-0000-0000-000000000001';
    t_b       constant uuid := '91000000-0000-0000-0000-000000000002';
    c_a1      constant uuid := '92000000-0000-0000-0000-0000000000a1';
    c_b1      constant uuid := '92000000-0000-0000-0000-0000000000b1';
    ay_a      constant uuid := '93000000-0000-0000-0000-000000000001';
    ay_b      constant uuid := '93000000-0000-0000-0000-000000000002';
    u_maker   constant uuid := '94000000-0000-0000-0000-000000000001';
    u_c1      constant uuid := '94000000-0000-0000-0000-000000000002';
    u_c2      constant uuid := '94000000-0000-0000-0000-000000000003';
    u_b       constant uuid := '94000000-0000-0000-0000-000000000004';
    stu_a1    constant uuid := '95000000-0000-0000-0000-0000000000a1';
    tc_req_a1 constant uuid := '96000000-0000-0000-0000-0000000000a1';
BEGIN
    INSERT INTO public.tenants (id, slug, name) VALUES
        (t_a, 'slice1-a', 'Slice 1 Trust A'),
        (t_b, 'slice1-b', 'Slice 1 Trust B');
    INSERT INTO public.campuses (id, tenant_id, code, name, state_code) VALUES
        (c_a1, t_a, 'CA1', 'Campus A1', 'KA'),
        (c_b1, t_b, 'CB1', 'Campus B1', 'KA');
    INSERT INTO public.academic_years (id, tenant_id, code, name, starts_on, ends_on, is_active) VALUES
        (ay_a, t_a, '2026-27', 'AY 2026-27', DATE '2026-06-01', DATE '2027-03-31', true),
        (ay_b, t_b, '2026-27', 'AY 2026-27', DATE '2026-06-01', DATE '2027-03-31', true);
    INSERT INTO auth.users (id, email) VALUES
        (u_maker, 'maker@s1a.test'),
        (u_c1,    'prin@s1a.test'),
        (u_c2,    'cfo@s1a.test'),
        (u_b,     'cfo@s1b.test');
    INSERT INTO public.tenant_memberships (tenant_id, user_id, role_code, status, campus_ids) VALUES
        (t_a, u_maker, 'BURSAR',           'ACTIVE', ARRAY[c_a1]),
        (t_a, u_c1,    'CAMPUS_PRINCIPAL', 'ACTIVE', ARRAY[c_a1]),
        (t_a, u_c2,    'TRUST_CFO',        'ACTIVE', NULL),
        (t_b, u_b,     'TRUST_CFO',        'ACTIVE', NULL);
    INSERT INTO public.students (id, tenant_id, campus_id, admission_no, first_name, full_name, status, admission_academic_year_id) VALUES
        (stu_a1, t_a, c_a1, 'S1-001', 'Aarav', 'Aarav Test', 'TC_HOLD', ay_a);
    INSERT INTO public.admission_inquiries (tenant_id, campus_id, academic_year_id, inquiry_no, applicant_name, grade_applied, stage, guardian_name, term1_fee_paise) VALUES
        (t_a, c_a1, ay_a, 'INQ-A-1', 'Ananya A', 'Grade 4', 'FEE_CLEARANCE', 'S. Parent', 4850000),
        (t_b, c_b1, ay_b, 'INQ-B-1', 'Rohan B',  'Grade 5', 'INQUIRY',       'B. Parent', 4200000);
    INSERT INTO public.student_tc_requests (id, tenant_id, campus_id, student_id, tc_no, status) VALUES
        (tc_req_a1, t_a, c_a1, stu_a1, 'TC-A-001', 'OPEN');
    INSERT INTO public.student_tc_holds (tenant_id, campus_id, student_id, tc_request_id, department, status, amount_due_paise, summary) VALUES
        (t_a, c_a1, stu_a1, tc_req_a1, 'FEE_LEDGER', 'HOLD', 1850000, 'Term 2 due');
END;
$$;

-- 1. Issuing TC with unresolved hold is blocked
SELECT throws_ok(
    $$UPDATE public.student_tc_requests SET status = 'ISSUED', issued_at = now() WHERE id = '96000000-0000-0000-0000-0000000000a1'$$,
    '23514', NULL, 'Trigger blocks issuing TC while HOLD remains without approved waiver'
);

-- 2. Maker cannot self-approve checker 1
SELECT throws_ok(
    $$INSERT INTO public.tc_waiver_approvals (tenant_id, campus_id, tc_request_id, student_id, waived_amount_paise, justification, status, requires_cfo_approval, maker_user_id, maker_role_code, checker_1_user_id, checker_1_role_code, checker_1_approved_at)
      VALUES ('91000000-0000-0000-0000-000000000001', '92000000-0000-0000-0000-0000000000a1', '96000000-0000-0000-0000-0000000000a1', '95000000-0000-0000-0000-0000000000a1', 1850000, 'Self', 'PARTIALLY_APPROVED', true, '94000000-0000-0000-0000-000000000001', 'BURSAR', '94000000-0000-0000-0000-000000000001', 'CAMPUS_PRINCIPAL', now())$$,
    '23514', NULL, 'Maker cannot act as Checker 1'
);

-- 3. Checker 2 cannot match Checker 1
SELECT throws_ok(
    $$INSERT INTO public.tc_waiver_approvals (tenant_id, campus_id, tc_request_id, student_id, waived_amount_paise, justification, status, requires_cfo_approval, maker_user_id, maker_role_code, checker_1_user_id, checker_1_role_code, checker_1_approved_at, checker_2_user_id, checker_2_role_code, checker_2_approved_at)
      VALUES ('91000000-0000-0000-0000-000000000001', '92000000-0000-0000-0000-0000000000a1', '96000000-0000-0000-0000-0000000000a1', '95000000-0000-0000-0000-0000000000a1', 1850000, 'Dup checker', 'APPROVED', true, '94000000-0000-0000-0000-000000000001', 'BURSAR', '94000000-0000-0000-0000-000000000002', 'CAMPUS_PRINCIPAL', now(), '94000000-0000-0000-0000-000000000002', 'TRUST_CFO', now())$$,
    '23514', NULL, 'Checker 2 must be distinct from Checker 1'
);

-- 4. Approved status with missing CFO approval fails
SELECT throws_ok(
    $$INSERT INTO public.tc_waiver_approvals (tenant_id, campus_id, tc_request_id, student_id, waived_amount_paise, justification, status, requires_cfo_approval, maker_user_id, maker_role_code, checker_1_user_id, checker_1_role_code, checker_1_approved_at)
      VALUES ('91000000-0000-0000-0000-000000000001', '92000000-0000-0000-0000-0000000000a1', '96000000-0000-0000-0000-0000000000a1', '95000000-0000-0000-0000-0000000000a1', 1850000, 'Missing CFO', 'APPROVED', true, '94000000-0000-0000-0000-000000000001', 'BURSAR', '94000000-0000-0000-0000-000000000002', 'CAMPUS_PRINCIPAL', now())$$,
    '23514', NULL, 'APPROVED waiver requiring CFO cannot skip checker 2'
);

-- 5. Valid dual-approval waiver unlocks TC issuance
INSERT INTO public.tc_waiver_approvals (tenant_id, campus_id, tc_request_id, student_id, waived_amount_paise, justification, status, requires_cfo_approval, maker_user_id, maker_role_code, checker_1_user_id, checker_1_role_code, checker_1_approved_at, checker_1_step_up, checker_2_user_id, checker_2_role_code, checker_2_approved_at, checker_2_step_up)
VALUES ('91000000-0000-0000-0000-000000000001', '92000000-0000-0000-0000-0000000000a1', '96000000-0000-0000-0000-0000000000a1', '95000000-0000-0000-0000-0000000000a1', 1850000, 'Hardship approved', 'APPROVED', true, '94000000-0000-0000-0000-000000000001', 'BURSAR', '94000000-0000-0000-0000-000000000002', 'CAMPUS_PRINCIPAL', now(), 'AAL2_TOTP', '94000000-0000-0000-0000-000000000003', 'TRUST_CFO', now(), 'REAUTH_5M');

SELECT lives_ok(
    $$UPDATE public.student_tc_requests SET status = 'ISSUED', issued_at = now() WHERE id = '96000000-0000-0000-0000-0000000000a1'$$,
    'TC issuance succeeds after APPROVED dual-approval waiver'
);

-- 6. Cannot enroll inquiry without converted_student_id
SELECT throws_ok(
    $$UPDATE public.admission_inquiries SET stage = 'ENROLLED' WHERE inquiry_no = 'INQ-A-1'$$,
    '23514', NULL, 'ENROLLED stage requires converted_student_id'
);

-- 7-10. RLS isolation
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"94000000-0000-0000-0000-000000000004","role":"authenticated"}', true);
SELECT is((SELECT count(*)::int FROM public.admission_inquiries), 1, 'Tenant B CFO sees only Tenant B inquiry');
SELECT is((SELECT count(*)::int FROM public.student_tc_requests), 0, 'Tenant B CFO sees zero Tenant A TC requests');
SELECT is((SELECT count(*)::int FROM public.tc_waiver_approvals), 0, 'Tenant B CFO sees zero Tenant A waivers');
SELECT throws_ok(
    $$INSERT INTO public.admission_inquiries (tenant_id, campus_id, academic_year_id, inquiry_no, applicant_name, grade_applied, guardian_name)
      VALUES ('91000000-0000-0000-0000-000000000002', '92000000-0000-0000-0000-0000000000b1', '93000000-0000-0000-0000-000000000002', 'CLI-1', 'Cli', 'Grade 1', 'P')$$,
    '42501', NULL, 'authenticated cannot INSERT admission_inquiries directly'
);

SELECT * FROM finish();
ROLLBACK;
