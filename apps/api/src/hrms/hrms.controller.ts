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
  LockPayrollInputSchema,
  ReviewLeaveInputSchema,
  type LeaveRequestItem,
  type PayrollRunDetail,
  type RoleCode,
  type StaffCredential,
  type StaffDirectoryItem,
  type StepUpMethod,
} from '@k12-erp/contracts';
import { DatabaseService } from '../database/database.service';
import { AuditService } from '../audit/audit.service';
import { TenantContextGuard } from '../auth/tenant-context.guard';
import { TenantCtx, type TenantRequestContext } from '../auth/tenant-context.decorator';
import { isCampusAllowed } from '../common/maker-checker';
import { computePayrollItemPaise, evaluatePayrollLock, type StatutoryRuleConfig } from './payroll-calc';

const HR_ROLES = new Set([
  'SYSTEM_ADMIN',
  'TRUST_CFO',
  'CAMPUS_PRINCIPAL',
  'HR_ADMIN',
  'ACADEMIC_COORDINATOR',
]);

function credentialStatus(expiresOn: string | null, verifiedAt: Date | null): StaffCredential['status'] {
  if (!verifiedAt && !expiresOn) return 'UNVERIFIED';
  if (!expiresOn) return 'VALID';
  const days = Math.floor((Date.parse(expiresOn) - Date.now()) / 86_400_000);
  if (days < 0) return 'EXPIRED';
  if (days <= 30) return 'EXPIRING';
  return 'VALID';
}

@Controller('v1/hrms')
@UseGuards(TenantContextGuard)
export class HrmsController {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  private assertHrRole(ctx: TenantRequestContext): void {
    if (!ctx.allowedRoles.some((r) => HR_ROLES.has(r))) {
      throw new ForbiddenException('Role lacks access to HRMS & Payroll console');
    }
  }

  @Get('staff')
  async listStaff(@TenantCtx() ctx: TenantRequestContext): Promise<{ items: StaffDirectoryItem[] }> {
    this.assertHrRole(ctx);
    const staffRes = await this.db.query<{
      id: string;
      employee_code: string;
      full_name: string;
      campus_id: string;
      campus_name: string;
      designation: string | null;
      department: string | null;
      is_teaching: boolean;
      employment_type: StaffDirectoryItem['employmentType'];
      base_monthly_paise: string;
      pan_masked: string | null;
      aadhaar_ref_token: string | null;
      bank_account_masked: string | null;
      bank_ifsc_masked: string | null;
    }>(
      `SELECT s.id, s.employee_code, s.full_name, s.campus_id, c.name AS campus_name,
              s.designation, s.department, s.is_teaching, s.employment_type, s.base_monthly_paise,
              s.pan_masked, s.aadhaar_ref_token, s.bank_account_masked, s.bank_ifsc_masked
         FROM public.staff s
         JOIN public.campuses c ON c.tenant_id = s.tenant_id AND c.id = s.campus_id
        WHERE s.tenant_id = $1
          AND ($2::uuid IS NULL OR s.campus_id = $2::uuid)
          AND ($3::uuid[] IS NULL OR s.campus_id = ANY($3::uuid[]))
        ORDER BY s.employee_code`,
      [ctx.tenantId, ctx.campusId, ctx.campusIds],
    );

    const [credRes, balRes] = await Promise.all([
      this.db.query<{
        id: string;
        staff_id: string;
        credential_type: StaffCredential['credentialType'];
        reference_masked: string | null;
        issued_on: string | null;
        expires_on: string | null;
        verified_at: Date | null;
      }>(
        `SELECT id, staff_id, credential_type, reference_masked, issued_on, expires_on, verified_at
           FROM public.staff_credentials WHERE tenant_id = $1`,
        [ctx.tenantId],
      ),
      this.db.query<{
        staff_id: string;
        leave_type: 'CASUAL' | 'ACADEMIC_DUTY' | 'EXAM_DUTY';
        entitled_days: string;
        used_days: string;
      }>(
        `SELECT staff_id, leave_type, entitled_days, used_days
           FROM public.staff_leave_balances WHERE tenant_id = $1`,
        [ctx.tenantId],
      ),
    ]);

    return {
      items: staffRes.rows.map((s) => ({
        id: s.id,
        employeeCode: s.employee_code,
        fullName: s.full_name,
        campusId: s.campus_id,
        campusName: s.campus_name,
        designation: s.designation,
        department: s.department,
        isTeaching: s.is_teaching,
        employmentType: s.employment_type,
        baseMonthlyPaise: Number(s.base_monthly_paise),
        panMasked: s.pan_masked,
        aadhaarRefToken: s.aadhaar_ref_token,
        bankAccountMasked: s.bank_account_masked,
        bankIfscMasked: s.bank_ifsc_masked,
        credentials: credRes.rows
          .filter((c) => c.staff_id === s.id)
          .map((c) => ({
            id: c.id,
            credentialType: c.credential_type,
            referenceMasked: c.reference_masked,
            issuedOn: c.issued_on ? String(c.issued_on).slice(0, 10) : null,
            expiresOn: c.expires_on ? String(c.expires_on).slice(0, 10) : null,
            verifiedAt: c.verified_at ? new Date(c.verified_at).toISOString() : null,
            status: credentialStatus(c.expires_on ? String(c.expires_on).slice(0, 10) : null, c.verified_at),
          })),
        leaveBalances: balRes.rows
          .filter((b) => b.staff_id === s.id)
          .map((b) => ({
            leaveType: b.leave_type,
            entitledDays: Number(b.entitled_days),
            usedDays: Number(b.used_days),
            remainingDays: Math.max(0, Number(b.entitled_days) - Number(b.used_days)),
          })),
      })),
    };
  }

