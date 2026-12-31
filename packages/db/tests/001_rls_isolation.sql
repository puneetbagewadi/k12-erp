-- =============================================================================
-- pgTAP Tests for Migration 001: Multi-Tenant & Campus RLS Isolation,
-- Ledger/Audit Immutability, Reversal Semantics & Privilege Boundaries
-- =============================================================================
-- Run via:
--   supabase test db
-- or:
--   pg_prove -d "$DIRECT_DATABASE_URL" packages/db/tests/001_rls_isolation.sql
-- =============================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap;

SELECT plan(42);

-- -----------------------------------------------------------------------------
-- Fixture IDs (deterministic UUIDs for readable assertions)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
    t_a           constant uuid := '10000000-0000-0000-0000-000000000001';
    t_b           constant uuid := '10000000-0000-0000-0000-000000000002';

    c_a1          constant uuid := '20000000-0000-0000-0000-0000000000a1';
    c_a2          constant uuid := '20000000-0000-0000-0000-0000000000a2';
    c_b1          constant uuid := '20000000-0000-0000-0000-0000000000b1';

    ay_a          constant uuid := '30000000-0000-0000-0000-000000000001';
    ay_b          constant uuid := '30000000-0000-0000-0000-000000000002';

    u_cfo_a       constant uuid := '40000000-0000-0000-0000-000000000001';
    u_prin_a1     constant uuid := '40000000-0000-0000-0000-000000000002';
    u_bursar_a1   constant uuid := '40000000-0000-0000-0000-000000000003';
    u_parent_a    constant uuid := '40000000-0000-0000-0000-000000000004';
    u_cfo_b       constant uuid := '40000000-0000-0000-0000-000000000005';

    stu_a1        constant uuid := '50000000-0000-0000-0000-0000000000a1';
    stu_a2        constant uuid := '50000000-0000-0000-0000-0000000000a2';
    stu_b1        constant uuid := '50000000-0000-0000-0000-0000000000b1';

    stf_a1        constant uuid := '60000000-0000-0000-0000-0000000000a1';
    stf_a2        constant uuid := '60000000-0000-0000-0000-0000000000a2';
    stf_b1        constant uuid := '60000000-0000-0000-0000-0000000000b1';

    j_a1_posted   constant uuid := '70000000-0000-0000-0000-0000000000a1';
    j_a_trust     constant uuid := '70000000-0000-0000-0000-0000000000a2';
    j_a1_draft    constant uuid := '70000000-0000-0000-0000-0000000000a3';
    j_b1_posted   constant uuid := '70000000-0000-0000-0000-0000000000b1';

    acc_a_bank    uuid;
    acc_a_tuition uuid;
    acc_b_bank    uuid;
    acc_b_tuition uuid;
