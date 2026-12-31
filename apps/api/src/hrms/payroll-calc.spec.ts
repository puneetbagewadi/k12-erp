import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { computePayrollItemPaise, evaluatePayrollLock, type StatutoryRuleConfig } from './payroll-calc';

const KA_RULES: StatutoryRuleConfig[] = [
  { ruleCode: 'EPF', versionLabel: 'KA-EPF-v2026.1', effectiveFrom: '2026-04-01', config: { employee_rate: 0.12, wage_ceiling_paise: 1500000 } },
  { ruleCode: 'ESIC', versionLabel: 'KA-ESIC-v2026.1', effectiveFrom: '2026-04-01', config: { employee_rate: 0.0075, wage_ceiling_paise: 2100000 } },
  { ruleCode: 'PT', versionLabel: 'KA-PT-v2026.1', effectiveFrom: '2026-04-01', config: { monthly_flat_paise: 20000, min_gross_paise: 2500000 } },
  { ruleCode: 'TDS', versionLabel: 'KA-TDS-v2026.1', effectiveFrom: '2026-04-01', config: { effective_rate: 0.1, monthly_exemption_paise: 6000000 } },
];

describe('Slice 4: versioned statutory payroll math & maker-checker lock', () => {
  it('computes deductions strictly from statutory_rule_versions config and tags effective_from', () => {
    const res = computePayrollItemPaise({
      baseGrossPaise: 6800000, // ₹68,000
      lopDays: 0,
      workingDaysInMonth: 30,
      rules: KA_RULES,
    });
    assert.equal(res.epfPaise, 180000); // 12% of ₹15,000 ceiling
    assert.equal(res.esicPaise, 0); // above ₹21,000 ceiling
    assert.equal(res.ptPaise, 20000); // ₹200 Karnataka PT
    assert.equal(res.tdsPaise, 80000); // 10% of (68,000 - 60,000)
    assert.equal(res.netPayPaise, 6800000 - 180000 - 20000 - 80000);
    assert.equal(res.ruleVersions.EPF, 'KA-EPF-v2026.1@2026-04-01');
  });

  it('applies ESIC below ceiling and deducts LOP proportionally', () => {
    const res = computePayrollItemPaise({
      baseGrossPaise: 2000000, // ₹20,000
      lopDays: 2,
      workingDaysInMonth: 20,
      rules: KA_RULES,
    });
    assert.equal(res.lopDeductionPaise, 200000); // ₹2,000
    assert.equal(res.esicPaise, 13500); // 0.75% of ₹18,000
    assert.equal(res.ptPaise, 0); // below ₹25,000
    assert.equal(res.tdsPaise, 0);
  });

  it('prevents maker self-lock, requires CALCULATED state, and allows distinct CFO with step-up', () => {
    const draft = evaluatePayrollLock({
      runStatus: 'DRAFT',
      makerUserId: 'u-hr',
      actorUserId: 'u-cfo',
      actorRole: 'TRUST_CFO',
      isSingleSchoolTenant: false,
      stepUpMethod: 'AAL2_TOTP',
    });
    assert.equal(draft.allowed, false);

    const selfLock = evaluatePayrollLock({
      runStatus: 'CALCULATED',
      makerUserId: 'u-cfo',
      actorUserId: 'u-cfo',
      actorRole: 'TRUST_CFO',
      isSingleSchoolTenant: false,
      stepUpMethod: 'AAL2_TOTP',
    });
    assert.equal(selfLock.allowed, false);
    if (!selfLock.allowed) assert.equal(selfLock.httpStatus, 403);

    const multiCampusPrin = evaluatePayrollLock({
      runStatus: 'CALCULATED',
      makerUserId: 'u-hr',
      actorUserId: 'u-prin',
      actorRole: 'CAMPUS_PRINCIPAL',
      isSingleSchoolTenant: false,
      stepUpMethod: 'AAL2_TOTP',
    });
    assert.equal(multiCampusPrin.allowed, false);

    const singleSchoolPrin = evaluatePayrollLock({
      runStatus: 'CALCULATED',
      makerUserId: 'u-hr',
      actorUserId: 'u-prin',
      actorRole: 'CAMPUS_PRINCIPAL',
      isSingleSchoolTenant: true,
      stepUpMethod: 'REAUTH_5M',
    });
    assert.deepEqual(singleSchoolPrin, { allowed: true });
  });
});
