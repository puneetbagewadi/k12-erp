import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  CreateInquiryInputSchema,
  EnrollInquiryInputSchema,
  UpdateInquiryStageInputSchema,
  type AdmissionInquiry,
  type AdmissionStage,
  type AdmissionsKpis,
  type EnrollInquiryResponse,
} from '@k12-erp/contracts';
import { DatabaseService } from '../database/database.service';
import { AuditService } from '../audit/audit.service';
import { TenantContextGuard } from '../auth/tenant-context.guard';
import { TenantCtx, type TenantRequestContext } from '../auth/tenant-context.decorator';
import { isCampusAllowed } from '../common/maker-checker';

const ADMISSIONS_ROLES = new Set([
  'SYSTEM_ADMIN',
  'TRUST_CFO',
  'CAMPUS_PRINCIPAL',
  'ACADEMIC_COORDINATOR',
  'BURSAR',
  'HR_ADMIN',
]);

interface InquiryRow extends Record<string, unknown> {
  id: string;
  tenant_id: string;
  campus_id: string;
  campus_name: string;
  academic_year_id: string;
  inquiry_no: string;
  applicant_name: string;
  grade_applied: string;
  board: AdmissionInquiry['board'];
  stage: AdmissionStage;
  source: AdmissionInquiry['source'];
  tags: string[];
  guardian_name: string;
  guardian_phone: string | null;
  guardian_email: string | null;
  kyc_status: AdmissionInquiry['kycStatus'];
  id_ref_token: string | null;
  assessment_score: string | null;
  assessment_scheduled_on: string | null;
  term1_fee_paise: string;
  proposed_student_code: string | null;
  proposed_roll_no: string | null;
  fee_schedule_triggered: boolean;
  rfid_print_queue_flagged: boolean;
  converted_student_id: string | null;
  enrolled_at: Date | null;
  version: number;
  updated_at: Date;
}

