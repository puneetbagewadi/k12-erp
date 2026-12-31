import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  AttendanceSyncBatchInputSchema,
  type AttendanceRosterResponse,
  type AttendanceStatus,
  type AttendanceSyncBatchResponse,
  type AttendanceSyncResultItem,
} from '@k12-erp/contracts';
import { DatabaseService } from '../database/database.service';
import { AuditService } from '../audit/audit.service';
import { TenantContextGuard } from '../auth/tenant-context.guard';
import { TenantCtx, type TenantRequestContext } from '../auth/tenant-context.decorator';
import { isCampusAllowed } from '../common/maker-checker';
import { resolveLwwTransition } from './attendance-sync';

const ATTENDANCE_ROLES = new Set([
  'SYSTEM_ADMIN',
  'TRUST_CFO',
  'CAMPUS_PRINCIPAL',
  'ACADEMIC_COORDINATOR',
  'TEACHER',
  'HR_ADMIN',
]);

@Controller('v1/attendance')
@UseGuards(TenantContextGuard)
export class AttendanceController {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  private assertRole(ctx: TenantRequestContext): void {
    if (!ctx.allowedRoles.some((r) => ATTENDANCE_ROLES.has(r))) {
      throw new ForbiddenException('Role lacks access to daily attendance');
    }
  }

  @Get('roster')
  async getRoster(
    @TenantCtx() ctx: TenantRequestContext,
    @Query('date') date?: string,
    @Query('classSection') classSection?: string,
  ): Promise<AttendanceRosterResponse> {
    this.assertRole(ctx);
    const attendanceDate = date && /^\d{4}-\d{2}-\d{2}$/.test(date)
      ? date
      : new Date().toISOString().slice(0, 10);

    const [campusRes, ayRes] = await Promise.all([
      this.db.query<{ id: string; name: string }>(
        `SELECT id, name FROM public.campuses
          WHERE tenant_id = $1 AND is_active = true
            AND ($2::uuid IS NULL OR id = $2::uuid)
            AND ($3::uuid[] IS NULL OR id = ANY($3::uuid[]))
          ORDER BY code LIMIT 1`,
        [ctx.tenantId, ctx.campusId, ctx.campusIds],
      ),
      this.db.query<{ id: string; code: string }>(
        `SELECT id, code FROM public.academic_years
          WHERE tenant_id = $1
          ORDER BY is_active DESC, starts_on DESC LIMIT 1`,
        [ctx.tenantId],
      ),
    ]);

    const campus = campusRes.rows[0];
    const ay = ayRes.rows[0];
    if (!campus || !ay) {
      throw new BadRequestException('No active campus or academic year configured');
    }

    const stuRes = await this.db.query<{
      id: string;
      admission_no: string;
      roll_no: string | null;
      full_name: string;
      grade_label: string | null;
      section_label: string | null;
      status: AttendanceStatus | null;
      client_event_id: string | null;
      recorded_at: Date | null;
      conflict_resolved: boolean | null;
    }>(
      `SELECT s.id, s.admission_no, s.roll_no, s.full_name, s.grade_label, s.section_label,
              a.status, a.client_event_id, a.recorded_at, a.conflict_resolved
         FROM public.students s
         LEFT JOIN public.daily_attendance_logs a
           ON a.tenant_id = s.tenant_id
          AND a.student_id = s.id
          AND a.attendance_date = $3::date
        WHERE s.tenant_id = $1
          AND s.campus_id = $2
          AND s.status IN ('ACTIVE', 'TC_HOLD')
        ORDER BY COALESCE(s.roll_no, s.admission_no) ASC`,
      [ctx.tenantId, campus.id, attendanceDate],
    );

    const section = classSection?.trim() || 'Grade 8-B';
    return {
      campusId: campus.id,
      campusName: campus.name,
      academicYearId: ay.id,
      academicYearCode: ay.code,
      classSection: section,
      attendanceDate,
      students: stuRes.rows.map((r, idx) => ({
        studentId: r.id,
        admissionNo: r.admission_no,
        rollNo: r.roll_no ?? String(idx + 1).padStart(2, '0'),
        fullName: r.full_name,
        classSection: r.grade_label
          ? `${r.grade_label}${r.section_label ? `-${r.section_label}` : ''}`
          : section,
        currentStatus: r.status,
        lastClientEventId: r.client_event_id,
        lastRecordedAt: r.recorded_at ? new Date(r.recorded_at).toISOString() : null,
        conflictResolved: Boolean(r.conflict_resolved),
      })),
    };
  }

  @Post('sync')
  async syncBatch(
    @TenantCtx() ctx: TenantRequestContext,
    @Body() body: unknown,
  ): Promise<AttendanceSyncBatchResponse> {
    this.assertRole(ctx);
    const parsed = AttendanceSyncBatchInputSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }

    const events = parsed.data.events;
    const results: AttendanceSyncResultItem[] = [];
    let appliedCount = 0;
    let duplicateCount = 0;
    let conflictResolvedCount = 0;
    let staleIgnoredCount = 0;
    let alertsQueuedCount = 0;