BEGIN
    -- Tenants
    INSERT INTO public.tenants (id, slug, name, is_single_school) VALUES
        (t_a, 'vidya-trust-a', 'Vidya Trust A', false),
        (t_b, 'vidya-trust-b', 'Vidya Trust B', false);

    -- Campuses
    INSERT INTO public.campuses (id, tenant_id, code, name, tally_company_name, state_code) VALUES
        (c_a1, t_a, 'A1', 'Trust A North Campus', 'Vidya Trust A - North', 'KA'),
        (c_a2, t_a, 'A2', 'Trust A South Campus', 'Vidya Trust A - South', 'KA'),
        (c_b1, t_b, 'B1', 'Trust B Main Campus',  'Vidya Trust B - Main',  'KA');

    -- Academic Years
    INSERT INTO public.academic_years (id, tenant_id, code, name, starts_on, ends_on, is_active) VALUES
        (ay_a, t_a, '2026-27', 'AY 2026-27', DATE '2026-06-01', DATE '2027-03-31', true),
        (ay_b, t_b, '2026-27', 'AY 2026-27', DATE '2026-06-01', DATE '2027-03-31', true);

    -- Auth users & profiles
    INSERT INTO auth.users (id, email) VALUES
        (u_cfo_a,     'cfo@trust-a.test'),
        (u_prin_a1,   'principal.a1@trust-a.test'),
        (u_bursar_a1, 'bursar.a1@trust-a.test'),
        (u_parent_a,  'parent.a1@trust-a.test'),
        (u_cfo_b,     'cfo@trust-b.test');

    INSERT INTO public.profiles (id, full_name, email) VALUES
        (u_cfo_a,     'CFO Trust A',        'cfo@trust-a.test'),
        (u_prin_a1,   'Principal A1',       'principal.a1@trust-a.test'),
        (u_bursar_a1, 'Bursar A1',          'bursar.a1@trust-a.test'),
        (u_parent_a,  'Parent A1',          'parent.a1@trust-a.test'),
        (u_cfo_b,     'CFO Trust B',        'cfo@trust-b.test');

    -- Memberships
    INSERT INTO public.tenant_memberships (tenant_id, user_id, role_code, status, campus_ids) VALUES
        (t_a, u_cfo_a,     'TRUST_CFO',        'ACTIVE', NULL),
        (t_a, u_prin_a1,   'CAMPUS_PRINCIPAL', 'ACTIVE', ARRAY[c_a1]),
        (t_a, u_bursar_a1, 'BURSAR',           'ACTIVE', ARRAY[c_a1]),
        (t_a, u_parent_a,  'PARENT',           'ACTIVE', ARRAY[c_a1]),
        (t_b, u_cfo_b,     'TRUST_CFO',        'ACTIVE', NULL);

    -- Students (stu_a1 linked to u_parent_a)
    INSERT INTO public.students (id, tenant_id, campus_id, admission_no, first_name, full_name, status, admission_academic_year_id, guardian_user_id) VALUES
        (stu_a1, t_a, c_a1, 'A1-001', 'Aarav', 'Aarav Sharma', 'ACTIVE', ay_a, u_parent_a),
        (stu_a2, t_a, c_a2, 'A2-001', 'Diya',  'Diya Nair',    'ACTIVE', ay_a, NULL),
        (stu_b1, t_b, c_b1, 'B1-001', 'Kabir', 'Kabir Rao',    'ACTIVE', ay_b, NULL);

    -- Staff (tokenized Aadhaar ref only; no raw Aadhaar column)
    INSERT INTO public.staff (id, tenant_id, campus_id, employee_code, first_name, full_name, status, aadhaar_ref_token) VALUES
        (stf_a1, t_a, c_a1, 'EMP-A1-01', 'Meera',  'Meera Iyer',  'ACTIVE', 'tok_redacted_001'),
        (stf_a2, t_a, c_a2, 'EMP-A2-01', 'Rohan',  'Rohan Verma', 'ACTIVE', 'tok_redacted_002'),
        (stf_b1, t_b, c_b1, 'EMP-B1-01', 'Ananya', 'Ananya Das',  'ACTIVE', 'tok_redacted_003');

    -- Starter CoA
    PERFORM app.seed_default_ledger_accounts(t_a);
    PERFORM app.seed_default_ledger_accounts(t_b);

    SELECT id INTO acc_a_bank    FROM public.ledger_accounts WHERE tenant_id = t_a AND code = '1110_BANK_OPERATING';
    SELECT id INTO acc_a_tuition FROM public.ledger_accounts WHERE tenant_id = t_a AND code = '4010_TUITION_REVENUE';
    SELECT id INTO acc_b_bank    FROM public.ledger_accounts WHERE tenant_id = t_b AND code = '1110_BANK_OPERATING';
    SELECT id INTO acc_b_tuition FROM public.ledger_accounts WHERE tenant_id = t_b AND code = '4010_TUITION_REVENUE';

    -- Posted journal A1 (created directly as POSTED inside this transaction)
    INSERT INTO public.ledger_journals (id, tenant_id, campus_id, academic_year_id, financial_year, journal_no, entry_date, description, source_module, idempotency_key, status, posted_at)
    VALUES (j_a1_posted, t_a, c_a1, ay_a, '2026-27', 'A1/2026-27/JRN/0001', DATE '2026-06-15', 'Fee settlement A1', 'fees', 'idem-a1-1', 'POSTED', now());
    INSERT INTO public.ledger_entries (tenant_id, journal_id, account_id, line_no, debit_paise, credit_paise, student_id) VALUES
        (t_a, j_a1_posted, acc_a_bank,    1, 100000, 0,      stu_a1),
        (t_a, j_a1_posted, acc_a_tuition, 2, 0,      100000, stu_a1);

    -- Trust-level posted journal A (campus_id IS NULL)
    INSERT INTO public.ledger_journals (id, tenant_id, campus_id, financial_year, journal_no, entry_date, description, source_module, idempotency_key, status, posted_at)
    VALUES (j_a_trust, t_a, NULL, '2026-27', 'HQ/2026-27/JRN/0001', DATE '2026-06-16', 'HQ trust adjustment', 'treasury', 'idem-a-hq-1', 'POSTED', now());
    INSERT INTO public.ledger_entries (tenant_id, journal_id, account_id, line_no, debit_paise, credit_paise) VALUES
        (t_a, j_a_trust, acc_a_bank,    1, 50000, 0),
        (t_a, j_a_trust, acc_a_tuition, 2, 0,     50000);

    -- Draft journal A1
    INSERT INTO public.ledger_journals (id, tenant_id, campus_id, academic_year_id, financial_year, entry_date, description, source_module, idempotency_key, status)
    VALUES (j_a1_draft, t_a, c_a1, ay_a, '2026-27', DATE '2026-06-17', 'Draft adjustment A1', 'fees', 'idem-a1-draft', 'DRAFT');

    -- Posted journal B1
    INSERT INTO public.ledger_journals (id, tenant_id, campus_id, academic_year_id, financial_year, journal_no, entry_date, description, source_module, idempotency_key, status, posted_at)
    VALUES (j_b1_posted, t_b, c_b1, ay_b, '2026-27', 'B1/2026-27/JRN/0001', DATE '2026-06-15', 'Fee settlement B1', 'fees', 'idem-b1-1', 'POSTED', now());
    INSERT INTO public.ledger_entries (tenant_id, journal_id, account_id, line_no, debit_paise, credit_paise, student_id) VALUES
        (t_b, j_b1_posted, acc_b_bank,    1, 200000, 0,      stu_b1),
        (t_b, j_b1_posted, acc_b_tuition, 2, 0,      200000, stu_b1);

    -- Outbox, audit_logs, security_audit_events
    INSERT INTO public.outbox_events (tenant_id, campus_id, event_type, aggregate_type, aggregate_id, payload, idempotency_key)
    VALUES
        (t_a, c_a1, 'payments.settlement.succeeded', 'ledger_journal', j_a1_posted, '{"amount_paise":100000}'::jsonb, 'out-a1-1'),
        (t_b, c_b1, 'payments.settlement.succeeded', 'ledger_journal', j_b1_posted, '{"amount_paise":200000}'::jsonb, 'out-b1-1');

    INSERT INTO public.audit_logs (tenant_id, campus_id, actor_user_id, actor_role_code, action, outcome, resource_type, resource_id)
    VALUES
        (t_a, c_a1, u_cfo_a, 'TRUST_CFO', 'ledger.post', 'ALLOWED', 'ledger_journal', j_a1_posted::text),
        (t_b, c_b1, u_cfo_b, 'TRUST_CFO', 'ledger.post', 'ALLOWED', 'ledger_journal', j_b1_posted::text);

    INSERT INTO public.security_audit_events (actor_user_id, claimed_tenant_id, resource_type, reason)
    VALUES (u_cfo_a, t_b, 'students', 'cross_tenant_probe');
