import { z } from 'zod';

export const RoleCodeSchema = z.enum([
  'TRUST_CFO',
  'CAMPUS_PRINCIPAL',
  'ACADEMIC_COORDINATOR',
  'BURSAR',
  'HR_ADMIN',
  'TEACHER',
  'STAFF_ESS',
  'GATE_SECURITY',
  'PARENT',
  'STUDENT',
  'SYSTEM_ADMIN',
]);
export type RoleCode = z.infer<typeof RoleCodeSchema>;

export const BoardSchema = z.enum(['CBSE', 'ICSE', 'STATE', 'MONTESSORI', 'IB']);
export type Board = z.infer<typeof BoardSchema>;

export const StepUpMethodSchema = z.enum(['AAL2_TOTP', 'REAUTH_5M']);
export type StepUpMethod = z.infer<typeof StepUpMethodSchema>;

/** Monetary minor units (integer paise). Formatted to INR strictly in the UI. */
export const PaiseSchema = z.number().int().nonnegative().safe();
export type Paise = z.infer<typeof PaiseSchema>;

export const TenantContextHeadersSchema = z.object({
  tenantId: z.string().uuid(),
  campusId: z.string().uuid().optional(),
});
export type TenantContextHeaders = z.infer<typeof TenantContextHeadersSchema>;

export const CampusSummarySchema = z.object({
  id: z.string().uuid(),
  code: z.string(),
  name: z.string(),
  stateCode: z.string().length(2),
});
export type CampusSummary = z.infer<typeof CampusSummarySchema>;

export const AcademicYearSummarySchema = z.object({
  id: z.string().uuid(),
  code: z.string(),
  name: z.string(),
  isActive: z.boolean(),
});
export type AcademicYearSummary = z.infer<typeof AcademicYearSummarySchema>;

export const ShellContextSchema = z.object({
  user: z.object({
    id: z.string().uuid(),
    fullName: z.string(),
    email: z.string().nullable(),
    employeeCode: z.string().nullable(),
  }),
  tenant: z.object({
    id: z.string().uuid(),
    slug: z.string(),
    name: z.string(),
    isSingleSchool: z.boolean(),
  }),
  activeRole: RoleCodeSchema,
  allowedRoles: z.array(RoleCodeSchema),
  activeCampusId: z.string().uuid().nullable(),
  campuses: z.array(CampusSummarySchema),
  academicYears: z.array(AcademicYearSummarySchema),
  activeAcademicYearId: z.string().uuid().nullable(),
  syncQueueCount: z.number().int().nonnegative(),
});
export type ShellContext = z.infer<typeof ShellContextSchema>;

/** Presentation-layer helper: integer paise -> Indian numbering INR string. */
export function formatINRFromPaise(paise: number | bigint, opts?: { showDecimals?: boolean }): string {
  const rupees = Number(paise) / 100;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: opts?.showDecimals ? 2 : 0,
    maximumFractionDigits: opts?.showDecimals ? 2 : 0,
  }).format(rupees);
}

/** Compact INR display (e.g., ₹2.48 Cr, ₹4.20 L) for KPI captions. */
export function formatCompactINRFromPaise(paise: number | bigint): string {
  const rupees = Number(paise) / 100;
  if (Math.abs(rupees) >= 1_00_00_000) {
    return `₹${(rupees / 1_00_00_000).toFixed(2)} Cr`;
  }
  if (Math.abs(rupees) >= 1_00_000) {
    return `₹${(rupees / 1_00_000).toFixed(2)} L`;
  }
  return formatINRFromPaise(paise);
}
