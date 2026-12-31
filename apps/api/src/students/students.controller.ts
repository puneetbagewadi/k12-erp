import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApproveTcWaiverInputSchema,
  IssueTcInputSchema,
  RequestTcWaiverInputSchema,
  type RoleCode,
  type StepUpMethod,
  type Student360Detail,
  type StudentSummary,
  type StudentsDirectoryResponse,
  type TcWaiverApproval,
} from '@k12-erp/contracts';
import { DatabaseService } from '../database/database.service';
import { AuditService } from '../audit/audit.service';
import { TenantContextGuard } from '../auth/tenant-context.guard';
import { TenantCtx, type TenantRequestContext } from '../auth/tenant-context.decorator';
import { canIssueTc, evaluateWaiverReview, isCampusAllowed } from '../common/maker-checker';

const DIRECTORY_ROLES = new Set([
  'SYSTEM_ADMIN',
  'TRUST_CFO',
  'CAMPUS_PRINCIPAL',
  'ACADEMIC_COORDINATOR',
  'BURSAR',
  'HR_ADMIN',
  'TEACHER',
  'GATE_SECURITY',
]);

const WAIVER_MAKER_ROLES = new Set(['BURSAR', 'HR_ADMIN', 'ACADEMIC_COORDINATOR', 'SYSTEM_ADMIN']);

interface WaiverRow extends Record<string, unknown> {
  id: string;
  tc_request_id: string;
  waived_amount_paise: string;
  justification: string;
  status: TcWaiverApproval['status'];
  requires_cfo_approval: boolean;
  maker_user_id: string;
  maker_role_code: RoleCode;
  maker_name: string | null;
  maker_submitted_at: Date;
  checker_1_user_id: string | null;
  checker_1_role_code: RoleCode | null;
  checker_1_name: string | null;
  checker_1_approved_at: Date | null;
  checker_1_step_up: StepUpMethod | null;
  checker_2_user_id: string | null;
  checker_2_role_code: RoleCode | null;
  checker_2_name: string | null;
  checker_2_approved_at: Date | null;
  checker_2_step_up: StepUpMethod | null;
  rejection_reason: string | null;
  version: number;
}

function mapWaiver(w: WaiverRow): TcWaiverApproval {
  return {
    id: w.id,
    tcRequestId: w.tc_request_id,
    waivedAmountPaise: Number(w.waived_amount_paise),
    justification: w.justification,
    status: w.status,
    requiresCfoApproval: w.requires_cfo_approval,
    makerUserId: w.maker_user_id,
    makerRoleCode: w.maker_role_code,
    makerName: w.maker_name,
    makerSubmittedAt: new Date(w.maker_submitted_at).toISOString(),
    checker1UserId: w.checker_1_user_id,
    checker1RoleCode: w.checker_1_role_code,
    checker1Name: w.checker_1_name,
    checker1ApprovedAt: w.checker_1_approved_at ? new Date(w.checker_1_approved_at).toISOString() : null,
    checker1StepUp: w.checker_1_step_up,
    checker2UserId: w.checker_2_user_id,
    checker2RoleCode: w.checker_2_role_code,
    checker2Name: w.checker_2_name,
    checker2ApprovedAt: w.checker_2_approved_at ? new Date(w.checker_2_approved_at).toISOString() : null,
    checker2StepUp: w.checker_2_step_up,
    rejectionReason: w.rejection_reason,
    version: w.version,
  };
}

@Controller('v1/students')
@UseGuards(TenantContextGuard)
export class StudentsController {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  private assertDirectoryRole(ctx: TenantRequestContext): void {
    if (!ctx.allowedRoles.some((r) => DIRECTORY_ROLES.has(r))) {
      throw new ForbiddenException('Role lacks access to Student Directory');
    }
  }

