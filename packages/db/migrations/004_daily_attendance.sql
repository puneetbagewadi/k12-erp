-- =============================================================================
-- Migration 004: Slice 3 — Daily Attendance Roll Call & Offline Sync (LWW)
-- =============================================================================
-- Phase 1 scope: DAILY attendance only (period-wise attendance & substitutions
-- are deferred to Phase 2).
-- Enforces:
--   1. Deduplication via UNIQUE (tenant_id, client_event_id).
--   2. One authoritative row per (tenant_id, student_id, attendance_date),
--      updated via last-writer-wins (comparing client recorded_at) with
--      conflict_resolved flag + previous_status + audit_logs entry.
--   3. Forced RLS on public.daily_attendance_logs.
-- =============================================================================

BEGIN;

CREATE TABLE public.daily_attendance_logs (
    id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id           uuid        NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
    campus_id           uuid        NOT NULL,
    academic_year_id    uuid        NOT NULL,
    student_id          uuid        NOT NULL,
    attendance_date     date        NOT NULL,
    class_section       text        NOT NULL CHECK (btrim(class_section) <> ''),
    status              text        NOT NULL CHECK (status IN ('PRESENT', 'ABSENT', 'LATE')),
    client_event_id     text        NOT NULL CHECK (btrim(client_event_id) <> ''),
    recorded_at         timestamptz NOT NULL,
    server_received_at  timestamptz NOT NULL DEFAULT now(),
    recorded_by_user_id uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
    conflict_resolved   boolean     NOT NULL DEFAULT false,
    previous_status     text        CHECK (previous_status IS NULL OR previous_status IN ('PRESENT', 'ABSENT', 'LATE')),
    version             integer     NOT NULL DEFAULT 1 CHECK (version >= 1),
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT daily_attendance_campus_fk
        FOREIGN KEY (tenant_id, campus_id) REFERENCES public.campuses(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT daily_attendance_ay_fk
        FOREIGN KEY (tenant_id, academic_year_id) REFERENCES public.academic_years(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT daily_attendance_student_fk
        FOREIGN KEY (tenant_id, student_id) REFERENCES public.students(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT daily_attendance_client_event_uq UNIQUE (tenant_id, client_event_id),
    CONSTRAINT daily_attendance_student_date_uq UNIQUE (tenant_id, student_id, attendance_date)
);

CREATE INDEX daily_attendance_campus_date_idx
    ON public.daily_attendance_logs (tenant_id, campus_id, attendance_date, class_section);

-- Immutable event log of every accepted/deduped sync event for audit completeness
CREATE TABLE public.attendance_sync_receipts (
    tenant_id       uuid        NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
    client_event_id text        NOT NULL CHECK (btrim(client_event_id) <> ''),
    student_id      uuid        NOT NULL,
    attendance_date date        NOT NULL,
    outcome         text        NOT NULL CHECK (outcome IN ('APPLIED', 'CONFLICT_LWW_APPLIED', 'STALE_IGNORED')),
    recorded_at     timestamptz NOT NULL,
    received_at     timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, client_event_id)
);

CREATE TRIGGER daily_attendance_logs_set_updated_at
    BEFORE UPDATE ON public.daily_attendance_logs
    FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

REVOKE ALL ON public.daily_attendance_logs, public.attendance_sync_receipts FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.daily_attendance_logs TO authenticated;
GRANT ALL ON public.daily_attendance_logs, public.attendance_sync_receipts TO service_role;

ALTER TABLE public.daily_attendance_logs    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance_sync_receipts ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.daily_attendance_logs    FORCE ROW LEVEL SECURITY;
ALTER TABLE public.attendance_sync_receipts FORCE ROW LEVEL SECURITY;

CREATE POLICY daily_attendance_select_scoped
    ON public.daily_attendance_logs
    FOR SELECT
    TO authenticated
    USING (
        app.has_campus_role(
            tenant_id,
            campus_id,
            ARRAY['SYSTEM_ADMIN', 'TRUST_CFO', 'CAMPUS_PRINCIPAL', 'ACADEMIC_COORDINATOR', 'TEACHER', 'HR_ADMIN']
        )
        OR EXISTS (
            SELECT 1
              FROM public.students s
             WHERE s.id = daily_attendance_logs.student_id
               AND s.tenant_id = daily_attendance_logs.tenant_id
               AND (s.guardian_user_id = auth.uid() OR s.user_id = auth.uid())
        )
    );

-- attendance_sync_receipts intentionally has NO client policies (service-role/sync only).

COMMIT;
