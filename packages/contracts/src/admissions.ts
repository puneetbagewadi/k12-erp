import { z } from 'zod';
import { BoardSchema, PaiseSchema } from './common';

export const AdmissionStageSchema = z.enum([
  'INQUIRY',
  'FORM_DOCS',
  'ASSESSMENT',
  'MERIT_LIST',
  'FEE_CLEARANCE',
  'ENROLLED',
  'WITHDRAWN',
]);
export type AdmissionStage = z.infer<typeof AdmissionStageSchema>;

export const KANBAN_STAGES: ReadonlyArray<Exclude<AdmissionStage, 'WITHDRAWN'>> = [
  'INQUIRY',
  'FORM_DOCS',
  'ASSESSMENT',
  'MERIT_LIST',
  'FEE_CLEARANCE',
  'ENROLLED',
] as const;

export const STAGE_LABELS: Record<Exclude<AdmissionStage, 'WITHDRAWN'>, string> = {
  INQUIRY: '1. Inquiry',
  FORM_DOCS: '2. Form & Docs',
  ASSESSMENT: '3. Assessment',
  MERIT_LIST: '4. Merit List',
  FEE_CLEARANCE: '5. Fee Clearance',
  ENROLLED: '6. Enrolled',
};

export const KycStatusSchema = z.enum(['PENDING', 'VERIFIED', 'REJECTED']);
export type KycStatus = z.infer<typeof KycStatusSchema>;

export const InquirySourceSchema = z.enum(['WALK_IN', 'ONLINE', 'REFERRAL', 'SIBLING']);
export type InquirySource = z.infer<typeof InquirySourceSchema>;

export const AdmissionInquirySchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  campusId: z.string().uuid(),
  campusName: z.string(),
  academicYearId: z.string().uuid(),
  inquiryNo: z.string(),
  applicantName: z.string(),
  gradeApplied: z.string(),
  board: BoardSchema,
  stage: AdmissionStageSchema,
  source: InquirySourceSchema,
  tags: z.array(z.string()),
  guardianName: z.string(),
  guardianPhone: z.string().nullable(),
  guardianEmail: z.string().nullable(),
  kycStatus: KycStatusSchema,
  /** Tokenized identity reference only — never raw Aadhaar */
  idRefToken: z.string().nullable(),
  assessmentScore: z.number().min(0).max(100).nullable(),
  assessmentScheduledOn: z.string().nullable(),
  term1FeePaise: PaiseSchema,
  proposedStudentCode: z.string().nullable(),
  proposedRollNo: z.string().nullable(),
  feeScheduleTriggered: z.boolean(),
  rfidPrintQueueFlagged: z.boolean(),
  convertedStudentId: z.string().uuid().nullable(),
  enrolledAt: z.string().nullable(),
  version: z.number().int().positive(),
  updatedAt: z.string(),
});
export type AdmissionInquiry = z.infer<typeof AdmissionInquirySchema>;

export const AdmissionsKpisSchema = z.object({
  totalInquiries: z.number().int().nonnegative(),
  formsVerified: z.number().int().nonnegative(),
  formsVerifiedPct: z.number().min(0).max(100),
  meritShortlisted: z.number().int().nonnegative(),
  avgAssessmentScore: z.number().nullable(),
  enrolledCount: z.number().int().nonnegative(),
  term1ClearedPaise: PaiseSchema,
  stageCounts: z.record(AdmissionStageSchema, z.number().int().nonnegative()),
});
export type AdmissionsKpis = z.infer<typeof AdmissionsKpisSchema>;

export const CreateInquiryInputSchema = z.object({
  campusId: z.string().uuid(),
  academicYearId: z.string().uuid(),
  applicantName: z.string().trim().min(2).max(120),
  gradeApplied: z.string().trim().min(1).max(40),
  board: BoardSchema.default('CBSE'),
  source: InquirySourceSchema.default('WALK_IN'),
  tags: z.array(z.string().trim().min(1).max(32)).max(6).default([]),
  guardianName: z.string().trim().min(2).max(120),
  guardianPhone: z.string().trim().max(24).optional(),
  guardianEmail: z.string().email().optional(),
  term1FeePaise: PaiseSchema.default(0),
});
export type CreateInquiryInput = z.infer<typeof CreateInquiryInputSchema>;

export const UpdateInquiryStageInputSchema = z.object({
  stage: AdmissionStageSchema.exclude(['ENROLLED']),
  expectedVersion: z.number().int().positive(),
  kycStatus: KycStatusSchema.optional(),
  assessmentScore: z.number().min(0).max(100).optional(),
});
export type UpdateInquiryStageInput = z.infer<typeof UpdateInquiryStageInputSchema>;

export const EnrollInquiryInputSchema = z.object({
  expectedVersion: z.number().int().positive(),
  feeScheduleTriggered: z.boolean().default(true),
  rfidPrintQueueFlagged: z.boolean().default(true),
});
export type EnrollInquiryInput = z.infer<typeof EnrollInquiryInputSchema>;

export const EnrollInquiryResponseSchema = z.object({
  inquiry: AdmissionInquirySchema,
  studentId: z.string().uuid(),
  admissionNo: z.string(),
  rollNo: z.string(),
  outboxEventId: z.string().uuid(),
});
export type EnrollInquiryResponse = z.infer<typeof EnrollInquiryResponseSchema>;