    await this.db.withTransaction(async (client) => {
      const seenEventIds = new Set<string>();
      const ids = events.map((e) => e.clientEventId);
      const receiptRes = await client.query<{ client_event_id: string }>(
        `SELECT client_event_id FROM public.attendance_sync_receipts
          WHERE tenant_id = $1 AND client_event_id = ANY($2::text[])`,
        [ctx.tenantId, ids],
      );
      for (const r of receiptRes.rows) seenEventIds.add(r.client_event_id);

      for (const evt of events) {
        if (!isCampusAllowed(ctx.campusIds, evt.campusId)) {
          throw new ForbiddenException(`Cannot sync attendance for campus ${evt.campusId}`);
        }

        const existingRes = await client.query<{
          id: string;
          status: AttendanceStatus;
          recorded_at: Date;
          client_event_id: string;
        }>(
          `SELECT id, status, recorded_at, client_event_id
             FROM public.daily_attendance_logs
            WHERE tenant_id = $1 AND student_id = $2 AND attendance_date = $3::date
            FOR UPDATE`,
          [ctx.tenantId, evt.studentId, evt.attendanceDate],
        );

        const ex = existingRes.rows[0]
          ? {
              status: existingRes.rows[0].status,
              recordedAtMs: new Date(existingRes.rows[0].recorded_at).getTime(),
              clientEventId: existingRes.rows[0].client_event_id,
            }
          : null;

        const decision = resolveLwwTransition({
          alreadySeenEventIds: seenEventIds,
          existing: ex,
          incomingStatus: evt.status,
          incomingClientEventId: evt.clientEventId,
          incomingRecordedAtMs: Date.parse(evt.recordedAt),
        });

        seenEventIds.add(evt.clientEventId);

        if (decision.outcome === 'DUPLICATE_IGNORED') {
          duplicateCount += 1;
        } else if (decision.outcome === 'STALE_IGNORED') {
          staleIgnoredCount += 1;
          await client.query(
            `INSERT INTO public.attendance_sync_receipts (tenant_id, client_event_id, student_id, attendance_date, outcome, recorded_at)
             VALUES ($1, $2, $3, $4::date, 'STALE_IGNORED', $5::timestamptz)
             ON CONFLICT (tenant_id, client_event_id) DO NOTHING`,
            [ctx.tenantId, evt.clientEventId, evt.studentId, evt.attendanceDate, evt.recordedAt],
          );
        } else {
          if (decision.outcome === 'CONFLICT_LWW_APPLIED') conflictResolvedCount += 1;
          else appliedCount += 1;

          await client.query(
            `INSERT INTO public.daily_attendance_logs
               (tenant_id, campus_id, academic_year_id, student_id, attendance_date, class_section,
                status, client_event_id, recorded_at, recorded_by_user_id, conflict_resolved, previous_status)
             VALUES ($1, $2, $3, $4, $5::date, $6, $7, $8, $9::timestamptz, $10, $11, $12)
             ON CONFLICT (tenant_id, student_id, attendance_date)
             DO UPDATE SET
               status = EXCLUDED.status,
               client_event_id = EXCLUDED.client_event_id,
               recorded_at = EXCLUDED.recorded_at,
               server_received_at = now(),
               recorded_by_user_id = EXCLUDED.recorded_by_user_id,
               conflict_resolved = EXCLUDED.conflict_resolved,
               previous_status = EXCLUDED.previous_status,
               version = public.daily_attendance_logs.version + 1`,
            [
              ctx.tenantId,
              evt.campusId,
              evt.academicYearId,
              evt.studentId,
              evt.attendanceDate,
              evt.classSection,
              evt.status,
              evt.clientEventId,
              evt.recordedAt,
              ctx.userId,
              decision.outcome === 'CONFLICT_LWW_APPLIED',
              decision.previousStatus,
            ],
          );

          await client.query(
            `INSERT INTO public.attendance_sync_receipts (tenant_id, client_event_id, student_id, attendance_date, outcome, recorded_at)
             VALUES ($1, $2, $3, $4::date, $5, $6::timestamptz)
             ON CONFLICT (tenant_id, client_event_id) DO NOTHING`,
            [ctx.tenantId, evt.clientEventId, evt.studentId, evt.attendanceDate, decision.outcome, evt.recordedAt],
          );

          if (decision.outcome === 'CONFLICT_LWW_APPLIED') {
            await this.audit.logDomainEventTx(client, {
              tenantId: ctx.tenantId,
              campusId: evt.campusId,
              actorUserId: ctx.userId,
              actorRoleCode: ctx.activeRole,
              action: 'attendance.conflict_lww_resolved',
              resourceType: 'daily_attendance',
              resourceId: `${evt.studentId}:${evt.attendanceDate}`,
              beforeState: { status: decision.previousStatus },
              afterState: { status: evt.status, clientEventId: evt.clientEventId },
              requestId: ctx.requestId,
              clientIp: ctx.clientIp,
            });
          }

          if (decision.shouldQueueAlert) {
            alertsQueuedCount += 1;
            await this.audit.enqueueOutboxTx(client, {
              tenantId: ctx.tenantId,
              campusId: evt.campusId,
              eventType: 'attendance.absent.alert',
              aggregateType: 'daily_attendance',
              aggregateId: evt.studentId,
              idempotencyKey: `absent-alert:${evt.attendanceDate}:${evt.studentId}:${evt.clientEventId}`,
              payload: {
                studentId: evt.studentId,
                attendanceDate: evt.attendanceDate,
                classSection: evt.classSection,
                channels: ['SMS_DLT', 'FCM_PUSH'],
              },
            });
          }
        }

        results.push({
          clientEventId: evt.clientEventId,
          studentId: evt.studentId,
          outcome: decision.outcome,
          effectiveStatus: decision.effectiveStatus,
          previousStatus: decision.previousStatus,
          alertQueued: decision.shouldQueueAlert,
        });
      }
    });

    return {
      results,
      appliedCount,
      duplicateCount,
      conflictResolvedCount,
      staleIgnoredCount,
      alertsQueuedCount,
    };
  }
}
