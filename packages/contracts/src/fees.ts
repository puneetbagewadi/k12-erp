import { z } from 'zod';
import { PaiseSchema, StepUpMethodSchema } from './common';

export const FeePaymentModeSchema = z.enum([
  'RAZORPAY_UPI',
  'RAZORPAY_CARD',
  'NEFT_UTR',
  'CHEQUE',
  'CASH',
]);
export type FeePaymentMode = z.infer<typeof FeePaymentModeSchema>;

export const SettlementStatusSchema = z.enum([
  'SETTLED',
  'PENDING_TRANSIT',
  'SUSPENSE_UNMAPPED',
  'FAILED',
]);
export type SettlementStatus = z.infer<typeof SettlementStatusSchema>;

export const FeeHeadItemSchema = z.object({
  head: z.string(),
  label: z.string(),
  amountPaise: PaiseSchema,
});
export type FeeHeadItem = z.infer<typeof FeeHeadItemSchema>;

export const FeeSummarySchema = z.object({
  collectedThisTermPaise: PaiseSchema,
  pendingDuesPaise: PaiseSchema,
  pendingStudentsCount: z.number().int().nonnegative(),
  unreconciledEventsCount: z.number().int().nonnegative(),
  unreconciledAmountPaise: PaiseSchema,
  tallySyncEnabled: z.boolean(),
  tallyQueuedCount: z.number().int().nonnegative(),
});
export type FeeSummary = z.infer<typeof FeeSummarySchema>;

export const FeeReceiptRowSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  campusId: z.string().uuid(),
  campusName: z.string(),
  financialYear: z.string(),
  receiptNo: z.string(), // {CAMPUS_CODE}/{FY}/RCT/{SEQ}
  studentId: z.string().uuid().nullable(),
  studentAdmissionNo: z.string().nullable(),
  studentName: z.string().nullable(),
  gradeLabel: z.string().nullable(),
  feeHeads: z.array(FeeHeadItemSchema),
  paymentMode: FeePaymentModeSchema,
  settlementStatus: SettlementStatusSchema,
  amountPaise: PaiseSchema,
  gatewayPaymentId: z.string().nullable(),
  utrRef: z.string().nullable(),
  suspenseReason: z.string().nullable(),
  journalId: z.string().uuid().nullable(),
  journalNo: z.string().nullable(),
  journalEffectiveStatus: z.enum(['DRAFT', 'POSTED', 'REVERSED']).nullable(),
  receiptDate: z.string(),
  version: z.number().int().positive(),
});
export type FeeReceiptRow = z.infer<typeof FeeReceiptRowSchema>;

export const LedgerLineItemSchema = z.object({
  lineNo: z.number().int().positive(),
  accountCode: z.string(),
  accountName: z.string(),
  debitPaise: PaiseSchema,
  creditPaise: PaiseSchema,
  memo: z.string().nullable(),
});
export type LedgerLineItem = z.infer<typeof LedgerLineItemSchema>;

export const JournalInspectorSchema = z.object({
  id: z.string().uuid(),
  journalNo: z.string().nullable(),
  financialYear: z.string(),
  entryDate: z.string(),
  description: z.string(),
  idempotencyKey: z.string(),
  status: z.enum(['DRAFT', 'POSTED']),
  effectiveStatus: z.enum(['DRAFT', 'POSTED', 'REVERSED']),
  reversesJournalId: z.string().uuid().nullable(),
  reversedByJournalId: z.string().uuid().nullable(),
  postedAt: z.string().nullable(),
  lines: z.array(LedgerLineItemSchema),
  totalDebitPaise: PaiseSchema,
  totalCreditPaise: PaiseSchema,
});
export type JournalInspector = z.infer<typeof JournalInspectorSchema>;

export const WebhookLogItemSchema = z.object({
  id: z.string().uuid(),
  provider: z.enum(['RAZORPAY', 'NEFT_FEED']),
  eventId: z.string(),
  eventType: z.string(),
  signatureVerified: z.boolean(),
  signatureMasked: z.string().nullable(),
  duplicateReplayCount: z.number().int().nonnegative(),
  processingStatus: z.enum(['ACCEPTED', 'PROCESSED', 'DUPLICATE_IGNORED', 'SUSPENSE', 'FAILED']),
  amountPaise: PaiseSchema,
  errorMessage: z.string().nullable(),
  receivedAt: z.string(),
  processedAt: z.string().nullable(),
  payloadRedacted: z.record(z.unknown()),
});
export type WebhookLogItem = z.infer<typeof WebhookLogItemSchema>;

export const ReceiptInspectorResponseSchema = z.object({
  receipt: FeeReceiptRowSchema,
  journal: JournalInspectorSchema.nullable(),
  webhooks: z.array(WebhookLogItemSchema),
});
export type ReceiptInspectorResponse = z.infer<typeof ReceiptInspectorResponseSchema>;

export const ReverseJournalInputSchema = z.object({
  reason: z.string().trim().min(5, 'Reversal reason must be at least 5 characters').max(400),
  stepUpMethod: StepUpMethodSchema.optional(),
});
export type ReverseJournalInput = z.infer<typeof ReverseJournalInputSchema>;

export const ReverseJournalResponseSchema = z.object({
  originalJournalId: z.string().uuid(),
  reversingJournalId: z.string().uuid(),
  reversingJournalNo: z.string(),
  effectiveStatus: z.literal('REVERSED'),
  outboxEventId: z.string().uuid(),
});
export type ReverseJournalResponse = z.infer<typeof ReverseJournalResponseSchema>;

/**
 * Exact integer-arithmetic INR formatter from minor units (bigint/number/string paise).
 * Zero floating-point division drift — safe for multi-crore institutional ledgers.
 */
export function formatINRFromPaiseExact(
  paise: bigint | number | string,
  opts?: { showPaise?: boolean },
): string {
  const raw = typeof paise === 'bigint' ? paise : BigInt(Math.trunc(Number(paise)));
  const negative = raw < 0n;
  const abs = negative ? -raw : raw;
  const rupees = abs / 100n;
  const rem = abs % 100n;

  const digits = rupees.toString();
  let formatted: string;
  if (digits.length <= 3) {
    formatted = digits;
  } else {
    const last3 = digits.slice(-3);
    const head = digits.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
    formatted = `${head},${last3}`;
  }

  const suffix = opts?.showPaise || rem > 0n ? `.${rem.toString().padStart(2, '0')}` : '';
  return `${negative ? '-' : ''}₹${formatted}${suffix}`;
}