  @Get('leaves')
  async listLeaves(
    @TenantCtx() ctx: TenantRequestContext,
    @Query('status') status?: string,
  ): Promise<{ items: LeaveRequestItem[] }> {
    this.assertHrRole(ctx);
    const statusFilter = status && ['PENDING', 'APPROVED', 'REJECTED'].includes(status) ? status : null;
    const res = await this.db.query<{
      id: string;
      staff_id: string;
      employee_code: string;
      staff_name: string;
      campus_name: string;
      leave_type: LeaveRequestItem['leaveType'];
      starts_on: string;
      ends_on: string;
      days_count: string;
      reason: string;
      pay_period_month: string;
      status: LeaveRequestItem['status'];
      routed_to_adjustment_queue: boolean;
      version: number;
      period_locked: boolean;
    }>(
      `SELECT l.id, l.staff_id, s.employee_code, s.full_name AS staff_name, c.name AS campus_name,
              l.leave_type, l.starts_on, l.ends_on, l.days_count, l.reason, l.pay_period_month,
              l.status, l.routed_to_adjustment_queue, l.version,
              EXISTS (
                SELECT 1 FROM public.payroll_runs pr
                 WHERE pr.tenant_id = l.tenant_id
                   AND pr.pay_period_month = l.pay_period_month
                   AND pr.status IN ('LOCKED', 'DISBURSED')
              ) AS period_locked
         FROM public.staff_leave_requests l
         JOIN public.staff s ON s.tenant_id = l.tenant_id AND s.id = l.staff_id
         JOIN public.campuses c ON c.tenant_id = l.tenant_id AND c.id = l.campus_id
        WHERE l.tenant_id = $1
          AND ($2::uuid IS NULL OR l.campus_id = $2::uuid)
          AND ($3::uuid[] IS NULL OR l.campus_id = ANY($3::uuid[]))
          AND ($4::text IS NULL OR l.status = $4::text)
        ORDER BY (l.status = 'PENDING') DESC, l.created_at DESC`,
      [ctx.tenantId, ctx.campusId, ctx.campusIds, statusFilter],
    );

    return {
      items: res.rows.map((r) => ({
        id: r.id,
        staffId: r.staff_id,
        employeeCode: r.employee_code,
        staffName: r.staff_name,
        campusName: r.campus_name,
        leaveType: r.leave_type,
        startsOn: String(r.starts_on).slice(0, 10),
        endsOn: String(r.ends_on).slice(0, 10),
        daysCount: Number(r.days_count),
        reason: r.reason,
        payPeriodMonth: r.pay_period_month,
        status: r.status,
        routedToAdjustmentQueue: r.routed_to_adjustment_queue,
        periodPayrollLocked: r.period_locked,
        version: r.version,
      })),
    };
  }

