import type { RoleCode, StepUpMethod } from '@k12-erp/contracts';

export const STEP_UP_MAX_AGE_SECONDS = 300; // 5 minutes

export interface MembershipRow {
  roleCode: RoleCode;
  campusIds: string[] | null;
}

export function isCampusAllowed(campusIds: string[] | null | undefined, requestedCampusId: string): boolean {
  if (!campusIds || campusIds.length === 0) {
    return true; // HQ / trust-wide membership
  }
  return campusIds.includes(requestedCampusId);
}

export function resolveStepUpMethod(claims: {
  aal?: string;
  reauth_iat?: number;
  iat?: number;
}, nowEpochSeconds: number): StepUpMethod | null {
  if (claims.aal === 'aal2') {
    return 'AAL2_TOTP';
  }
  const authTime = claims.reauth_iat ?? claims.iat;
  if (typeof authTime === 'number' && nowEpochSeconds - authTime <= STEP_UP_MAX_AGE_SECONDS && authTime <= nowEpochSeconds + 60) {
    return 'REAUTH_5M';
  }
  return null;
}

export function evaluateWaiverReview(params: {
  actorUserId: string;
  actorRole: RoleCode;
  waiverStatus: 'PENDING' | 'PARTIALLY_APPROVED' | 'APPROVED' | 'REJECTED';
  requiresCfoApproval: boolean;
  makerUserId: string;
  checker1UserId: string | null;
  stepUpMethod: StepUpMethod | null;
  decision: 'APPROVE' | 'REJECT';
}):
  | { allowed: true; slot: 'CHECKER_1' | 'CHECKER_2'; nextStatus: 'PARTIALLY_APPROVED' | 'APPROVED' | 'REJECTED' }
  | { allowed: false; reason: string; httpStatus: 403 | 409 } {
  if (params.waiverStatus === 'APPROVED' || params.waiverStatus === 'REJECTED') {
    return { allowed: false, reason: 'Waiver request is already finalized.', httpStatus: 409 };
  }
  if (params.actorUserId === params.makerUserId) {
    return { allowed: false, reason: 'Maker cannot approve or reject their own waiver request.', httpStatus: 403 };
  }
  if (params.decision === 'APPROVE' && !params.stepUpMethod) {
    return {
      allowed: false,
      reason: 'Step-up re-authentication required (MFA AAL2/TOTP or fresh login within 5 minutes).',
      httpStatus: 403,
    };
  }

  if (params.waiverStatus === 'PENDING') {
    if (!['CAMPUS_PRINCIPAL', 'TRUST_CFO', 'SYSTEM_ADMIN'].includes(params.actorRole)) {
      return {
        allowed: false,
        reason: 'Checker 1 approval requires CAMPUS_PRINCIPAL or TRUST_CFO role.',
        httpStatus: 403,
      };
    }
    if (params.decision === 'REJECT') {
      return { allowed: true, slot: 'CHECKER_1', nextStatus: 'REJECTED' };
    }
    const nextStatus = params.requiresCfoApproval ? 'PARTIALLY_APPROVED' : 'APPROVED';
    return { allowed: true, slot: 'CHECKER_1', nextStatus };
  }

  // PARTIALLY_APPROVED -> Checker 2 (distinct from Checker 1)
  if (params.actorUserId === params.checker1UserId) {
    return {
      allowed: false,
      reason: 'Checker 2 must be a different user than Checker 1.',
      httpStatus: 403,
    };
  }
  if (!['TRUST_CFO', 'SYSTEM_ADMIN'].includes(params.actorRole)) {
    return {
      allowed: false,
      reason: 'Final dual-approval requires TRUST_CFO role.',
      httpStatus: 403,
    };
  }
  return {
    allowed: true,
    slot: 'CHECKER_2',
    nextStatus: params.decision === 'REJECT' ? 'REJECTED' : 'APPROVED',
  };
}

export function canIssueTc(params: {
  tcRequestStatus: string | null;
  openHoldCount: number;
  waiverStatus: string | null;
}): boolean {
  if (!params.tcRequestStatus || params.tcRequestStatus === 'ISSUED' || params.tcRequestStatus === 'CANCELLED') {
    return false;
  }
  if (params.openHoldCount === 0) {
    return true;
  }
  return params.waiverStatus === 'APPROVED';
}
