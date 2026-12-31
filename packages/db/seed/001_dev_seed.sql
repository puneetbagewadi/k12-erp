-- =============================================================================
-- Deterministic Local Development Seed — 001_dev_seed.sql
-- =============================================================================
-- Creates:
--   - 2 tenants:
--       1. St. Marks Public School (standalone school, 1 campus: MAIN)
--       2. Vidya Sagar Education Trust (two-campus trust: CAMPA, CAMPB)
--   - Users across TRUST_CFO, CAMPUS_PRINCIPAL, BURSAR, HR_ADMIN, TEACHER, PARENT
--       * Includes TRUST_CFO spanning both campuses (campus_ids = NULL)
--       * Includes TEACHER restricted to Campus A (campus_ids = ARRAY[c_trust_a])
--   - Sample academic year (2026-27) for both tenants
--   - Sample students (linked to parent users) and staff (no raw Aadhaar)
--   - Starter Chart of Accounts rows via app.seed_default_ledger_accounts()
--
-- Idempotent: safe to run repeatedly on a fresh or already-seeded dev database.
-- Local dev password for all seeded auth.users accounts: DevPassword123!
-- (Never run this seed against production.)
-- =============================================================================

BEGIN;

DO $$
DECLARE
    -- Tenants
    t_solo              constant uuid := '11111111-0000-0000-0000-000000000001';
    t_trust             constant uuid := '12222222-0000-0000-0000-000000000002';

    -- Campuses
    c_solo_main         constant uuid := '21111111-0000-0000-0000-000000000001';
    c_trust_a           constant uuid := '22222222-0000-0000-0000-0000000000a1';
    c_trust_b           constant uuid := '22222222-0000-0000-0000-0000000000b2';

    -- Academic Years (2026-27)
    ay_solo             constant uuid := '31111111-0000-0000-0000-000000000001';
    ay_trust            constant uuid := '32222222-0000-0000-0000-000000000002';

    -- Standalone School Users
    u_solo_principal    constant uuid := '41111111-0000-0000-0000-000000000001';
    u_solo_bursar       constant uuid := '41111111-0000-0000-0000-000000000002';
    u_solo_hr           constant uuid := '41111111-0000-0000-0000-000000000003';
    u_solo_teacher      constant uuid := '41111111-0000-0000-0000-000000000004';
    u_solo_parent       constant uuid := '41111111-0000-0000-0000-000000000005';

    -- Two-Campus Trust Users
    u_trust_cfo         constant uuid := '42222222-0000-0000-0000-000000000001'; -- spans both campuses
    u_trust_principal_a constant uuid := '42222222-0000-0000-0000-000000000002'; -- Campus A only
    u_trust_bursar_a    constant uuid := '42222222-0000-0000-0000-000000000003'; -- Campus A only
    u_trust_hr          constant uuid := '42222222-0000-0000-0000-000000000004'; -- trust-wide HR
    u_trust_teacher_a   constant uuid := '42222222-0000-0000-0000-000000000005'; -- restricted to Campus A
    u_trust_parent_a    constant uuid := '42222222-0000-0000-0000-000000000006'; -- Campus A parent
    u_trust_parent_b    constant uuid := '42222222-0000-0000-0000-000000000007'; -- Campus B parent

    -- Students
    stu_solo_1          constant uuid := '51111111-0000-0000-0000-000000000001';
    stu_solo_2          constant uuid := '51111111-0000-0000-0000-000000000002';
    stu_trust_a1        constant uuid := '52222222-0000-0000-0000-0000000000a1';
    stu_trust_a2        constant uuid := '52222222-0000-0000-0000-0000000000a2';
    stu_trust_b1        constant uuid := '52222222-0000-0000-0000-0000000000b1';
    stu_trust_b2        constant uuid := '52222222-0000-0000-0000-0000000000b2';

    -- Staff
    stf_solo_prin       constant uuid := '61111111-0000-0000-0000-000000000001';
    stf_solo_teacher    constant uuid := '61111111-0000-0000-0000-000000000002';
    stf_solo_bursar     constant uuid := '61111111-0000-0000-0000-000000000003';
    stf_trust_cfo       constant uuid := '62222222-0000-0000-0000-000000000001';
    stf_trust_prin_a    constant uuid := '62222222-0000-0000-0000-000000000002';
    stf_trust_hr        constant uuid := '62222222-0000-0000-0000-000000000003';
    stf_trust_teacher_a constant uuid := '62222222-0000-0000-0000-000000000004';
    stf_trust_teacher_b constant uuid := '62222222-0000-0000-0000-000000000005';

    v_pw_hash           text;
    v_has_gotrue_cols   boolean;