  @Get()
  async listStudents(
    @TenantCtx() ctx: TenantRequestContext,
    @Query('tab') tab?: string,
    @Query('search') search?: string,
  ): Promise<StudentsDirectoryResponse> {
    this.assertDirectoryRole(ctx);
    const term = search?.trim() ? `%${search.trim()}%` : null;

    const res = await this.db.query<{
      id: string;
      tenant_id: string;
      campus_id: string;
      campus_name: string;
      admission_no: string;
      full_name: string;
      grade_label: string | null;
      section_label: string | null;
      roll_no: string | null;
      board: StudentSummary['board'];
      guardian_name: string | null;
      status: StudentSummary['status'];
      outstanding_fee_paise: string;
      rfid_card_status: StudentSummary['rfidCardStatus'];
      open_hold_count: string;
      tc_status: StudentSummary['tcRequestStatus'];
      tc_no: string | null;
    }>(
      `SELECT s.id, s.tenant_id, s.campus_id, c.name AS campus_name, s.admission_no, s.full_name,
              s.grade_label, s.section_label, s.roll_no, s.board, s.guardian_name, s.status,
              s.outstanding_fee_paise, s.rfid_card_status,
              (SELECT count(*)::text FROM public.student_tc_holds h
                WHERE h.tenant_id = s.tenant_id AND h.student_id = s.id AND h.status = 'HOLD') AS open_hold_count,
              tr.status AS tc_status,
              tr.tc_no
         FROM public.students s
         JOIN public.campuses c ON c.tenant_id = s.tenant_id AND c.id = s.campus_id
         LEFT JOIN LATERAL (
             SELECT status, tc_no FROM public.student_tc_requests r
              WHERE r.tenant_id = s.tenant_id AND r.student_id = s.id
              ORDER BY r.created_at DESC LIMIT 1
         ) tr ON true
        WHERE s.tenant_id = $1
          AND ($2::uuid IS NULL OR s.campus_id = $2::uuid)
          AND ($3::uuid[] IS NULL OR s.campus_id = ANY($3::uuid[]))
          AND ($4::text IS NULL OR s.full_name ILIKE $4 OR s.admission_no ILIKE $4 OR COALESCE(s.guardian_name, '') ILIKE $4)
        ORDER BY (s.status = 'TC_HOLD') DESC, s.full_name ASC`,
      [ctx.tenantId, ctx.campusId, ctx.campusIds, term],
    );

    const allItems: StudentSummary[] = res.rows.map((r) => ({
      id: r.id,
      tenantId: r.tenant_id,
      campusId: r.campus_id,
      campusName: r.campus_name,
      admissionNo: r.admission_no,
      fullName: r.full_name,
      gradeLabel: r.grade_label,
      sectionLabel: r.section_label,
      rollNo: r.roll_no,
      board: r.board,
      guardianName: r.guardian_name,
      status: r.status,
      outstandingFeePaise: Number(r.outstanding_fee_paise),
      rfidCardStatus: r.rfid_card_status,
      openHoldCount: Number(r.open_hold_count),
      tcRequestStatus: r.tc_status,
      tcNo: r.tc_no,
    }));

    const counts = {
      tcQueue: allItems.filter((i) => i.status === 'TC_HOLD' || i.tcRequestStatus === 'OPEN' || i.tcRequestStatus === 'READY').length,
      active: allItems.filter((i) => i.status === 'ACTIVE').length,
      tcHolds: allItems.filter((i) => i.openHoldCount > 0).length,
      cleared: allItems.filter((i) => i.openHoldCount === 0 && (i.tcRequestStatus === 'OPEN' || i.tcRequestStatus === 'READY' || i.tcRequestStatus === 'ISSUED')).length,
      total: allItems.length,
    };

    const items =
      tab === 'tc'
        ? allItems.filter((i) => i.status === 'TC_HOLD' || i.tcRequestStatus === 'OPEN' || i.tcRequestStatus === 'READY')
        : tab === 'active'
          ? allItems.filter((i) => i.status === 'ACTIVE')
          : allItems;

    return { items, counts };
  }

