-- =============================================================================
-- Migration 003: Slice 2 — Fee Receipts, Gapless FY Sequence & Razorpay Webhooks
-- =============================================================================
-- Enforces:
--   1. Gapless per-tenant, per-campus, per-FY receipt numbering:
--        {CAMPUS_CODE}/{FY}/RCT/{SEQ}  (row-locked counter inside caller tx)
--   2. All money stored as integer minor units (bigint paise).
--   3. payment_webhook_events enforces unique (provider, event_id) idempotency.
--   4. Forced RLS on all tables (service-role/worker only for webhooks/counters).
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Gapless Receipt Counter (per tenant, campus, financial year)
-- -----------------------------------------------------------------------------
CREATE TABLE public.receipt_counters (
    tenant_id       uuid    NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
    campus_id       uuid    NOT NULL,
    financial_year  text    NOT NULL CHECK (financial_year ~ '^[0-9]{4}-[0-9]{2}$'),
    last_seq        integer NOT NULL DEFAULT 0 CHECK (last_seq >= 0),
    updated_at      timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, campus_id, financial_year),
    CONSTRAINT receipt_counters_campus_fk
        FOREIGN KEY (tenant_id, campus_id) REFERENCES public.campuses(tenant_id, id) ON DELETE RESTRICT
);

