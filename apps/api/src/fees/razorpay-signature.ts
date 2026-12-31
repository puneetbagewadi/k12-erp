import { createHmac, timingSafeEqual } from 'node:crypto';
import type { RoleCode, StepUpMethod } from '@k12-erp/contracts';

export function verifyRazorpaySignature(
  rawBody: Buffer | string,
  signatureHeader: string | undefined,
  secret: string,
): boolean {
  if (!signatureHeader || !secret) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signatureHeader.trim(), 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function maskSignature(sig: string | undefined): string | null {
  if (!sig) return null;
  const s = sig.trim();
  if (s.length <= 10) return '****';
  return `${s.slice(0, 6)}...${s.slice(-4)}`;
}

export function evaluateReversalPermission(params: {
  actorRole: RoleCode;
  stepUpMethod: StepUpMethod | null;
  journalStatus: 'DRAFT' | 'POSTED';
  alreadyReversed: boolean;
}): { allowed: true } | { allowed: false; httpStatus: 403 | 409; reason: string } {
  if (params.journalStatus !== 'POSTED') {
    return { allowed: false, httpStatus: 409, reason: 'Only POSTED journals require reversing entries.' };
  }
  if (params.alreadyReversed) {
    return { allowed: false, httpStatus: 409, reason: 'This journal has already been reversed.' };
  }
  if (!['CAMPUS_PRINCIPAL', 'TRUST_CFO', 'SYSTEM_ADMIN'].includes(params.actorRole)) {
    return {
      allowed: false,
      httpStatus: 403,
      reason: 'Posting a reversing journal requires CAMPUS_PRINCIPAL or TRUST_CFO approval (Bursar cannot self-reverse).',
    };
  }
  if (!params.stepUpMethod) {
    return {
      allowed: false,
      httpStatus: 403,
      reason: 'Step-up re-authentication required (MFA AAL2/TOTP or fresh login within 5 minutes) to post a reversing journal.',
    };
  }
  return { allowed: true };
}

export function mapRazorpayMethod(method?: string): 'RAZORPAY_UPI' | 'RAZORPAY_CARD' | 'NEFT_UTR' {
  switch ((method ?? '').toLowerCase()) {
    case 'card':
      return 'RAZORPAY_CARD';
    case 'bank_transfer':
    case 'netbanking':
      return 'NEFT_UTR';
    default:
      return 'RAZORPAY_UPI';
  }
}
