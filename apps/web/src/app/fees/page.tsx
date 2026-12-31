'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  History,
  Lock,
  Printer,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Webhook,
  X,
} from 'lucide-react';
import {
  formatINRFromPaiseExact,
  type FeePaymentMode,
  type FeeReceiptRow,
  type FeeSummary,
  type ReceiptInspectorResponse,
  type SettlementStatus,
} from '@k12-erp/contracts';
import { AdminShell } from '@/components/admin-shell';
import { CardSkeleton, ErrorBanner } from '@/components/feedback';
import { useShell } from '@/components/shell-provider';
import {
  ApiError,
  fetchFeeReceipts,
  fetchFeeSummary,
  fetchReceiptInspector,
  reevaluateSuspenseWebhook,
  reverseLedgerJournal,
} from '@/lib/api';

const MODE_LABEL: Record<FeePaymentMode, string> = {
  RAZORPAY_UPI: 'Razorpay UPI',
  RAZORPAY_CARD: 'Razorpay Card',
  NEFT_UTR: 'NEFT / UTR',
  CHEQUE: 'Cheque',
  CASH: 'Cash',
};

const STATUS_BADGE: Record<SettlementStatus, { label: string; className: string }> = {
  SETTLED: {
    label: 'Settled',
    className: 'bg-success-container text-on-success-container',
  },
  PENDING_TRANSIT: {
    label: 'T+2 Transit',
    className: 'bg-warning-container text-on-warning-container',
  },
  SUSPENSE_UNMAPPED: {
    label: 'Unmapped',
    className: 'bg-danger-container text-on-danger-container',
  },
  FAILED: {
    label: 'Failed',
    className: 'bg-danger-container text-on-danger-container',
  },
};

