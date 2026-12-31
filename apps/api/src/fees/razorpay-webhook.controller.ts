import {
  BadRequestException,
  Controller,
  Headers,
  HttpCode,
  Post,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { DatabaseService } from '../database/database.service';
import { AuditService } from '../audit/audit.service';
import { mapRazorpayMethod, maskSignature, verifyRazorpaySignature } from './razorpay-signature';

interface RazorpayPayload {
  event_id?: string;
  event?: string;
  payload?: {
    payment?: {
      entity?: {
        id?: string;
        amount?: number;
        method?: string;
        notes?: {
          tenant_id?: string;
          campus_id?: string;
          student_id?: string;
          financial_year?: string;
          utr?: string;
        };
      };
    };
  };
}

@Controller('v1/webhooks/razorpay')
export class RazorpayWebhookController {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  @Post()
  @HttpCode(200)
  async handleWebhook(
    @Req() req: Request & { rawBody?: Buffer },
    @Headers('x-razorpay-signature') signature?: string,
    @Headers('x-razorpay-event-id') headerEventId?: string,
  ): Promise<{ received: true; status: string; journalId?: string; receiptNo?: string }> {
    const secret = process.env.RAZORPAY_WEBHOOK_SECRET ?? '';
    const rawBody = req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}));

    if (!verifyRazorpaySignature(rawBody, signature, secret)) {
      await this.audit.logSecurityEvent({
        actorUserId: null,
        claimedTenantId: null,
        claimedCampusId: null,
        resourceType: 'webhook.razorpay',
        reason: 'invalid_razorpay_signature',
        clientIp: req.ip ?? null,
      });
      throw new UnauthorizedException('Invalid Razorpay webhook signature');
    }

    const body = (req.body ?? {}) as RazorpayPayload;
    const eventId = headerEventId ?? body.event_id;
    const payment = body.payload?.payment?.entity;
    if (!eventId || !payment?.id || typeof payment.amount !== 'number' || payment.amount <= 0) {
      throw new BadRequestException('Invalid Razorpay webhook payload');
    }

    const notes = payment.notes ?? {};
    const tenantId = notes.tenant_id ?? null;
    const campusId = notes.campus_id ?? null;
    const studentId = notes.student_id ?? null;
    const financialYear = notes.financial_year ?? '2026-27';
    const amountPaise = Math.trunc(payment.amount);

    const payloadRedacted = {
      event: body.event ?? 'payment.captured',
      payment_id: payment.id,
      amount_paise: amountPaise,
      method: payment.method ?? 'upi',
      utr: notes.utr ?? null,
      has_student_mapping: Boolean(studentId),
    };

    return this.db.withTransaction(async (client) => {
      // Idempotency check — duplicate replays return 200 OK without double-posting
      const insWh = await client.query<{ id: string }>(
        `INSERT INTO public.payment_webhook_events
           (tenant_id, campus_id, provider, event_id, event_type, signature_verified, signature_masked,
            processing_status, amount_paise, payload_redacted)
         VALUES ($1, $2, 'RAZORPAY', $3, $4, true, $5, 'ACCEPTED', $6, $7::jsonb)
         ON CONFLICT (provider, event_id) DO NOTHING
         RETURNING id`,
        [
          tenantId,
          campusId,
          eventId,
          body.event ?? 'payment.captured',
          maskSignature(signature),
          amountPaise,
          JSON.stringify(payloadRedacted),
        ],
      );

      if (insWh.rows.length === 0) {
        await client.query(
          `UPDATE public.payment_webhook_events
              SET duplicate_replay_count = duplicate_replay_count + 1
            WHERE provider = 'RAZORPAY' AND event_id = $1`,
          [eventId],
        );
        return { received: true, status: 'DUPLICATE_IGNORED' };
      }

      const webhookRowId = insWh.rows[0].id;
      if (!tenantId || !campusId) {
        await client.query(
          `UPDATE public.payment_webhook_events
              SET processing_status = 'SUSPENSE', error_message = 'Missing tenant_id or campus_id in payment notes', processed_at = now()
            WHERE id = $1`,
          [webhookRowId],
        );
        return { received: true, status: 'SUSPENSE' };
      }

      const isMapped = Boolean(studentId);
      const settlementStatus = isMapped ? 'SETTLED' : 'SUSPENSE_UNMAPPED';
      const creditCode = isMapped ? '4010_TUITION_REVENUE' : '9999_SUSPENSE_UNMAPPED';

      await client.query(`SELECT app.seed_default_ledger_accounts($1)`, [tenantId]);
      const accRes = await client.query<{ id: string; code: string }>(
        `SELECT id, code FROM public.ledger_accounts
          WHERE tenant_id = $1 AND code IN ('1120_PG_CLEARING', $2)`,
        [tenantId, creditCode],
      );
      const debitAcc = accRes.rows.find((a) => a.code === '1120_PG_CLEARING');
      const creditAcc = accRes.rows.find((a) => a.code === creditCode);
      if (!debitAcc || !creditAcc) {
        throw new BadRequestException('Required ledger accounts missing for tenant');
      }

      const receiptNoRes = await client.query<{ rct: string }>(
        `SELECT app.next_receipt_no($1, $2, $3) AS rct`,
        [tenantId, campusId, financialYear],
      );
      const receiptNo = receiptNoRes.rows[0].rct;
      const journalNo = `JRN/${receiptNo.replace('/RCT/', '/')}`;

      const jRes = await client.query<{ id: string }>(
        `INSERT INTO public.ledger_journals
           (tenant_id, campus_id, financial_year, journal_no, entry_date, description,
            source_module, source_ref_id, idempotency_key, status, posted_at)
         VALUES ($1, $2, $3, $4, CURRENT_DATE, $5, 'fees', $6, $7, 'POSTED', now())
         RETURNING id`,
        [
          tenantId,
          campusId,
          financialYear,
          journalNo,
          isMapped ? `Razorpay settlement ${receiptNo}` : `Unmapped suspense settlement ${receiptNo}`,
          payment.id,
          `razorpay:${eventId}`,
        ],
      );
      const journalId = jRes.rows[0].id;

      await client.query(
        `INSERT INTO public.ledger_entries (tenant_id, journal_id, account_id, line_no, debit_paise, credit_paise, student_id, memo)
         VALUES
           ($1, $2, $3, 1, $5, 0,  $6, $7),
           ($1, $2, $4, 2, 0,  $5, $6, $8)`,
        [
          tenantId,
          journalId,
          debitAcc.id,
          creditAcc.id,
          amountPaise,
          studentId,
          'Razorpay PG Clearing',
          isMapped ? 'Tuition Fee Settlement' : 'Unmapped Student / Cost Center Suspense',
        ],
      );

      const rRes = await client.query<{ id: string }>(
        `INSERT INTO public.fee_receipts
           (tenant_id, campus_id, financial_year, receipt_no, student_id, fee_heads, payment_mode,
            settlement_status, amount_paise, gateway_payment_id, utr_ref, suspense_reason, journal_id)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, $12, $13)
         RETURNING id`,
        [
          tenantId,
          campusId,
          financialYear,
          receiptNo,
          studentId,
          JSON.stringify([{ head: 'TUITION', label: isMapped ? 'Tuition' : 'Unmapped Suspense', amount_paise: amountPaise }]),
          mapRazorpayMethod(payment.method),
          settlementStatus,
          amountPaise,
          payment.id,
          notes.utr ?? null,
          isMapped ? null : 'Missing student_id mapping in gateway notes',
          journalId,
        ],
      );
      const receiptId = rRes.rows[0].id;

      await client.query(
        `UPDATE public.payment_webhook_events
            SET processing_status = $2, receipt_id = $3, journal_id = $4, processed_at = now(),
                error_message = $5
          WHERE id = $1`,
        [
          webhookRowId,
          isMapped ? 'PROCESSED' : 'SUSPENSE',
          receiptId,
          journalId,
          isMapped ? null : 'Missing student_id mapping — routed to 9999_SUSPENSE_UNMAPPED',
        ],
      );

      await this.audit.enqueueOutboxTx(client, {
        tenantId,
        campusId,
        eventType: 'payments.settlement.succeeded',
        aggregateType: 'ledger_journal',
        aggregateId: journalId,
        idempotencyKey: `outbox-rzp:${eventId}`,
        payload: {
          eventId,
          paymentId: payment.id,
          receiptId,
          receiptNo,
          journalId,
          amountPaise,
          settlementStatus,
          tallySyncFlag: process.env.FEATURE_TALLY_SYNC_ENABLED === 'true',
        },
      });

      return {
        received: true,
        status: isMapped ? 'PROCESSED' : 'SUSPENSE',
        journalId,
        receiptNo,
      };
    });
  }
}
