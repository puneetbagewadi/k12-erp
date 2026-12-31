import { z } from 'zod';

export const AttendanceStatusSchema = z.enum(['PRESENT', 'ABSENT', 'LATE']);
export type AttendanceStatus = z.infer<typeof AttendanceStatusSchema>;

export const RowSyncStateSchema = z.enum(['UNMARKED', 'DRAFT', 'QUEUED', 'SYNCED', 'CONFLICT_LWW']);
export type RowSyncState = z.infer<typeof RowSyncStateSchema>;

export const AttendanceRosterStudentSchema = z.object({
  studentId: z.string().uuid(),
  admissionNo: z.string(),
  rollNo: z.string(),
  fullName: z.string(),
  classSection: z.string(),
  currentStatus: AttendanceStatusSchema.nullable(),
  lastClientEventId: z.string().nullable(),
  lastRecordedAt: z.string().nullable(),
  conflictResolved: z.boolean(),
});
export type AttendanceRosterStudent = z.infer<typeof AttendanceRosterStudentSchema>;

export const AttendanceRosterResponseSchema = z.object({
  campusId: z.string().uuid(),
  campusName: z.string(),
  academicYearId: z.string().uuid(),
  academicYearCode: z.string(),
  classSection: z.string(),
  attendanceDate: z.string(),
  students: z.array(AttendanceRosterStudentSchema),
});
export type AttendanceRosterResponse = z.infer<typeof AttendanceRosterResponseSchema>;

export const AttendanceSyncEventSchema = z.object({
  clientEventId: z.string().min(8).max(160),
  campusId: z.string().uuid(),
  academicYearId: z.string().uuid(),
  studentId: z.string().uuid(),
  classSection: z.string().min(1).max(40),
  attendanceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  status: AttendanceStatusSchema,
  recordedAt: z.string().datetime(),
});
export type AttendanceSyncEvent = z.infer<typeof AttendanceSyncEventSchema>;

export const AttendanceSyncBatchInputSchema = z.object({
  events: z.array(AttendanceSyncEventSchema).min(1).max(200),
});
export type AttendanceSyncBatchInput = z.infer<typeof AttendanceSyncBatchInputSchema>;

export const AttendanceSyncOutcomeSchema = z.enum([
  'APPLIED',
  'DUPLICATE_IGNORED',
  'CONFLICT_LWW_APPLIED',
  'STALE_IGNORED',
]);
export type AttendanceSyncOutcome = z.infer<typeof AttendanceSyncOutcomeSchema>;

export const AttendanceSyncResultItemSchema = z.object({
  clientEventId: z.string(),
  studentId: z.string().uuid(),
  outcome: AttendanceSyncOutcomeSchema,
  effectiveStatus: AttendanceStatusSchema,
  previousStatus: AttendanceStatusSchema.nullable(),
  alertQueued: z.boolean(),
});
export type AttendanceSyncResultItem = z.infer<typeof AttendanceSyncResultItemSchema>;

export const AttendanceSyncBatchResponseSchema = z.object({
  results: z.array(AttendanceSyncResultItemSchema),
  appliedCount: z.number().int().nonnegative(),
  duplicateCount: z.number().int().nonnegative(),
  conflictResolvedCount: z.number().int().nonnegative(),
  staleIgnoredCount: z.number().int().nonnegative(),
  alertsQueuedCount: z.number().int().nonnegative(),
});
export type AttendanceSyncBatchResponse = z.infer<typeof AttendanceSyncBatchResponseSchema>;

/** Deterministic client_event_id for offline IndexedDB deduplication. */
export function buildClientEventId(params: {
  studentId: string;
  attendanceDate: string;
  status: AttendanceStatus;
  recordedAt: string;
}): string {
  const ts = Date.parse(params.recordedAt);
  const safeTs = Number.isFinite(ts) ? ts : 0;
  return `att:${params.attendanceDate}:${params.studentId}:${params.status}:${safeTs}`;
}
