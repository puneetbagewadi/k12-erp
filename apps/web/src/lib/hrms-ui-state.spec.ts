import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { derivePayrollUiState } from './hrms-ui-state';

describe('HRMS payroll UI guardrails', () => {
  it('forces read-only controls when payroll run is LOCKED or DISBURSED', () => {
    const locked = derivePayrollUiState({
      status: 'LOCKED',
      makerUserId: 'u-hr',
      activeUserId: 'u-cfo',
      activeRole: 'TRUST_CFO',
      isSingleSchool: false,
    });
    assert.equal(locked.isReadOnly, true);
    assert.equal(locked.canCalculate, false);
    assert.equal(locked.canLock, false);
  });

  it('prevents maker self-approval in UI state even if maker holds TRUST_CFO role', () => {
    const self = derivePayrollUiState({
      status: 'CALCULATED',
      makerUserId: 'u-cfo',
      activeUserId: 'u-cfo',
      activeRole: 'TRUST_CFO',
      isSingleSchool: false,
    });
    assert.equal(self.canLock, false);
    assert.match(self.lockDisabledReason ?? '', /distinct checker/i);
  });

  it('enables lock only for distinct authorized checker on CALCULATED run', () => {
    const draft = derivePayrollUiState({
      status: 'DRAFT',
      makerUserId: 'u-hr',
      activeUserId: 'u-cfo',
      activeRole: 'TRUST_CFO',
      isSingleSchool: false,
    });
    assert.equal(draft.canLock, false);

    const ready = derivePayrollUiState({
      status: 'CALCULATED',
      makerUserId: 'u-hr',
      activeUserId: 'u-cfo',
      activeRole: 'TRUST_CFO',
      isSingleSchool: false,
    });
    assert.equal(ready.canLock, true);
    assert.equal(ready.lockDisabledReason, null);
  });
});
