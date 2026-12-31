import { z } from 'zod';
import { BoardSchema, PaiseSchema, RoleCodeSchema, StepUpMethodSchema } from './common';

export const StudentStatusSchema = z.enum(['APPLICANT', 'ACTIVE', 'TC_HOLD', 'WITHDRAWN', 'ALUMNI']);
export type StudentStatus = z.infer<typeof StudentStatusSchema>;

export const RfidCardStatusSchema = z.enum(['NOT_ISSUED', 'PRINT_QUEUED', 'ISSUED', 'BLOCKED']);
export type RfidCardStatus = z.infer<typeof RfidCardStatusSchema>;

export const HoldDepartmentSchema = z.enum(['LIBRARY', 'HOSTEL', 'FEE_LEDGER', 'TRANSPORT', 'LAB']);
export type HoldDepartment = z.infer<typeof HoldDepartmentSchema>;

export const HoldStatusSchema = z.enum(['HOLD', 'CLEARED', 'WAIVED']);
export type HoldStatus = z.infer<typeof HoldStatusSchema>;

export const TcRequestStatusSchema = z.enum(['OPEN', 'READY', 'ISSUED', 'CANCELLED']);
export type TcRequestStatus = z.infer<typeof TcRequestStatusSchema>;

export const WaiverStatusSchema = z.enum(['PENDING', 'PARTIALLY_APPROVED', 'APPROVED', 'REJECTED']);
export type WaiverStatus = z.infer<typeof WaiverStatusSchema>;

export const StudentSummarySchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  campusId: z.string().uuid(),
  campusName: z.string(),
  admissionNo: z.string(),
  fullName: z.string(),
  gradeLabel: z.string().nullable(),
  sectionLabel: z.string().nullable(),
  rollNo: z.string().nullable(),
  board: BoardSchema.nullable(),
  guardianName: z.string().nullable(),
  status: StudentStatusSchema,
  outstandingFeePaise: PaiseSchema,
  rfidCardStatus: RfidCardStatusSchema,
  openHoldCount: z.number().int().nonnegative(),
  tcRequestStatus: TcRequestStatusSchema.nullable(),
  tcNo: z.string().nullable(),
});
export type StudentSummary = z.infer<typeof StudentSummarySchema>;

export const TcHoldSchema = z.object({
  id: z.string().uuid(),
  department: HoldDepartmentSchema,
  status: HoldStatusSchema,
  amountDuePaise: PaiseSchema,
  summary: z.string(),
  resolvedAt: z.string().nullable(),
});
export type TcHold = z.infer<typeof TcHoldSchema>;

export const TcWaiverApprovalSchema = z.object({
  id: z.string().uuid(),
  tcRequestId: z.string().uuid(),
  waivedAmountPaise: PaiseSchema,
  justification: z.string(),
  status: WaiverStatusSchema,
  requiresCfoApproval: z.boolean(),
  makerUserId: z.string().uuid(),
  makerRoleCode: RoleCodeSchema,
  makerName: z.string().nullable(),
  makerSubmittedAt: z.string(),
  checker1UserId: z.string().uuid().nullable(),
  checker1RoleCode: RoleCodeSchema.nullable(),
  checker1Name: z.string().nullable(),
  checker1ApprovedAt: z.string().nullable(),
  checker1StepUp: StepUpMethodSchema.nullable(),
  checker2UserId: z.string().uuid().nullable(),
  checker2RoleCode: RoleCodeSchema.nullable(),
  checker2Name: z.string().nullable(),
  checker2ApprovedAt: z.string().nullable(),
  checker2StepUp: StepUpMethodSchema.nullable(),
  rejectionReason: z.string().nullable(),
  version: z.number().int().positive(),
});
export type TcWaiverApproval = z.infer<typeof TcWaiverApprovalSchema>;

export const Student360DetailSchema = StudentSummarySchema.extend({
  dob: z.string().nullable(),
  gender: z.string().nullable(),
  tcHoldReason: z.string().nullable(),
  idRefToken: z.string().nullable(),
  consentRecordedAt: z.string().nullable(),
  tcRequest: z
    .object({
      id: z.string().uuid(),
      tcNo: z.string(),
      status: TcRequestStatusSchema,
      reason: z.string().nullable(),
      issuedAt: z.string().nullable(),
      version: z.number().int().positive(),
    })
    .nullable(),
  holds: z.array(TcHoldSchema),
  waiver: TcWaiverApprovalSchema.nullable(),
  canIssueTc: z.boolean(),
});
export type Student360Detail = z.infer<typeof Student360DetailSchema>;

export const StudentsDirectoryResponseSchema = z.object({
  items: z.array(StudentSummarySchema),
  counts: z.object({
    tcQueue: z.number().int().nonnegative(),
    active: z.number().int().nonnegative(),
    tcHolds: z.number().int().nonnegative(),
    cleared: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
  }),
});
export type StudentsDirectoryResponse = z.infer<typeof StudentsDirectoryResponseSchema>;

export const RequestTcWaiverInputSchema = z.object({
  tcRequestId: z.string().uuid(),
  waivedAmountPaise: PaiseSchema,
  justification: z.string().trim().min(5).max(500),
  requiresCfoApproval: z.boolean().default(true),
});
export type RequestTcWaiverInput = z.infer<typeof RequestTcWaiverInputSchema>;

export const ApproveTcWaiverInputSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  expectedVersion: z.number().int().positive(),
  stepUpMethod: StepUpMethodSchema.optional(),
  rejectionReason: z.string().trim().max(300).optional(),
});
export type ApproveTcWaiverInput = z.infer<typeof ApproveTcWaiverInputSchema>;

export const IssueTcInputSchema = z.object({
  tcRequestId: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
});
export type IssueTcInput = z.infer<typeof IssueTcInputSchema>;