  @Get(':id')
  async getStudent360(
    @TenantCtx() ctx: TenantRequestContext,
    @Param('id') id: string,
  ): Promise<Student360Detail> {
    this.assertDirectoryRole(ctx);
    const stuRes = await this.db.query<{
      id: string;
      tenant_id: string;
      campus_id: string;
      campus_name: string;
      admission_no: string;
      full_name: string;
      grade_label: string | null;
      section_label: string | null;
      roll_no: string | null;
      board: StudentSummary['board'];
      guardian_name: string | null;
      status: StudentSummary['status'];
      outstanding_fee_paise: string;
      rfid_card_status: StudentSummary['rfidCardStatus'];
      dob: string | null;
      gender: string | null;
      tc_hold_reason: string | null;
      id_ref_token: string | null;
      consent_recorded_at: Date | null;
    }>(
      `SELECT s.*, c.name AS campus_name
         FROM public.students s
         JOIN public.campuses c ON c.tenant_id = s.tenant_id AND c.id = s.campus_id
        WHERE s.tenant_id = $1 AND s.id = $2`,
      [ctx.tenantId, id],
    );
    const s = stuRes.rows[0];
    if (!s) throw new NotFoundException('Student not found');
    if (!isCampusAllowed(ctx.campusIds, s.campus_id)) {
      await this.audit.logSecurityEvent({
        actorUserId: ctx.userId,
        claimedTenantId: ctx.tenantId,
        claimedCampusId: s.campus_id,
        resourceType: 'student',
        resourceId: id,
        reason: 'cross_campus_student_read',
        requestId: ctx.requestId,
        clientIp: ctx.clientIp,
      });
      throw new ForbiddenException('Access denied for campus');
    }

    const [reqRes, holdRes] = await Promise.all([
      this.db.query<{
        id: string;
        tc_no: string;
        status: StudentSummary['tcRequestStatus'];
        reason: string | null;
        issued_at: Date | null;
        version: number;
      }>(
        `SELECT id, tc_no, status, reason, issued_at, version
           FROM public.student_tc_requests
          WHERE tenant_id = $1 AND student_id = $2
          ORDER BY created_at DESC LIMIT 1`,
        [ctx.tenantId, id],
      ),
      this.db.query<{
        id: string;
        department: 'LIBRARY' | 'HOSTEL' | 'FEE_LEDGER' | 'TRANSPORT' | 'LAB';
        status: 'HOLD' | 'CLEARED' | 'WAIVED';
        amount_due_paise: string;
        summary: string;
        resolved_at: Date | null;
      }>(
        `SELECT id, department, status, amount_due_paise, summary, resolved_at
           FROM public.student_tc_holds
          WHERE tenant_id = $1 AND student_id = $2
          ORDER BY department`,
        [ctx.tenantId, id],
      ),
    ]);

    const tcReq = reqRes.rows[0] ?? null;
    let waiver: TcWaiverApproval | null = null;
    if (tcReq) {
      const wRes = await this.db.query<WaiverRow>(
        `SELECT w.*,
                pm.full_name AS maker_name,
                pc1.full_name AS checker_1_name,
                pc2.full_name AS checker_2_name
           FROM public.tc_waiver_approvals w
           LEFT JOIN public.profiles pm ON pm.id = w.maker_user_id
           LEFT JOIN public.profiles pc1 ON pc1.id = w.checker_1_user_id
           LEFT JOIN public.profiles pc2 ON pc2.id = w.checker_2_user_id
          WHERE w.tenant_id = $1 AND w.tc_request_id = $2
          ORDER BY w.created_at DESC LIMIT 1`,
        [ctx.tenantId, tcReq.id],
      );
      if (wRes.rows[0]) waiver = mapWaiver(wRes.rows[0]);
    }

    const holds = holdRes.rows.map((h) => ({
      id: h.id,
      department: h.department,
      status: h.status,
      amountDuePaise: Number(h.amount_due_paise),
      summary: h.summary,
      resolvedAt: h.resolved_at ? new Date(h.resolved_at).toISOString() : null,
    }));
    const openHoldCount = holds.filter((h) => h.status === 'HOLD').length;

    return {
      id: s.id,
      tenantId: s.tenant_id,
      campusId: s.campus_id,
      campusName: s.campus_name,
      admissionNo: s.admission_no,
      fullName: s.full_name,
      gradeLabel: s.grade_label,
      sectionLabel: s.section_label,
      rollNo: s.roll_no,
      board: s.board,
      guardianName: s.guardian_name,
      status: s.status,
      outstandingFeePaise: Number(s.outstanding_fee_paise),
      rfidCardStatus: s.rfid_card_status,
      openHoldCount,
      tcRequestStatus: tcReq?.status ?? null,
      tcNo: tcReq?.tc_no ?? null,
      dob: s.dob,
      gender: s.gender,
      tcHoldReason: s.tc_hold_reason,
      idRefToken: s.id_ref_token,
      consentRecordedAt: s.consent_recorded_at ? new Date(s.consent_recorded_at).toISOString() : null,
      tcRequest: tcReq
        ? {
            id: tcReq.id,
            tcNo: tcReq.tc_no,
            status: tcReq.status!,
            reason: tcReq.reason,
            issuedAt: tcReq.issued_at ? new Date(tcReq.issued_at).toISOString() : null,
            version: tcReq.version,
          }
        : null,
      holds,
      waiver,
      canIssueTc: canIssueTc({
        tcRequestStatus: tcReq?.status ?? null,
        openHoldCount,
        waiverStatus: waiver?.status ?? null,
      }),
    };
  }

