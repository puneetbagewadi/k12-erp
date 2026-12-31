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
  ReverseJournalInputSchema,
  type FeeHeadItem,
  type FeeReceiptRow,
  type FeeSummary,
  type JournalInspector,
  type ReceiptInspectorResponse,
  type ReverseJournalResponse,
  type WebhookLogItem,
} from '@k12-erp/contracts';
import { DatabaseService } from '../database/database.service';
import { AuditService } from '../audit/audit.service';
import { TenantContextGuard } from '../auth/tenant-context.guard';
import { TenantCtx, type TenantRequestContext } from '../auth/tenant-context.decorator';
import { isCampusAllowed } from '../common/maker-checker';
import { evaluateReversalPermission } from './razorpay-signature';

const FEE_ROLES = new Set(['SYSTEM_ADMIN', 'TRUST_CFO', 'CAMPUS_PRINCIPAL', 'BURSAR']);

interface ReceiptDbRow extends Record<string, unknown> {
  id: string;
  tenant_id: string;
  campus_id: string;
  campus_name: string;
  financial_year: string;
  receipt_no: string;
  student_id: string | null;
  student_admission_no: string | null;
  student_name: string | null;
  grade_label: string | null;
  fee_heads: Array<{ head: string; label: string; amount_paise: number }>;
  payment_mode: FeeReceiptRow['paymentMode'];
  settlement_status: FeeReceiptRow['settlementStatus'];
  amount_paise: string;
  gateway_payment_id: string | null;
  utr_ref: string | null;
  suspense_reason: string | null;
  journal_id: string | null;
  journal_no: string | null;
  journal_effective_status: FeeReceiptRow['journalEffectiveStatus'];
  receipt_date: string;
  version: number;
}

function mapReceipt(r: ReceiptDbRow): FeeReceiptRow {
  const feeHeads: FeeHeadItem[] = (r.fee_heads ?? []).map((h) => ({
    head: h.head,
    label: h.label,
    amountPaise: Number(h.amount_paise),
  }));
  return {
    id: r.id,
    tenantId: r.tenant_id,
    campusId: r.campus_id,
    campusName: r.campus_name,
    financialYear: r.financial_year,
    receiptNo: r.receipt_no,
    studentId: r.student_id,
    studentAdmissionNo: r.student_admission_no,
    studentName: r.student_name,
    gradeLabel: r.grade_label,
    feeHeads,
    paymentMode: r.payment_mode,
    settlementStatus: r.settlement_status,
    amountPaise: Number(r.amount_paise),
    gatewayPaymentId: r.gateway_payment_id,
    utrRef: r.utr_ref,
    suspenseReason: r.suspense_reason,
    journalId: r.journal_id,
    journalNo: r.journal_no,
    journalEffectiveStatus: r.journal_effective_status,
    receiptDate: String(r.receipt_date).slice(0, 10),
    version: r.version,
  };
}

@Controller('v1/fees')
@UseGuards(TenantContextGuard)
export class FeesController {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  private assertFinanceRole(ctx: TenantRequestContext): void {
    if (!ctx.allowedRoles.some((r) => FEE_ROLES.has(r))) {
      throw new ForbiddenException('Role lacks access to Fee Treasury & Ledger');
    }
  }