  @Post('leaves/:id/review')
  async reviewLeave(
    @TenantCtx() ctx: TenantRequestContext,
    @Param('id') leaveId: string,
    @Body() body: unknown,
  ): Promise<{ status: string; routedToAdjustmentQueue: boolean }> {
    if (!ctx.allowedRoles.some((r) => ['SYSTEM_ADMIN', 'TRUST_CFO', 'CAMPUS_PRINCIPAL', 'HR_ADMIN'].includes(r))) {
      throw new ForbiddenException('Role cannot approve leave requests');
    }
    const parsed = ReviewLeaveInputSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const input = parsed.data;

    return this.db.withTransaction(async (client) => {
      const lRes = await client.query<{
        id: string;
        campus_id: string;
        staff_id: string;
        leave_type: string;
        days_count: string;
        pay_period_month: string;
        status: string;
        version: number;
        base_monthly_paise: string;
      }>(
        `SELECT l.id, l.campus_id, l.staff_id, l.leave_type, l.days_count, l.pay_period_month,
                l.status, l.version, s.base_monthly_paise
           FROM public.staff_leave_requests l
           JOIN public.staff s ON s.tenant_id = l.tenant_id AND s.id = l.staff_id
          WHERE l.tenant_id = $1 AND l.id = $2
          FOR UPDATE OF l`,
        [ctx.tenantId, leaveId],
      );
      const l = lRes.rows[0];
      if (!l) throw new NotFoundException('Leave request not found');
      if (!isCampusAllowed(ctx.campusIds, l.campus_id)) throw new ForbiddenException('Access denied for campus');
      if (l.status !== 'PENDING') throw new ConflictException(`Leave request is already ${l.status}`);
      if (l.version !== input.expectedVersion) throw new ConflictException('Leave request updated; please refresh');

      let routed = false;
      if (input.decision === 'APPROVE') {
        const lockedRun = await client.query<{ id: string }>(
          `SELECT id FROM public.payroll_runs
            WHERE tenant_id = $1 AND pay_period_month = $2 AND status IN ('LOCKED', 'DISBURSED')
            LIMIT 1`,
          [ctx.tenantId, l.pay_period_month],
        );
        if (lockedRun.rows[0] && l.leave_type === 'LOP') {
          routed = true;
          const lopDelta = -Math.round((Number(l.base_monthly_paise) * Number(l.days_count)) / 30);
          const [yr, mo] = l.pay_period_month.split('-').map(Number);
          const nextMonth = mo === 12 ? `${yr + 1}-01` : `${yr}-${String(mo + 1).padStart(2, '0')}`;
          await client.query(
            `INSERT INTO public.payroll_adjustments
               (tenant_id, campus_id, source_payroll_run_id, target_period_month, staff_id, source_leave_id, adjustment_type, delta_paise, reason)
             VALUES ($1, $2, $3, $4, $5, $6, 'RETROACTIVE_LOP', $7, $8)`,
            [
              ctx.tenantId,
              l.campus_id,
              lockedRun.rows[0].id,
              nextMonth,
              l.staff_id,
              l.id,
              lopDelta,
              `Retroactive LOP (${l.days_count}d) approved after ${l.pay_period_month} payroll lock`,
            ],
          );
        }
      }

      const nextStatus = input.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
      await client.query(
        `UPDATE public.staff_leave_requests
            SET status = $3, routed_to_adjustment_queue = $4, reviewed_by = $5, reviewed_at = now(), version = version + 1
          WHERE tenant_id = $1 AND id = $2`,
        [ctx.tenantId, leaveId, nextStatus, routed, ctx.userId],
      );

      await this.audit.logDomainEventTx(client, {
        tenantId: ctx.tenantId,
        campusId: l.campus_id,
        actorUserId: ctx.userId,
        actorRoleCode: ctx.activeRole,
        action: nextStatus === 'APPROVED' ? 'staff.leave.approved' : 'staff.leave.rejected',
        resourceType: 'staff_leave_request',
        resourceId: leaveId,
        afterState: { status: nextStatus, routedToAdjustmentQueue: routed },
        requestId: ctx.requestId,
        clientIp: ctx.clientIp,
      });

      if (nextStatus === 'APPROVED') {
        await this.audit.enqueueOutboxTx(client, {
          tenantId: ctx.tenantId,
          campusId: l.campus_id,
          eventType: 'staff.leave.approved',
          aggregateType: 'staff_leave_request',
          aggregateId: leaveId,
          idempotencyKey: `leave-approved:${leaveId}`,
          payload: {
            leaveId,
            staffId: l.staff_id,
            leaveType: l.leave_type,
            daysCount: Number(l.days_count),
            payPeriodMonth: l.pay_period_month,
            routedToAdjustmentQueue: routed,
          },
        });
      }

      return { status: nextStatus, routedToAdjustmentQueue: routed };
    });
  }

