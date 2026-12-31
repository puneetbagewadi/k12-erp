import type { PayrollRunStatus, RoleCode } from '@k12-erp/contracts';

export function derivePayrollUiState(params: {
  status: PayrollRunStatus;
  makerUserId: string | null;
  activeUserId: string | null;
  activeRole: RoleCode | null;
  isSingleSchool: boolean;
}): {
  isReadOnly: boolean;
  canCalculate: boolean;
  canLock: boolean;
  lockDisabledReason: string | null;
} {
  const isReadOnly = params.status === 'LOCKED' || params.status === 'DISBURSED';
  const canCalculate =
    !isReadOnly &&
    Boolean(params.activeRole && ['HR_ADMIN', 'TRUST_CFO', 'SYSTEM_ADMIN'].includes(params.activeRole));

  if (isReadOnly) {
    return {
      isReadOnly: true,
      canCalculate: false,
      canLock: false,
      lockDisabledReason: 'Payroll run is locked and immutable.',
    };
  }
  if (params.status !== 'CALCULATED') {
    return {
      isReadOnly: false,
      canCalculate,
      canLock: false,
      lockDisabledReason: 'Calculate payroll before requesting lock approval.',
    };
  }
  if (params.makerUserId && params.activeUserId && params.makerUserId === params.activeUserId) {
    return {
      isReadOnly: false,
      canCalculate,
      canLock: false,
      lockDisabledReason: 'Maker cannot lock their own payroll run — distinct checker required.',
    };
  }
  const checkerRoles: RoleCode[] = params.isSingleSchool
    ? ['TRUST_CFO', 'CAMPUS_PRINCIPAL', 'SYSTEM_ADMIN']
    : ['TRUST_CFO', 'SYSTEM_ADMIN'];
  if (!params.activeRole || !checkerRoles.includes(params.activeRole)) {
    return {
      isReadOnly: false,
      canCalculate,
      canLock: false,
      lockDisabledReason: params.isSingleSchool
        ? 'Requires TRUST_CFO or CAMPUS_PRINCIPAL role.'
        : 'Requires TRUST_CFO role for multi-campus trust lock.',
    };
  }

  return { isReadOnly: false, canCalculate, canLock: true, lockDisabledReason: null };
}
