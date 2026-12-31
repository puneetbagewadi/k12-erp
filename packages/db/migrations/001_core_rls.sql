-- =============================================================================
-- Migration 001: Core Multi-Tenant Schema, Dual-Entry Ledger, Outbox, Audit & RLS
-- =============================================================================
-- Source of truth: raw SQL Supabase migration (paired with tests/001_rls_isolation.sql).
-- Target: Supabase PostgreSQL 15+ (uses `auth.users`, `auth.uid()`, roles
--         `anon`, `authenticated`, `service_role`, and `security_invoker` views).
--
-- Non-negotiable invariants enforced here:
--   1. 1 Trust/Society (or standalone school) = 1 tenant_id; campuses live under
--      tenants with composite (tenant_id, id) FKs preventing cross-tenant refs.
--   2. Money stored strictly as integer minor units (bigint paise).
--   3. Dual calendar: academic_years vs. financial_year (YYYY-YY, Apr-Mar).
--   4. ledger_journals: DRAFT -> POSTED (or direct POSTED insert in one tx).
--      Once POSTED, UPDATE/DELETE on journal or entries is blocked by triggers.
--      Reversals are new journals referencing reverses_journal_id; REVERSED
--      status is derived via ledger_journals_with_state (zero UPDATEs on POSTED).
--   5. audit_logs (tenant_id NOT NULL) and security_audit_events (no target
--      tenant FK) are strictly append-only.
--   6. No raw Aadhaar columns in Phase 1 (staff uses aadhaar_ref_token only).
-- =============================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Dedicated internal schema for RLS helpers and trigger functions
CREATE SCHEMA IF NOT EXISTS app;

REVOKE ALL ON SCHEMA app FROM PUBLIC;
GRANT USAGE ON SCHEMA app TO authenticated, service_role;

-- =============================================================================
-- 1. Core Master Data Tables
-- =============================================================================