  @Get('summary')
  async getSummary(@TenantCtx() ctx: TenantRequestContext): Promise<FeeSummary> {
    this.assertFinanceRole(ctx);
    const [rctRes, duesRes, whRes, tallyRes] = await Promise.all([
      this.db.query<{ settlement_status: string; amount_paise: string }>(
        `SELECT settlement_status, amount_paise
           FROM public.fee_receipts
          WHERE tenant_id = $1
            AND ($2::uuid IS NULL OR campus_id = $2::uuid)
            AND ($3::uuid[] IS NULL OR campus_id = ANY($3::uuid[]))`,
        [ctx.tenantId, ctx.campusId, ctx.campusIds],
      ),
      this.db.query<{ due_paise: string; cnt: string }>(
        `SELECT coalesce(sum(outstanding_fee_paise), 0)::text AS due_paise,
                count(*) FILTER (WHERE outstanding_fee_paise > 0)::text AS cnt
           FROM public.students
          WHERE tenant_id = $1
            AND ($2::uuid IS NULL OR campus_id = $2::uuid)
            AND ($3::uuid[] IS NULL OR campus_id = ANY($3::uuid[]))`,
        [ctx.tenantId, ctx.campusId, ctx.campusIds],
      ),
      this.db.query<{ cnt: string; amt: string }>(
        `SELECT count(*)::text AS cnt, coalesce(sum(amount_paise), 0)::text AS amt
           FROM public.payment_webhook_events
          WHERE tenant_id = $1
            AND ($2::uuid IS NULL OR campus_id = $2::uuid)
            AND processing_status IN ('SUSPENSE', 'FAILED')`,
        [ctx.tenantId, ctx.campusId],
      ),
      this.db.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt
           FROM public.outbox_events
          WHERE tenant_id = $1
            AND event_type = 'payments.settlement.succeeded'
            AND status IN ('PENDING', 'FAILED')`,
        [ctx.tenantId],
      ),
    ]);

    const collected = rctRes.rows
      .filter((r) => r.settlement_status === 'SETTLED')
      .reduce((sum, r) => sum + Number(r.amount_paise), 0);

    return {
      collectedThisTermPaise: collected,
      pendingDuesPaise: Number(duesRes.rows[0]?.due_paise ?? 0),
      pendingStudentsCount: Number(duesRes.rows[0]?.cnt ?? 0),
      unreconciledEventsCount: Number(whRes.rows[0]?.cnt ?? 0),
      unreconciledAmountPaise: Number(whRes.rows[0]?.amt ?? 0),
      tallySyncEnabled: process.env.FEATURE_TALLY_SYNC_ENABLED === 'true',
      tallyQueuedCount: Number(tallyRes.rows[0]?.cnt ?? 0),
    };
  }

  @Get('receipts')
  async listReceipts(
    @TenantCtx() ctx: TenantRequestContext,
    @Query('status') status?: string,
    @Query('search') search?: string,
  ): Promise<{ items: FeeReceiptRow[] }> {
    this.assertFinanceRole(ctx);
    const term = search?.trim() ? `%${search.trim()}%` : null;
    const statusFilter =
      status && ['SETTLED', 'PENDING_TRANSIT', 'SUSPENSE_UNMAPPED', 'FAILED'].includes(status)
        ? status
        : null;

    const res = await this.db.query<ReceiptDbRow>(
      `SELECT r.*,
              c.name AS campus_name,
              s.admission_no AS student_admission_no,
              s.full_name AS student_name,
              s.grade_label,
              j.journal_no,
              j.effective_status AS journal_effective_status
         FROM public.fee_receipts r
         JOIN public.campuses c ON c.tenant_id = r.tenant_id AND c.id = r.campus_id
         LEFT JOIN public.students s ON s.tenant_id = r.tenant_id AND s.id = r.student_id
         LEFT JOIN public.ledger_journals_with_state j ON j.tenant_id = r.tenant_id AND j.id = r.journal_id
        WHERE r.tenant_id = $1
          AND ($2::uuid IS NULL OR r.campus_id = $2::uuid)
          AND ($3::uuid[] IS NULL OR r.campus_id = ANY($3::uuid[]))
          AND ($4::text IS NULL OR r.settlement_status = $4::text)
          AND ($5::text IS NULL OR r.receipt_no ILIKE $5 OR COALESCE(r.utr_ref, '') ILIKE $5
               OR COALESCE(s.admission_no, '') ILIKE $5 OR COALESCE(j.journal_no, '') ILIKE $5)
        ORDER BY r.created_at DESC`,
      [ctx.tenantId, ctx.campusId, ctx.campusIds, statusFilter, term],
    );

    return { items: res.rows.map(mapReceipt) };
  }

  @Get('receipts/:id/inspector')
  async inspectReceipt(
    @TenantCtx() ctx: TenantRequestContext,
    @Param('id') receiptId: string,
  ): Promise<ReceiptInspectorResponse> {
    this.assertFinanceRole(ctx);
    const rRes = await this.db.query<ReceiptDbRow>(
      `SELECT r.*,
              c.name AS campus_name,
              s.admission_no AS student_admission_no,
              s.full_name AS student_name,
              s.grade_label,
              j.journal_no,
              j.effective_status AS journal_effective_status
         FROM public.fee_receipts r
         JOIN public.campuses c ON c.tenant_id = r.tenant_id AND c.id = r.campus_id
         LEFT JOIN public.students s ON s.tenant_id = r.tenant_id AND s.id = r.student_id
         LEFT JOIN public.ledger_journals_with_state j ON j.tenant_id = r.tenant_id AND j.id = r.journal_id
        WHERE r.tenant_id = $1 AND r.id = $2`,
      [ctx.tenantId, receiptId],
    );
    const receiptRow = rRes.rows[0];
    if (!receiptRow) throw new NotFoundException('Fee receipt not found');
    if (!isCampusAllowed(ctx.campusIds, receiptRow.campus_id)) {
      throw new ForbiddenException('Access denied for campus');
    }

    let journal: JournalInspector | null = null;
    if (receiptRow.journal_id) {
      const [jRes, lRes] = await Promise.all([
        this.db.query<{
          id: string;
          journal_no: string | null;
          financial_year: string;
          entry_date: string;
          description: string;
          idempotency_key: string;
          status: 'DRAFT' | 'POSTED';
          effective_status: 'DRAFT' | 'POSTED' | 'REVERSED';
          reverses_journal_id: string | null;
          reversed_by_journal_id: string | null;
          posted_at: Date | null;
        }>(
          `SELECT id, journal_no, financial_year, entry_date, description, idempotency_key,
                  status, effective_status, reverses_journal_id, reversed_by_journal_id, posted_at
             FROM public.ledger_journals_with_state
            WHERE tenant_id = $1 AND id = $2`,
          [ctx.tenantId, receiptRow.journal_id],
        ),
        this.db.query<{
          line_no: number;
          account_code: string;
          account_name: string;
          debit_paise: string;
          credit_paise: string;
          memo: string | null;
        }>(
          `SELECT e.line_no, a.code AS account_code, a.name AS account_name,
                  e.debit_paise, e.credit_paise, e.memo
             FROM public.ledger_entries e
             JOIN public.ledger_accounts a ON a.tenant_id = e.tenant_id AND a.id = e.account_id
            WHERE e.tenant_id = $1 AND e.journal_id = $2
            ORDER BY e.line_no`,
          [ctx.tenantId, receiptRow.journal_id],
        ),
      ]);
      const j = jRes.rows[0];
      if (j) {
        const lines = lRes.rows.map((l) => ({
          lineNo: l.line_no,
          accountCode: l.account_code,
          accountName: l.account_name,
          debitPaise: Number(l.debit_paise),
          creditPaise: Number(l.credit_paise),
          memo: l.memo,
        }));
        journal = {
          id: j.id,
          journalNo: j.journal_no,
          financialYear: j.financial_year,
          entryDate: String(j.entry_date).slice(0, 10),
          description: j.description,
          idempotencyKey: j.idempotency_key,
          status: j.status,
          effectiveStatus: j.effective_status,
          reversesJournalId: j.reverses_journal_id,
          reversedByJournalId: j.reversed_by_journal_id,
          postedAt: j.posted_at ? new Date(j.posted_at).toISOString() : null,
          lines,
          totalDebitPaise: lines.reduce((s, l) => s + l.debitPaise, 0),
          totalCreditPaise: lines.reduce((s, l) => s + l.creditPaise, 0),
        };
      }
    }

    const whRes = await this.db.query<{
      id: string;
      provider: 'RAZORPAY' | 'NEFT_FEED';
      event_id: string;
      event_type: string;
      signature_verified: boolean;
      signature_masked: string | null;
      duplicate_replay_count: number;
      processing_status: WebhookLogItem['processingStatus'];
      amount_paise: string;
      error_message: string | null;
      received_at: Date;
      processed_at: Date | null;
      payload_redacted: Record<string, unknown>;
    }>(
      `SELECT id, provider, event_id, event_type, signature_verified, signature_masked,
              duplicate_replay_count, processing_status, amount_paise, error_message,
              received_at, processed_at, payload_redacted
         FROM public.payment_webhook_events
        WHERE tenant_id = $1 AND receipt_id = $2
        ORDER BY received_at DESC`,
      [ctx.tenantId, receiptId],
    );

    const webhooks: WebhookLogItem[] = whRes.rows.map((w) => ({
      id: w.id,
      provider: w.provider,
      eventId: w.event_id,
      eventType: w.event_type,
      signatureVerified: w.signature_verified,
      signatureMasked: w.signature_masked,
      duplicateReplayCount: w.duplicate_replay_count,
      processingStatus: w.processing_status,
      amountPaise: Number(w.amount_paise),
      errorMessage: w.error_message,
      receivedAt: new Date(w.received_at).toISOString(),
      processedAt: w.processed_at ? new Date(w.processed_at).toISOString() : null,
      payloadRedacted: w.payload_redacted,
    }));

    return { receipt: mapReceipt(receiptRow), journal, webhooks };
  }

  @Post('journals/:id/reverse')
  async reverseJournal(
    @TenantCtx() ctx: TenantRequestContext,
    @Param('id') journalId: string,
    @Body() body: unknown,
  ): Promise<ReverseJournalResponse> {
    this.assertFinanceRole(ctx);
    const parsed = ReverseJournalInputSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const input = parsed.data;

    return this.db.withTransaction(async (client) => {
      const origRes = await client.query<{
        id: string;
        campus_id: string | null;
        academic_year_id: string | null;
        financial_year: string;
        journal_no: string | null;
        status: 'DRAFT' | 'POSTED';
        effective_status: 'DRAFT' | 'POSTED' | 'REVERSED';
      }>(
        `SELECT id, campus_id, academic_year_id, financial_year, journal_no, status, effective_status
           FROM public.ledger_journals_with_state
          WHERE tenant_id = $1 AND id = $2`,
        [ctx.tenantId, journalId],
      );
      const orig = origRes.rows[0];
      if (!orig) throw new NotFoundException('Ledger journal not found');
      if (orig.campus_id && !isCampusAllowed(ctx.campusIds, orig.campus_id)) {
        throw new ForbiddenException('Access denied for campus');
      }

      const perm = evaluateReversalPermission({
        actorRole: ctx.activeRole,
        stepUpMethod: ctx.stepUpMethod,
        journalStatus: orig.status,
        alreadyReversed: orig.effective_status === 'REVERSED',
      });

      if (!perm.allowed) {
        await this.audit.logDomainEventTx(client, {
          tenantId: ctx.tenantId,
          campusId: orig.campus_id,
          actorUserId: ctx.userId,
          actorRoleCode: ctx.activeRole,
          action: 'ledger.journal.reverse_denied',
          outcome: 'DENIED',
          resourceType: 'ledger_journal',
          resourceId: journalId,
          metadata: { reason: perm.reason },
          requestId: ctx.requestId,
          clientIp: ctx.clientIp,
        });
        if (perm.httpStatus === 409) throw new ConflictException(perm.reason);
        throw new ForbiddenException(perm.reason);
      }

      const reversingJournalNo = `REV/${orig.journal_no ?? orig.id.slice(0, 8).toUpperCase()}`;
      const revIns = await client.query<{ id: string }>(
        `INSERT INTO public.ledger_journals
           (tenant_id, campus_id, academic_year_id, financial_year, journal_no, entry_date,
            description, source_module, source_ref_id, idempotency_key, status,
            reverses_journal_id, posted_at, posted_by, created_by)
         VALUES ($1, $2, $3, $4, $5, CURRENT_DATE, $6, 'treasury', $7, $8, 'POSTED', $7, now(), $9, $9)
         RETURNING id`,
        [
          ctx.tenantId,
          orig.campus_id,
          orig.academic_year_id,
          orig.financial_year,
          reversingJournalNo,
          `Reversal: ${input.reason}`,
          orig.id,
          `reverse:${orig.id}`,
          ctx.userId,
        ],
      );
      const revId = revIns.rows[0].id;

      // Mirror every original line with debit_paise and credit_paise swapped.
      await client.query(
        `INSERT INTO public.ledger_entries
           (tenant_id, journal_id, account_id, line_no, debit_paise, credit_paise, memo, student_id, staff_id)
         SELECT tenant_id, $3, account_id, line_no, credit_paise, debit_paise, $4, student_id, staff_id
           FROM public.ledger_entries
          WHERE tenant_id = $1 AND journal_id = $2
          ORDER BY line_no`,
        [ctx.tenantId, orig.id, revId, `Reversal: ${input.reason}`],
      );

      await this.audit.logDomainEventTx(client, {
        tenantId: ctx.tenantId,
        campusId: orig.campus_id,
        actorUserId: ctx.userId,
        actorRoleCode: ctx.activeRole,
        action: 'ledger.journal.reversed',
        resourceType: 'ledger_journal',
        resourceId: orig.id,
        afterState: { reversingJournalId: revId, reversingJournalNo, reason: input.reason, stepUpMethod: ctx.stepUpMethod },
        requestId: ctx.requestId,
        clientIp: ctx.clientIp,
      });

      const outboxEventId = await this.audit.enqueueOutboxTx(client, {
        tenantId: ctx.tenantId,
        campusId: orig.campus_id,
        eventType: 'treasury.journal.reversed',
        aggregateType: 'ledger_journal',
        aggregateId: revId,
        idempotencyKey: `outbox-reverse:${orig.id}`,
        payload: { originalJournalId: orig.id, reversingJournalId: revId, reason: input.reason },
      });

      return {
        originalJournalId: orig.id,
        reversingJournalId: revId,
        reversingJournalNo,
        effectiveStatus: 'REVERSED',
        outboxEventId,
      };
    });
  }

  @Post('webhooks/:id/reevaluate')
  async reevaluateSuspenseWebhook(
    @TenantCtx() ctx: TenantRequestContext,
    @Param('id') webhookId: string,
  ): Promise<{ status: string; message: string }> {
    this.assertFinanceRole(ctx);
    return this.db.withTransaction(async (client) => {
      const res = await client.query<{
        id: string;
        campus_id: string | null;
        event_id: string;
        processing_status: string;
      }>(
        `SELECT id, campus_id, event_id, processing_status
           FROM public.payment_webhook_events
          WHERE tenant_id = $1 AND id = $2
          FOR UPDATE`,
        [ctx.tenantId, webhookId],
      );
      const wh = res.rows[0];
      if (!wh) throw new NotFoundException('Webhook event not found');
      if (wh.campus_id && !isCampusAllowed(ctx.campusIds, wh.campus_id)) {
        throw new ForbiddenException('Access denied for campus');
      }
      if (wh.processing_status !== 'SUSPENSE' && wh.processing_status !== 'FAILED') {
        throw new ConflictException(`Webhook ${wh.event_id} is already ${wh.processing_status}`);
      }

      await this.audit.logDomainEventTx(client, {
        tenantId: ctx.tenantId,
        campusId: wh.campus_id,
        actorUserId: ctx.userId,
        actorRoleCode: ctx.activeRole,
        action: 'payments.webhook.reevaluate_queued',
        resourceType: 'payment_webhook_event',
        resourceId: wh.id,
        afterState: { eventId: wh.event_id, previousStatus: wh.processing_status },
        requestId: ctx.requestId,
        clientIp: ctx.clientIp,
      });

      return {
        status: 'RE_EVALUATION_LOGGED',
        message: `Webhook ${wh.event_id} queued for suspense re-evaluation (no duplicate ledger posting created).`,
      };
    });
  }
}