BEGIN
    -- Password hash compatible with Supabase Auth (GoTrue) when pgcrypto is installed
    v_pw_hash := crypt('DevPassword123!', gen_salt('bf'));

    -- Detect full Supabase GoTrue auth.users schema vs. minimal test auth.users
    SELECT EXISTS (
        SELECT 1
          FROM information_schema.columns
         WHERE table_schema = 'auth'
           AND table_name = 'users'
           AND column_name = 'encrypted_password'
    ) INTO v_has_gotrue_cols;

    -- 1. Tenants
    INSERT INTO public.tenants (id, slug, name, legal_name, is_single_school, status)
    VALUES
        (t_solo,  'st-marks-solo',     'St. Marks Public School',     'St. Marks Education Society', true,  'ACTIVE'),
        (t_trust, 'vidya-sagar-trust', 'Vidya Sagar Education Trust', 'Vidya Sagar Trust (Regd.)',   false, 'ACTIVE')
    ON CONFLICT (id) DO NOTHING;

    -- 2. Campuses
    INSERT INTO public.campuses (id, tenant_id, code, name, tally_company_name, timezone, state_code, is_active)
    VALUES
        (c_solo_main, t_solo,  'MAIN',  'St. Marks Main Campus',       'StMarks_MAIN_2627',     'Asia/Kolkata', 'KA', true),
        (c_trust_a,   t_trust, 'CAMPA', 'Campus A (Indiranagar)',      'VidyaSagar_CAMPA_2627', 'Asia/Kolkata', 'KA', true),
        (c_trust_b,   t_trust, 'CAMPB', 'Campus B (Whitefield)',       'VidyaSagar_CAMPB_2627', 'Asia/Kolkata', 'KA', true)
    ON CONFLICT (id) DO NOTHING;

    -- 3. Academic Years (2026-27)
    INSERT INTO public.academic_years (id, tenant_id, code, name, starts_on, ends_on, is_active, is_closed)
    VALUES
        (ay_solo,  t_solo,  '2026-27', 'Academic Year 2026-27', DATE '2026-06-01', DATE '2027-03-31', true, false),
        (ay_trust, t_trust, '2026-27', 'Academic Year 2026-27', DATE '2026-06-01', DATE '2027-03-31', true, false)
    ON CONFLICT (id) DO NOTHING;

    -- 4. Auth Users
    IF v_has_gotrue_cols THEN
        INSERT INTO auth.users (
            id, instance_id, aud, role, email, encrypted_password,
            email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
            confirmation_token, recovery_token, email_change_token_new, email_change,
            created_at, updated_at
        )
        VALUES
            (u_solo_principal,    '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'principal@stmarks.dev',    v_pw_hash, now(), '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Dr. Asha Kulkarni"}'::jsonb,  '', '', '', '', now(), now()),
            (u_solo_bursar,       '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'bursar@stmarks.dev',       v_pw_hash, now(), '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Suresh Menon"}'::jsonb,       '', '', '', '', now(), now()),
            (u_solo_hr,           '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'hr@stmarks.dev',           v_pw_hash, now(), '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Kavitha Rao"}'::jsonb,        '', '', '', '', now(), now()),
            (u_solo_teacher,      '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'teacher@stmarks.dev',      v_pw_hash, now(), '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Neha Deshmukh"}'::jsonb,      '', '', '', '', now(), now()),
            (u_solo_parent,       '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'parent@stmarks.dev',       v_pw_hash, now(), '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Arjun Hegde"}'::jsonb,        '', '', '', '', now(), now()),
            (u_trust_cfo,         '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'cfo@vidyasagar.dev',       v_pw_hash, now(), '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Rameshwar Shetty"}'::jsonb,   '', '', '', '', now(), now()),
            (u_trust_principal_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'principal.a@vidyasagar.dev', v_pw_hash, now(), '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Dr. Sunita Joshi"}'::jsonb, '', '', '', '', now(), now()),
            (u_trust_bursar_a,    '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'bursar.a@vidyasagar.dev',  v_pw_hash, now(), '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Vikram Gowda"}'::jsonb,       '', '', '', '', now(), now()),
            (u_trust_hr,          '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'hr@vidyasagar.dev',        v_pw_hash, now(), '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Priya Nair"}'::jsonb,         '', '', '', '', now(), now()),
            (u_trust_teacher_a,   '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'teacher.a@vidyasagar.dev', v_pw_hash, now(), '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Meera Iyer"}'::jsonb,         '', '', '', '', now(), now()),
            (u_trust_parent_a,    '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'parent.a@vidyasagar.dev',  v_pw_hash, now(), '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Deepak Sharma"}'::jsonb,      '', '', '', '', now(), now()),
            (u_trust_parent_b,    '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'parent.b@vidyasagar.dev',  v_pw_hash, now(), '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Anjali Verma"}'::jsonb,       '', '', '', '', now(), now())
        ON CONFLICT (id) DO NOTHING;
    ELSE
        INSERT INTO auth.users (id, email)
        VALUES
            (u_solo_principal,    'principal@stmarks.dev'),
            (u_solo_bursar,       'bursar@stmarks.dev'),
            (u_solo_hr,           'hr@stmarks.dev'),
            (u_solo_teacher,      'teacher@stmarks.dev'),
            (u_solo_parent,       'parent@stmarks.dev'),
            (u_trust_cfo,         'cfo@vidyasagar.dev'),
            (u_trust_principal_a, 'principal.a@vidyasagar.dev'),
            (u_trust_bursar_a,    'bursar.a@vidyasagar.dev'),
            (u_trust_hr,          'hr@vidyasagar.dev'),
            (u_trust_teacher_a,   'teacher.a@vidyasagar.dev'),
            (u_trust_parent_a,    'parent.a@vidyasagar.dev'),
            (u_trust_parent_b,    'parent.b@vidyasagar.dev')
        ON CONFLICT (id) DO NOTHING;
    END IF;

    -- 5. Profiles
    INSERT INTO public.profiles (id, full_name, email, preferred_locale)
    VALUES
        (u_solo_principal,    'Dr. Asha Kulkarni', 'principal@stmarks.dev',      'en-IN'),
        (u_solo_bursar,       'Suresh Menon',      'bursar@stmarks.dev',         'en-IN'),
        (u_solo_hr,           'Kavitha Rao',       'hr@stmarks.dev',             'en-IN'),
        (u_solo_teacher,      'Neha Deshmukh',     'teacher@stmarks.dev',        'en-IN'),
        (u_solo_parent,       'Arjun Hegde',       'parent@stmarks.dev',         'en-IN'),
        (u_trust_cfo,         'Rameshwar Shetty',  'cfo@vidyasagar.dev',         'en-IN'),
        (u_trust_principal_a, 'Dr. Sunita Joshi',  'principal.a@vidyasagar.dev', 'en-IN'),
        (u_trust_bursar_a,    'Vikram Gowda',      'bursar.a@vidyasagar.dev',    'en-IN'),
        (u_trust_hr,          'Priya Nair',        'hr@vidyasagar.dev',          'en-IN'),
        (u_trust_teacher_a,   'Meera Iyer',        'teacher.a@vidyasagar.dev',   'en-IN'),
        (u_trust_parent_a,    'Deepak Sharma',     'parent.a@vidyasagar.dev',    'en-IN'),
        (u_trust_parent_b,    'Anjali Verma',      'parent.b@vidyasagar.dev',    'en-IN')
    ON CONFLICT (id) DO NOTHING;

    -- 6. Tenant Memberships (campus_ids NULL = all campuses in tenant)
    INSERT INTO public.tenant_memberships (tenant_id, user_id, role_code, status, campus_ids)
    VALUES
        -- Standalone school
        (t_solo,  u_solo_principal,    'CAMPUS_PRINCIPAL', 'ACTIVE', NULL),
        (t_solo,  u_solo_bursar,       'BURSAR',           'ACTIVE', ARRAY[c_solo_main]),
        (t_solo,  u_solo_hr,           'HR_ADMIN',         'ACTIVE', ARRAY[c_solo_main]),
        (t_solo,  u_solo_teacher,      'TEACHER',          'ACTIVE', ARRAY[c_solo_main]),
        (t_solo,  u_solo_parent,       'PARENT',           'ACTIVE', ARRAY[c_solo_main]),
        -- Two-campus trust
        (t_trust, u_trust_cfo,         'TRUST_CFO',        'ACTIVE', NULL),             -- spans Campus A & B
        (t_trust, u_trust_principal_a, 'CAMPUS_PRINCIPAL', 'ACTIVE', ARRAY[c_trust_a]), -- Campus A only
        (t_trust, u_trust_bursar_a,    'BURSAR',           'ACTIVE', ARRAY[c_trust_a]), -- Campus A only
        (t_trust, u_trust_hr,          'HR_ADMIN',         'ACTIVE', NULL),             -- spans Campus A & B
        (t_trust, u_trust_teacher_a,   'TEACHER',          'ACTIVE', ARRAY[c_trust_a]), -- restricted to Campus A
        (t_trust, u_trust_parent_a,    'PARENT',           'ACTIVE', ARRAY[c_trust_a]), -- Campus A parent
        (t_trust, u_trust_parent_b,    'PARENT',           'ACTIVE', ARRAY[c_trust_b])  -- Campus B parent
    ON CONFLICT (tenant_id, user_id, role_code) DO NOTHING;

    -- 7. Students
    INSERT INTO public.students (
        id, tenant_id, campus_id, admission_no, first_name, last_name, full_name,
        dob, gender, status, tc_hold_reason, admission_academic_year_id,
        guardian_user_id, consent_recorded_at
    )
    VALUES
        (stu_solo_1,   t_solo,  c_solo_main, 'SM-2026-001', 'Riya',    'Hegde',  'Riya Hegde',     DATE '2016-04-12', 'F', 'ACTIVE',  NULL,                   ay_solo,  u_solo_parent,    now()),
        (stu_solo_2,   t_solo,  c_solo_main, 'SM-2026-002', 'Vivaan',  'Kamat',  'Vivaan Kamat',   DATE '2015-11-03', 'M', 'TC_HOLD', 'Pending library book', ay_solo,  NULL,             now()),
        (stu_trust_a1, t_trust, c_trust_a,   'VSA-2026-01', 'Aarav',   'Sharma', 'Aarav Sharma',   DATE '2014-08-21', 'M', 'ACTIVE',  NULL,                   ay_trust, u_trust_parent_a, now()),
        (stu_trust_a2, t_trust, c_trust_a,   'VSA-2026-02', 'Ishaan',  'Reddy',  'Ishaan Reddy',   DATE '2017-01-19', 'M', 'ACTIVE',  NULL,                   ay_trust, NULL,             now()),
        (stu_trust_b1, t_trust, c_trust_b,   'VSB-2026-01', 'Ananya',  'Verma',  'Ananya Verma',   DATE '2015-05-07', 'F', 'ACTIVE',  NULL,                   ay_trust, u_trust_parent_b, now()),
        (stu_trust_b2, t_trust, c_trust_b,   'VSB-2026-02', 'Siddharth','Patel', 'Siddharth Patel',DATE '2016-09-28', 'M', 'ACTIVE',  NULL,                   ay_trust, NULL,             now())
    ON CONFLICT (id) DO NOTHING;

    -- 8. Staff (tokenized Aadhaar refs only — no raw Aadhaar numbers)
    INSERT INTO public.staff (
        id, tenant_id, campus_id, employee_code, user_id, first_name, last_name, full_name,
        designation, department, employment_type, status, joined_on,
        email, pan_masked, aadhaar_ref_token, consent_recorded_at
    )
    VALUES
        (stf_solo_prin,       t_solo,  c_solo_main, 'SM-EMP-001', u_solo_principal,    'Asha',      'Kulkarni', 'Dr. Asha Kulkarni', 'Principal',          'Leadership',  'PERMANENT',    'ACTIVE', DATE '2020-06-01', 'principal@stmarks.dev',      'XXXXX1234A', 'tok_sm_001', now()),
        (stf_solo_teacher,    t_solo,  c_solo_main, 'SM-EMP-002', u_solo_teacher,      'Neha',      'Deshmukh', 'Neha Deshmukh',     'TGT Mathematics',    'Academics',   'CONTRACT_12M', 'ACTIVE', DATE '2023-06-01', 'teacher@stmarks.dev',        'XXXXX2345B', 'tok_sm_002', now()),
        (stf_solo_bursar,     t_solo,  c_solo_main, 'SM-EMP-003', u_solo_bursar,       'Suresh',    'Menon',    'Suresh Menon',      'Bursar',             'Accounts',    'PERMANENT',    'ACTIVE', DATE '2021-04-01', 'bursar@stmarks.dev',         'XXXXX3456C', 'tok_sm_003', now()),
        (stf_trust_cfo,       t_trust, c_trust_a,   'VS-HQ-001',  u_trust_cfo,         'Rameshwar', 'Shetty',   'Rameshwar Shetty',  'Trust CFO',          'Finance HQ',  'PERMANENT',    'ACTIVE', DATE '2019-04-01', 'cfo@vidyasagar.dev',         'XXXXX4567D', 'tok_vs_001', now()),
        (stf_trust_prin_a,    t_trust, c_trust_a,   'VS-A-001',   u_trust_principal_a, 'Sunita',    'Joshi',    'Dr. Sunita Joshi',  'Principal',          'Leadership',  'PERMANENT',    'ACTIVE', DATE '2020-06-01', 'principal.a@vidyasagar.dev', 'XXXXX5678E', 'tok_vs_002', now()),
        (stf_trust_hr,        t_trust, c_trust_a,   'VS-HQ-002',  u_trust_hr,          'Priya',     'Nair',     'Priya Nair',        'HR Admin',           'HR HQ',       'PERMANENT',    'ACTIVE', DATE '2022-04-01', 'hr@vidyasagar.dev',          'XXXXX6789F', 'tok_vs_003', now()),
        (stf_trust_teacher_a, t_trust, c_trust_a,   'VS-A-002',   u_trust_teacher_a,   'Meera',     'Iyer',     'Meera Iyer',        'PGT Science',        'Academics',   'CONTRACT_9M',  'ACTIVE', DATE '2024-06-01', 'teacher.a@vidyasagar.dev',   'XXXXX7890G', 'tok_vs_004', now()),
        (stf_trust_teacher_b, t_trust, c_trust_b,   'VS-B-001',   NULL,                'Rohan',     'Kulkarni', 'Rohan Kulkarni',    'TGT English',        'Academics',   'CONTRACT_12M', 'ACTIVE', DATE '2024-06-01', 'teacher.b@vidyasagar.dev',   'XXXXX8901H', 'tok_vs_005', now())
    ON CONFLICT (id) DO NOTHING;

    -- 9. Starter Chart of Accounts for both tenants
    PERFORM app.seed_default_ledger_accounts(t_solo);
    PERFORM app.seed_default_ledger_accounts(t_trust);
END;
$$;

COMMIT;
