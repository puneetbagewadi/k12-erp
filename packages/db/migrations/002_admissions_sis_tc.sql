-- =============================================================================
-- Migration 002: Slice 1 — Admissions CRM, Student 360 & TC Clearance / Waivers
-- =============================================================================
-- Extends 001_core_rls.sql with additive schema only:
--   - Student 360 display/summary columns on public.students (no raw Aadhaar)
--   - public.admission_inquiries (6-stage funnel -> atomic enroll to students)
--   - public.student_tc_requests (TC issuance guarded by trigger)
--   - public.student_tc_holds (Library, Hostel, Fee Ledger, Transport, Lab)
--   - public.tc_waiver_approvals (DB-enforced maker-checker distinct user_ids)
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Additive Student 360 columns on public.students
-- -----------------------------------------------------------------------------
ALTER TABLE public.students
    ADD COLUMN IF NOT EXISTS grade_label           text,
    ADD COLUMN IF NOT EXISTS section_label         text,
    ADD COLUMN IF NOT EXISTS roll_no               text,
    ADD COLUMN IF NOT EXISTS board                 text CHECK (board IS NULL OR board IN ('CBSE', 'ICSE', 'STATE', 'MONTESSORI', 'IB')),
    ADD COLUMN IF NOT EXISTS guardian_name         text,
    ADD COLUMN IF NOT EXISTS outstanding_fee_paise bigint NOT NULL DEFAULT 0 CHECK (outstanding_fee_paise >= 0),
    ADD COLUMN IF NOT EXISTS rfid_card_status      text NOT NULL DEFAULT 'NOT_ISSUED'
                                                   CHECK (rfid_card_status IN ('NOT_ISSUED', 'PRINT_QUEUED', 'ISSUED', 'BLOCKED')),
    ADD COLUMN IF NOT EXISTS id_ref_token          text;