  @Post(':id/tc-waivers')
  async requestWaiver(
    @TenantCtx() ctx: TenantRequestContext,
    @Param('id') studentId: string,
    @Body() body: unknown,
  ): Promise<TcWaiverApproval> {
    if (!ctx.allowedRoles.some((r) => WAIVER_MAKER_ROLES.has(r))) {
      throw new ForbiddenException('Only BURSAR, HR_ADMIN, or ACADEMIC_COORDINATOR can submit waiver requests');
    }
    const parsed = RequestTcWaiverInputSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const input = parsed.data;

    return this.db.withTransaction(async (client) => {
      const reqRes = await client.query<{ id: string; campus_id: string; status: string }>(
        `SELECT id, campus_id, status FROM public.student_tc_requests
          WHERE tenant_id = $1 AND id = $2 AND student_id = $3`,
        [ctx.tenantId, input.tcRequestId, studentId],
      );
      const tcReq = reqRes.rows[0];
      if (!tcReq) throw new NotFoundException('TC request not found');
      if (!isCampusAllowed(ctx.campusIds, tcReq.campus_id)) {
        throw new ForbiddenException('Access denied for campus');
      }

      const ins = await client.query<WaiverRow>(
        `INSERT INTO public.tc_waiver_approvals
           (tenant_id, campus_id, tc_request_id, student_id, waived_amount_paise, justification,
            status, requires_cfo_approval, maker_user_id, maker_role_code)
         VALUES ($1, $2, $3, $4, $5, $6, 'PENDING', $7, $8, $9)
         RETURNING *, (SELECT full_name FROM public.profiles WHERE id = $8) AS maker_name,
                   NULL::text AS checker_1_name, NULL::text AS checker_2_name`,
        [
          ctx.tenantId,
          tcReq.campus_id,
          input.tcRequestId,
          studentId,
          input.waivedAmountPaise,
          input.justification,
          input.requiresCfoApproval,
          ctx.userId,
          ctx.activeRole,
        ],
      );

      await this.audit.logDomainEventTx(client, {
        tenantId: ctx.tenantId,
        campusId: tcReq.campus_id,
        actorUserId: ctx.userId,
        actorRoleCode: ctx.activeRole,
        action: 'tc.waiver.requested',
        resourceType: 'tc_waiver_approval',
        resourceId: ins.rows[0].id,
        afterState: { studentId, tcRequestId: input.tcRequestId, waivedAmountPaise: input.waivedAmountPaise },
        requestId: ctx.requestId,
        clientIp: ctx.clientIp,
      });

      return mapWaiver(ins.rows[0]);
    });
  }