END;
$$;

-- -----------------------------------------------------------------------------
-- 1. Referential, Financial & Immutability Invariants (17 tests)
-- -----------------------------------------------------------------------------

SELECT throws_ok(
    $$INSERT INTO public.students (tenant_id, campus_id, admission_no, first_name, full_name)
      VALUES ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-0000000000b1', 'BAD-1', 'Bad', 'Bad Ref')$$,
    '23503',
    NULL,
    'Composite FK blocks assigning Tenant B campus_id to Tenant A student'
);

SELECT throws_ok(
    $$INSERT INTO public.tenant_memberships (tenant_id, user_id, role_code, campus_ids)
      VALUES ('10000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000005', 'TEACHER', ARRAY['20000000-0000-0000-0000-0000000000b1'::uuid])$$,
    '23503',
    NULL,
    'Trigger blocks Tenant B campus UUID inside Tenant A membership.campus_ids'
);

SELECT throws_ok(
    $$INSERT INTO public.ledger_journals (tenant_id, campus_id, financial_year, entry_date, description, source_module, idempotency_key)
      VALUES ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-0000000000a1', '2026-29', DATE '2026-06-20', 'Bad FY', 'fees', 'idem-bad-fy')$$,
    '23514',
    NULL,
    'Trigger rejects non-consecutive financial_year 2026-29'
);