  @Get('payroll/current')
  async getCurrentPayrollRun(@TenantCtx() ctx: TenantRequestContext): Promise<{ run: PayrollRunDetail | null }> {
    this.assertHrRole(ctx);
    const runRes = await this.db.query<{
      id: string;
      run_code: string;
      ay_code: string;
      financial_year: string;
      pay_period_month: string;
      status: PayrollRunDetail['status'];
      total_gross_paise: string;
      total_lop_paise: string;
      total_epf_paise: string;
      total_esic_paise: string;
      total_pt_paise: string;
      total_tds_paise: string;
      total_net_paise: string;
      maker_user_id: string | null;
      maker_role_code: RoleCode | null;
      checker_user_id: string | null;
      checker_role_code: RoleCode | null;
      checker_step_up: StepUpMethod | null;
      locked_at: Date | null;
      version: number;
    }>(
      `SELECT pr.*, ay.code AS ay_code
         FROM public.payroll_runs pr
         JOIN public.academic_years ay ON ay.tenant_id = pr.tenant_id AND ay.id = pr.academic_year_id
        WHERE pr.tenant_id = $1
        ORDER BY pr.pay_period_month DESC, pr.created_at DESC
        LIMIT 1`,
      [ctx.tenantId],
    );
    const r = runRes.rows[0];
    if (!r) return { run: null };

    const [ruleRes, itemRes, adjRes] = await Promise.all([
      this.db.query<{
        rule_code: 'EPF' | 'ESIC' | 'PT' | 'TDS';
        version_label: string;
        effective_from: string;
        ca_verified: boolean;
      }>(
        `SELECT rule_code, version_label, effective_from, ca_verified
           FROM public.statutory_rule_versions
          WHERE (tenant_id = $1 OR tenant_id IS NULL) AND jurisdiction_state = 'KA'
          ORDER BY (tenant_id IS NULL) ASC, effective_from DESC`,
        [ctx.tenantId],
      ),
      this.db.query<{
        id: string;
        staff_id: string;
        employee_code: string;
        staff_name: string;
        is_teaching: boolean;
        employment_type: PayrollRunDetail['items'][number]['employmentType'];
        base_gross_paise: string;
        lop_days: string;
        lop_deduction_paise: string;
        epf_paise: string;
        esic_paise: string;
        pt_paise: string;
        tds_paise: string;
        net_pay_paise: string;
        rule_versions: Record<string, string>;
      }>(
        `SELECT pi.*, s.employee_code, s.full_name AS staff_name, s.is_teaching, s.employment_type
           FROM public.payroll_items pi
           JOIN public.staff s ON s.tenant_id = pi.tenant_id AND s.id = pi.staff_id
          WHERE pi.tenant_id = $1 AND pi.payroll_run_id = $2
          ORDER BY s.employee_code`,
        [ctx.tenantId, r.id],
      ),
      this.db.query<{
        id: string;
        staff_name: string;
        employee_code: string;
        target_period_month: string;
        adjustment_type: 'RETROACTIVE_LOP' | 'MANUAL_ARREAR' | 'MANUAL_DEDUCTION';
        delta_paise: string;
        reason: string;
        status: 'QUEUED' | 'APPLIED' | 'CANCELLED';
      }>(
        `SELECT pa.id, s.full_name AS staff_name, s.employee_code, pa.target_period_month,
                pa.adjustment_type, pa.delta_paise, pa.reason, pa.status
           FROM public.payroll_adjustments pa
           JOIN public.staff s ON s.tenant_id = pa.tenant_id AND s.id = pa.staff_id
          WHERE pa.tenant_id = $1 AND pa.source_payroll_run_id = $2
          ORDER BY pa.created_at DESC`,
        [ctx.tenantId, r.id],
      ),
    ]);

    const seenRule = new Set<string>();
    const statutoryRules = ruleRes.rows
      .filter((x) => {
        if (seenRule.has(x.rule_code)) return false;
        seenRule.add(x.rule_code);
        return true;
      })
      .map((x) => ({
        ruleCode: x.rule_code,
        versionLabel: x.version_label,
        effectiveFrom: String(x.effective_from).slice(0, 10),
        caVerified: x.ca_verified,
      }));

    return {
      run: {
        id: r.id,
        runCode: r.run_code,
        academicYearCode: r.ay_code,
        financialYear: r.financial_year,
        payPeriodMonth: r.pay_period_month,
        status: r.status,
        totalGrossPaise: Number(r.total_gross_paise),
        totalLopPaise: Number(r.total_lop_paise),
        totalEpfPaise: Number(r.total_epf_paise),
        totalEsicPaise: Number(r.total_esic_paise),
        totalPtPaise: Number(r.total_pt_paise),
        totalTdsPaise: Number(r.total_tds_paise),
        totalNetPaise: Number(r.total_net_paise),
        makerUserId: r.maker_user_id,
        makerRoleCode: r.maker_role_code,
        checkerUserId: r.checker_user_id,
        checkerRoleCode: r.checker_role_code,
        checkerStepUp: r.checker_step_up,
        lockedAt: r.locked_at ? new Date(r.locked_at).toISOString() : null,
        version: r.version,
        statutoryRules,
        items: itemRes.rows.map((i) => ({
          id: i.id,
          staffId: i.staff_id,
          employeeCode: i.employee_code,
          staffName: i.staff_name,
          isTeaching: i.is_teaching,
          employmentType: i.employment_type,
          baseGrossPaise: Number(i.base_gross_paise),
          lopDays: Number(i.lop_days),
          lopDeductionPaise: Number(i.lop_deduction_paise),
          epfPaise: Number(i.epf_paise),
          esicPaise: Number(i.esic_paise),
          ptPaise: Number(i.pt_paise),
          tdsPaise: Number(i.tds_paise),
          netPayPaise: Number(i.net_pay_paise),
          ruleVersions: i.rule_versions ?? {},
        })),
        queuedAdjustments: adjRes.rows.map((a) => ({
          id: a.id,
          staffName: a.staff_name,
          employeeCode: a.employee_code,
          targetPeriodMonth: a.target_period_month,
          adjustmentType: a.adjustment_type,
          deltaPaise: Number(a.delta_paise),
          reason: a.reason,
          status: a.status,
        })),
      },
    };
  }