  @Post(':id/tc-waivers/:waiverId/review')
  async reviewWaiver(
    @TenantCtx() ctx: TenantRequestContext,
    @Param('id') studentId: string,
    @Param('waiverId') waiverId: string,
    @Body() body: unknown,
  ): Promise<TcWaiverApproval> {
    const parsed = ApproveTcWaiverInputSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const input = parsed.data;

    return this.db.withTransaction(async (client) => {
      const existing = await client.query<{
        id: string;
        campus_id: string;
        status: TcWaiverApproval['status'];
        requires_cfo_approval: boolean;
        maker_user_id: string;
        checker_1_user_id: string | null;
        version: number;
      }>(
        `SELECT id, campus_id, status, requires_cfo_approval, maker_user_id, checker_1_user_id, version
           FROM public.tc_waiver_approvals
          WHERE tenant_id = $1 AND id = $2 AND student_id = $3
          FOR UPDATE`,
        [ctx.tenantId, waiverId, studentId],
      );
      const w = existing.rows[0];
      if (!w) throw new NotFoundException('Waiver request not found');
      if (!isCampusAllowed(ctx.campusIds, w.campus_id)) {
        throw new ForbiddenException('Access denied for campus');
      }
      if (w.version !== input.expectedVersion) {
        throw new ConflictException('Waiver was updated by another user; please refresh');
      }

      const decision = evaluateWaiverReview({
        actorUserId: ctx.userId,
        actorRole: ctx.activeRole,
        waiverStatus: w.status,
        requiresCfoApproval: w.requires_cfo_approval,
        makerUserId: w.maker_user_id,
        checker1UserId: w.checker_1_user_id,
        stepUpMethod: ctx.stepUpMethod,
        decision: input.decision,
      });

      if (!decision.allowed) {
        await this.audit.logDomainEventTx(client, {
          tenantId: ctx.tenantId,
          campusId: w.campus_id,
          actorUserId: ctx.userId,
          actorRoleCode: ctx.activeRole,
          action: 'tc.waiver.review_denied',
          outcome: 'DENIED',
          resourceType: 'tc_waiver_approval',
          resourceId: waiverId,
          metadata: { reason: decision.reason },
          requestId: ctx.requestId,
          clientIp: ctx.clientIp,
        });
        if (decision.httpStatus === 409) throw new ConflictException(decision.reason);
        throw new ForbiddenException(decision.reason);
      }

      const updSql =
        decision.slot === 'CHECKER_1'
          ? `UPDATE public.tc_waiver_approvals
                SET status = $3,
                    checker_1_user_id = $4,
                    checker_1_role_code = $5,
                    checker_1_approved_at = now(),
                    checker_1_step_up = $6,
                    rejection_reason = CASE WHEN $3 = 'REJECTED' THEN $7 ELSE rejection_reason END,
                    version = version + 1
              WHERE tenant_id = $1 AND id = $2
              RETURNING *,
                (SELECT full_name FROM public.profiles WHERE id = maker_user_id) AS maker_name,
                (SELECT full_name FROM public.profiles WHERE id = checker_1_user_id) AS checker_1_name,
                (SELECT full_name FROM public.profiles WHERE id = checker_2_user_id) AS checker_2_name`
          : `UPDATE public.tc_waiver_approvals
                SET status = $3,
                    checker_2_user_id = $4,
                    checker_2_role_code = $5,
                    checker_2_approved_at = now(),
                    checker_2_step_up = $6,
                    rejection_reason = CASE WHEN $3 = 'REJECTED' THEN $7 ELSE rejection_reason END,
                    version = version + 1
              WHERE tenant_id = $1 AND id = $2
              RETURNING *,
                (SELECT full_name FROM public.profiles WHERE id = maker_user_id) AS maker_name,
                (SELECT full_name FROM public.profiles WHERE id = checker_1_user_id) AS checker_1_name,
                (SELECT full_name FROM public.profiles WHERE id = checker_2_user_id) AS checker_2_name`;

      const upd = await client.query<WaiverRow>(updSql, [
        ctx.tenantId,
        waiverId,
        decision.nextStatus,
        ctx.userId,
        ctx.activeRole,
        ctx.stepUpMethod,
        input.rejectionReason ?? null,
      ]);

      await this.audit.logDomainEventTx(client, {
        tenantId: ctx.tenantId,
        campusId: w.campus_id,
        actorUserId: ctx.userId,
        actorRoleCode: ctx.activeRole,
        action: `tc.waiver.${input.decision.toLowerCase()}`,
        resourceType: 'tc_waiver_approval',
        resourceId: waiverId,
        beforeState: { status: w.status },
        afterState: { status: decision.nextStatus, slot: decision.slot, stepUpMethod: ctx.stepUpMethod },
        requestId: ctx.requestId,
        clientIp: ctx.clientIp,
      });

      return mapWaiver(upd.rows[0]);
    });
  }