SELECT throws_ok(
    $$INSERT INTO public.ledger_journals (tenant_id, campus_id, financial_year, entry_date, description, source_module, idempotency_key, reverses_journal_id)
      VALUES ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-0000000000a1', '2026-27', DATE '2026-06-20', 'Reverse draft', 'fees', 'idem-rev-draft', '70000000-0000-0000-0000-0000000000a3')$$,
    '23514',
    NULL,
    'Cannot reverse a DRAFT ledger journal'
);

SELECT throws_ok(
    $$INSERT INTO public.ledger_journals (tenant_id, campus_id, financial_year, entry_date, description, source_module, idempotency_key)
      VALUES ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-0000000000a1', '2026-27', DATE '2026-06-20', 'Dup idem', 'fees', 'idem-a1-1')$$,
    '23505',
    NULL,
    'Duplicate idempotency_key rejected on ledger_journals'
);

SELECT throws_ok(
    $$UPDATE public.ledger_journals SET description = 'Tampered' WHERE id = '70000000-0000-0000-0000-0000000000a1'$$,
    'P0001',
    NULL,
    'UPDATE on POSTED ledger_journal is blocked'
);

SELECT throws_ok(
    $$DELETE FROM public.ledger_journals WHERE id = '70000000-0000-0000-0000-0000000000a1'$$,
    'P0001',
    NULL,
    'DELETE on POSTED ledger_journal is blocked'
);

SELECT throws_ok(
    $$UPDATE public.ledger_entries SET debit_paise = 999999 WHERE journal_id = '70000000-0000-0000-0000-0000000000a1' AND line_no = 1$$,
    'P0001',
    NULL,
    'UPDATE on ledger_entries of POSTED journal is blocked'
);

SELECT throws_ok(
    $$DELETE FROM public.ledger_entries WHERE journal_id = '70000000-0000-0000-0000-0000000000a1' AND line_no = 1$$,
    'P0001',
    NULL,
    'DELETE on ledger_entries of POSTED journal is blocked'
);

SELECT throws_ok(
    $$UPDATE public.audit_logs SET action = 'tampered' WHERE tenant_id = '10000000-0000-0000-0000-000000000001'$$,
    'P0001',
    NULL,
    'audit_logs rejects UPDATE'
);

SELECT throws_ok(
    $$DELETE FROM public.audit_logs WHERE tenant_id = '10000000-0000-0000-0000-000000000001'$$,
    'P0001',
    NULL,
    'audit_logs rejects DELETE'
);

SELECT throws_ok(
    $$UPDATE public.security_audit_events SET reason = 'tampered'$$,
    'P0001',
    NULL,
    'security_audit_events rejects UPDATE'
);

SELECT throws_ok(
    $$DELETE FROM public.security_audit_events$$,
    'P0001',
    NULL,
    'security_audit_events rejects DELETE'
);

-- Valid reversal of j_a1_posted -> derives effective_status = 'REVERSED'
INSERT INTO public.ledger_journals (id, tenant_id, campus_id, academic_year_id, financial_year, journal_no, entry_date, description, source_module, idempotency_key, status, reverses_journal_id, posted_at)
VALUES ('70000000-0000-0000-0000-0000000000a9', '10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-0000000000a1', '30000000-0000-0000-0000-000000000001', '2026-27', 'A1/2026-27/REV/0001', DATE '2026-06-18', 'Reversal of A1 settlement', 'fees', 'idem-a1-rev-1', 'POSTED', '70000000-0000-0000-0000-0000000000a1', now());

INSERT INTO public.ledger_entries (tenant_id, journal_id, account_id, line_no, debit_paise, credit_paise)
VALUES
    ('10000000-0000-0000-0000-000000000001', '70000000-0000-0000-0000-0000000000a9', (SELECT id FROM public.ledger_accounts WHERE tenant_id = '10000000-0000-0000-0000-000000000001' AND code = '4010_TUITION_REVENUE'), 1, 100000, 0),
    ('10000000-0000-0000-0000-000000000001', '70000000-0000-0000-0000-0000000000a9', (SELECT id FROM public.ledger_accounts WHERE tenant_id = '10000000-0000-0000-0000-000000000001' AND code = '1110_BANK_OPERATING'),  2, 0,      100000);

SELECT is(
    (SELECT effective_status FROM public.ledger_journals_with_state WHERE id = '70000000-0000-0000-0000-0000000000a1'),
    'REVERSED',
    'ledger_journals_with_state derives REVERSED without mutating original POSTED row'
);

