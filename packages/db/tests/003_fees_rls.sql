-- =============================================================================
-- pgTAP Tests for Migration 003: Gapless Receipts, Webhook Idempotency & RLS
-- =============================================================================
BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap;

SELECT plan(8);

DO $$
DECLARE
    t_a   constant uuid := '81000000-0000-0000-0000-000000000001';
    t_b   constant uuid := '81000000-0000-0000-0000-000000000002';
    c_a1  constant uuid := '82000000-0000-0000-0000-0000000000a1';
    c_b1  constant uuid := '82000000-0000-0000-0000-0000000000b1';
    u_a   constant uuid := '84000000-0000-0000-0000-000000000001';
    u_b   constant uuid := '84000000-0000-0000-0000-000000000002';
    r1    text;
    r2    text;
BEGIN
    INSERT INTO public.tenants (id, slug, name) VALUES
        (t_a, 'fees-a', 'Fees Trust A'),
        (t_b, 'fees-b', 'Fees Trust B');
    INSERT INTO public.campuses (id, tenant_id, code, name, state_code) VALUES
        (c_a1, t_a, 'BLRA', 'Bengaluru A', 'KA'),
        (c_b1, t_b, 'BLRB', 'Bengaluru B', 'KA');
    INSERT INTO auth.users (id, email) VALUES
        (u_a, 'cfo@feesa.test'),
        (u_b, 'cfo@feesb.test');
    INSERT INTO public.tenant_memberships (tenant_id, user_id, role_code, status, campus_ids) VALUES
        (t_a, u_a, 'TRUST_CFO', 'ACTIVE', NULL),
        (t_b, u_b, 'TRUST_CFO', 'ACTIVE', NULL);

    r1 := app.next_receipt_no(t_a, c_a1, '2026-27');
    r2 := app.next_receipt_no(t_a, c_a1, '2026-27');

    INSERT INTO public.fee_receipts (tenant_id, campus_id, financial_year, receipt_no, payment_mode, settlement_status, amount_paise, gateway_payment_id)
    VALUES
        (t_a, c_a1, '2026-27', r1, 'RAZORPAY_UPI', 'SETTLED', 5420000, 'pay_test_a1'),
        (t_a, c_a1, '2026-27', r2, 'RAZORPAY_CARD', 'PENDING_TRANSIT', 4680000, 'pay_test_a2'),
        (t_b, c_b1, '2026-27', app.next_receipt_no(t_b, c_b1, '2026-27'), 'NEFT_UTR', 'SUSPENSE_UNMAPPED', 4800000, NULL);

    INSERT INTO public.payment_webhook_events (tenant_id, campus_id, provider, event_id, event_type, signature_verified, processing_status, amount_paise, payload_redacted)
    VALUES (t_a, c_a1, 'RAZORPAY', 'evt_test_001', 'payment.captured', true, 'PROCESSED', 5420000, '{"entity":"payment","id":"pay_test_a1"}'::jsonb);
END;
$$;

-- 1. Gapless receipt format
SELECT is(
    (SELECT receipt_no FROM public.fee_receipts WHERE gateway_payment_id = 'pay_test_a1'),
    'BLRA/2026-27/RCT/0001',
    'First receipt follows gapless {CAMPUS_CODE}/{FY}/RCT/{SEQ} format'
);

-- 2. Second sequence increments atomically without gap
SELECT is(
    (SELECT receipt_no FROM public.fee_receipts WHERE gateway_payment_id = 'pay_test_a2'),
    'BLRA/2026-27/RCT/0002',
    'Second receipt increments monotonically to 0002'
);

-- 3. Duplicate webhook event_id rejected
SELECT throws_ok(
    $$INSERT INTO public.payment_webhook_events (provider, event_id, event_type, payload_redacted)
      VALUES ('RAZORPAY', 'evt_test_001', 'payment.captured', '{}'::jsonb)$$,
    '23505', NULL, 'Duplicate Razorpay event_id is rejected by unique constraint'
);

-- 4. Duplicate gateway_payment_id in same tenant rejected
SELECT throws_ok(
    $$INSERT INTO public.fee_receipts (tenant_id, campus_id, financial_year, receipt_no, payment_mode, amount_paise, gateway_payment_id)
      VALUES ('81000000-0000-0000-0000-000000000001', '82000000-0000-0000-0000-0000000000a1', '2026-27', 'BLRA/2026-27/RCT/9999', 'RAZORPAY_UPI', 100, 'pay_test_a1')$$,
    '23505', NULL, 'Duplicate gateway_payment_id in same tenant is rejected'
);

-- 5-8. RLS isolation & privilege boundaries
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"84000000-0000-0000-0000-000000000002","role":"authenticated"}', true);
SELECT is((SELECT count(*)::int FROM public.fee_receipts), 1, 'Tenant B CFO sees only Tenant B receipt');
SELECT throws_ok($$SELECT * FROM public.payment_webhook_events$$, '42501', NULL, 'authenticated cannot read payment_webhook_events');
SELECT throws_ok($$SELECT * FROM public.receipt_counters$$, '42501', NULL, 'authenticated cannot read receipt_counters');
SELECT throws_ok(
    $$INSERT INTO public.fee_receipts (tenant_id, campus_id, financial_year, receipt_no, payment_mode, amount_paise)
      VALUES ('81000000-0000-0000-0000-000000000002', '82000000-0000-0000-0000-0000000000b1', '2026-27', 'SPOOF/1', 'CASH', 100)$$,
    '42501', NULL, 'authenticated cannot INSERT fee_receipts directly'
);

SELECT * FROM finish();
ROLLBACK;
