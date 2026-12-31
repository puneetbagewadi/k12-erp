import type { AttendanceStatus, AttendanceSyncOutcome } from '@k12-erp/contracts';

export interface ExistingAttendanceRecord {
  status: AttendanceStatus;
  recordedAtMs: number;
  clientEventId: string;
}

export function resolveLwwTransition(params: {
  alreadySeenEventIds: ReadonlySet<string>;
  existing: ExistingAttendanceRecord | null;
  incomingStatus: AttendanceStatus;
  incomingClientEventId: string;
  incomingRecordedAtMs: number;
}): {
  outcome: AttendanceSyncOutcome;
  effectiveStatus: AttendanceStatus;
  previousStatus: AttendanceStatus | null;
  shouldPersist: boolean;
  shouldQueueAlert: boolean;
} {
  if (params.alreadySeenEventIds.has(params.incomingClientEventId)) {
    return {
      outcome: 'DUPLICATE_IGNORED',
      effectiveStatus: params.existing?.status ?? params.incomingStatus,
      previousStatus: params.existing?.status ?? null,
      shouldPersist: false,
      shouldQueueAlert: false,
    };
  }

  if (!params.existing) {
    return {
      outcome: 'APPLIED',
      effectiveStatus: params.incomingStatus,
      previousStatus: null,
      shouldPersist: true,
      shouldQueueAlert: params.incomingStatus === 'ABSENT',
    };
  }

  if (params.incomingRecordedAtMs >= params.existing.recordedAtMs) {
    const isConflict = params.incomingStatus !== params.existing.status;
    return {
      outcome: isConflict ? 'CONFLICT_LWW_APPLIED' : 'APPLIED',
      effectiveStatus: params.incomingStatus,
      previousStatus: params.existing.status,
      shouldPersist: true,
      shouldQueueAlert: params.incomingStatus === 'ABSENT' && params.existing.status !== 'ABSENT',
    };
  }

  return {
    outcome: 'STALE_IGNORED',
    effectiveStatus: params.existing.status,
    previousStatus: params.existing.status,
    shouldPersist: false,
    shouldQueueAlert: false,
  };
}