-- Double reversal rejected (4 tests including this + unbalanced + two-sided)
SELECT throws_ok(
    $$INSERT INTO public.ledger_journals (tenant_id, campus_id, financial_year, entry_date, description, source_module, idempotency_key, reverses_journal_id)
      VALUES ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-0000000000a1', '2026-27', DATE '2026-06-19', 'Dup reversal', 'fees', 'idem-a1-rev-2', '70000000-0000-0000-0000-0000000000a1')$$,
    '23505',
    NULL,
    'Double reversal of the same journal is blocked'
);

SELECT throws_ok(
    $$INSERT INTO public.ledger_entries (tenant_id, journal_id, account_id, line_no, debit_paise, credit_paise)
      VALUES (
          '10000000-0000-0000-0000-000000000001',
          '70000000-0000-0000-0000-0000000000a3',
          (SELECT id FROM public.ledger_accounts WHERE tenant_id = '10000000-0000-0000-0000-000000000001' AND code = '1110_BANK_OPERATING'),
          1, 100, 100
      )$$,
    '23514',
    NULL,
    'ledger_entries rejects lines with both debit and credit > 0'
);

-- Unbalanced DRAFT -> POSTED caught by deferred trigger
INSERT INTO public.ledger_entries (tenant_id, journal_id, account_id, line_no, debit_paise, credit_paise)
VALUES
    ('10000000-0000-0000-0000-000000000001', '70000000-0000-0000-0000-0000000000a3', (SELECT id FROM public.ledger_accounts WHERE tenant_id = '10000000-0000-0000-0000-000000000001' AND code = '1110_BANK_OPERATING'),  1, 10000, 0),
    ('10000000-0000-0000-0000-000000000001', '70000000-0000-0000-0000-0000000000a3', (SELECT id FROM public.ledger_accounts WHERE tenant_id = '10000000-0000-0000-0000-000000000001' AND code = '4010_TUITION_REVENUE'), 2, 0,     9000);

SELECT throws_ok(
    $outer$
      DO $inner$
      BEGIN
          UPDATE public.ledger_journals
             SET status = 'POSTED', posted_at = now()
           WHERE id = '70000000-0000-0000-0000-0000000000a3';
          SET CONSTRAINTS public.ledger_journals_balanced_chk IMMEDIATE;
      END;
      $inner$;
    $outer$,
    '23514',
    NULL,
    'Deferred balance trigger rejects posting an unbalanced journal'
);

-- Note: SET CONSTRAINTS above threw inside subtransaction, rolling back the UPDATE to POSTED;
-- clean up draft lines and switch to client roles.
DELETE FROM public.ledger_entries WHERE journal_id = '70000000-0000-0000-0000-0000000000a3';

-- -----------------------------------------------------------------------------
-- 2. anon Role Denial (2 tests)
-- -----------------------------------------------------------------------------
SET LOCAL ROLE anon;

SELECT throws_ok(
    $$SELECT * FROM public.students$$,
    '42501',
    NULL,
    'anon cannot SELECT students'
);

SELECT throws_ok(
    $$SELECT * FROM public.security_audit_events$$,
    '42501',
    NULL,
    'anon cannot SELECT security_audit_events'
);

RESET ROLE;

-- -----------------------------------------------------------------------------
-- 3. TRUST_CFO (Tenant A, all campuses) Isolation & Write Boundary (12 tests)
-- -----------------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"40000000-0000-0000-0000-000000000001","role":"authenticated"}', true);

SELECT is((SELECT count(*)::int FROM public.tenants), 1, 'CFO A sees only 1 tenant');
SELECT is((SELECT count(*)::int FROM public.campuses), 2, 'CFO A sees both campuses in Tenant A');
SELECT is((SELECT count(*)::int FROM public.students), 2, 'CFO A sees both Tenant A students, none from B');
SELECT is((SELECT count(*)::int FROM public.staff), 2, 'CFO A sees both Tenant A staff, none from B');
SELECT is((SELECT count(*)::int FROM public.ledger_journals), 4, 'CFO A sees all 4 Tenant A journals (incl. HQ & reversal), none from B');
SELECT is((SELECT count(*)::int FROM public.audit_logs), 1, 'CFO A sees only Tenant A audit logs');

