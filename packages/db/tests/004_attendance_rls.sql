-- =============================================================================
-- pgTAP Tests for Migration 004: Daily Attendance Deduplication & RLS
-- =============================================================================
BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap;

SELECT plan(6);

DO $$
DECLARE
    t_a    constant uuid := '71000000-0000-0000-0000-000000000001';
    t_b    constant uuid := '71000000-0000-0000-0000-000000000002';
    c_a1   constant uuid := '72000000-0000-0000-0000-0000000000a1';
    c_b1   constant uuid := '72000000-0000-0000-0000-0000000000b1';
    ay_a   constant uuid := '73000000-0000-0000-0000-000000000001';
    u_ta   constant uuid := '74000000-0000-0000-0000-000000000001';
    u_tb   constant uuid := '74000000-0000-0000-0000-000000000002';
    stu_a1 constant uuid := '75000000-0000-0000-0000-0000000000a1';
BEGIN
    INSERT INTO public.tenants (id, slug, name) VALUES
        (t_a, 'att-a', 'Attendance A'),
        (t_b, 'att-b', 'Attendance B');
    INSERT INTO public.campuses (id, tenant_id, code, name, state_code) VALUES
        (c_a1, t_a, 'AT1', 'Campus A1', 'KA'),
        (c_b1, t_b, 'AT2', 'Campus B1', 'KA');
    INSERT INTO public.academic_years (id, tenant_id, code, name, starts_on, ends_on, is_active) VALUES
        (ay_a, t_a, '2026-27', 'AY 2026-27', DATE '2026-06-01', DATE '2027-03-31', true);
    INSERT INTO auth.users (id, email) VALUES
        (u_ta, 't@atta.test'),
        (u_tb, 't@attb.test');
    INSERT INTO public.tenant_memberships (tenant_id, user_id, role_code, status, campus_ids) VALUES
        (t_a, u_ta, 'TEACHER', 'ACTIVE', ARRAY[c_a1]),
        (t_b, u_tb, 'TEACHER', 'ACTIVE', ARRAY[c_b1]);
    INSERT INTO public.students (id, tenant_id, campus_id, admission_no, first_name, full_name, status, admission_academic_year_id) VALUES
        (stu_a1, t_a, c_a1, 'AT-001', 'Aarav', 'Aarav Att', 'ACTIVE', ay_a);
    INSERT INTO public.daily_attendance_logs (tenant_id, campus_id, academic_year_id, student_id, attendance_date, class_section, status, client_event_id, recorded_at, recorded_by_user_id)
    VALUES (t_a, c_a1, ay_a, stu_a1, DATE '2026-12-31', 'Grade 8-B', 'PRESENT', 'cli-att-001', now(), u_ta);
END;
$$;

-- 1. Duplicate client_event_id rejected
SELECT throws_ok(
    $$INSERT INTO public.daily_attendance_logs (tenant_id, campus_id, academic_year_id, student_id, attendance_date, class_section, status, client_event_id, recorded_at)
      VALUES ('71000000-0000-0000-0000-000000000001', '72000000-0000-0000-0000-0000000000a1', '73000000-0000-0000-0000-000000000001', '75000000-0000-0000-0000-0000000000a1', DATE '2026-12-30', 'Grade 8-B', 'ABSENT', 'cli-att-001', now())$$,
    '23505', NULL, 'Duplicate client_event_id rejected on daily_attendance_logs'
);

-- 2. Second row for same student + date rejected
SELECT throws_ok(
    $$INSERT INTO public.daily_attendance_logs (tenant_id, campus_id, academic_year_id, student_id, attendance_date, class_section, status, client_event_id, recorded_at)
      VALUES ('71000000-0000-0000-0000-000000000001', '72000000-0000-0000-0000-0000000000a1', '73000000-0000-0000-0000-000000000001', '75000000-0000-0000-0000-0000000000a1', DATE '2026-12-31', 'Grade 8-B', 'ABSENT', 'cli-att-002', now())$$,
    '23505', NULL, 'Only one daily attendance row allowed per student per date'
);

-- 3-6. RLS isolation & privilege boundaries
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"74000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
SELECT is((SELECT count(*)::int FROM public.daily_attendance_logs), 1, 'Teacher A sees Campus A attendance row');
SELECT throws_ok($$SELECT * FROM public.attendance_sync_receipts$$, '42501', NULL, 'authenticated cannot read attendance_sync_receipts');
SELECT throws_ok(
    $$INSERT INTO public.daily_attendance_logs (tenant_id, campus_id, academic_year_id, student_id, attendance_date, class_section, status, client_event_id, recorded_at)
      VALUES ('71000000-0000-0000-0000-000000000001', '72000000-0000-0000-0000-0000000000a1', '73000000-0000-0000-0000-000000000001', '75000000-0000-0000-0000-0000000000a1', DATE '2026-12-29', 'Grade 8-B', 'PRESENT', 'cli-spoof', now())$$,
    '42501', NULL, 'authenticated cannot INSERT daily_attendance_logs directly'
);

SELECT set_config('request.jwt.claims', '{"sub":"74000000-0000-0000-0000-000000000002","role":"authenticated"}', true);
SELECT is((SELECT count(*)::int FROM public.daily_attendance_logs), 0, 'Teacher B sees zero Tenant A attendance rows');

SELECT * FROM finish();
ROLLBACK;