-- Atomic gapless generator (call inside the same tx that inserts fee_receipts)
CREATE OR REPLACE FUNCTION app.next_receipt_no(
    p_tenant_id      uuid,
    p_campus_id      uuid,
    p_financial_year text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_campus_code text;
    v_next_seq    integer;
BEGIN
    SELECT code INTO v_campus_code
      FROM public.campuses
     WHERE tenant_id = p_tenant_id AND id = p_campus_id;

    IF v_campus_code IS NULL THEN
        RAISE EXCEPTION 'Campus % not found in tenant %', p_campus_id, p_tenant_id
            USING ERRCODE = 'foreign_key_violation';
    END IF;

    INSERT INTO public.receipt_counters (tenant_id, campus_id, financial_year, last_seq)
    VALUES (p_tenant_id, p_campus_id, p_financial_year, 1)
    ON CONFLICT (tenant_id, campus_id, financial_year)
    DO UPDATE SET last_seq = public.receipt_counters.last_seq + 1,
                  updated_at = now()
    RETURNING last_seq INTO v_next_seq;

    RETURN v_campus_code || '/' || p_financial_year || '/RCT/' || lpad(v_next_seq::text, 4, '0');
END;
$$;

REVOKE ALL ON FUNCTION app.next_receipt_no(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app.next_receipt_no(uuid, uuid, text) TO service_role;

-- -----------------------------------------------------------------------------
-- 2. Fee Receipts (linked to immutable ledger_journals)
-- -----------------------------------------------------------------------------
CREATE TABLE public.fee_receipts (
    id                 uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id          uuid        NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
    campus_id          uuid        NOT NULL,
    academic_year_id   uuid,
    financial_year     text        NOT NULL CHECK (financial_year ~ '^[0-9]{4}-[0-9]{2}$'),
    receipt_no         text        NOT NULL CHECK (btrim(receipt_no) <> ''),
    student_id         uuid,
    -- JSON array: [{"head":"TUITION","label":"Tuition","amount_paise":4500000}, ...]
    fee_heads          jsonb       NOT NULL DEFAULT '[]'::jsonb,
    payment_mode       text        NOT NULL CHECK (payment_mode IN ('RAZORPAY_UPI', 'RAZORPAY_CARD', 'NEFT_UTR', 'CHEQUE', 'CASH')),
    settlement_status  text        NOT NULL DEFAULT 'PENDING_TRANSIT'
                                   CHECK (settlement_status IN ('SETTLED', 'PENDING_TRANSIT', 'SUSPENSE_UNMAPPED', 'FAILED')),
    amount_paise       bigint      NOT NULL CHECK (amount_paise > 0),
    gateway_payment_id text,
    utr_ref            text,
    suspense_reason    text,
    journal_id         uuid,
    receipt_date       date        NOT NULL DEFAULT CURRENT_DATE,
    version            integer     NOT NULL DEFAULT 1 CHECK (version >= 1),
    created_at         timestamptz NOT NULL DEFAULT now(),
    updated_at         timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT fee_receipts_campus_fk
        FOREIGN KEY (tenant_id, campus_id) REFERENCES public.campuses(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT fee_receipts_ay_fk
        FOREIGN KEY (tenant_id, academic_year_id) REFERENCES public.academic_years(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT fee_receipts_student_fk
        FOREIGN KEY (tenant_id, student_id) REFERENCES public.students(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT fee_receipts_journal_fk
        FOREIGN KEY (tenant_id, journal_id) REFERENCES public.ledger_journals(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT fee_receipts_tenant_no_uq UNIQUE (tenant_id, receipt_no),
    CONSTRAINT fee_receipts_tenant_id_uq UNIQUE (tenant_id, id)
);

CREATE INDEX fee_receipts_tenant_status_idx ON public.fee_receipts (tenant_id, campus_id, settlement_status, receipt_date DESC);
CREATE UNIQUE INDEX fee_receipts_gateway_pay_uq
    ON public.fee_receipts (tenant_id, gateway_payment_id)
    WHERE gateway_payment_id IS NOT NULL;

CREATE TRIGGER fee_receipts_set_updated_at
    BEFORE UPDATE ON public.fee_receipts
    FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- -----------------------------------------------------------------------------
-- 3. Payment Webhook Events (Signature-Verified & Idempotent)
-- -----------------------------------------------------------------------------
CREATE TABLE public.payment_webhook_events (
    id                      uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id               uuid        REFERENCES public.tenants(id) ON DELETE RESTRICT,
    campus_id               uuid,
    provider                text        NOT NULL DEFAULT 'RAZORPAY' CHECK (provider IN ('RAZORPAY', 'NEFT_FEED')),
    event_id                text        NOT NULL CHECK (btrim(event_id) <> ''),
    event_type              text        NOT NULL CHECK (btrim(event_type) <> ''),
    signature_verified      boolean     NOT NULL DEFAULT false,
    signature_masked        text,
    duplicate_replay_count  integer     NOT NULL DEFAULT 0 CHECK (duplicate_replay_count >= 0),
    processing_status       text        NOT NULL DEFAULT 'ACCEPTED'
                                        CHECK (processing_status IN ('ACCEPTED', 'PROCESSED', 'DUPLICATE_IGNORED', 'SUSPENSE', 'FAILED')),
    amount_paise            bigint      NOT NULL DEFAULT 0 CHECK (amount_paise >= 0),
    receipt_id              uuid,
    journal_id              uuid,
    payload_redacted        jsonb       NOT NULL,
    error_message           text,
    received_at             timestamptz NOT NULL DEFAULT now(),
    processed_at            timestamptz,
    CONSTRAINT payment_webhook_events_provider_event_uq UNIQUE (provider, event_id),
    CONSTRAINT payment_webhook_events_campus_fk
        FOREIGN KEY (tenant_id, campus_id) REFERENCES public.campuses(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT payment_webhook_events_receipt_fk
        FOREIGN KEY (tenant_id, receipt_id) REFERENCES public.fee_receipts(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT payment_webhook_events_journal_fk
        FOREIGN KEY (tenant_id, journal_id) REFERENCES public.ledger_journals(tenant_id, id) ON DELETE RESTRICT
);

CREATE INDEX payment_webhook_events_tenant_idx ON public.payment_webhook_events (tenant_id, processing_status, received_at DESC);

-- -----------------------------------------------------------------------------
-- 4. Privileges & Forced RLS
-- -----------------------------------------------------------------------------
REVOKE ALL ON
    public.receipt_counters,
    public.fee_receipts,
    public.payment_webhook_events
FROM PUBLIC, anon, authenticated;

GRANT SELECT ON public.fee_receipts TO authenticated;

GRANT ALL ON
    public.receipt_counters,
    public.fee_receipts,
    public.payment_webhook_events
TO service_role;

ALTER TABLE public.receipt_counters       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fee_receipts           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_webhook_events ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.receipt_counters       FORCE ROW LEVEL SECURITY;
ALTER TABLE public.fee_receipts           FORCE ROW LEVEL SECURITY;
ALTER TABLE public.payment_webhook_events FORCE ROW LEVEL SECURITY;

CREATE POLICY fee_receipts_select_scoped
    ON public.fee_receipts
    FOR SELECT
    TO authenticated
    USING (
        app.has_campus_role(
            tenant_id,
            campus_id,
            ARRAY['SYSTEM_ADMIN', 'TRUST_CFO', 'CAMPUS_PRINCIPAL', 'BURSAR']
        )
        OR (
            student_id IS NOT NULL
            AND EXISTS (
                SELECT 1
                  FROM public.students s
                 WHERE s.id = fee_receipts.student_id
                   AND s.tenant_id = fee_receipts.tenant_id
                   AND (s.guardian_user_id = auth.uid() OR s.user_id = auth.uid())
            )
        )
    );

-- receipt_counters and payment_webhook_events intentionally expose NO client policies.

COMMIT;
