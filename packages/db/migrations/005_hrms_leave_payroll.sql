-- =============================================================================
-- Migration 005: Slice 4 — HRMS Credential Vault, Leave Queue, Statutory Rules
-- & Academic-Year Payroll Run with Locked-Run Guardrail & Maker-Checker Lock
-- =============================================================================
-- Invariants:
--   1. Dual calendar: academic_years (pay cycles 9m/12m, leave balances) vs.
--      financial_year (YYYY-YY Apr-Mar, statutory EPF/ESIC/PT/TDS rule versions).
--   2. Money stored strictly as integer minor units (bigint paise).
--   3. Statutory slabs live in statutory_rule_versions (never hardcoded in math).
--   4. Locked payroll_runs reject any INSERT/UPDATE/DELETE to payroll_items;
--      retroactive approved leaves route to payroll_adjustments queue.
--   5. Distinct maker vs. checker enforced by DB CHECK constraint on payroll_runs.
--   6. Forced RLS on all 7 new tables.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Staff Credentials & Leave Tables
-- -----------------------------------------------------------------------------
ALTER TABLE public.staff
    ADD COLUMN IF NOT EXISTS is_teaching          boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS base_monthly_paise   bigint  NOT NULL DEFAULT 0 CHECK (base_monthly_paise >= 0),
    ADD COLUMN IF NOT EXISTS bank_account_masked  text,
    ADD COLUMN IF NOT EXISTS bank_ifsc_masked     text;