export default function FeesTreasuryPage() {
  const { auth, searchQuery, context } = useShell();

  const [statusFilter, setStatusFilter] = useState<SettlementStatus | 'ALL'>('ALL');
  const [summary, setSummary] = useState<FeeSummary | null>(null);
  const [receipts, setReceipts] = useState<FeeReceiptRow[]>([]);
  const [selectedReceiptId, setSelectedReceiptId] = useState<string | null>(null);
  const [inspector, setInspector] = useState<ReceiptInspectorResponse | null>(null);
  const [inspectorTab, setInspectorTab] = useState<'journal' | 'webhooks'>('journal');

  const [loading, setLoading] = useState(true);
  const [loadingInspector, setLoadingInspector] = useState(false);
  const [error, setError] = useState<Error | ApiError | null>(null);
  const [drawerError, setDrawerError] = useState<string | null>(null);
  const [drawerNotice, setDrawerNotice] = useState<string | null>(null);

  const [reversalReason, setReversalReason] = useState('');
  const [reversing, setReversing] = useState(false);
  const [printReceipt, setPrintReceipt] = useState<FeeReceiptRow | null>(null);

  const loadList = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [sumData, listData] = await Promise.all([
        fetchFeeSummary(auth),
        fetchFeeReceipts(auth, { status: statusFilter, search: searchQuery }),
      ]);
      setSummary(sumData);
      setReceipts(listData.items);
      setSelectedReceiptId((prev) => {
        if (prev && listData.items.some((r) => r.id === prev)) return prev;
        return listData.items[0]?.id ?? null;
      });
    } catch (err) {
      setError(err instanceof Error ? err : new Error('Failed to load Fee Treasury ledger'));
    } finally {
      setLoading(false);
    }
  }, [auth, statusFilter, searchQuery]);

  const loadInspector = useCallback(
    async (receiptId: string) => {
      setLoadingInspector(true);
      setDrawerError(null);
      try {
        const data = await fetchReceiptInspector(auth, receiptId);
        setInspector(data);
      } catch (err) {
        setInspector(null);
        setDrawerError(err instanceof Error ? err.message : 'Unable to load journal inspector');
      } finally {
        setLoadingInspector(false);
      }
    },
    [auth],
  );

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    if (selectedReceiptId) {
      void loadInspector(selectedReceiptId);
    } else {
      setInspector(null);
    }
  }, [selectedReceiptId, loadInspector]);

  const handleReverseJournal = async (e: React.FormEvent) => {
    e.preventDefault();
    const journal = inspector?.journal;
    if (!journal || journal.effectiveStatus === 'REVERSED') return;
    setDrawerError(null);
    setDrawerNotice(null);

    if (reversalReason.trim().length < 5) {
      setDrawerError('Provide a mandatory reversal reason (at least 5 characters).');
      return;
    }

    setReversing(true);
    try {
      const res = await reverseLedgerJournal(auth, journal.id, {
        reason: reversalReason.trim(),
      });
      setReversalReason('');
      setDrawerNotice(
        `Posted reversing journal ${res.reversingJournalNo}. Original POSTED entry remains immutable.`,
      );
      await Promise.all([loadInspector(inspector.receipt.id), loadList()]);
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        setDrawerError(`Approval / Step-Up Required (403): ${err.message}`);
      } else {
        setDrawerError(err instanceof Error ? err.message : 'Unable to post reversing journal');
      }
    } finally {
      setReversing(false);
    }
  };

  const handleReevaluateWebhook = async (webhookId: string) => {
    setDrawerError(null);
    setDrawerNotice(null);
    try {
      const res = await reevaluateSuspenseWebhook(auth, webhookId);
      setDrawerNotice(res.message);
    } catch (err) {
      setDrawerError(err instanceof Error ? err.message : 'Failed to queue re-evaluation');
    }
  };

  const handleDownloadReceipt = (r: FeeReceiptRow) => {
    const lines = [
      `${context?.tenant.name ?? 'Bengaluru K-12 Trust'}`,
      `OFFICIAL FEE RECEIPT`,
      `Receipt No: ${r.receiptNo}`,
      `Campus: ${r.campusName}`,
      `Financial Year: ${r.financialYear}`,
      `Date: ${r.receiptDate}`,
      `Student: ${r.studentName ?? 'UNMAPPED'} (${r.studentAdmissionNo ?? 'N/A'})`,
      `Mode: ${MODE_LABEL[r.paymentMode]}`,
      `Gateway/UTR: ${r.gatewayPaymentId ?? r.utrRef ?? 'N/A'}`,
      `Journal: ${r.journalNo ?? 'Pending'}`,
      `---`,
      ...r.feeHeads.map((h) => `${h.label}: ${formatINRFromPaiseExact(h.amountPaise, { showPaise: true })}`),
      `---`,
      `TOTAL PAID: ${formatINRFromPaiseExact(r.amountPaise, { showPaise: true })}`,
      `Status: ${STATUS_BADGE[r.settlementStatus].label}`,
    ].join('\n');

    const blob = new Blob([lines], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${r.receiptNo.replaceAll('/', '_')}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <AdminShell>
      <main className="flex-1 p-6 flex flex-col gap-6">
        {/* Page Header */}
        <section className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-[24px] font-semibold leading-8 tracking-[-0.25px] text-on-surface">
              Fee Treasury &amp; Reconciliation
            </h1>
            <p className="text-[13px] text-on-surface-muted mt-0.5">
              Gapless FY receipts, signature-verified Razorpay webhooks, and immutable double-entry journals
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-warning-container text-on-warning-container border border-border neu-raised-sm text-[12px] font-medium whitespace-nowrap">
              <span className="w-2 h-2 rounded-full bg-warning" aria-hidden="true" />
              {summary?.tallySyncEnabled
                ? 'TallyPrime XML: Enabled'
                : 'TallyPrime XML: Phase 2/3 Queued (Flag Off)'}
            </span>
            <button
              type="button"
              onClick={() => void loadList()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-sm bg-secondary text-on-secondary border border-secondary neu-btn-tactile text-[12px] font-medium hover:opacity-95"
            >
              <RefreshCw className="w-4 h-4" aria-hidden="true" />
              <span>Refresh Ledger</span>
            </button>
          </div>
        </section>

        {error && <ErrorBanner error={error} onRetry={loadList} />}

        {/* 1. Term Collection & Sync Strip (4 KPI Cards) */}
        <section
          aria-label="Term Collection and Sync Strip"
          className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-5 items-stretch"
        >
          {loading ? (
            <>
              <CardSkeleton />
              <CardSkeleton />
              <CardSkeleton />
              <CardSkeleton />
            </>
          ) : (
            <>
              <article className="h-full bg-surface border border-border rounded-md p-5 neu-raised flex flex-col justify-between gap-2.5">
                <header className="flex items-center justify-between gap-2">
                  <h2 className="text-[12px] font-medium text-on-surface-muted">
                    Collected This Term
                  </h2>
                  <span className="px-2 py-0.5 rounded-full bg-success-container text-on-success-container border border-border text-[11px] font-medium whitespace-nowrap">
                    Settled
                  </span>
                </header>
                <div className="bg-surface-recessed border border-border rounded-sm px-3 py-2 neu-recessed">
                  <p className="text-[22px] font-semibold text-on-surface tabular-nums">
                    {formatINRFromPaiseExact(summary?.collectedThisTermPaise ?? 0)}
                  </p>
                </div>
                <p className="text-[12px] text-on-surface-subtle tabular-nums">
                  Integer paise minor units
                </p>
              </article>

              <article className="h-full bg-surface border border-border rounded-md p-5 neu-raised flex flex-col justify-between gap-2.5">
                <header className="flex items-center justify-between gap-2">
                  <h2 className="text-[12px] font-medium text-on-surface-muted">Pending Dues</h2>
                  <span className="px-2 py-0.5 rounded-full bg-warning-container text-on-warning-container border border-border text-[11px] font-medium whitespace-nowrap tabular-nums">
                    {summary?.pendingStudentsCount ?? 0} Students
                  </span>
                </header>
                <div className="bg-surface-recessed border border-border rounded-sm px-3 py-2 neu-recessed">
                  <p className="text-[22px] font-semibold text-warning-text tabular-nums">
                    {formatINRFromPaiseExact(summary?.pendingDuesPaise ?? 0)}
                  </p>
                </div>
                <p className="text-[12px] text-on-surface-subtle">
                  Campus-scoped fee standing
                </p>
              </article>

              <article className="h-full bg-surface border border-border rounded-md p-5 neu-raised flex flex-col justify-between gap-2.5">
                <header className="flex items-center justify-between gap-2">
                  <h2 className="text-[12px] font-medium text-on-surface-muted">
                    Unreconciled Events
                  </h2>
                  <span className="px-2 py-0.5 rounded-full bg-danger-container text-on-danger-container border border-border text-[11px] font-medium whitespace-nowrap">
                    Suspense
                  </span>
                </header>
                <div className="bg-surface-recessed border border-border rounded-sm px-3 py-2 neu-recessed">
                  <p className="text-[22px] font-semibold text-danger tabular-nums">
                    {summary?.unreconciledEventsCount ?? 0}
                  </p>
                </div>
                <p className="text-[12px] text-on-surface-subtle tabular-nums">
                  {formatINRFromPaiseExact(summary?.unreconciledAmountPaise ?? 0)} in 9999 Suspense
                </p>
              </article>

              <article className="h-full bg-surface border border-border rounded-md p-5 neu-raised flex flex-col justify-between gap-2.5">
                <header className="flex items-center justify-between gap-2">
                  <h2 className="text-[12px] font-medium text-on-surface-muted">
                    TallyPrime XML Sync
                  </h2>
                  <span className="px-2 py-0.5 rounded-full bg-warning-container text-on-warning-container border border-border text-[11px] font-medium whitespace-nowrap">
                    {summary?.tallySyncEnabled ? 'Active' : 'Flag Off'}
                  </span>
                </header>
                <div className="bg-surface-recessed border border-border rounded-sm px-3 py-2 neu-recessed">
                  <p className="text-[22px] font-semibold text-primary tabular-nums">
                    {summary?.tallyQueuedCount ?? 0} Queued
                  </p>
                </div>
                <p className="text-[12px] text-on-surface-subtle">
                  Outbox events ready for Phase 2/3 bridge
                </p>
              </article>
            </>
          )}
        </section>

        {/* Main Split: 8-col Filterable Fee Ledger | 4-col Journal & Webhook Inspector */}
        <section className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
          {/* 2. Filterable Fee & Settlement Ledger Table */}
          <div className="xl:col-span-8 bg-surface border border-border rounded-md neu-raised overflow-hidden">
            <div className="px-5 py-4 border-b border-border flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-[18px] font-semibold text-on-surface">
                  Fee Ledger &amp; Razorpay Settlements
                </h2>
                <p className="text-[12px] text-on-surface-muted">
                  Select a receipt to inspect immutable double-entry lines and webhook idempotency logs
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter fee ledger">
                {(
                  [
                    { key: 'ALL', label: 'All' },
                    { key: 'SETTLED', label: 'Settled' },
                    { key: 'PENDING_TRANSIT', label: 'T+2 Transit' },
                    { key: 'SUSPENSE_UNMAPPED', label: 'Suspense' },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.key}
                    type="button"
                    onClick={() => setStatusFilter(f.key)}
                    className={`px-2.5 py-1 rounded-full text-[12px] font-medium whitespace-nowrap transition-colors duration-150 ${
                      statusFilter === f.key
                        ? 'bg-primary text-on-primary'
                        : 'bg-surface-recessed text-on-surface-muted border border-border hover:bg-surface-hover'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead className="bg-surface-recessed border-b border-border">
                  <tr>
                    <th scope="col" className="px-4 py-3 text-[12px] font-medium text-on-surface-muted whitespace-nowrap">
                      Receipt #
                    </th>
                    <th scope="col" className="px-3 py-3 text-[12px] font-medium text-on-surface-muted">
                      Student
                    </th>
                    <th scope="col" className="px-3 py-3 text-[12px] font-medium text-on-surface-muted">
                      Fee Heads
                    </th>
                    <th scope="col" className="px-3 py-3 text-[12px] font-medium text-on-surface-muted whitespace-nowrap">
                      Mode
                    </th>
                    <th scope="col" className="px-3 py-3 text-[12px] font-medium text-on-surface-muted text-right whitespace-nowrap">
                      Amount
                    </th>
                    <th scope="col" className="px-3 py-3 text-[12px] font-medium text-on-surface-muted whitespace-nowrap">
                      Status
                    </th>
                    <th scope="col" className="px-4 py-3 text-[12px] font-medium text-on-surface-muted whitespace-nowrap">
                      Journal
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {loading ? (
                    [1, 2, 3].map((n) => (
                      <tr key={n} className="animate-pulse">
                        <td colSpan={7} className="px-4 py-4">
                          <div className="h-4 w-full bg-surface-recessed rounded-sm" />
                        </td>
                      </tr>
                    ))
                  ) : receipts.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-5 py-10 text-center text-[13px] text-on-surface-subtle">
                        No fee receipts recorded yet for this campus/filter scope.
                      </td>
                    </tr>
                  ) : (
                    receipts.map((row) => {
                      const isSelected = row.id === selectedReceiptId;
                      const badge = STATUS_BADGE[row.settlementStatus];
                      return (
                        <tr
                          key={row.id}
                          onClick={() => setSelectedReceiptId(row.id)}
                          aria-selected={isSelected}
                          className={`cursor-pointer transition-colors duration-150 ${
                            isSelected ? 'bg-primary-container' : 'hover:bg-surface-hover'
                          }`}
                        >
                          <td className="px-4 py-3.5 tabular-nums whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              <span
                                className={`text-[12px] font-semibold ${
                                  isSelected ? 'text-on-primary-container' : 'text-primary'
                                }`}
                              >
                                {row.receiptNo}
                              </span>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setPrintReceipt(row);
                                }}
                                title="Preview / Download Receipt"
                                className="p-1 rounded-sm hover:bg-surface text-on-surface-muted"
                              >
                                <Printer className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>
                            </div>
                          </td>
                          <td className="px-3 py-3.5">
                            <p
                              className={`text-[13px] font-semibold ${
                                isSelected ? 'text-on-primary-container' : 'text-on-surface'
                              }`}
                            >
                              {row.studentName ?? 'Unmapped UTR'}
                            </p>
                            <p
                              className={`text-[11px] tabular-nums ${
                                isSelected ? 'text-on-primary-container' : 'text-on-surface-subtle'
                              }`}
                            >
                              {row.studentAdmissionNo ?? row.utrRef ?? 'No mapping'}
                            </p>
                          </td>
                          <td className="px-3 py-3.5 text-[12px] text-on-surface-muted">
                            {row.feeHeads.map((h) => h.label).join(' + ') || 'Tuition'}
                          </td>
                          <td className="px-3 py-3.5 whitespace-nowrap">
                            <span className="px-2 py-0.5 rounded-sm bg-surface-recessed text-on-surface border border-border text-[11px] font-medium whitespace-nowrap">
                              {MODE_LABEL[row.paymentMode]}
                            </span>
                          </td>
                          <td className="px-3 py-3.5 text-right tabular-nums whitespace-nowrap text-[13px] font-semibold text-on-surface">
                            {formatINRFromPaiseExact(row.amountPaise)}
                          </td>
                          <td className="px-3 py-3.5 whitespace-nowrap">
                            <span
                              className={`px-2 py-0.5 rounded-full border border-border text-[11px] font-medium whitespace-nowrap ${badge.className}`}
                            >
                              {badge.label}
                            </span>
                          </td>
                          <td className="px-4 py-3.5 tabular-nums whitespace-nowrap text-[11px] font-medium text-primary">
                            {row.journalNo ?? '—'}
                            {row.journalEffectiveStatus === 'REVERSED' && (
                              <span className="ml-1 text-danger">(Rev)</span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* 3. Right-Side Journal, Webhook & Reversal Inspector Drawer */}
          <aside
            aria-label="Journal and Webhook Inspector Drawer"
            className="xl:col-span-4 bg-surface border border-border rounded-md p-5 neu-raised flex flex-col gap-4"
          >
            <header className="flex flex-col gap-2 pb-3 border-b border-border">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-surface-recessed text-on-surface-muted border border-border text-[11px] font-medium">
                  <Lock className="w-3 h-3" aria-hidden="true" />
                  Immutable — Reversing Entry Only
                </span>
                {inspector?.journal?.effectiveStatus === 'REVERSED' && (
                  <span className="px-2 py-0.5 rounded-full bg-danger-container text-on-danger-container text-[11px] font-medium">
                    REVERSED
                  </span>
                )}
              </div>
              <h2 className="text-[18px] font-semibold text-on-surface">
                Journal &amp; Webhook Inspector
              </h2>
              <div className="flex gap-1 p-1 rounded-sm bg-surface-recessed border border-border neu-recessed">
                <button
                  type="button"
                  onClick={() => setInspectorTab('journal')}
                  className={`flex-1 py-1 rounded-sm text-[12px] font-medium transition-colors ${
                    inspectorTab === 'journal'
                      ? 'bg-surface text-primary border border-border neu-raised-sm'
                      : 'text-on-surface-muted hover:text-on-surface'
                  }`}
                >
                  Double-Entry Journal
                </button>
                <button
                  type="button"
                  onClick={() => setInspectorTab('webhooks')}
                  className={`flex-1 py-1 rounded-sm text-[12px] font-medium transition-colors inline-flex items-center justify-center gap-1 ${
                    inspectorTab === 'webhooks'
                      ? 'bg-surface text-primary border border-border neu-raised-sm'
                      : 'text-on-surface-muted hover:text-on-surface'
                  }`}
                >
                  <Webhook className="w-3.5 h-3.5" aria-hidden="true" />
                  Webhooks ({inspector?.webhooks.length ?? 0})
                </button>
              </div>
            </header>

            {drawerError && (
              <div
                role="alert"
                className="bg-danger-container border border-danger/30 rounded-sm px-3 py-2 text-[12px] text-on-danger-container flex items-start gap-2"
              >
                <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{drawerError}</span>
              </div>
            )}

            {drawerNotice && (
              <div
                role="status"
                className="bg-success-container border border-success/30 rounded-sm px-3 py-2 text-[12px] text-on-success-container flex items-start gap-2"
              >
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{drawerNotice}</span>
              </div>
            )}

            {loadingInspector ? (
              <div className="animate-pulse flex flex-col gap-3">
                <div className="h-24 bg-surface-recessed rounded-sm" />
                <div className="h-16 bg-surface-recessed rounded-sm" />
              </div>
            ) : !inspector ? (
              <p className="text-[12px] text-on-surface-subtle py-8 text-center">
                Select a receipt row to inspect double-entry voucher lines and webhook deliveries.
              </p>
            ) : inspectorTab === 'journal' ? (
              inspector.journal ? (
                <div className="flex flex-col gap-3">
                  {inspector.receipt.settlementStatus === 'SUSPENSE_UNMAPPED' && (
                    <div className="bg-danger-container border border-border rounded-sm p-3 flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 text-on-danger-container shrink-0 mt-0.5" aria-hidden="true" />
                      <div>
                        <p className="text-[12px] font-semibold text-on-danger-container">
                          Unmapped Suspense Alert
                        </p>
                        <p className="text-[11px] text-on-danger-container">
                          {inspector.receipt.suspenseReason ?? 'Routed to 9999_SUSPENSE_UNMAPPED'}
                        </p>
                      </div>
                    </div>
                  )}

                  <div className="bg-surface-recessed border border-border rounded-sm p-3.5 neu-recessed flex flex-col gap-2">
                    <div className="flex items-center justify-between text-[11px] text-on-surface-muted uppercase tracking-wide font-medium">
                      <span>{inspector.journal.journalNo ?? 'Unnumbered'}</span>
                      <span className="tabular-nums">FY {inspector.journal.financialYear}</span>
                    </div>

                    {inspector.journal.lines.map((line) => (
                      <div key={line.lineNo} className="flex items-center justify-between gap-2 text-[12px]">
                        <div className="min-w-0">
                          <span className="font-semibold text-on-surface tabular-nums">
                            {line.debitPaise > 0 ? 'Dr.' : 'Cr.'} {line.accountCode}
                          </span>
                          <p className="text-[11px] text-on-surface-subtle truncate">
                            {line.accountName}
                          </p>
                        </div>
                        <span className="font-semibold text-on-surface tabular-nums whitespace-nowrap">
                          {formatINRFromPaiseExact(
                            line.debitPaise > 0 ? line.debitPaise : line.creditPaise,
                            { showPaise: true },
                          )}
                        </span>
                      </div>
                    ))}

                    <div className="pt-2 mt-1 border-t border-border flex items-center justify-between text-[11px]">
                      <span className="text-on-surface-subtle">idempotency_key</span>
                      <span className="text-primary font-medium tabular-nums truncate max-w-[180px]">
                        {inspector.journal.idempotencyKey}
                      </span>
                    </div>
                  </div>

                  {/* Step-Up / Maker-Checker Reversal Form (zero UPDATE/DELETE on POSTED rows) */}
                  {inspector.journal.effectiveStatus === 'POSTED' ? (
                    <form onSubmit={handleReverseJournal} className="flex flex-col gap-2 pt-2 border-t border-border">
                      <label className="text-[11px] font-medium text-on-surface-muted">
                        Mandatory Reversal Reason
                        <textarea
                          rows={2}
                          value={reversalReason}
                          onChange={(e) => setReversalReason(e.target.value)}
                          placeholder="State correction reason (requires Principal/CFO + step-up re-auth)..."
                          className="mt-1 w-full px-2.5 py-1.5 rounded-sm bg-surface-recessed border border-border neu-recessed text-[12px] text-on-surface"
                        />
                      </label>
                      <button
                        type="submit"
                        disabled={reversing}
                        className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-sm bg-surface text-on-surface border border-border neu-btn-tactile text-[12px] font-medium hover:bg-surface-hover disabled:opacity-60"
                      >
                        <History className="w-4 h-4" aria-hidden="true" />
                        <span>{reversing ? 'Posting Reversal...' : 'Post Reversing Journal'}</span>
                      </button>
                      <p className="text-[11px] text-on-surface-subtle">
                        Active role: <strong>{context?.activeRole ?? 'None'}</strong>. Bursars cannot self-reverse posted journals.
                      </p>
                    </form>
                  ) : (
                    <div className="bg-surface-recessed border border-border rounded-sm p-3 text-[12px] text-on-surface-muted">
                      Original journal is permanently preserved and reversed by{' '}
                      <span className="font-semibold text-primary tabular-nums">
                        {inspector.journal.reversedByJournalId?.slice(0, 8)}…
                      </span>
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-[12px] text-on-surface-subtle py-6 text-center">
                  No ledger journal linked yet.
                </p>
              )
            ) : (
              /* Tab 2 — Webhook & Idempotency Log */
              <div className="flex flex-col gap-2.5">
                {inspector.webhooks.length === 0 ? (
                  <p className="text-[12px] text-on-surface-subtle py-6 text-center">
                    No gateway webhook events linked to this receipt.
                  </p>
                ) : (
                  inspector.webhooks.map((wh) => (
                    <div
                      key={wh.id}
                      className="bg-surface-recessed border border-border rounded-sm p-3 neu-recessed flex flex-col gap-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[12px] font-semibold text-primary tabular-nums truncate">
                          {wh.eventId}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium whitespace-nowrap ${
                            wh.signatureVerified
                              ? 'bg-success-container text-on-success-container'
                              : 'bg-danger-container text-on-danger-container'
                          }`}
                        >
                          <ShieldCheck className="w-3 h-3" aria-hidden="true" />
                          {wh.signatureVerified ? 'Sig OK' : 'Sig Invalid'}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-on-surface-muted tabular-nums">
                        <span>{wh.eventType}</span>
                        <span>•</span>
                        <span>{formatINRFromPaiseExact(wh.amountPaise)}</span>
                        {wh.duplicateReplayCount > 0 && (
                          <span className="px-1.5 py-0.5 rounded-full bg-warning-container text-on-warning-container font-medium">
                            {wh.duplicateReplayCount} replay(s) deduplicated
                          </span>
                        )}
                      </div>
                      <pre className="bg-surface border border-border rounded-sm p-2 text-[10px] text-on-surface-muted overflow-x-auto max-h-28">
                        {JSON.stringify(wh.payloadRedacted, null, 2)}
                      </pre>
                      {(wh.processingStatus === 'SUSPENSE' || wh.processingStatus === 'FAILED') && (
                        <button
                          type="button"
                          onClick={() => void handleReevaluateWebhook(wh.id)}
                          className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-sm bg-primary text-on-primary border border-primary neu-btn-primary text-[11px] font-medium"
                        >
                          <RefreshCw className="w-3 h-3" aria-hidden="true" />
                          Re-evaluate Suspense Item
                        </button>
                      )}
                    </div>
                  ))
                )}
              </div>
            )}
          </aside>
        </section>
      </main>

      {/* 4. Receipt Preview & Download / Print Modal */}
      {printReceipt && (
        <div
          className="fixed inset-0 z-50 bg-on-surface/35 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="receipt-modal-title"
        >
          <div className="w-full max-w-lg bg-surface border border-border rounded-lg p-6 neu-raised flex flex-col gap-4">
            <div className="flex items-start justify-between gap-2 pb-3 border-b border-border">
              <div>
                <p className="text-[11px] font-medium text-on-surface-subtle uppercase tracking-wide">
                  {context?.tenant.name ?? 'Bengaluru K-12 Trust'}
                </p>
                <h2 id="receipt-modal-title" className="text-[18px] font-semibold text-on-surface">
                  Fee Receipt Preview
                </h2>
                <p className="text-[12px] font-semibold text-primary tabular-nums">
                  {printReceipt.receiptNo}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPrintReceipt(null)}
                aria-label="Close receipt preview"
                className="p-1 rounded-sm hover:bg-surface-recessed"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="bg-surface-recessed border border-border rounded-sm p-4 neu-recessed text-[12px] flex flex-col gap-1.5">
              <div className="flex justify-between">
                <span className="text-on-surface-subtle">Student</span>
                <span className="font-semibold text-on-surface">
                  {printReceipt.studentName ?? 'Unmapped UTR'} ({printReceipt.studentAdmissionNo ?? 'N/A'})
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-on-surface-subtle">Campus</span>
                <span className="text-on-surface">{printReceipt.campusName}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-on-surface-subtle">Financial Year / Date</span>
                <span className="tabular-nums text-on-surface">
                  FY {printReceipt.financialYear} • {printReceipt.receiptDate}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-on-surface-subtle">Payment Mode</span>
                <span className="text-on-surface">{MODE_LABEL[printReceipt.paymentMode]}</span>
              </div>
              <div className="pt-2 mt-2 border-t border-border flex flex-col gap-1">
                {printReceipt.feeHeads.map((h) => (
                  <div key={h.head} className="flex justify-between tabular-nums">
                    <span className="text-on-surface-muted">{h.label}</span>
                    <span className="text-on-surface">
                      {formatINRFromPaiseExact(h.amountPaise, { showPaise: true })}
                    </span>
                  </div>
                ))}
              </div>
              <div className="pt-2 mt-1 border-t border-border flex justify-between text-[14px] font-semibold tabular-nums">
                <span className="text-on-surface">Total Paid</span>
                <span className="text-primary">
                  {formatINRFromPaiseExact(printReceipt.amountPaise, { showPaise: true })}
                </span>
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => handleDownloadReceipt(printReceipt)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-sm bg-surface border border-border neu-btn-tactile text-[12px] font-medium text-on-surface"
              >
                <Download className="w-4 h-4" aria-hidden="true" />
                Download Receipt
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-sm bg-primary text-on-primary border border-primary neu-btn-primary text-[12px] font-medium"
              >
                <Printer className="w-4 h-4" aria-hidden="true" />
                Print / Save PDF
              </button>
            </div>
          </div>
        </div>
      )}
    </AdminShell>
  );
}
