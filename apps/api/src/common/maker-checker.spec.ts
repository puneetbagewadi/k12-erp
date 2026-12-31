import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { canIssueTc, evaluateWaiverReview, isCampusAllowed, resolveStepUpMethod } from './maker-checker';

describe('Slice 1 guardrails: tenant/campus, step-up & maker-checker', () => {
  it('allows HQ empty/null campus_ids and restricts scoped memberships', () => {
    assert.equal(isCampusAllowed(null, 'c-b'), true);
    assert.equal(isCampusAllowed([], 'c-b'), true);
    assert.equal(isCampusAllowed(['c-a'], 'c-a'), true);
    assert.equal(isCampusAllowed(['c-a'], 'c-b'), false);
  });

  it('resolves step-up via AAL2 or fresh <=5m re-auth', () => {
    const now = 1_700_000_000;
    assert.equal(resolveStepUpMethod({ aal: 'aal2', iat: now - 3600 }, now), 'AAL2_TOTP');
    assert.equal(resolveStepUpMethod({ iat: now - 120 }, now), 'REAUTH_5M');
    assert.equal(resolveStepUpMethod({ iat: now - 600 }, now), null);
  });

  it('rejects self-approval by maker and duplicate checker 1', () => {
    const selfRes = evaluateWaiverReview({
      actorUserId: 'u-maker',
      actorRole: 'CAMPUS_PRINCIPAL',
      waiverStatus: 'PENDING',
      requiresCfoApproval: true,
      makerUserId: 'u-maker',
      checker1UserId: null,
      stepUpMethod: 'AAL2_TOTP',
      decision: 'APPROVE',
    });
    assert.equal(selfRes.allowed, false);
    if (!selfRes.allowed) assert.equal(selfRes.httpStatus, 403);

    const dupRes = evaluateWaiverReview({
      actorUserId: 'u-prin',
      actorRole: 'TRUST_CFO',
      waiverStatus: 'PARTIALLY_APPROVED',
      requiresCfoApproval: true,
      makerUserId: 'u-bursar',
      checker1UserId: 'u-prin',
      stepUpMethod: 'AAL2_TOTP',
      decision: 'APPROVE',
    });
    assert.equal(dupRes.allowed, false);
  });

  it('requires fresh step-up and advances PENDING -> PARTIALLY_APPROVED -> APPROVED', () => {
    const noStepUp = evaluateWaiverReview({
      actorUserId: 'u-prin',
      actorRole: 'CAMPUS_PRINCIPAL',
      waiverStatus: 'PENDING',
      requiresCfoApproval: true,
      makerUserId: 'u-bursar',
      checker1UserId: null,
      stepUpMethod: null,
      decision: 'APPROVE',
    });
    assert.equal(noStepUp.allowed, false);

    const step1 = evaluateWaiverReview({
      actorUserId: 'u-prin',
      actorRole: 'CAMPUS_PRINCIPAL',
      waiverStatus: 'PENDING',
      requiresCfoApproval: true,
      makerUserId: 'u-bursar',
      checker1UserId: null,
      stepUpMethod: 'AAL2_TOTP',
      decision: 'APPROVE',
    });
    assert.deepEqual(step1, { allowed: true, slot: 'CHECKER_1', nextStatus: 'PARTIALLY_APPROVED' });

    const step2 = evaluateWaiverReview({
      actorUserId: 'u-cfo',
      actorRole: 'TRUST_CFO',
      waiverStatus: 'PARTIALLY_APPROVED',
      requiresCfoApproval: true,
      makerUserId: 'u-bursar',
      checker1UserId: 'u-prin',
      stepUpMethod: 'REAUTH_5M',
      decision: 'APPROVE',
    });
    assert.deepEqual(step2, { allowed: true, slot: 'CHECKER_2', nextStatus: 'APPROVED' });
  });

  it('locks TC issuance while holds remain without APPROVED waiver', () => {
    assert.equal(canIssueTc({ tcRequestStatus: 'OPEN', openHoldCount: 2, waiverStatus: null }), false);
    assert.equal(canIssueTc({ tcRequestStatus: 'OPEN', openHoldCount: 2, waiverStatus: 'PARTIALLY_APPROVED' }), false);
    assert.equal(canIssueTc({ tcRequestStatus: 'OPEN', openHoldCount: 2, waiverStatus: 'APPROVED' }), true);
    assert.equal(canIssueTc({ tcRequestStatus: 'OPEN', openHoldCount: 0, waiverStatus: null }), true);
    assert.equal(canIssueTc({ tcRequestStatus: 'ISSUED', openHoldCount: 0, waiverStatus: 'APPROVED' }), false);
  });
});