SELECT throws_ok($$SELECT * FROM public.outbox_events$$, '42501', NULL, 'authenticated cannot SELECT outbox_events');
SELECT throws_ok($$SELECT * FROM public.security_audit_events$$, '42501', NULL, 'authenticated cannot SELECT security_audit_events');
SELECT throws_ok(
    $$INSERT INTO public.students (tenant_id, campus_id, admission_no, first_name, full_name)
      VALUES ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-0000000000a1', 'CLI-1', 'Cli', 'Client Write')$$,
    '42501', NULL, 'authenticated cannot INSERT students directly'
);
SELECT throws_ok(
    $$INSERT INTO public.ledger_journals (tenant_id, campus_id, financial_year, entry_date, description, source_module, idempotency_key)
      VALUES ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-0000000000a1', '2026-27', DATE '2026-06-21', 'Client', 'fees', 'cli-j-1')$$,
    '42501', NULL, 'authenticated cannot INSERT ledger_journals directly'
);
SELECT throws_ok(
    $$INSERT INTO public.tenant_memberships (tenant_id, user_id, role_code)
      VALUES ('10000000-0000-0000-0000-000000000002', '40000000-0000-0000-0000-000000000001', 'SYSTEM_ADMIN')$$,
    '42501', NULL, 'authenticated cannot self-grant Tenant B membership'
);
SELECT throws_ok(
    $$INSERT INTO public.audit_logs (tenant_id, action, resource_type)
      VALUES ('10000000-0000-0000-0000-000000000001', 'spoof', 'test')$$,
    '42501', NULL, 'authenticated cannot INSERT audit_logs directly'
);

-- -----------------------------------------------------------------------------
-- 4. CAMPUS_PRINCIPAL (Tenant A, campus A1 only) (4 tests)
-- -----------------------------------------------------------------------------
SELECT set_config('request.jwt.claims', '{"sub":"40000000-0000-0000-0000-000000000002","role":"authenticated"}', true);

SELECT is((SELECT count(*)::int FROM public.campuses), 1, 'Principal A1 sees only campus A1');
SELECT is((SELECT count(*)::int FROM public.students), 1, 'Principal A1 sees only campus A1 student');
SELECT is((SELECT count(*)::int FROM public.staff), 1, 'Principal A1 sees only campus A1 staff');
SELECT is((SELECT count(*)::int FROM public.ledger_journals), 3, 'Principal A1 sees A1 journals only (excludes HQ NULL campus and Tenant B)');

-- -----------------------------------------------------------------------------
-- 5. BURSAR (Tenant A, campus A1 only) (1 test)
-- -----------------------------------------------------------------------------
SELECT set_config('request.jwt.claims', '{"sub":"40000000-0000-0000-0000-000000000003","role":"authenticated"}', true);

SELECT is(
    (SELECT count(*)::int FROM public.ledger_journals WHERE id = '70000000-0000-0000-0000-0000000000a2'),
    0,
    'Campus-scoped Bursar A1 cannot read HQ trust-level journal (campus_id IS NULL)'
);

-- -----------------------------------------------------------------------------
-- 6. PARENT (Tenant A, linked to stu_a1 only) (3 tests)
-- -----------------------------------------------------------------------------
SELECT set_config('request.jwt.claims', '{"sub":"40000000-0000-0000-0000-000000000004","role":"authenticated"}', true);

SELECT is((SELECT count(*)::int FROM public.students), 1, 'Parent sees only their linked student');
SELECT is((SELECT count(*)::int FROM public.staff), 0, 'Parent sees zero staff rows');
SELECT is((SELECT count(*)::int FROM public.ledger_journals), 0, 'Parent sees zero ledger journals');

-- -----------------------------------------------------------------------------
-- 7. TRUST_CFO (Tenant B) Reverse Cross-Tenant Check (3 tests)
-- -----------------------------------------------------------------------------
SELECT set_config('request.jwt.claims', '{"sub":"40000000-0000-0000-0000-000000000005","role":"authenticated"}', true);

SELECT is((SELECT count(*)::int FROM public.students WHERE tenant_id = '10000000-0000-0000-0000-000000000001'), 0, 'CFO B sees zero Tenant A students');
SELECT is((SELECT count(*)::int FROM public.ledger_journals WHERE tenant_id = '10000000-0000-0000-0000-000000000001'), 0, 'CFO B sees zero Tenant A journals');
SELECT is((SELECT count(*)::int FROM public.students WHERE tenant_id = '10000000-0000-0000-0000-000000000002'), 1, 'CFO B sees own Tenant B student');

SELECT * FROM finish();

ROLLBACK;
