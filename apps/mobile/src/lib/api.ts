import {
  AttendanceRosterResponseSchema,
  AttendanceSyncBatchResponseSchema,
  type AttendanceRosterResponse,
  type AttendanceSyncBatchInput,
  type AttendanceSyncBatchResponse,
} from '@k12-erp/contracts';

const BASE_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

export interface MobileAuthContext {
  token?: string | null;
  tenantId?: string | null;
  campusId?: string | null;
}

function buildHeaders(ctx: MobileAuthContext): Headers {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  if (ctx.token) headers.set('Authorization', `Bearer ${ctx.token}`);
  if (ctx.tenantId) headers.set('X-Tenant-Id', ctx.tenantId);
  if (ctx.campusId) headers.set('X-Campus-Id', ctx.campusId);
  return headers;
}

export async function fetchAttendanceRoster(
  ctx: MobileAuthContext,
  date: string,
): Promise<AttendanceRosterResponse> {
  const res = await fetch(
    `${BASE_URL}/v1/attendance/roster?date=${encodeURIComponent(date)}`,
    { headers: buildHeaders(ctx), cache: 'no-store' },
  );
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(body?.message ?? `Unable to load roster (${res.status})`);
  }
  return AttendanceRosterResponseSchema.parse(await res.json());
}

export async function syncAttendanceBatch(
  ctx: MobileAuthContext,
  input: AttendanceSyncBatchInput,
): Promise<AttendanceSyncBatchResponse> {
  const res = await fetch(`${BASE_URL}/v1/attendance/sync`, {
    method: 'POST',
    headers: buildHeaders(ctx),
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(body?.message ?? `Sync failed (${res.status})`);
  }
  return AttendanceSyncBatchResponseSchema.parse(await res.json());
}