-- -----------------------------------------------------------------------------
-- 2. Admissions CRM Pipeline
-- -----------------------------------------------------------------------------
CREATE TABLE public.admission_inquiries (
    id                       uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id                uuid          NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
    campus_id                uuid          NOT NULL,
    academic_year_id         uuid          NOT NULL,
    inquiry_no               text          NOT NULL CHECK (btrim(inquiry_no) <> ''),
    applicant_name           text          NOT NULL CHECK (btrim(applicant_name) <> ''),
    grade_applied            text          NOT NULL CHECK (btrim(grade_applied) <> ''),
    board                    text          NOT NULL DEFAULT 'CBSE'
                                           CHECK (board IN ('CBSE', 'ICSE', 'STATE', 'MONTESSORI', 'IB')),
    stage                    text          NOT NULL DEFAULT 'INQUIRY'
                                           CHECK (stage IN ('INQUIRY', 'FORM_DOCS', 'ASSESSMENT', 'MERIT_LIST', 'FEE_CLEARANCE', 'ENROLLED', 'WITHDRAWN')),
    source                   text          NOT NULL DEFAULT 'WALK_IN'
                                           CHECK (source IN ('WALK_IN', 'ONLINE', 'REFERRAL', 'SIBLING')),
    tags                     text[]        NOT NULL DEFAULT '{}',
    guardian_name            text          NOT NULL CHECK (btrim(guardian_name) <> ''),
    guardian_phone           text,
    guardian_email           text,
    kyc_status               text          NOT NULL DEFAULT 'PENDING'
                                           CHECK (kyc_status IN ('PENDING', 'VERIFIED', 'REJECTED')),
    -- DPDP Phase 1: tokenized/redacted identity reference only (no raw Aadhaar)
    id_ref_token             text,
    assessment_score         numeric(5,2)  CHECK (assessment_score IS NULL OR (assessment_score >= 0 AND assessment_score <= 100)),
    assessment_scheduled_on  date,
    -- Minor units (bigint paise)
    term1_fee_paise          bigint        NOT NULL DEFAULT 0 CHECK (term1_fee_paise >= 0),
    proposed_student_code    text,
    proposed_roll_no         text,
    fee_schedule_triggered   boolean       NOT NULL DEFAULT false,
    rfid_print_queue_flagged boolean       NOT NULL DEFAULT false,
    converted_student_id     uuid,
    enrolled_at              timestamptz,
    version                  integer       NOT NULL DEFAULT 1 CHECK (version >= 1),
    created_by               uuid          REFERENCES auth.users(id) ON DELETE SET NULL,
    created_at               timestamptz   NOT NULL DEFAULT now(),
    updated_at               timestamptz   NOT NULL DEFAULT now(),
    CONSTRAINT admission_inquiries_campus_fk
        FOREIGN KEY (tenant_id, campus_id) REFERENCES public.campuses(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT admission_inquiries_ay_fk
        FOREIGN KEY (tenant_id, academic_year_id) REFERENCES public.academic_years(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT admission_inquiries_student_fk
        FOREIGN KEY (tenant_id, converted_student_id) REFERENCES public.students(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT admission_inquiries_tenant_no_uq UNIQUE (tenant_id, inquiry_no),
    CONSTRAINT admission_inquiries_tenant_id_uq UNIQUE (tenant_id, id),
    CONSTRAINT admission_inquiries_enrolled_chk CHECK (stage <> 'ENROLLED' OR converted_student_id IS NOT NULL)
);

CREATE INDEX admission_inquiries_stage_idx
    ON public.admission_inquiries (tenant_id, campus_id, academic_year_id, stage);

-- -----------------------------------------------------------------------------
-- 3. Transfer Certificate (TC) Requests, Holds & Maker-Checker Waivers
-- -----------------------------------------------------------------------------
CREATE TABLE public.student_tc_requests (
    id                       uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id                uuid        NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
    campus_id                uuid        NOT NULL,
    student_id               uuid        NOT NULL,
    tc_no                    text        NOT NULL CHECK (btrim(tc_no) <> ''),
    reason                   text,
    status                   text        NOT NULL DEFAULT 'OPEN'
                                         CHECK (status IN ('OPEN', 'READY', 'ISSUED', 'CANCELLED')),
    requested_by             uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
    issued_by                uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
    issued_at                timestamptz,
    certificate_storage_path text,
    version                  integer     NOT NULL DEFAULT 1 CHECK (version >= 1),
    created_at               timestamptz NOT NULL DEFAULT now(),
    updated_at               timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT student_tc_requests_campus_fk
        FOREIGN KEY (tenant_id, campus_id) REFERENCES public.campuses(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT student_tc_requests_student_fk
        FOREIGN KEY (tenant_id, student_id) REFERENCES public.students(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT student_tc_requests_tenant_no_uq UNIQUE (tenant_id, tc_no),
    CONSTRAINT student_tc_requests_tenant_id_uq UNIQUE (tenant_id, id),
    CONSTRAINT student_tc_requests_issued_chk CHECK (status <> 'ISSUED' OR issued_at IS NOT NULL)
);

CREATE UNIQUE INDEX student_tc_requests_one_open_uq
    ON public.student_tc_requests (tenant_id, student_id)
    WHERE status IN ('OPEN', 'READY');

CREATE TABLE public.student_tc_holds (
    id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        uuid        NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
    campus_id        uuid        NOT NULL,
    student_id       uuid        NOT NULL,
    tc_request_id    uuid,
    department       text        NOT NULL CHECK (department IN ('LIBRARY', 'HOSTEL', 'FEE_LEDGER', 'TRANSPORT', 'LAB')),
    status           text        NOT NULL DEFAULT 'HOLD' CHECK (status IN ('HOLD', 'CLEARED', 'WAIVED')),
    amount_due_paise bigint      NOT NULL DEFAULT 0 CHECK (amount_due_paise >= 0),
    summary          text        NOT NULL CHECK (btrim(summary) <> ''),
    resolved_at      timestamptz,
    resolved_by      uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT student_tc_holds_campus_fk
        FOREIGN KEY (tenant_id, campus_id) REFERENCES public.campuses(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT student_tc_holds_student_fk
        FOREIGN KEY (tenant_id, student_id) REFERENCES public.students(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT student_tc_holds_request_fk
        FOREIGN KEY (tenant_id, tc_request_id) REFERENCES public.student_tc_requests(tenant_id, id) ON DELETE RESTRICT
);

CREATE INDEX student_tc_holds_student_idx ON public.student_tc_holds (tenant_id, student_id, status);

CREATE TABLE public.tc_waiver_approvals (
    id                     uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id              uuid        NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
    campus_id              uuid        NOT NULL,
    tc_request_id          uuid        NOT NULL,
    student_id             uuid        NOT NULL,
    waived_amount_paise    bigint      NOT NULL DEFAULT 0 CHECK (waived_amount_paise >= 0),
    justification          text        NOT NULL CHECK (btrim(justification) <> ''),
    status                 text        NOT NULL DEFAULT 'PENDING'
                                       CHECK (status IN ('PENDING', 'PARTIALLY_APPROVED', 'APPROVED', 'REJECTED')),
    requires_cfo_approval  boolean     NOT NULL DEFAULT true,
    maker_user_id          uuid        NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
    maker_role_code        text        NOT NULL,
    maker_submitted_at     timestamptz NOT NULL DEFAULT now(),
    checker_1_user_id      uuid        REFERENCES auth.users(id) ON DELETE RESTRICT,
    checker_1_role_code    text,
    checker_1_approved_at  timestamptz,
    checker_1_step_up      text        CHECK (checker_1_step_up IS NULL OR checker_1_step_up IN ('AAL2_TOTP', 'REAUTH_5M')),
    checker_2_user_id      uuid        REFERENCES auth.users(id) ON DELETE RESTRICT,
    checker_2_role_code    text,
    checker_2_approved_at  timestamptz,
    checker_2_step_up      text        CHECK (checker_2_step_up IS NULL OR checker_2_step_up IN ('AAL2_TOTP', 'REAUTH_5M')),
    rejection_reason       text,
    version                integer     NOT NULL DEFAULT 1 CHECK (version >= 1),
    created_at             timestamptz NOT NULL DEFAULT now(),
    updated_at             timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT tc_waiver_approvals_campus_fk
        FOREIGN KEY (tenant_id, campus_id) REFERENCES public.campuses(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT tc_waiver_approvals_request_fk
        FOREIGN KEY (tenant_id, tc_request_id) REFERENCES public.student_tc_requests(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT tc_waiver_approvals_student_fk
        FOREIGN KEY (tenant_id, student_id) REFERENCES public.students(tenant_id, id) ON DELETE RESTRICT,
    -- Non-negotiable maker-checker separation at the database level
    CONSTRAINT tc_waiver_distinct_c1_chk
        CHECK (checker_1_user_id IS NULL OR checker_1_user_id <> maker_user_id),
    CONSTRAINT tc_waiver_distinct_c2_chk
        CHECK (
            checker_2_user_id IS NULL
            OR (checker_2_user_id <> maker_user_id AND checker_2_user_id IS DISTINCT FROM checker_1_user_id)
        ),
    CONSTRAINT tc_waiver_approved_chk
        CHECK (
            status <> 'APPROVED'
            OR (
                checker_1_user_id IS NOT NULL
                AND checker_1_approved_at IS NOT NULL
                AND (
                    NOT requires_cfo_approval
                    OR (checker_2_user_id IS NOT NULL AND checker_2_approved_at IS NOT NULL)
                )
            )
        )
);

CREATE INDEX tc_waiver_approvals_req_idx ON public.tc_waiver_approvals (tenant_id, tc_request_id, status);

-- -----------------------------------------------------------------------------
-- 4. Triggers (updated_at + TC Issuance Guard)
-- -----------------------------------------------------------------------------
CREATE TRIGGER admission_inquiries_set_updated_at BEFORE UPDATE ON public.admission_inquiries FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
CREATE TRIGGER student_tc_requests_set_updated_at BEFORE UPDATE ON public.student_tc_requests FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
CREATE TRIGGER student_tc_holds_set_updated_at    BEFORE UPDATE ON public.student_tc_holds    FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
CREATE TRIGGER tc_waiver_approvals_set_updated_at BEFORE UPDATE ON public.tc_waiver_approvals FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

CREATE OR REPLACE FUNCTION app.guard_tc_issuance()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_open_holds   integer;
    v_has_waiver   boolean;
BEGIN
    IF NEW.status <> 'ISSUED' OR OLD.status = 'ISSUED' THEN
        RETURN NEW;
    END IF;

    SELECT count(*)
      INTO v_open_holds
      FROM public.student_tc_holds h
     WHERE h.tenant_id = NEW.tenant_id
       AND h.student_id = NEW.student_id
       AND h.status = 'HOLD';

    IF v_open_holds > 0 THEN
        SELECT EXISTS (
            SELECT 1
              FROM public.tc_waiver_approvals w
             WHERE w.tenant_id = NEW.tenant_id
               AND w.tc_request_id = NEW.id
               AND w.status = 'APPROVED'
        ) INTO v_has_waiver;

        IF NOT v_has_waiver THEN
            RAISE EXCEPTION 'Cannot issue TC (%) while % unresolved hold(s) remain without an APPROVED dual-approval waiver',
                NEW.tc_no, v_open_holds
                USING ERRCODE = 'check_violation';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER student_tc_requests_guard_issue
    BEFORE UPDATE OF status ON public.student_tc_requests
    FOR EACH ROW EXECUTE FUNCTION app.guard_tc_issuance();

-- -----------------------------------------------------------------------------
-- 5. Privileges & RLS Policies (Defense-in-Depth; Server-Side Writes Only)
-- -----------------------------------------------------------------------------
REVOKE ALL ON
    public.admission_inquiries,
    public.student_tc_requests,
    public.student_tc_holds,
    public.tc_waiver_approvals
FROM PUBLIC, anon, authenticated;

GRANT SELECT ON
    public.admission_inquiries,
    public.student_tc_requests,
    public.student_tc_holds,
    public.tc_waiver_approvals
TO authenticated;

GRANT ALL ON
    public.admission_inquiries,
    public.student_tc_requests,
    public.student_tc_holds,
    public.tc_waiver_approvals
TO service_role;

ALTER TABLE public.admission_inquiries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_tc_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_tc_holds    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tc_waiver_approvals ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.admission_inquiries FORCE ROW LEVEL SECURITY;
ALTER TABLE public.student_tc_requests FORCE ROW LEVEL SECURITY;
ALTER TABLE public.student_tc_holds    FORCE ROW LEVEL SECURITY;
ALTER TABLE public.tc_waiver_approvals FORCE ROW LEVEL SECURITY;

CREATE POLICY admission_inquiries_select_scoped
    ON public.admission_inquiries
    FOR SELECT
    TO authenticated
    USING (
        app.has_campus_role(
            tenant_id,
            campus_id,
            ARRAY['SYSTEM_ADMIN', 'TRUST_CFO', 'CAMPUS_PRINCIPAL', 'ACADEMIC_COORDINATOR', 'BURSAR', 'HR_ADMIN']
        )
    );

CREATE POLICY student_tc_requests_select_scoped
    ON public.student_tc_requests
    FOR SELECT
    TO authenticated
    USING (
        app.has_campus_role(
            tenant_id,
            campus_id,
            ARRAY['SYSTEM_ADMIN', 'TRUST_CFO', 'CAMPUS_PRINCIPAL', 'ACADEMIC_COORDINATOR', 'BURSAR', 'HR_ADMIN']
        )
        OR EXISTS (
            SELECT 1
              FROM public.students s
             WHERE s.id = student_tc_requests.student_id
               AND s.tenant_id = student_tc_requests.tenant_id
               AND (s.guardian_user_id = auth.uid() OR s.user_id = auth.uid())
        )
    );

CREATE POLICY student_tc_holds_select_scoped
    ON public.student_tc_holds
    FOR SELECT
    TO authenticated
    USING (
        app.has_campus_role(
            tenant_id,
            campus_id,
            ARRAY['SYSTEM_ADMIN', 'TRUST_CFO', 'CAMPUS_PRINCIPAL', 'ACADEMIC_COORDINATOR', 'BURSAR', 'HR_ADMIN']
        )
        OR EXISTS (
            SELECT 1
              FROM public.students s
             WHERE s.id = student_tc_holds.student_id
               AND s.tenant_id = student_tc_holds.tenant_id
               AND (s.guardian_user_id = auth.uid() OR s.user_id = auth.uid())
        )
    );

CREATE POLICY tc_waiver_approvals_select_scoped
    ON public.tc_waiver_approvals
    FOR SELECT
    TO authenticated
    USING (
        app.has_campus_role(
            tenant_id,
            campus_id,
            ARRAY['SYSTEM_ADMIN', 'TRUST_CFO', 'CAMPUS_PRINCIPAL', 'ACADEMIC_COORDINATOR', 'BURSAR', 'HR_ADMIN']
        )
    );

COMMIT;
