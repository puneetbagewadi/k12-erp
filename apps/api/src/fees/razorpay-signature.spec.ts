import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { formatINRFromPaiseExact } from '@k12-erp/contracts';
import { evaluateReversalPermission, verifyRazorpaySignature } from './razorpay-signature';

const fixturesDir = path.resolve(__dirname, '../../../../packages/contracts/fixtures/razorpay');

describe('Slice 2: Razorpay signature, replay fixtures, reversal RBAC & exact INR', () => {
  const secret = 'rzp_test_secret_unit';

  it('verifies valid HMAC-SHA256 signature and rejects tampered body', () => {
    const raw = fs.readFileSync(path.join(fixturesDir, 'settlement_captured.json'), 'utf8');
    const validSig = createHmac('sha256', secret).update(raw).digest('hex');
    assert.equal(verifyRazorpaySignature(raw, validSig, secret), true);
    assert.equal(verifyRazorpaySignature(raw.replace('5420000', '100'), validSig, secret), false);
    assert.equal(verifyRazorpaySignature(raw, undefined, secret), false);
  });

  it('duplicate replay fixture shares the exact event_id and payment id for idempotency', () => {
    const first = JSON.parse(fs.readFileSync(path.join(fixturesDir, 'settlement_captured.json'), 'utf8'));
    const replay = JSON.parse(fs.readFileSync(path.join(fixturesDir, 'duplicate_replay.json'), 'utf8'));
    assert.equal(first.event_id, replay.event_id);
    assert.equal(first.payload.payment.entity.id, replay.payload.payment.entity.id);
  });

  it('unmapped suspense fixture omits student_id so webhook routes to 9999_SUSPENSE_UNMAPPED', () => {
    const suspense = JSON.parse(fs.readFileSync(path.join(fixturesDir, 'unmapped_suspense.json'), 'utf8'));
    assert.equal(suspense.payload.payment.entity.notes.student_id, undefined);
    assert.equal(suspense.payload.payment.entity.amount, 4800000);
  });

  it('blocks Bursar self-reversal and stale step-up; allows Principal/CFO with step-up', () => {
    const bursar = evaluateReversalPermission({
      actorRole: 'BURSAR',
      stepUpMethod: 'AAL2_TOTP',
      journalStatus: 'POSTED',
      alreadyReversed: false,
    });
    assert.equal(bursar.allowed, false);
    if (!bursar.allowed) assert.equal(bursar.httpStatus, 403);

    const noStepUp = evaluateReversalPermission({
      actorRole: 'TRUST_CFO',
      stepUpMethod: null,
      journalStatus: 'POSTED',
      alreadyReversed: false,
    });
    assert.equal(noStepUp.allowed, false);

    const dupRev = evaluateReversalPermission({
      actorRole: 'TRUST_CFO',
      stepUpMethod: 'AAL2_TOTP',
      journalStatus: 'POSTED',
      alreadyReversed: true,
    });
    assert.equal(dupRev.allowed, false);
    if (!dupRev.allowed) assert.equal(dupRev.httpStatus, 409);

    const ok = evaluateReversalPermission({
      actorRole: 'CAMPUS_PRINCIPAL',
      stepUpMethod: 'REAUTH_5M',
      journalStatus: 'POSTED',
      alreadyReversed: false,
    });
    assert.deepEqual(ok, { allowed: true });
  });

  it('formats bigint paise to exact Indian INR strings without float drift', () => {
    assert.equal(formatINRFromPaiseExact(1428000000n), '₹1,42,80,000');
    assert.equal(formatINRFromPaiseExact(5420050), '₹54,200.50');
    assert.equal(formatINRFromPaiseExact(0), '₹0');
    assert.equal(formatINRFromPaiseExact(999999999999999n), '₹99,99,99,99,99,999.99');
  });
});