  @Post(':id/tc-issue')
  async issueTc(
    @TenantCtx() ctx: TenantRequestContext,
    @Param('id') studentId: string,
    @Body() body: unknown,
  ): Promise<{ tcNo: string; status: 'ISSUED'; issuedAt: string }> {
    if (!ctx.allowedRoles.some((r) => ['CAMPUS_PRINCIPAL', 'TRUST_CFO', 'SYSTEM_ADMIN'].includes(r))) {
      throw new ForbiddenException('Only Principal or Trust CFO can issue Transfer Certificates');
    }
    const parsed = IssueTcInputSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const input = parsed.data;

    return this.db.withTransaction(async (client) => {
      const reqRes = await client.query<{
        id: string;
        campus_id: string;
        tc_no: string;
        status: string;
        version: number;
      }>(
        `SELECT id, campus_id, tc_no, status, version
           FROM public.student_tc_requests
          WHERE tenant_id = $1 AND id = $2 AND student_id = $3
          FOR UPDATE`,
        [ctx.tenantId, input.tcRequestId, studentId],
      );
      const tcReq = reqRes.rows[0];
      if (!tcReq) throw new NotFoundException('TC request not found');
      if (!isCampusAllowed(ctx.campusIds, tcReq.campus_id)) {
        throw new ForbiddenException('Access denied for campus');
      }
      if (tcReq.version !== input.expectedVersion) {
        throw new ConflictException('TC request was modified; please refresh');
      }

      const [holdRes, waiverRes] = await Promise.all([
        client.query<{ cnt: string }>(
          `SELECT count(*)::text AS cnt FROM public.student_tc_holds
            WHERE tenant_id = $1 AND student_id = $2 AND status = 'HOLD'`,
          [ctx.tenantId, studentId],
        ),
        client.query<{ status: string }>(
          `SELECT status FROM public.tc_waiver_approvals
            WHERE tenant_id = $1 AND tc_request_id = $2 AND status = 'APPROVED'
            LIMIT 1`,
          [ctx.tenantId, tcReq.id],
        ),
      ]);

      if (
        !canIssueTc({
          tcRequestStatus: tcReq.status,
          openHoldCount: Number(holdRes.rows[0].cnt),
          waiverStatus: waiverRes.rows[0]?.status ?? null,
        })
      ) {
        throw new ConflictException('Cannot issue TC while unresolved holds remain without an APPROVED dual-approval waiver');
      }

      const upd = await client.query<{ issued_at: Date }>(
        `UPDATE public.student_tc_requests
            SET status = 'ISSUED', issued_by = $3, issued_at = now(), version = version + 1
          WHERE tenant_id = $1 AND id = $2
          RETURNING issued_at`,
        [ctx.tenantId, tcReq.id, ctx.userId],
      );

      await client.query(
        `UPDATE public.students SET status = 'WITHDRAWN', version = version + 1 WHERE tenant_id = $1 AND id = $2`,
        [ctx.tenantId, studentId],
      );

      await this.audit.logDomainEventTx(client, {
        tenantId: ctx.tenantId,
        campusId: tcReq.campus_id,
        actorUserId: ctx.userId,
        actorRoleCode: ctx.activeRole,
        action: 'tc.issued',
        resourceType: 'student_tc_request',
        resourceId: tcReq.id,
        afterState: { tcNo: tcReq.tc_no, studentId, status: 'ISSUED' },
        requestId: ctx.requestId,
        clientIp: ctx.clientIp,
      });

      await this.audit.enqueueOutboxTx(client, {
        tenantId: ctx.tenantId,
        campusId: tcReq.campus_id,
        eventType: 'sis.tc.issued',
        aggregateType: 'student_tc_request',
        aggregateId: tcReq.id,
        idempotencyKey: `tc-issued:${tcReq.id}`,
        payload: { studentId, tcNo: tcReq.tc_no },
      });

      return { tcNo: tcReq.tc_no, status: 'ISSUED', issuedAt: new Date(upd.rows[0].issued_at).toISOString() };
    });
  }
}