CREATE TABLE public.tenants (
    id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    slug              text        NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$'),
    name              text        NOT NULL CHECK (btrim(name) <> ''),
    legal_name        text,
    is_single_school  boolean     NOT NULL DEFAULT false,
    status            text        NOT NULL DEFAULT 'ACTIVE'
                                  CHECK (status IN ('PROVISIONING', 'ACTIVE', 'SUSPENDED', 'ARCHIVED')),
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.campuses (
    id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id           uuid        NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
    code                text        NOT NULL CHECK (code ~ '^[A-Z0-9_-]{2,20}$'),
    name                text        NOT NULL CHECK (btrim(name) <> ''),
    tally_company_name  text,
    timezone            text        NOT NULL DEFAULT 'Asia/Kolkata',
    state_code          text        NOT NULL CHECK (state_code ~ '^[A-Z]{2}$'),
    is_active           boolean     NOT NULL DEFAULT true,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT campuses_tenant_code_uq UNIQUE (tenant_id, code),
    CONSTRAINT campuses_tenant_id_uq   UNIQUE (tenant_id, id)
);

CREATE INDEX campuses_tenant_idx ON public.campuses (tenant_id);

CREATE TABLE public.academic_years (
    id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid        NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
    code        text        NOT NULL CHECK (code ~ '^[0-9]{4}-[0-9]{2}$'),
    name        text        NOT NULL CHECK (btrim(name) <> ''),
    starts_on   date        NOT NULL,
    ends_on     date        NOT NULL,
    is_active   boolean     NOT NULL DEFAULT false,
    is_closed   boolean     NOT NULL DEFAULT false,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT academic_years_date_chk     CHECK (ends_on > starts_on),
    CONSTRAINT academic_years_tenant_cd_uq UNIQUE (tenant_id, code),
    CONSTRAINT academic_years_tenant_id_uq UNIQUE (tenant_id, id)
);

CREATE INDEX academic_years_tenant_idx ON public.academic_years (tenant_id);
CREATE UNIQUE INDEX academic_years_one_active_per_tenant_uq
    ON public.academic_years (tenant_id)
    WHERE is_active = true;

-- User profile linked 1:1 to Supabase auth.users
CREATE TABLE public.profiles (
    id                uuid        PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    full_name         text        NOT NULL CHECK (btrim(full_name) <> ''),
    email             text,
    phone             text,
    preferred_locale  text        NOT NULL DEFAULT 'en-IN',
    avatar_path       text,
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now()
);

-- Multi-tenant + multi-campus RBAC membership.
-- Empty or NULL campus_ids grants access to ALL campuses within tenant_id (e.g., TRUST_CFO / HQ).
CREATE TABLE public.tenant_memberships (
    id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid        NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
    user_id     uuid        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    role_code   text        NOT NULL CHECK (role_code IN (
                                'TRUST_CFO',
                                'CAMPUS_PRINCIPAL',
                                'ACADEMIC_COORDINATOR',
                                'BURSAR',
                                'HR_ADMIN',
                                'TEACHER',
                                'STAFF_ESS',
                                'GATE_SECURITY',
                                'PARENT',
                                'STUDENT',
                                'SYSTEM_ADMIN'
                            )),
    status      text        NOT NULL DEFAULT 'ACTIVE'
                            CHECK (status IN ('INVITED', 'ACTIVE', 'SUSPENDED', 'REVOKED')),
    campus_ids  uuid[],
    invited_by  uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT tenant_memberships_uq UNIQUE (tenant_id, user_id, role_code)
);

CREATE INDEX tenant_memberships_user_idx   ON public.tenant_memberships (user_id, status);
CREATE INDEX tenant_memberships_tenant_idx ON public.tenant_memberships (tenant_id, role_code, status);

-- =============================================================================
-- 2. SIS & HRMS Core Tables
-- =============================================================================

CREATE TABLE public.students (
    id                          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id                   uuid        NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
    campus_id                   uuid        NOT NULL,
    admission_no                text        NOT NULL CHECK (btrim(admission_no) <> ''),
    first_name                  text        NOT NULL CHECK (btrim(first_name) <> ''),
    last_name                   text,
    full_name                   text        NOT NULL CHECK (btrim(full_name) <> ''),
    dob                         date,
    gender                      text,
    status                      text        NOT NULL DEFAULT 'APPLICANT'
                                            CHECK (status IN ('APPLICANT', 'ACTIVE', 'TC_HOLD', 'WITHDRAWN', 'ALUMNI')),
    tc_hold_reason              text,
    admission_academic_year_id  uuid,
    -- Phase 1 direct links (normalized student_guardians table follows in next migration)
    guardian_user_id            uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
    user_id                     uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
    consent_recorded_at         timestamptz,
    version                     integer     NOT NULL DEFAULT 1 CHECK (version >= 1),
    created_at                  timestamptz NOT NULL DEFAULT now(),
    updated_at                  timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT students_campus_fk
        FOREIGN KEY (tenant_id, campus_id) REFERENCES public.campuses(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT students_academic_year_fk
        FOREIGN KEY (tenant_id, admission_academic_year_id) REFERENCES public.academic_years(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT students_tenant_admission_uq UNIQUE (tenant_id, admission_no),
    CONSTRAINT students_tenant_id_uq        UNIQUE (tenant_id, id)
);

CREATE INDEX students_tenant_campus_idx ON public.students (tenant_id, campus_id, status);
CREATE INDEX students_guardian_idx      ON public.students (guardian_user_id) WHERE guardian_user_id IS NOT NULL;
CREATE INDEX students_user_idx          ON public.students (user_id) WHERE user_id IS NOT NULL;

CREATE TABLE public.staff (
    id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id           uuid        NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
    campus_id           uuid        NOT NULL,
    employee_code       text        NOT NULL CHECK (btrim(employee_code) <> ''),
    user_id             uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
    first_name          text        NOT NULL CHECK (btrim(first_name) <> ''),
    last_name           text,
    full_name           text        NOT NULL CHECK (btrim(full_name) <> ''),
    designation         text,
    department          text,
    employment_type     text        NOT NULL DEFAULT 'PERMANENT'
                                    CHECK (employment_type IN ('PERMANENT', 'CONTRACT_9M', 'CONTRACT_12M', 'VISITING')),
    status              text        NOT NULL DEFAULT 'ONBOARDING'
                                    CHECK (status IN ('ONBOARDING', 'ACTIVE', 'ON_LEAVE', 'SEPARATED')),
    joined_on           date,
    separated_on        date,
    email               text,
    phone               text,
    -- DPDP Phase 1: NEVER store raw Aadhaar numbers; store tokenized/redacted reference only.
    pan_masked          text,
    aadhaar_ref_token   text,
    consent_recorded_at timestamptz,
    version             integer     NOT NULL DEFAULT 1 CHECK (version >= 1),
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT staff_campus_fk
        FOREIGN KEY (tenant_id, campus_id) REFERENCES public.campuses(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT staff_dates_chk CHECK (separated_on IS NULL OR joined_on IS NULL OR separated_on >= joined_on),
    CONSTRAINT staff_tenant_code_uq UNIQUE (tenant_id, employee_code),
    CONSTRAINT staff_tenant_id_uq   UNIQUE (tenant_id, id)
);

CREATE INDEX staff_tenant_campus_idx ON public.staff (tenant_id, campus_id, status);
CREATE INDEX staff_user_idx          ON public.staff (user_id) WHERE user_id IS NOT NULL;

-- =============================================================================
-- 3. Double-Entry Ledger (Immutable Once POSTED; Money in bigint Paise)
-- =============================================================================

CREATE TABLE public.ledger_accounts (
    id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid        NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
    code          text        NOT NULL CHECK (code ~ '^[0-9]{4}_[A-Z0-9_]+$'),
    name          text        NOT NULL CHECK (btrim(name) <> ''),
    account_type  text        NOT NULL CHECK (account_type IN ('ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE')),
    is_system     boolean     NOT NULL DEFAULT false,
    is_active     boolean     NOT NULL DEFAULT true,
    created_at    timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT ledger_accounts_tenant_code_uq UNIQUE (tenant_id, code),
    CONSTRAINT ledger_accounts_tenant_id_uq   UNIQUE (tenant_id, id)
);

CREATE INDEX ledger_accounts_tenant_idx ON public.ledger_accounts (tenant_id);

-- Starter Chart of Accounts helper (call inside tenant provisioning transaction)
CREATE OR REPLACE FUNCTION app.seed_default_ledger_accounts(p_tenant_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    INSERT INTO public.ledger_accounts (tenant_id, code, name, account_type, is_system)
    VALUES
        (p_tenant_id, '1110_BANK_OPERATING',     'Operating Bank Account',        'ASSET',     true),
        (p_tenant_id, '1120_PG_CLEARING',        'Payment Gateway Clearing',      'ASSET',     true),
        (p_tenant_id, '1210_STUDENT_RECEIVABLE', 'Student Fee Receivable',        'ASSET',     true),
        (p_tenant_id, '2150_FEE_ADVANCE',        'Unearned / Advance Fee',        'LIABILITY', true),
        (p_tenant_id, '2210_PAYROLL_PAYABLE',    'Payroll & Statutory Payable',   'LIABILITY', true),
        (p_tenant_id, '4010_TUITION_REVENUE',    'Tuition Fee Revenue',           'REVENUE',   true),
        (p_tenant_id, '5100_STAFF_WAGES',        'Staff Salaries & Wages',        'EXPENSE',   true),
        (p_tenant_id, '9999_SUSPENSE_UNMAPPED',  'Suspense / Unmapped Clearing',  'LIABILITY', true)
    ON CONFLICT (tenant_id, code) DO NOTHING;
$$;

REVOKE ALL ON FUNCTION app.seed_default_ledger_accounts(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app.seed_default_ledger_accounts(uuid) TO service_role;

CREATE TABLE public.ledger_journals (
    id                   uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id            uuid        NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
    campus_id            uuid,
    academic_year_id     uuid,
    -- Financial year (India Apr-Mar, e.g. '2026-27')
    financial_year       text        NOT NULL CHECK (financial_year ~ '^[0-9]{4}-[0-9]{2}$'),
    journal_no           text,
    entry_date           date        NOT NULL,
    description          text        NOT NULL CHECK (btrim(description) <> ''),
    source_module        text        NOT NULL CHECK (btrim(source_module) <> ''),
    source_ref_id        text,
    idempotency_key      text        NOT NULL CHECK (btrim(idempotency_key) <> ''),
    -- Lifecycle: DRAFT -> POSTED (or direct POSTED insert in a single transaction).
    -- REVERSED is derived via ledger_journals_with_state without mutating POSTED rows.
    status               text        NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'POSTED')),
    reverses_journal_id  uuid,
    posted_at            timestamptz,
    posted_by            uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
    created_by           uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
    -- Tracks creation transaction so direct POSTED inserts can add entries in the same tx only.
    created_txid         xid8        NOT NULL DEFAULT pg_current_xact_id(),
    created_at           timestamptz NOT NULL DEFAULT now(),
    updated_at           timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT ledger_journals_campus_fk
        FOREIGN KEY (tenant_id, campus_id) REFERENCES public.campuses(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT ledger_journals_ay_fk
        FOREIGN KEY (tenant_id, academic_year_id) REFERENCES public.academic_years(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT ledger_journals_reverses_fk
        FOREIGN KEY (tenant_id, reverses_journal_id) REFERENCES public.ledger_journals(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT ledger_journals_no_self_reverse_chk CHECK (reverses_journal_id IS DISTINCT FROM id),
    CONSTRAINT ledger_journals_posted_at_chk       CHECK (status <> 'POSTED' OR posted_at IS NOT NULL),
    CONSTRAINT ledger_journals_tenant_id_uq        UNIQUE (tenant_id, id),
    CONSTRAINT ledger_journals_idempotency_uq      UNIQUE (tenant_id, idempotency_key)
);

CREATE UNIQUE INDEX ledger_journals_no_uq
    ON public.ledger_journals (tenant_id, journal_no)
    WHERE journal_no IS NOT NULL;

-- Prevent double-reversal of the same journal
CREATE UNIQUE INDEX ledger_journals_reverses_uq
    ON public.ledger_journals (tenant_id, reverses_journal_id)
    WHERE reverses_journal_id IS NOT NULL;

CREATE INDEX ledger_journals_tenant_fy_idx     ON public.ledger_journals (tenant_id, financial_year, entry_date);
CREATE INDEX ledger_journals_tenant_campus_idx ON public.ledger_journals (tenant_id, campus_id) WHERE campus_id IS NOT NULL;

CREATE TABLE public.ledger_entries (
    id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid        NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
    journal_id    uuid        NOT NULL,
    account_id    uuid        NOT NULL,
    line_no       integer     NOT NULL CHECK (line_no >= 1),
    -- Minor units (bigint paise)
    debit_paise   bigint      NOT NULL DEFAULT 0 CHECK (debit_paise >= 0),
    credit_paise  bigint      NOT NULL DEFAULT 0 CHECK (credit_paise >= 0),
    memo          text,
    student_id    uuid,
    staff_id      uuid,
    created_at    timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT ledger_entries_one_sided_chk CHECK (
        (debit_paise > 0 AND credit_paise = 0)
        OR (credit_paise > 0 AND debit_paise = 0)
    ),
    CONSTRAINT ledger_entries_journal_line_uq UNIQUE (journal_id, line_no),
    CONSTRAINT ledger_entries_journal_fk
        FOREIGN KEY (tenant_id, journal_id) REFERENCES public.ledger_journals(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT ledger_entries_account_fk
        FOREIGN KEY (tenant_id, account_id) REFERENCES public.ledger_accounts(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT ledger_entries_student_fk
        FOREIGN KEY (tenant_id, student_id) REFERENCES public.students(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT ledger_entries_staff_fk
        FOREIGN KEY (tenant_id, staff_id) REFERENCES public.staff(tenant_id, id) ON DELETE RESTRICT
);

CREATE INDEX ledger_entries_tenant_account_idx ON public.ledger_entries (tenant_id, account_id);
CREATE INDEX ledger_entries_journal_idx        ON public.ledger_entries (journal_id);

-- Derived view exposing effective_status = 'REVERSED' without mutating POSTED rows.
CREATE OR REPLACE VIEW public.ledger_journals_with_state
WITH (security_invoker = true)
AS
SELECT
    j.*,
    r.id AS reversed_by_journal_id,
    CASE
        WHEN r.id IS NOT NULL THEN 'REVERSED'
        ELSE j.status
    END AS effective_status
FROM public.ledger_journals j
LEFT JOIN public.ledger_journals r
    ON r.tenant_id = j.tenant_id
   AND r.reverses_journal_id = j.id
   AND r.status = 'POSTED';

-- =============================================================================
-- 4. Transactional Outbox & Audit Tables
-- =============================================================================

CREATE TABLE public.outbox_events (
    id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        uuid        NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
    campus_id        uuid,
    event_type       text        NOT NULL CHECK (btrim(event_type) <> ''),
    aggregate_type   text        NOT NULL CHECK (btrim(aggregate_type) <> ''),
    aggregate_id     uuid        NOT NULL,
    payload          jsonb       NOT NULL,
    idempotency_key  text        NOT NULL CHECK (btrim(idempotency_key) <> ''),
    status           text        NOT NULL DEFAULT 'PENDING'
                                 CHECK (status IN ('PENDING', 'PROCESSING', 'PROCESSED', 'FAILED', 'DEAD_LETTER')),
    attempts         integer     NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    max_attempts     integer     NOT NULL DEFAULT 10 CHECK (max_attempts >= 1),
    last_error       text,
    next_attempt_at  timestamptz NOT NULL DEFAULT now(),
    locked_at        timestamptz,
    locked_by        text,
    processed_at     timestamptz,
    created_at       timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT outbox_events_campus_fk
        FOREIGN KEY (tenant_id, campus_id) REFERENCES public.campuses(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT outbox_events_idempotency_uq UNIQUE (tenant_id, idempotency_key)
);

-- Supports FOR UPDATE SKIP LOCKED polling worker
CREATE INDEX outbox_events_poll_idx
    ON public.outbox_events (next_attempt_at, created_at)
    WHERE status IN ('PENDING', 'FAILED');

CREATE INDEX outbox_events_tenant_type_idx ON public.outbox_events (tenant_id, event_type, created_at DESC);

-- Tenant-scoped domain mutations & denied intra-tenant RBAC checks (append-only)
CREATE TABLE public.audit_logs (
    id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        uuid        NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
    campus_id        uuid,
    actor_user_id    uuid,
    actor_role_code  text,
    action           text        NOT NULL CHECK (btrim(action) <> ''),
    outcome          text        NOT NULL DEFAULT 'ALLOWED' CHECK (outcome IN ('ALLOWED', 'DENIED')),
    resource_type    text        NOT NULL CHECK (btrim(resource_type) <> ''),
    resource_id      text,
    before_state     jsonb,
    after_state      jsonb,
    metadata         jsonb,
    request_id       text,
    client_ip        inet,
    created_at       timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT audit_logs_campus_fk
        FOREIGN KEY (tenant_id, campus_id) REFERENCES public.campuses(tenant_id, id) ON DELETE RESTRICT
);

CREATE INDEX audit_logs_tenant_created_idx ON public.audit_logs (tenant_id, created_at DESC);
CREATE INDEX audit_logs_resource_idx       ON public.audit_logs (tenant_id, resource_type, resource_id);

-- Cross-tenant probes and auth failures (NO FK on claimed_tenant_id — never fabricate a target tenant_id)
CREATE TABLE public.security_audit_events (
    id                 uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    actor_user_id      uuid,
    claimed_tenant_id  uuid,
    claimed_campus_id  uuid,
    resource_type      text        NOT NULL CHECK (btrim(resource_type) <> ''),
    resource_id        text,
    reason             text        NOT NULL CHECK (btrim(reason) <> ''),
    request_id         text,
    client_ip          inet,
    metadata           jsonb,
    created_at         timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX security_audit_events_created_idx ON public.security_audit_events (created_at DESC);
CREATE INDEX security_audit_events_actor_idx   ON public.security_audit_events (actor_user_id, created_at DESC)
    WHERE actor_user_id IS NOT NULL;

-- =============================================================================
-- 5. Triggers & Integrity Functions
-- =============================================================================

CREATE OR REPLACE FUNCTION app.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    NEW.updated_at := now();
    RETURN NEW;
END;
$$;

CREATE TRIGGER tenants_set_updated_at            BEFORE UPDATE ON public.tenants            FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
CREATE TRIGGER campuses_set_updated_at           BEFORE UPDATE ON public.campuses           FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
CREATE TRIGGER academic_years_set_updated_at     BEFORE UPDATE ON public.academic_years     FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
CREATE TRIGGER profiles_set_updated_at           BEFORE UPDATE ON public.profiles           FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
CREATE TRIGGER tenant_memberships_set_updated_at BEFORE UPDATE ON public.tenant_memberships FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
CREATE TRIGGER students_set_updated_at           BEFORE UPDATE ON public.students           FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
CREATE TRIGGER staff_set_updated_at              BEFORE UPDATE ON public.staff              FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
CREATE TRIGGER ledger_journals_set_updated_at    BEFORE UPDATE ON public.ledger_journals    FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- Ensure every campus_id listed in tenant_memberships.campus_ids belongs to NEW.tenant_id
CREATE OR REPLACE FUNCTION app.validate_membership_campus_ids()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_invalid_count integer;
BEGIN
    IF NEW.campus_ids IS NULL OR cardinality(NEW.campus_ids) = 0 THEN
        RETURN NEW;
    END IF;

    SELECT count(*)
      INTO v_invalid_count
      FROM unnest(NEW.campus_ids) AS cid
     WHERE NOT EXISTS (
         SELECT 1
           FROM public.campuses c
          WHERE c.id = cid
            AND c.tenant_id = NEW.tenant_id
     );

    IF v_invalid_count > 0 THEN
        RAISE EXCEPTION 'tenant_memberships.campus_ids contains campus ID(s) outside tenant %', NEW.tenant_id
            USING ERRCODE = 'foreign_key_violation';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER tenant_memberships_validate_campuses
    BEFORE INSERT OR UPDATE OF tenant_id, campus_ids ON public.tenant_memberships
    FOR EACH ROW EXECUTE FUNCTION app.validate_membership_campus_ids();

-- Enforce contiguous Indian FY format (e.g., '2026-27' valid, '2026-29' rejected)
CREATE OR REPLACE FUNCTION app.validate_financial_year()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_start_yr integer := substr(NEW.financial_year, 1, 4)::integer;
    v_end_yr   integer := substr(NEW.financial_year, 6, 2)::integer;
BEGIN
    IF ((v_start_yr + 1) % 100) <> v_end_yr THEN
        RAISE EXCEPTION 'Invalid financial_year %, expected consecutive Apr-Mar span', NEW.financial_year
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER ledger_journals_validate_fy
    BEFORE INSERT OR UPDATE OF financial_year ON public.ledger_journals
    FOR EACH ROW EXECUTE FUNCTION app.validate_financial_year();

-- Immutability for posted ledger_journals + guard on reversing only POSTED journals
CREATE OR REPLACE FUNCTION app.enforce_ledger_journal_immutability()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_orig_status text;
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF OLD.status = 'POSTED' THEN
            RAISE EXCEPTION 'POSTED ledger_journals cannot be deleted (id=%); insert a reversing journal', OLD.id
                USING ERRCODE = 'raise_exception';
        END IF;
        RETURN OLD;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF OLD.status = 'POSTED' THEN
            RAISE EXCEPTION 'POSTED ledger_journals are immutable (id=%); insert a reversing journal', OLD.id
                USING ERRCODE = 'raise_exception';
        END IF;
        IF NEW.tenant_id <> OLD.tenant_id OR NEW.idempotency_key <> OLD.idempotency_key THEN
            RAISE EXCEPTION 'ledger_journals tenant_id and idempotency_key cannot be changed'
                USING ERRCODE = 'raise_exception';
        END IF;
    END IF;

    IF NEW.reverses_journal_id IS NOT NULL THEN
        SELECT status INTO v_orig_status
          FROM public.ledger_journals
         WHERE id = NEW.reverses_journal_id
           AND tenant_id = NEW.tenant_id;

        IF v_orig_status IS DISTINCT FROM 'POSTED' THEN
            RAISE EXCEPTION 'reverses_journal_id (%) must reference a POSTED journal', NEW.reverses_journal_id
                USING ERRCODE = 'check_violation';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER ledger_journals_immutability
    BEFORE INSERT OR UPDATE OR DELETE ON public.ledger_journals
    FOR EACH ROW EXECUTE FUNCTION app.enforce_ledger_journal_immutability();

-- Immutability for ledger_entries belonging to POSTED journals
CREATE OR REPLACE FUNCTION app.enforce_ledger_entry_immutability()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_status       text;
    v_created_txid xid8;
BEGIN
    IF TG_OP = 'INSERT' THEN
        SELECT status, created_txid
          INTO v_status, v_created_txid
          FROM public.ledger_journals
         WHERE id = NEW.journal_id
           AND tenant_id = NEW.tenant_id;

        -- Allow inserting entries into DRAFT journals, OR into a POSTED journal
        -- strictly within the same transaction that created that journal.
        IF v_status = 'POSTED' AND v_created_txid <> pg_current_xact_id() THEN
            RAISE EXCEPTION 'Cannot insert entries into an already-POSTED ledger_journal (id=%)', NEW.journal_id
                USING ERRCODE = 'raise_exception';
        END IF;
        RETURN NEW;
    END IF;

    -- UPDATE or DELETE: check the existing row's parent journal
    SELECT status
      INTO v_status
      FROM public.ledger_journals
     WHERE id = OLD.journal_id
       AND tenant_id = OLD.tenant_id;

    IF v_status = 'POSTED' THEN
        RAISE EXCEPTION 'Cannot % ledger_entries on a POSTED ledger_journal (journal_id=%)', TG_OP, OLD.journal_id
            USING ERRCODE = 'raise_exception';
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF NEW.journal_id <> OLD.journal_id OR NEW.tenant_id <> OLD.tenant_id THEN
            RAISE EXCEPTION 'Cannot move ledger_entries across journals or tenants'
                USING ERRCODE = 'raise_exception';
        END IF;
        RETURN NEW;
    END IF;

    RETURN OLD;
END;
$$;

CREATE TRIGGER ledger_entries_immutability
    BEFORE INSERT OR UPDATE OR DELETE ON public.ledger_entries
    FOR EACH ROW EXECUTE FUNCTION app.enforce_ledger_entry_immutability();

-- Deferred double-entry balance check whenever a journal is POSTED (direct or DRAFT -> POSTED)
CREATE OR REPLACE FUNCTION app.verify_posted_journal_balanced()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_count        integer;
    v_total_debit  bigint;
    v_total_credit bigint;
BEGIN
    IF NEW.status <> 'POSTED' THEN
        RETURN NULL;
    END IF;

    SELECT count(*), coalesce(sum(debit_paise), 0), coalesce(sum(credit_paise), 0)
      INTO v_count, v_total_debit, v_total_credit
      FROM public.ledger_entries
     WHERE journal_id = NEW.id
       AND tenant_id = NEW.tenant_id;

    IF v_count < 2 THEN
        RAISE EXCEPTION 'POSTED ledger_journal (%) must contain at least 2 entries (found %)', NEW.id, v_count
            USING ERRCODE = 'check_violation';
    END IF;

    IF v_total_debit = 0 OR v_total_debit <> v_total_credit THEN
        RAISE EXCEPTION 'POSTED ledger_journal (%) is unbalanced: debit_paise=% credit_paise=%',
            NEW.id, v_total_debit, v_total_credit
            USING ERRCODE = 'check_violation';
    END IF;

    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER ledger_journals_balanced_chk
    AFTER INSERT OR UPDATE OF status ON public.ledger_journals
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION app.verify_posted_journal_balanced();

-- Unconditional append-only enforcement for audit_logs and security_audit_events
CREATE OR REPLACE FUNCTION app.enforce_append_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    RAISE EXCEPTION 'Table %.% is strictly append-only; % is forbidden', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
        USING ERRCODE = 'raise_exception';
END;
$$;

CREATE TRIGGER audit_logs_append_only
    BEFORE UPDATE OR DELETE ON public.audit_logs
    FOR EACH ROW EXECUTE FUNCTION app.enforce_append_only();

CREATE TRIGGER security_audit_events_append_only
    BEFORE UPDATE OR DELETE ON public.security_audit_events
    FOR EACH ROW EXECUTE FUNCTION app.enforce_append_only();

-- =============================================================================
-- 6. RLS Helper Functions (SECURITY DEFINER, Pinned search_path)
-- =============================================================================

CREATE OR REPLACE FUNCTION app.is_member(p_tenant_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
    SELECT EXISTS (
        SELECT 1
          FROM public.tenant_memberships tm
         WHERE tm.tenant_id = p_tenant_id
           AND tm.user_id = auth.uid()
           AND tm.status = 'ACTIVE'
    );
$$;

CREATE OR REPLACE FUNCTION app.has_role(p_tenant_id uuid, p_roles text[])
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
    SELECT EXISTS (
        SELECT 1
          FROM public.tenant_memberships tm
         WHERE tm.tenant_id = p_tenant_id
           AND tm.user_id = auth.uid()
           AND tm.status = 'ACTIVE'
           AND tm.role_code = ANY(p_roles)
    );
$$;

CREATE OR REPLACE FUNCTION app.has_campus_access(p_tenant_id uuid, p_campus_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
    SELECT EXISTS (
        SELECT 1
          FROM public.tenant_memberships tm
         WHERE tm.tenant_id = p_tenant_id
           AND tm.user_id = auth.uid()
           AND tm.status = 'ACTIVE'
           AND (
               tm.campus_ids IS NULL
               OR cardinality(tm.campus_ids) = 0
               OR p_campus_id = ANY(tm.campus_ids)
           )
    );
$$;

CREATE OR REPLACE FUNCTION app.has_campus_role(p_tenant_id uuid, p_campus_id uuid, p_roles text[])
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
    SELECT EXISTS (
        SELECT 1
          FROM public.tenant_memberships tm
         WHERE tm.tenant_id = p_tenant_id
           AND tm.user_id = auth.uid()
           AND tm.status = 'ACTIVE'
           AND tm.role_code = ANY(p_roles)
           AND (
               tm.campus_ids IS NULL
               OR cardinality(tm.campus_ids) = 0
               OR p_campus_id = ANY(tm.campus_ids)
           )
    );
$$;

CREATE OR REPLACE FUNCTION app.can_admin_view_profile(p_target_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
    SELECT EXISTS (
        SELECT 1
          FROM public.tenant_memberships caller
          JOIN public.tenant_memberships target
            ON target.tenant_id = caller.tenant_id
         WHERE caller.user_id = auth.uid()
           AND caller.status = 'ACTIVE'
           AND caller.role_code IN ('SYSTEM_ADMIN', 'TRUST_CFO', 'CAMPUS_PRINCIPAL', 'HR_ADMIN')
           AND target.user_id = p_target_user_id
    );
$$;

REVOKE ALL ON FUNCTION app.is_member(uuid)                         FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION app.has_role(uuid, text[])                  FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION app.has_campus_access(uuid, uuid)           FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION app.has_campus_role(uuid, uuid, text[])     FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION app.can_admin_view_profile(uuid)            FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION app.is_member(uuid)                      TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION app.has_role(uuid, text[])               TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION app.has_campus_access(uuid, uuid)        TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION app.has_campus_role(uuid, uuid, text[])  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION app.can_admin_view_profile(uuid)         TO authenticated, service_role;

-- =============================================================================
-- 7. Table Privileges (Defense-in-Depth Alongside RLS)
-- =============================================================================

REVOKE ALL ON
    public.tenants,
    public.campuses,
    public.academic_years,
    public.profiles,
    public.tenant_memberships,
    public.students,
    public.staff,
    public.ledger_accounts,
    public.ledger_journals,
    public.ledger_entries,
    public.ledger_journals_with_state,
    public.outbox_events,
    public.audit_logs,
    public.security_audit_events
FROM PUBLIC, anon, authenticated;

GRANT SELECT ON
    public.tenants,
    public.campuses,
    public.academic_years,
    public.profiles,
    public.tenant_memberships,
    public.students,
    public.staff,
    public.ledger_accounts,
    public.ledger_journals,
    public.ledger_entries,
    public.ledger_journals_with_state,
    public.audit_logs
TO authenticated;

GRANT UPDATE (full_name, phone, preferred_locale, avatar_path) ON public.profiles TO authenticated;

GRANT ALL ON
    public.tenants,
    public.campuses,
    public.academic_years,
    public.profiles,
    public.tenant_memberships,
    public.students,
    public.staff,
    public.ledger_accounts,
    public.ledger_journals,
    public.ledger_entries,
    public.ledger_journals_with_state,
    public.outbox_events,
    public.audit_logs,
    public.security_audit_events
TO service_role;

-- =============================================================================
-- 8. Row-Level Security Policies
-- =============================================================================

ALTER TABLE public.tenants               ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.campuses              ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.academic_years        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles              ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_memberships    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.students              ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.staff                 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ledger_accounts       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ledger_journals       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ledger_entries        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.outbox_events         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.security_audit_events ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.tenants               FORCE ROW LEVEL SECURITY;
ALTER TABLE public.campuses              FORCE ROW LEVEL SECURITY;
ALTER TABLE public.academic_years        FORCE ROW LEVEL SECURITY;
ALTER TABLE public.profiles              FORCE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_memberships    FORCE ROW LEVEL SECURITY;
ALTER TABLE public.students              FORCE ROW LEVEL SECURITY;
ALTER TABLE public.staff                 FORCE ROW LEVEL SECURITY;
ALTER TABLE public.ledger_accounts       FORCE ROW LEVEL SECURITY;
ALTER TABLE public.ledger_journals       FORCE ROW LEVEL SECURITY;
ALTER TABLE public.ledger_entries        FORCE ROW LEVEL SECURITY;
ALTER TABLE public.outbox_events         FORCE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs            FORCE ROW LEVEL SECURITY;
ALTER TABLE public.security_audit_events FORCE ROW LEVEL SECURITY;

-- tenants: active members see only their tenant(s)
CREATE POLICY tenants_select_member
    ON public.tenants
    FOR SELECT
    TO authenticated
    USING (app.is_member(id));

-- campuses: active members see only campuses permitted by campus_ids (empty/null = all in tenant)
CREATE POLICY campuses_select_scoped
    ON public.campuses
    FOR SELECT
    TO authenticated
    USING (app.has_campus_access(tenant_id, id));

-- academic_years: active members see their tenant's academic years
CREATE POLICY academic_years_select_member
    ON public.academic_years
    FOR SELECT
    TO authenticated
    USING (app.is_member(tenant_id));

-- profiles: users read/update their own profile; tenant leadership reads members in same tenant
CREATE POLICY profiles_select_self_or_admin
    ON public.profiles
    FOR SELECT
    TO authenticated
    USING (id = auth.uid() OR app.can_admin_view_profile(id));

CREATE POLICY profiles_update_self
    ON public.profiles
    FOR UPDATE
    TO authenticated
    USING (id = auth.uid())
    WITH CHECK (id = auth.uid());

-- tenant_memberships: self-read or SYSTEM_ADMIN / TRUST_CFO within same tenant; writes server-side only
CREATE POLICY tenant_memberships_select_self_or_admin
    ON public.tenant_memberships
    FOR SELECT
    TO authenticated
    USING (
        user_id = auth.uid()
        OR app.has_role(tenant_id, ARRAY['SYSTEM_ADMIN', 'TRUST_CFO'])
    );

-- students: scoped campus staff roles, linked parent, or student self; writes server-side only
CREATE POLICY students_select_scoped
    ON public.students
    FOR SELECT
    TO authenticated
    USING (
        app.has_campus_role(
            tenant_id,
            campus_id,
            ARRAY[
                'SYSTEM_ADMIN',
                'TRUST_CFO',
                'CAMPUS_PRINCIPAL',
                'ACADEMIC_COORDINATOR',
                'BURSAR',
                'HR_ADMIN',
                'TEACHER',
                'GATE_SECURITY'
            ]
        )
        OR (guardian_user_id = auth.uid() AND app.is_member(tenant_id))
        OR (user_id = auth.uid() AND app.is_member(tenant_id))
    );

-- staff: scoped HR/leadership/finance roles or staff self; writes server-side only
CREATE POLICY staff_select_scoped
    ON public.staff
    FOR SELECT
    TO authenticated
    USING (
        app.has_campus_role(
            tenant_id,
            campus_id,
            ARRAY[
                'SYSTEM_ADMIN',
                'TRUST_CFO',
                'CAMPUS_PRINCIPAL',
                'ACADEMIC_COORDINATOR',
                'BURSAR',
                'HR_ADMIN'
            ]
        )
        OR (user_id = auth.uid() AND app.is_member(tenant_id))
    );

-- ledger_accounts: finance & leadership roles within tenant
CREATE POLICY ledger_accounts_select_finance
    ON public.ledger_accounts
    FOR SELECT
    TO authenticated
    USING (
        app.has_role(tenant_id, ARRAY['SYSTEM_ADMIN', 'TRUST_CFO', 'CAMPUS_PRINCIPAL', 'BURSAR'])
    );

-- ledger_journals: trust-level (campus_id IS NULL) journals are visible only to
-- SYSTEM_ADMIN / TRUST_CFO (or all-campus HQ BURSAR); campus-scoped roles see
-- only journals for their permitted campus(es).
CREATE POLICY ledger_journals_select_finance
    ON public.ledger_journals
    FOR SELECT
    TO authenticated
    USING (
        (
            campus_id IS NULL
            AND (
                app.has_role(tenant_id, ARRAY['SYSTEM_ADMIN', 'TRUST_CFO'])
                OR app.has_campus_role(tenant_id, NULL, ARRAY['BURSAR'])
            )
        )
        OR (
            campus_id IS NOT NULL
            AND app.has_campus_role(
                tenant_id,
                campus_id,
                ARRAY['SYSTEM_ADMIN', 'TRUST_CFO', 'CAMPUS_PRINCIPAL', 'BURSAR']
            )
        )
    );

-- ledger_entries: inherits visibility of its parent ledger_journal
CREATE POLICY ledger_entries_select_finance
    ON public.ledger_entries
    FOR SELECT
    TO authenticated
    USING (
        EXISTS (
            SELECT 1
              FROM public.ledger_journals j
             WHERE j.id = ledger_entries.journal_id
               AND j.tenant_id = ledger_entries.tenant_id
        )
    );

-- audit_logs: SYSTEM_ADMIN / TRUST_CFO see tenant logs; CAMPUS_PRINCIPAL sees campus-scoped logs only
CREATE POLICY audit_logs_select_admin
    ON public.audit_logs
    FOR SELECT
    TO authenticated
    USING (
        app.has_role(tenant_id, ARRAY['SYSTEM_ADMIN', 'TRUST_CFO'])
        OR (
            campus_id IS NOT NULL
            AND app.has_campus_role(tenant_id, campus_id, ARRAY['CAMPUS_PRINCIPAL'])
        )
    );

-- outbox_events and security_audit_events intentionally have NO policies for
-- `anon` or `authenticated` — all access is denied except service_role/workers.

COMMIT;