  @Post('payroll/runs/:id/calculate')
  async calculatePayrollRun(
    @TenantCtx() ctx: TenantRequestContext,
    @Param('id') runId: string,
  ): Promise<{ status: 'CALCULATED'; staffCount: number }> {
    if (!ctx.allowedRoles.some((r) => ['HR_ADMIN', 'TRUST_CFO', 'SYSTEM_ADMIN'].includes(r))) {
      throw new ForbiddenException('Only HR_ADMIN or TRUST_CFO can calculate payroll');
    }
    return this.db.withTransaction(async (client) => {
      const rRes = await client.query<{ id: string; status: string; pay_period_month: string }>(
        `SELECT id, status, pay_period_month FROM public.payroll_runs WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [ctx.tenantId, runId],
      );
      const run = rRes.rows[0];
      if (!run) throw new NotFoundException('Payroll run not found');
      if (run.status === 'LOCKED' || run.status === 'DISBURSED') {
        throw new ConflictException('Locked payroll run cannot be recalculated');
      }

      const [ruleRows, staffRows, lopRows] = await Promise.all([
        client.query<{ rule_code: 'EPF' | 'ESIC' | 'PT' | 'TDS'; version_label: string; effective_from: string; config_jsonb: Record<string, number> }>(
          `SELECT rule_code, version_label, effective_from, config_jsonb
             FROM public.statutory_rule_versions
            WHERE (tenant_id = $1 OR tenant_id IS NULL) AND jurisdiction_state = 'KA'
            ORDER BY (tenant_id IS NULL) ASC, effective_from DESC`,
          [ctx.tenantId],
        ),
        client.query<{ id: string; base_monthly_paise: string }>(
          `SELECT id, base_monthly_paise FROM public.staff WHERE tenant_id = $1 AND status = 'ACTIVE'`,
          [ctx.tenantId],
        ),
        client.query<{ staff_id: string; days: string }>(
          `SELECT staff_id, coalesce(sum(days_count), 0)::text AS days
             FROM public.staff_leave_requests
            WHERE tenant_id = $1 AND status = 'APPROVED' AND leave_type = 'LOP' AND pay_period_month = $2
            GROUP BY staff_id`,
          [ctx.tenantId, run.pay_period_month],
        ),
      ]);

      const seen = new Set<string>();
      const rules: StatutoryRuleConfig[] = [];
      for (const rr of ruleRows.rows) {
        if (seen.has(rr.rule_code)) continue;
        seen.add(rr.rule_code);
        rules.push({
          ruleCode: rr.rule_code,
          versionLabel: rr.version_label,
          effectiveFrom: String(rr.effective_from).slice(0, 10),
          config: rr.config_jsonb,
        });
      }
      const lopByStaff = new Map(lopRows.rows.map((x) => [x.staff_id, Number(x.days)]));

      await client.query(`DELETE FROM public.payroll_items WHERE tenant_id = $1 AND payroll_run_id = $2`, [ctx.tenantId, runId]);

      let totGross = 0;
      let totLop = 0;
      let totEpf = 0;
      let totEsic = 0;
      let totPt = 0;
      let totTds = 0;
      let totNet = 0;

      for (const s of staffRows.rows) {
        const baseGross = Number(s.base_monthly_paise);
        const lopDays = lopByStaff.get(s.id) ?? 0;
        const calc = computePayrollItemPaise({
          baseGrossPaise: baseGross,
          lopDays,
          workingDaysInMonth: 30,
          rules,
        });
        await client.query(
          `INSERT INTO public.payroll_items
             (tenant_id, payroll_run_id, staff_id, base_gross_paise, lop_days, lop_deduction_paise,
              epf_paise, esic_paise, pt_paise, tds_paise, net_pay_paise, rule_versions)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb)`,
          [
            ctx.tenantId, runId, s.id, baseGross, lopDays, calc.lopDeductionPaise,
            calc.epfPaise, calc.esicPaise, calc.ptPaise, calc.tdsPaise, calc.netPayPaise,
            JSON.stringify(calc.ruleVersions),
          ],
        );
        totGross += baseGross;
        totLop += calc.lopDeductionPaise;
        totEpf += calc.epfPaise;
        totEsic += calc.esicPaise;
        totPt += calc.ptPaise;
        totTds += calc.tdsPaise;
        totNet += calc.netPayPaise;
      }

      await client.query(
        `UPDATE public.payroll_runs
            SET status = 'CALCULATED', maker_user_id = $3, maker_role_code = $4,
                total_gross_paise = $5, total_lop_paise = $6, total_epf_paise = $7,
                total_esic_paise = $8, total_pt_paise = $9, total_tds_paise = $10,
                total_net_paise = $11, version = version + 1
          WHERE tenant_id = $1 AND id = $2`,
        [ctx.tenantId, runId, ctx.userId, ctx.activeRole, totGross, totLop, totEpf, totEsic, totPt, totTds, totNet],
      );

      await this.audit.logDomainEventTx(client, {
        tenantId: ctx.tenantId,
        campusId: null,
        actorUserId: ctx.userId,
        actorRoleCode: ctx.activeRole,
        action: 'payroll.run.calculated',
        resourceType: 'payroll_run',
        resourceId: runId,
        afterState: { staffCount: staffRows.rows.length, totalNetPaise: totNet },
        requestId: ctx.requestId,
        clientIp: ctx.clientIp,
      });

      return { status: 'CALCULATED', staffCount: staffRows.rows.length };
    });
  }

  @Post('payroll/runs/:id/lock')
  async lockPayrollRun(
    @TenantCtx() ctx: TenantRequestContext,
    @Param('id') runId: string,
    @Body() body: unknown,
  ): Promise<{ status: 'LOCKED'; lockedAt: string }> {
    const parsed = LockPayrollInputSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());

    return this.db.withTransaction(async (client) => {
      const rRes = await client.query<{
        id: string;
        status: PayrollRunDetail['status'];
        maker_user_id: string | null;
        version: number;
        is_single_school: boolean;
      }>(
        `SELECT pr.id, pr.status, pr.maker_user_id, pr.version, t.is_single_school
           FROM public.payroll_runs pr
           JOIN public.tenants t ON t.id = pr.tenant_id
          WHERE pr.tenant_id = $1 AND pr.id = $2
          FOR UPDATE OF pr`,
        [ctx.tenantId, runId],
      );
      const run = rRes.rows[0];
      if (!run) throw new NotFoundException('Payroll run not found');
      if (run.version !== parsed.data.expectedVersion) {
        throw new ConflictException('Payroll run was modified; please refresh');
      }

      const perm = evaluatePayrollLock({
        runStatus: run.status,
        makerUserId: run.maker_user_id,
        actorUserId: ctx.userId,
        actorRole: ctx.activeRole,
        isSingleSchoolTenant: run.is_single_school,
        stepUpMethod: ctx.stepUpMethod,
      });

      if (!perm.allowed) {
        await this.audit.logDomainEventTx(client, {
          tenantId: ctx.tenantId,
          campusId: null,
          actorUserId: ctx.userId,
          actorRoleCode: ctx.activeRole,
          action: 'payroll.run.lock_denied',
          outcome: 'DENIED',
          resourceType: 'payroll_run',
          resourceId: runId,
          metadata: { reason: perm.reason },
          requestId: ctx.requestId,
          clientIp: ctx.clientIp,
        });
        if (perm.httpStatus === 409) throw new ConflictException(perm.reason);
        throw new ForbiddenException(perm.reason);
      }

      const upd = await client.query<{ locked_at: Date }>(
        `UPDATE public.payroll_runs
            SET status = 'LOCKED', checker_user_id = $3, checker_role_code = $4,
                checker_step_up = $5, locked_at = now(), version = version + 1
          WHERE tenant_id = $1 AND id = $2
          RETURNING locked_at`,
        [ctx.tenantId, runId, ctx.userId, ctx.activeRole, ctx.stepUpMethod],
      );

      await this.audit.logDomainEventTx(client, {
        tenantId: ctx.tenantId,
        campusId: null,
        actorUserId: ctx.userId,
        actorRoleCode: ctx.activeRole,
        action: 'payroll.run.locked',
        resourceType: 'payroll_run',
        resourceId: runId,
        afterState: { status: 'LOCKED', stepUpMethod: ctx.stepUpMethod },
        requestId: ctx.requestId,
        clientIp: ctx.clientIp,
      });

      await this.audit.enqueueOutboxTx(client, {
        tenantId: ctx.tenantId,
        campusId: null,
        eventType: 'hrms.payroll.locked',
        aggregateType: 'payroll_run',
        aggregateId: runId,
        idempotencyKey: `payroll-lock:${runId}`,
        payload: { payrollRunId: runId, checkerUserId: ctx.userId },
      });

      return { status: 'LOCKED', lockedAt: new Date(upd.rows[0].locked_at).toISOString() };
    });
  }
}
