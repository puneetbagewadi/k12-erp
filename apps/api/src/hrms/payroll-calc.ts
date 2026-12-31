import type { PayrollRunStatus, RoleCode, StepUpMethod } from '@k12-erp/contracts';

export interface StatutoryRuleConfig {
  ruleCode: 'EPF' | 'ESIC' | 'PT' | 'TDS';
  versionLabel: string;
  effectiveFrom: string;
  config: Record<string, number>;
}

/** Pure versioned payroll math driven strictly by statutory_rule_versions rows (zero hardcoded slabs). */
export function computePayrollItemPaise(params: {
  baseGrossPaise: number;
  lopDays: number;
  workingDaysInMonth: number;
  rules: StatutoryRuleConfig[];
}): {
  lopDeductionPaise: number;
  epfPaise: number;
  esicPaise: number;
  ptPaise: number;
  tdsPaise: number;
  netPayPaise: number;
  ruleVersions: Record<string, string>;
} {
  const safeWorkingDays = Math.max(1, params.workingDaysInMonth);
  const lopDeductionPaise = Math.round((params.baseGrossPaise * Math.max(0, params.lopDays)) / safeWorkingDays);
  const earnedGrossPaise = Math.max(0, params.baseGrossPaise - lopDeductionPaise);

  const byCode = new Map(params.rules.map((r) => [r.ruleCode, r]));
  const ruleVersions: Record<string, string> = {};

  const epf = byCode.get('EPF');
  let epfPaise = 0;
  if (epf) {
    const ceiling = epf.config.wage_ceiling_paise ?? earnedGrossPaise;
    const rate = epf.config.employee_rate ?? 0;
    epfPaise = Math.round(Math.min(earnedGrossPaise, ceiling) * rate);
    ruleVersions.EPF = `${epf.versionLabel}@${epf.effectiveFrom}`;
  }

  const esic = byCode.get('ESIC');
  let esicPaise = 0;
  if (esic) {
    const ceiling = esic.config.wage_ceiling_paise ?? 0;
    const rate = esic.config.employee_rate ?? 0;
    esicPaise = earnedGrossPaise <= ceiling ? Math.round(earnedGrossPaise * rate) : 0;
    ruleVersions.ESIC = `${esic.versionLabel}@${esic.effectiveFrom}`;
  }

  const pt = byCode.get('PT');
  let ptPaise = 0;
  if (pt) {
    const minGross = pt.config.min_gross_paise ?? 0;
    const flat = pt.config.monthly_flat_paise ?? 0;
    ptPaise = earnedGrossPaise >= minGross ? Math.round(flat) : 0;
    ruleVersions.PT = `${pt.versionLabel}@${pt.effectiveFrom}`;
  }

  const tds = byCode.get('TDS');
  let tdsPaise = 0;
  if (tds) {
    const exempt = tds.config.monthly_exemption_paise ?? 0;
    const rate = tds.config.effective_rate ?? 0;
    tdsPaise = earnedGrossPaise > exempt ? Math.round((earnedGrossPaise - exempt) * rate) : 0;
    ruleVersions.TDS = `${tds.versionLabel}@${tds.effectiveFrom}`;
  }

  const netPayPaise = Math.max(0, earnedGrossPaise - epfPaise - esicPaise - ptPaise - tdsPaise);
  return { lopDeductionPaise, epfPaise, esicPaise, ptPaise, tdsPaise, netPayPaise, ruleVersions };
}

export function evaluatePayrollLock(params: {
  runStatus: PayrollRunStatus;
  makerUserId: string | null;
  actorUserId: string;
  actorRole: RoleCode;
  isSingleSchoolTenant: boolean;
  stepUpMethod: StepUpMethod | null;
}): { allowed: true } | { allowed: false; httpStatus: 403 | 409; reason: string } {
  if (params.runStatus === 'LOCKED' || params.runStatus === 'DISBURSED') {
    return { allowed: false, httpStatus: 409, reason: 'Payroll run is already locked and immutable.' };
  }
  if (params.runStatus !== 'CALCULATED') {
    return { allowed: false, httpStatus: 409, reason: 'Calculate the payroll run before locking.' };
  }
  if (params.makerUserId && params.makerUserId === params.actorUserId) {
    return {
      allowed: false,
      httpStatus: 403,
      reason: 'Maker cannot lock their own payroll run; a distinct checker is required.',
    };
  }
  const allowedRoles: RoleCode[] = params.isSingleSchoolTenant
    ? ['TRUST_CFO', 'CAMPUS_PRINCIPAL', 'SYSTEM_ADMIN']
    : ['TRUST_CFO', 'SYSTEM_ADMIN'];
  if (!allowedRoles.includes(params.actorRole)) {
    return {
      allowed: false,
      httpStatus: 403,
      reason: params.isSingleSchoolTenant
        ? 'Locking payroll requires TRUST_CFO or CAMPUS_PRINCIPAL.'
        : 'Locking multi-campus trust payroll requires TRUST_CFO.',
    };
  }
  if (!params.stepUpMethod) {
    return {
      allowed: false,
      httpStatus: 403,
      reason: 'Step-up re-authentication required (MFA AAL2/TOTP or fresh login within 5 minutes).',
    };
  }
  return { allowed: true };
}