function mapInquiry(r: InquiryRow): AdmissionInquiry {
  return {
    id: r.id,
    tenantId: r.tenant_id,
    campusId: r.campus_id,
    campusName: r.campus_name,
    academicYearId: r.academic_year_id,
    inquiryNo: r.inquiry_no,
    applicantName: r.applicant_name,
    gradeApplied: r.grade_applied,
    board: r.board,
    stage: r.stage,
    source: r.source,
    tags: r.tags ?? [],
    guardianName: r.guardian_name,
    guardianPhone: r.guardian_phone,
    guardianEmail: r.guardian_email,
    kycStatus: r.kyc_status,
    idRefToken: r.id_ref_token,
    assessmentScore: r.assessment_score === null ? null : Number(r.assessment_score),
    assessmentScheduledOn: r.assessment_scheduled_on,
    term1FeePaise: Number(r.term1_fee_paise),
    proposedStudentCode: r.proposed_student_code,
    proposedRollNo: r.proposed_roll_no,
    feeScheduleTriggered: r.fee_schedule_triggered,
    rfidPrintQueueFlagged: r.rfid_print_queue_flagged,
    convertedStudentId: r.converted_student_id,
    enrolledAt: r.enrolled_at ? new Date(r.enrolled_at).toISOString() : null,
    version: r.version,
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

@Controller('v1/admissions')
@UseGuards(TenantContextGuard)
export class AdmissionsController {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  private assertRole(ctx: TenantRequestContext): void {
    if (!ctx.allowedRoles.some((r) => ADMISSIONS_ROLES.has(r))) {
      throw new ForbiddenException('Role lacks access to Admissions CRM');
    }
  }

  @Get('kpis')
  async getKpis(
    @TenantCtx() ctx: TenantRequestContext,
    @Query('academicYearId') academicYearId?: string,
  ): Promise<AdmissionsKpis> {
    this.assertRole(ctx);
    const res = await this.db.query<{
      stage: AdmissionStage;
      kyc_status: string;
      assessment_score: string | null;
      term1_fee_paise: string;
    }>(
      `SELECT stage, kyc_status, assessment_score, term1_fee_paise
         FROM public.admission_inquiries
        WHERE tenant_id = $1
          AND ($2::uuid IS NULL OR campus_id = $2::uuid)
          AND ($3::uuid[] IS NULL OR campus_id = ANY($3::uuid[]))
          AND ($4::uuid IS NULL OR academic_year_id = $4::uuid)`,
      [ctx.tenantId, ctx.campusId, ctx.campusIds, academicYearId ?? null],
    );

    const stageCounts: Record<AdmissionStage, number> = {
      INQUIRY: 0,
      FORM_DOCS: 0,
      ASSESSMENT: 0,
      MERIT_LIST: 0,
      FEE_CLEARANCE: 0,
      ENROLLED: 0,
      WITHDRAWN: 0,
    };
    let formsVerified = 0;
    let meritShortlisted = 0;
    let scoreSum = 0;
    let scoreCount = 0;
    let term1ClearedPaise = 0;

    for (const row of res.rows) {
      stageCounts[row.stage] = (stageCounts[row.stage] ?? 0) + 1;
      if (row.kyc_status === 'VERIFIED') formsVerified += 1;
      if (['MERIT_LIST', 'FEE_CLEARANCE', 'ENROLLED'].includes(row.stage)) meritShortlisted += 1;
      if (row.assessment_score !== null) {
        scoreSum += Number(row.assessment_score);
        scoreCount += 1;
      }
      if (row.stage === 'ENROLLED') {
        term1ClearedPaise += Number(row.term1_fee_paise);
      }
    }

    const total = res.rows.length;
    return {
      totalInquiries: total,
      formsVerified,
      formsVerifiedPct: total > 0 ? Math.round((formsVerified / total) * 1000) / 10 : 0,
      meritShortlisted,
      avgAssessmentScore: scoreCount > 0 ? Math.round((scoreSum / scoreCount) * 10) / 10 : null,
      enrolledCount: stageCounts.ENROLLED,
      term1ClearedPaise,
      stageCounts,
    };
  }

  @Get('inquiries')
  async listInquiries(
    @TenantCtx() ctx: TenantRequestContext,
    @Query('academicYearId') academicYearId?: string,
    @Query('search') search?: string,
  ): Promise<{ items: AdmissionInquiry[] }> {
    this.assertRole(ctx);
    const term = search?.trim() ? `%${search.trim()}%` : null;
    const res = await this.db.query<InquiryRow>(
      `SELECT i.*, c.name AS campus_name
         FROM public.admission_inquiries i
         JOIN public.campuses c ON c.tenant_id = i.tenant_id AND c.id = i.campus_id
        WHERE i.tenant_id = $1
          AND ($2::uuid IS NULL OR i.campus_id = $2::uuid)
          AND ($3::uuid[] IS NULL OR i.campus_id = ANY($3::uuid[]))
          AND ($4::uuid IS NULL OR i.academic_year_id = $4::uuid)
          AND ($5::text IS NULL OR i.inquiry_no ILIKE $5 OR i.applicant_name ILIKE $5 OR i.grade_applied ILIKE $5)
        ORDER BY i.updated_at DESC`,
      [ctx.tenantId, ctx.campusId, ctx.campusIds, academicYearId ?? null, term],
    );
    return { items: res.rows.map(mapInquiry) };
  }

  @Post('inquiries')
  async createInquiry(
    @TenantCtx() ctx: TenantRequestContext,
    @Body() body: unknown,
  ): Promise<AdmissionInquiry> {
    this.assertRole(ctx);
    const parsed = CreateInquiryInputSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    const input = parsed.data;
    if (!isCampusAllowed(ctx.campusIds, input.campusId)) {
      throw new ForbiddenException('Cannot create inquiry outside your campus scope');
    }

    return this.db.withTransaction(async (client) => {
      const seqRes = await client.query<{ cnt: string }>(
        `SELECT (count(*) + 1)::text AS cnt FROM public.admission_inquiries WHERE tenant_id = $1`,
        [ctx.tenantId],
      );
      const seq = String(Number(seqRes.rows[0].cnt) + 4100).padStart(4, '0');
      const inquiryNo = `INQ-26-${seq}`;
      const proposedStudentCode = `STU-${seq}`;
      const proposedRollNo = `${input.gradeApplied.replace(/[^A-Z0-9]/gi, '').slice(0, 3).toUpperCase() || 'NEW'}-${seq.slice(-3)}`;

      const ins = await client.query<InquiryRow>(
        `INSERT INTO public.admission_inquiries
           (tenant_id, campus_id, academic_year_id, inquiry_no, applicant_name, grade_applied, board, source, tags,
            guardian_name, guardian_phone, guardian_email, term1_fee_paise, proposed_student_code, proposed_roll_no, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
         RETURNING *, (SELECT name FROM public.campuses WHERE id = $2) AS campus_name`,
        [
          ctx.tenantId,
          input.campusId,
          input.academicYearId,
          inquiryNo,
          input.applicantName,
          input.gradeApplied,
          input.board,
          input.source,
          input.tags,
          input.guardianName,
          input.guardianPhone ?? null,
          input.guardianEmail ?? null,
          input.term1FeePaise,
          proposedStudentCode,
          proposedRollNo,
          ctx.userId,
        ],
      );

      await this.audit.logDomainEventTx(client, {
        tenantId: ctx.tenantId,
        campusId: input.campusId,
        actorUserId: ctx.userId,
        actorRoleCode: ctx.activeRole,
        action: 'admissions.inquiry.created',
        resourceType: 'admission_inquiry',
        resourceId: ins.rows[0].id,
        afterState: { inquiryNo, applicantName: input.applicantName, stage: 'INQUIRY' },
        requestId: ctx.requestId,
        clientIp: ctx.clientIp,
      });

      return mapInquiry(ins.rows[0]);
    });
  }

  @Patch('inquiries/:id/stage')
  async updateStage(
    @TenantCtx() ctx: TenantRequestContext,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<AdmissionInquiry> {
    this.assertRole(ctx);
    const parsed = UpdateInquiryStageInputSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    const input = parsed.data;

    return this.db.withTransaction(async (client) => {
      const existing = await client.query<{
        id: string;
        campus_id: string;
        stage: AdmissionStage;
        version: number;
      }>(
        `SELECT id, campus_id, stage, version
           FROM public.admission_inquiries
          WHERE tenant_id = $1 AND id = $2
          FOR UPDATE`,
        [ctx.tenantId, id],
      );
      const row = existing.rows[0];
      if (!row) throw new NotFoundException('Inquiry not found');
      if (!isCampusAllowed(ctx.campusIds, row.campus_id)) {
        throw new ForbiddenException('Access denied for campus');
      }
      if (row.stage === 'ENROLLED') {
        throw new ConflictException('Enrolled inquiries are immutable and cannot move back');
      }
      if (row.version !== input.expectedVersion) {
        throw new ConflictException('Inquiry was modified by another user; please refresh');
      }

      const upd = await client.query<InquiryRow>(
        `UPDATE public.admission_inquiries
            SET stage = $3,
                kyc_status = COALESCE($4, kyc_status),
                assessment_score = COALESCE($5, assessment_score),
                version = version + 1
          WHERE tenant_id = $1 AND id = $2
          RETURNING *, (SELECT name FROM public.campuses WHERE id = campus_id) AS campus_name`,
        [ctx.tenantId, id, input.stage, input.kycStatus ?? null, input.assessmentScore ?? null],
      );

      await this.audit.logDomainEventTx(client, {
        tenantId: ctx.tenantId,
        campusId: row.campus_id,
        actorUserId: ctx.userId,
        actorRoleCode: ctx.activeRole,
        action: 'admissions.inquiry.stage_updated',
        resourceType: 'admission_inquiry',
        resourceId: id,
        beforeState: { stage: row.stage, version: row.version },
        afterState: { stage: input.stage, version: upd.rows[0].version },
        requestId: ctx.requestId,
        clientIp: ctx.clientIp,
      });

      return mapInquiry(upd.rows[0]);
    });
  }

  @Post('inquiries/:id/enroll')
  async enrollInquiry(
    @TenantCtx() ctx: TenantRequestContext,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<EnrollInquiryResponse> {
    this.assertRole(ctx);
    const parsed = EnrollInquiryInputSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    const input = parsed.data;

    return this.db.withTransaction(async (client) => {
      const existing = await client.query<InquiryRow>(
        `SELECT i.*, c.name AS campus_name
           FROM public.admission_inquiries i
           JOIN public.campuses c ON c.tenant_id = i.tenant_id AND c.id = i.campus_id
          WHERE i.tenant_id = $1 AND i.id = $2
          FOR UPDATE`,
        [ctx.tenantId, id],
      );
      const inq = existing.rows[0];
      if (!inq) throw new NotFoundException('Inquiry not found');
      if (!isCampusAllowed(ctx.campusIds, inq.campus_id)) {
        throw new ForbiddenException('Access denied for campus');
      }
      if (inq.stage === 'ENROLLED') {
        throw new ConflictException('Inquiry is already enrolled');
      }
      if (inq.version !== input.expectedVersion) {
        throw new ConflictException('Inquiry was modified by another user; please refresh');
      }

      const [firstName, ...rest] = inq.applicant_name.trim().split(/\s+/);
      const lastName = rest.length > 0 ? rest.join(' ') : null;
      const admissionNo = inq.proposed_student_code || `STU-${inq.inquiry_no.slice(-4)}`;
      const rollNo = inq.proposed_roll_no || `R-${inq.inquiry_no.slice(-3)}`;

      const stu = await client.query<{ id: string }>(
        `INSERT INTO public.students
           (tenant_id, campus_id, admission_no, first_name, last_name, full_name, status,
            admission_academic_year_id, grade_label, roll_no, board, guardian_name,
            outstanding_fee_paise, rfid_card_status, id_ref_token, consent_recorded_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'ACTIVE', $7, $8, $9, $10, $11, $12, $13, $14, now())
         RETURNING id`,
        [
          ctx.tenantId,
          inq.campus_id,
          admissionNo,
          firstName,
          lastName,
          inq.applicant_name,
          inq.academic_year_id,
          inq.grade_applied,
          rollNo,
          inq.board,
          inq.guardian_name,
          input.feeScheduleTriggered ? Number(inq.term1_fee_paise) : 0,
          input.rfidPrintQueueFlagged ? 'PRINT_QUEUED' : 'NOT_ISSUED',
          inq.id_ref_token,
        ],
      );
      const studentId = stu.rows[0].id;

      const upd = await client.query<InquiryRow>(
        `UPDATE public.admission_inquiries
            SET stage = 'ENROLLED',
                converted_student_id = $3,
                fee_schedule_triggered = $4,
                rfid_print_queue_flagged = $5,
                enrolled_at = now(),
                version = version + 1
          WHERE tenant_id = $1 AND id = $2
          RETURNING *, (SELECT name FROM public.campuses WHERE id = campus_id) AS campus_name`,
        [ctx.tenantId, id, studentId, input.feeScheduleTriggered, input.rfidPrintQueueFlagged],
      );

      await this.audit.logDomainEventTx(client, {
        tenantId: ctx.tenantId,
        campusId: inq.campus_id,
        actorUserId: ctx.userId,
        actorRoleCode: ctx.activeRole,
        action: 'admissions.student.enrolled',
        resourceType: 'student',
        resourceId: studentId,
        afterState: { inquiryId: id, admissionNo, rollNo, feeScheduleTriggered: input.feeScheduleTriggered, rfidPrintQueueFlagged: input.rfidPrintQueueFlagged },
        requestId: ctx.requestId,
        clientIp: ctx.clientIp,
      });

      const outboxEventId = await this.audit.enqueueOutboxTx(client, {
        tenantId: ctx.tenantId,
        campusId: inq.campus_id,
        eventType: 'admissions.student.enrolled',
        aggregateType: 'student',
        aggregateId: studentId,
        idempotencyKey: `enroll:${inq.id}`,
        payload: {
          inquiryId: inq.id,
          studentId,
          admissionNo,
          rollNo,
          academicYearId: inq.academic_year_id,
          term1FeePaise: Number(inq.term1_fee_paise),
          feeScheduleTriggered: input.feeScheduleTriggered,
          rfidPrintQueueFlagged: input.rfidPrintQueueFlagged,
        },
      });

      return {
        inquiry: mapInquiry(upd.rows[0]),
        studentId,
        admissionNo,
        rollNo,
        outboxEventId,
      };
    });
  }
}
