import { z } from 'zod';
import { PaiseSchema, RoleCodeSchema, StepUpMethodSchema } from './common';

export const EmploymentTypeSchema = z.enum(['PERMANENT', 'CONTRACT_9M', 'CONTRACT_12M', 'VISITING']);
export type EmploymentType = z.infer<typeof EmploymentTypeSchema>;

export const CredentialTypeSchema = z.enum(['BED', 'TET', 'POCSO', 'POLICE_VERIFICATION', 'DEGREE']);
export type CredentialType = z.infer<typeof CredentialTypeSchema>;

export const LeaveTypeSchema = z.enum(['CASUAL', 'ACADEMIC_DUTY', 'EXAM_DUTY', 'LOP']);
export type LeaveType = z.infer<typeof LeaveTypeSchema>;

export const PayrollRunStatusSchema = z.enum(['DRAFT', 'CALCULATED', 'LOCKED', 'DISBURSED']);
export type PayrollRunStatus = z.infer<typeof PayrollRunStatusSchema>;

export const StaffCredentialSchema = z.object({
  id: z.string().uuid(),
  credentialType: CredentialTypeSchema,
  referenceMasked: z.string().nullable(),
  issuedOn: z.string().nullable(),
  expiresOn: z.string().nullable(),
  verifiedAt: z.string().nullable(),
  status: z.enum(['VALID', 'EXPIRING', 'EXPIRED', 'UNVERIFIED']),
});
export type StaffCredential = z.infer<typeof StaffCredentialSchema>;

export const StaffLeaveBalanceSchema = z.object({
  leaveType: z.enum(['CASUAL', 'ACADEMIC_DUTY', 'EXAM_DUTY']),
  entitledDays: z.number(),
  usedDays: z.number(),
  remainingDays: z.number(),
});
export type StaffLeaveBalance = z.infer<typeof StaffLeaveBalanceSchema>;

export const StaffDirectoryItemSchema = z.object({
  id: z.string().uuid(),
  employeeCode: z.string(),
  fullName: z.string(),
  campusId: z.string().uuid(),
  campusName: z.string(),
  designation: z.string().nullable(),
  department: z.string().nullable(),
  isTeaching: z.boolean(),
  employmentType: EmploymentTypeSchema,
  baseMonthlyPaise: PaiseSchema,
  panMasked: z.string().nullable(),
  /** Tokenized/redacted reference only — never raw Aadhaar */
  aadhaarRefToken: z.string().nullable(),
  bankAccountMasked: z.string().nullable(),
  bankIfscMasked: z.string().nullable(),
  credentials: z.array(StaffCredentialSchema),
  leaveBalances: z.array(StaffLeaveBalanceSchema),
});
export type StaffDirectoryItem = z.infer<typeof StaffDirectoryItemSchema>;

export const LeaveRequestItemSchema = z.object({
  id: z.string().uuid(),
  staffId: z.string().uuid(),
  employeeCode: z.string(),
  staffName: z.string(),
  campusName: z.string(),
  leaveType: LeaveTypeSchema,
  startsOn: z.string(),
  endsOn: z.string(),
  daysCount: z.number(),
  reason: z.string(),
  payPeriodMonth: z.string(),
  status: z.enum(['PENDING', 'APPROVED', 'REJECTED']),
  routedToAdjustmentQueue: z.boolean(),
  periodPayrollLocked: z.boolean(),
  version: z.number().int().positive(),
});
export type LeaveRequestItem = z.infer<typeof LeaveRequestItemSchema>;

export const ReviewLeaveInputSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  expectedVersion: z.number().int().positive(),
});
export type ReviewLeaveInput = z.infer<typeof ReviewLeaveInputSchema>;

export const StatutoryRuleTagSchema = z.object({
  ruleCode: z.enum(['EPF', 'ESIC', 'PT', 'TDS']),
  versionLabel: z.string(),
  effectiveFrom: z.string(),
  caVerified: z.boolean(),
});
export type StatutoryRuleTag = z.infer<typeof StatutoryRuleTagSchema>;

export const PayrollItemSchema = z.object({
  id: z.string().uuid(),
  staffId: z.string().uuid(),
  employeeCode: z.string(),
  staffName: z.string(),
  isTeaching: z.boolean(),
  employmentType: EmploymentTypeSchema,
  baseGrossPaise: PaiseSchema,
  lopDays: z.number(),
  lopDeductionPaise: PaiseSchema,
  epfPaise: PaiseSchema,
  esicPaise: PaiseSchema,
  ptPaise: PaiseSchema,
  tdsPaise: PaiseSchema,
  netPayPaise: PaiseSchema,
  ruleVersions: z.record(z.string(), z.string()),
});
export type PayrollItem = z.infer<typeof PayrollItemSchema>;

export const PayrollAdjustmentItemSchema = z.object({
  id: z.string().uuid(),
  staffName: z.string(),
  employeeCode: z.string(),
  targetPeriodMonth: z.string(),
  adjustmentType: z.enum(['RETROACTIVE_LOP', 'MANUAL_ARREAR', 'MANUAL_DEDUCTION']),
  deltaPaise: z.number().int(),
  reason: z.string(),
  status: z.enum(['QUEUED', 'APPLIED', 'CANCELLED']),
});
export type PayrollAdjustmentItem = z.infer<typeof PayrollAdjustmentItemSchema>;

export const PayrollRunDetailSchema = z.object({
  id: z.string().uuid(),
  runCode: z.string(),
  academicYearCode: z.string(),
  financialYear: z.string(),
  payPeriodMonth: z.string(),
  status: PayrollRunStatusSchema,
  totalGrossPaise: PaiseSchema,
  totalLopPaise: PaiseSchema,
  totalEpfPaise: PaiseSchema,
  totalEsicPaise: PaiseSchema,
  totalPtPaise: PaiseSchema,
  totalTdsPaise: PaiseSchema,
  totalNetPaise: PaiseSchema,
  makerUserId: z.string().uuid().nullable(),
  makerRoleCode: RoleCodeSchema.nullable(),
  checkerUserId: z.string().uuid().nullable(),
  checkerRoleCode: RoleCodeSchema.nullable(),
  checkerStepUp: StepUpMethodSchema.nullable(),
  lockedAt: z.string().nullable(),
  version: z.number().int().positive(),
  statutoryRules: z.array(StatutoryRuleTagSchema),
  items: z.array(PayrollItemSchema),
  queuedAdjustments: z.array(PayrollAdjustmentItemSchema),
});
export type PayrollRunDetail = z.infer<typeof PayrollRunDetailSchema>;

export const LockPayrollInputSchema = z.object({
  expectedVersion: z.number().int().positive(),
});
export type LockPayrollInput = z.infer<typeof LockPayrollInputSchema>;