CREATE TABLE public.staff_credentials (
    id                 uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id          uuid        NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
    campus_id          uuid        NOT NULL,
    staff_id           uuid        NOT NULL,
    credential_type    text        NOT NULL CHECK (credential_type IN ('BED', 'TET', 'POCSO', 'POLICE_VERIFICATION', 'DEGREE')),
    reference_masked   text,
    issued_on          date,
    expires_on         date,
    verified_at        timestamptz,
    verified_by        uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
    created_at         timestamptz NOT NULL DEFAULT now(),
    updated_at         timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT staff_credentials_campus_fk
        FOREIGN KEY (tenant_id, campus_id) REFERENCES public.campuses(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT staff_credentials_staff_fk
        FOREIGN KEY (tenant_id, staff_id) REFERENCES public.staff(tenant_id, id) ON DELETE RESTRICT
);

CREATE INDEX staff_credentials_staff_idx ON public.staff_credentials (tenant_id, staff_id, expires_on);

CREATE TABLE public.staff_leave_balances (
    id                 uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id          uuid          NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
    campus_id          uuid          NOT NULL,
    academic_year_id   uuid          NOT NULL,
    staff_id           uuid          NOT NULL,
    leave_type         text          NOT NULL CHECK (leave_type IN ('CASUAL', 'ACADEMIC_DUTY', 'EXAM_DUTY')),
    entitled_days      numeric(5,1)  NOT NULL DEFAULT 0 CHECK (entitled_days >= 0),
    used_days          numeric(5,1)  NOT NULL DEFAULT 0 CHECK (used_days >= 0),
    updated_at         timestamptz   NOT NULL DEFAULT now(),
    CONSTRAINT staff_leave_bal_campus_fk
        FOREIGN KEY (tenant_id, campus_id) REFERENCES public.campuses(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT staff_leave_bal_ay_fk
        FOREIGN KEY (tenant_id, academic_year_id) REFERENCES public.academic_years(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT staff_leave_bal_staff_fk
        FOREIGN KEY (tenant_id, staff_id) REFERENCES public.staff(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT staff_leave_bal_uq UNIQUE (tenant_id, staff_id, academic_year_id, leave_type)
);

CREATE TABLE public.staff_leave_requests (
    id                         uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id                  uuid          NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
    campus_id                  uuid          NOT NULL,
    academic_year_id           uuid          NOT NULL,
    staff_id                   uuid          NOT NULL,
    leave_type                 text          NOT NULL CHECK (leave_type IN ('CASUAL', 'ACADEMIC_DUTY', 'EXAM_DUTY', 'LOP')),
    starts_on                  date          NOT NULL,
    ends_on                    date          NOT NULL,
    days_count                 numeric(4,1)  NOT NULL CHECK (days_count > 0),
    reason                     text          NOT NULL CHECK (btrim(reason) <> ''),
    pay_period_month           text          NOT NULL CHECK (pay_period_month ~ '^[0-9]{4}-[0-9]{2}$'),
    status                     text          NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
    routed_to_adjustment_queue boolean       NOT NULL DEFAULT false,
    reviewed_by                uuid          REFERENCES auth.users(id) ON DELETE SET NULL,
    reviewed_at                timestamptz,
    version                    integer       NOT NULL DEFAULT 1 CHECK (version >= 1),
    created_at                 timestamptz   NOT NULL DEFAULT now(),
    updated_at                 timestamptz   NOT NULL DEFAULT now(),
    CONSTRAINT staff_leave_req_dates_chk CHECK (ends_on >= starts_on),
    CONSTRAINT staff_leave_req_campus_fk
        FOREIGN KEY (tenant_id, campus_id) REFERENCES public.campuses(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT staff_leave_req_ay_fk
        FOREIGN KEY (tenant_id, academic_year_id) REFERENCES public.academic_years(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT staff_leave_req_staff_fk
        FOREIGN KEY (tenant_id, staff_id) REFERENCES public.staff(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT staff_leave_req_tenant_id_uq UNIQUE (tenant_id, id)
);

CREATE INDEX staff_leave_req_status_idx ON public.staff_leave_requests (tenant_id, campus_id, status, pay_period_month);

-- -----------------------------------------------------------------------------
-- 2. Versioned Statutory Rules (EPF / ESIC / PT / TDS by state & effective_from)
-- -----------------------------------------------------------------------------
CREATE TABLE public.statutory_rule_versions (
    id                 uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id          uuid        REFERENCES public.tenants(id) ON DELETE RESTRICT, -- NULL = platform default template
    jurisdiction_state text        NOT NULL CHECK (jurisdiction_state ~ '^[A-Z]{2}$'),
    rule_code          text        NOT NULL CHECK (rule_code IN ('EPF', 'ESIC', 'PT', 'TDS')),
    version_label      text        NOT NULL CHECK (btrim(version_label) <> ''),
    effective_from     date        NOT NULL,
    effective_to       date,
    ca_verified        boolean     NOT NULL DEFAULT false,
    config_jsonb       jsonb       NOT NULL,
    created_at         timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT statutory_rules_dates_chk CHECK (effective_to IS NULL OR effective_to >= effective_from)
);

CREATE UNIQUE INDEX statutory_rules_unique_idx
    ON public.statutory_rule_versions (
        coalesce(tenant_id, '00000000-0000-0000-0000-000000000000'::uuid),
        jurisdiction_state,
        rule_code,
        effective_from
    );

-- Platform starter template rows for Karnataka FY 2026-27 (ca_verified = false pending CA sign-off!)
INSERT INTO public.statutory_rule_versions (tenant_id, jurisdiction_state, rule_code, version_label, effective_from, ca_verified, config_jsonb)
VALUES
    (NULL, 'KA', 'EPF',  'KA-EPF-v2026.1',  DATE '2026-04-01', false, '{"employee_rate":0.12,"wage_ceiling_paise":1500000}'::jsonb),
    (NULL, 'KA', 'ESIC', 'KA-ESIC-v2026.1', DATE '2026-04-01', false, '{"employee_rate":0.0075,"employer_rate":0.0325,"wage_ceiling_paise":2100000}'::jsonb),
    (NULL, 'KA', 'PT',   'KA-PT-v2026.1',   DATE '2026-04-01', false, '{"monthly_flat_paise":20000,"min_gross_paise":2500000}'::jsonb),
    (NULL, 'KA', 'TDS',  'KA-TDS-v2026.1',  DATE '2026-04-01', false, '{"effective_rate":0.10,"monthly_exemption_paise":6000000}'::jsonb)
ON CONFLICT DO NOTHING;

-- -----------------------------------------------------------------------------
-- 3. Payroll Runs, Items & Retroactive Adjustment Queue
-- -----------------------------------------------------------------------------
CREATE TABLE public.payroll_runs (
    id                 uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id          uuid        NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
    campus_id          uuid,
    academic_year_id   uuid        NOT NULL,
    financial_year     text        NOT NULL CHECK (financial_year ~ '^[0-9]{4}-[0-9]{2}$'),
    run_code           text        NOT NULL CHECK (btrim(run_code) <> ''),
    pay_period_month   text        NOT NULL CHECK (pay_period_month ~ '^[0-9]{4}-[0-9]{2}$'),
    status             text        NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'CALCULATED', 'LOCKED', 'DISBURSED')),
    total_gross_paise  bigint      NOT NULL DEFAULT 0 CHECK (total_gross_paise >= 0),
    total_lop_paise    bigint      NOT NULL DEFAULT 0 CHECK (total_lop_paise >= 0),
    total_epf_paise    bigint      NOT NULL DEFAULT 0 CHECK (total_epf_paise >= 0),
    total_esic_paise   bigint      NOT NULL DEFAULT 0 CHECK (total_esic_paise >= 0),
    total_pt_paise     bigint      NOT NULL DEFAULT 0 CHECK (total_pt_paise >= 0),
    total_tds_paise    bigint      NOT NULL DEFAULT 0 CHECK (total_tds_paise >= 0),
    total_net_paise    bigint      NOT NULL DEFAULT 0 CHECK (total_net_paise >= 0),
    maker_user_id      uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
    maker_role_code    text,
    checker_user_id    uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
    checker_role_code  text,
    checker_step_up    text        CHECK (checker_step_up IS NULL OR checker_step_up IN ('AAL2_TOTP', 'REAUTH_5M')),
    locked_at          timestamptz,
    disbursed_at       timestamptz,
    version            integer     NOT NULL DEFAULT 1 CHECK (version >= 1),
    created_at         timestamptz NOT NULL DEFAULT now(),
    updated_at         timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT payroll_runs_campus_fk
        FOREIGN KEY (tenant_id, campus_id) REFERENCES public.campuses(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT payroll_runs_ay_fk
        FOREIGN KEY (tenant_id, academic_year_id) REFERENCES public.academic_years(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT payroll_runs_tenant_code_uq UNIQUE (tenant_id, run_code),
    CONSTRAINT payroll_runs_tenant_id_uq   UNIQUE (tenant_id, id),
    -- Non-negotiable maker-checker separation on payroll lock
    CONSTRAINT payroll_runs_distinct_checker_chk
        CHECK (checker_user_id IS NULL OR maker_user_id IS NULL OR checker_user_id <> maker_user_id),
    CONSTRAINT payroll_runs_locked_chk
        CHECK (status NOT IN ('LOCKED', 'DISBURSED') OR (checker_user_id IS NOT NULL AND locked_at IS NOT NULL))
);

CREATE INDEX payroll_runs_tenant_period_idx ON public.payroll_runs (tenant_id, pay_period_month, status);

CREATE TABLE public.payroll_items (
    id                 uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id          uuid         NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
    payroll_run_id     uuid         NOT NULL,
    staff_id           uuid         NOT NULL,
    base_gross_paise   bigint       NOT NULL CHECK (base_gross_paise >= 0),
    lop_days           numeric(4,1) NOT NULL DEFAULT 0 CHECK (lop_days >= 0),
    lop_deduction_paise bigint      NOT NULL DEFAULT 0 CHECK (lop_deduction_paise >= 0),
    epf_paise          bigint       NOT NULL DEFAULT 0 CHECK (epf_paise >= 0),
    esic_paise         bigint       NOT NULL DEFAULT 0 CHECK (esic_paise >= 0),
    pt_paise           bigint       NOT NULL DEFAULT 0 CHECK (pt_paise >= 0),
    tds_paise          bigint       NOT NULL DEFAULT 0 CHECK (tds_paise >= 0),
    net_pay_paise      bigint       NOT NULL CHECK (net_pay_paise >= 0),
    -- Tags rule version & effective_from date for auditability
    rule_versions      jsonb        NOT NULL DEFAULT '{}'::jsonb,
    created_at         timestamptz  NOT NULL DEFAULT now(),
    updated_at         timestamptz  NOT NULL DEFAULT now(),
    CONSTRAINT payroll_items_run_fk
        FOREIGN KEY (tenant_id, payroll_run_id) REFERENCES public.payroll_runs(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT payroll_items_staff_fk
        FOREIGN KEY (tenant_id, staff_id) REFERENCES public.staff(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT payroll_items_run_staff_uq UNIQUE (payroll_run_id, staff_id)
);

CREATE TABLE public.payroll_adjustments (
    id                     uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id              uuid         NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
    campus_id              uuid         NOT NULL,
    source_payroll_run_id  uuid         NOT NULL,
    target_period_month    text         NOT NULL CHECK (target_period_month ~ '^[0-9]{4}-[0-9]{2}$'),
    staff_id               uuid         NOT NULL,
    source_leave_id        uuid,
    adjustment_type        text         NOT NULL CHECK (adjustment_type IN ('RETROACTIVE_LOP', 'MANUAL_ARREAR', 'MANUAL_DEDUCTION')),
    delta_paise            bigint       NOT NULL,
    reason                 text         NOT NULL CHECK (btrim(reason) <> ''),
    status                 text         NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED', 'APPLIED', 'CANCELLED')),
    created_at             timestamptz  NOT NULL DEFAULT now(),
    CONSTRAINT payroll_adj_campus_fk
        FOREIGN KEY (tenant_id, campus_id) REFERENCES public.campuses(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT payroll_adj_run_fk
        FOREIGN KEY (tenant_id, source_payroll_run_id) REFERENCES public.payroll_runs(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT payroll_adj_staff_fk
        FOREIGN KEY (tenant_id, staff_id) REFERENCES public.staff(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT payroll_adj_leave_fk
        FOREIGN KEY (tenant_id, source_leave_id) REFERENCES public.staff_leave_requests(tenant_id, id) ON DELETE RESTRICT
);

-- -----------------------------------------------------------------------------
-- 4. Triggers (updated_at + Locked Payroll Immutability Guardrail)
-- -----------------------------------------------------------------------------
CREATE TRIGGER staff_credentials_set_updated_at   BEFORE UPDATE ON public.staff_credentials   FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
CREATE TRIGGER staff_leave_balances_set_updated_at BEFORE UPDATE ON public.staff_leave_balances FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
CREATE TRIGGER staff_leave_requests_set_updated_at BEFORE UPDATE ON public.staff_leave_requests FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
CREATE TRIGGER payroll_runs_set_updated_at        BEFORE UPDATE ON public.payroll_runs        FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
CREATE TRIGGER payroll_items_set_updated_at       BEFORE UPDATE ON public.payroll_items       FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

CREATE OR REPLACE FUNCTION app.guard_locked_payroll_items()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_run_id uuid;
    v_status text;
BEGIN
    v_run_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.payroll_run_id ELSE NEW.payroll_run_id END;
    SELECT status INTO v_status FROM public.payroll_runs WHERE id = v_run_id;
    IF v_status IN ('LOCKED', 'DISBURSED') THEN
        RAISE EXCEPTION 'Cannot % payroll_items on % payroll_run (id=%); route edits to payroll_adjustments',
            TG_OP, v_status, v_run_id
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

CREATE TRIGGER payroll_items_guard_locked
    BEFORE INSERT OR UPDATE OR DELETE ON public.payroll_items
    FOR EACH ROW EXECUTE FUNCTION app.guard_locked_payroll_items();

-- -----------------------------------------------------------------------------
-- 5. Privileges & Forced RLS
-- -----------------------------------------------------------------------------
REVOKE ALL ON
    public.staff_credentials,
    public.staff_leave_balances,
    public.staff_leave_requests,
    public.statutory_rule_versions,
    public.payroll_runs,
    public.payroll_items,
    public.payroll_adjustments
FROM PUBLIC, anon, authenticated;

GRANT SELECT ON
    public.staff_credentials,
    public.staff_leave_balances,
    public.staff_leave_requests,
    public.statutory_rule_versions,
    public.payroll_runs,
    public.payroll_items,
    public.payroll_adjustments
TO authenticated;

GRANT ALL ON
    public.staff_credentials,
    public.staff_leave_balances,
    public.staff_leave_requests,
    public.statutory_rule_versions,
    public.payroll_runs,
    public.payroll_items,
    public.payroll_adjustments
TO service_role;

ALTER TABLE public.staff_credentials       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.staff_leave_balances    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.staff_leave_requests    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.statutory_rule_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_runs            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_items           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_adjustments     ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.staff_credentials       FORCE ROW LEVEL SECURITY;
ALTER TABLE public.staff_leave_balances    FORCE ROW LEVEL SECURITY;
ALTER TABLE public.staff_leave_requests    FORCE ROW LEVEL SECURITY;
ALTER TABLE public.statutory_rule_versions FORCE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_runs            FORCE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_items           FORCE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_adjustments     FORCE ROW LEVEL SECURITY;

CREATE POLICY staff_credentials_select_scoped
    ON public.staff_credentials FOR SELECT TO authenticated
    USING (
        app.has_campus_role(tenant_id, campus_id, ARRAY['SYSTEM_ADMIN', 'TRUST_CFO', 'CAMPUS_PRINCIPAL', 'HR_ADMIN'])
        OR EXISTS (SELECT 1 FROM public.staff s WHERE s.id = staff_credentials.staff_id AND s.tenant_id = staff_credentials.tenant_id AND s.user_id = auth.uid())
    );

CREATE POLICY staff_leave_bal_select_scoped
    ON public.staff_leave_balances FOR SELECT TO authenticated
    USING (
        app.has_campus_role(tenant_id, campus_id, ARRAY['SYSTEM_ADMIN', 'TRUST_CFO', 'CAMPUS_PRINCIPAL', 'HR_ADMIN', 'ACADEMIC_COORDINATOR'])
        OR EXISTS (SELECT 1 FROM public.staff s WHERE s.id = staff_leave_balances.staff_id AND s.tenant_id = staff_leave_balances.tenant_id AND s.user_id = auth.uid())
    );

CREATE POLICY staff_leave_req_select_scoped
    ON public.staff_leave_requests FOR SELECT TO authenticated
    USING (
        app.has_campus_role(tenant_id, campus_id, ARRAY['SYSTEM_ADMIN', 'TRUST_CFO', 'CAMPUS_PRINCIPAL', 'HR_ADMIN', 'ACADEMIC_COORDINATOR'])
        OR EXISTS (SELECT 1 FROM public.staff s WHERE s.id = staff_leave_requests.staff_id AND s.tenant_id = staff_leave_requests.tenant_id AND s.user_id = auth.uid())
    );

CREATE POLICY statutory_rules_select_auth
    ON public.statutory_rule_versions FOR SELECT TO authenticated
    USING (tenant_id IS NULL OR app.has_role(tenant_id, ARRAY['SYSTEM_ADMIN', 'TRUST_CFO', 'CAMPUS_PRINCIPAL', 'HR_ADMIN', 'BURSAR']));

CREATE POLICY payroll_runs_select_hr
    ON public.payroll_runs FOR SELECT TO authenticated
    USING (
        app.has_role(tenant_id, ARRAY['SYSTEM_ADMIN', 'TRUST_CFO', 'HR_ADMIN'])
        OR (campus_id IS NOT NULL AND app.has_campus_role(tenant_id, campus_id, ARRAY['CAMPUS_PRINCIPAL']))
    );

CREATE POLICY payroll_items_select_hr
    ON public.payroll_items FOR SELECT TO authenticated
    USING (
        EXISTS (SELECT 1 FROM public.payroll_runs pr WHERE pr.id = payroll_items.payroll_run_id AND pr.tenant_id = payroll_items.tenant_id)
        OR EXISTS (SELECT 1 FROM public.staff s WHERE s.id = payroll_items.staff_id AND s.tenant_id = payroll_items.tenant_id AND s.user_id = auth.uid())
    );

CREATE POLICY payroll_adj_select_hr
    ON public.payroll_adjustments FOR SELECT TO authenticated
    USING (app.has_campus_role(tenant_id, campus_id, ARRAY['SYSTEM_ADMIN', 'TRUST_CFO', 'CAMPUS_PRINCIPAL', 'HR_ADMIN']));

COMMIT;
