'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  BedDouble,
  BookOpen,
  CheckCircle2,
  FlaskConical,
  Lock,
  Receipt,
  ShieldAlert,
  ShieldCheck,
  Bus,
  UserPlus,
  X,
} from 'lucide-react';
import {
  formatINRFromPaise,
  type HoldDepartment,
  type Student360Detail,
  type StudentsDirectoryResponse,
} from '@k12-erp/contracts';
import { AdminShell } from '@/components/admin-shell';
import { ErrorBanner } from '@/components/feedback';
import { useShell } from '@/components/shell-provider';
import {
  ApiError,
  fetchStudent360,
  fetchStudentsDirectory,
  issueStudentTc,
  requestTcWaiver,
  reviewTcWaiver,
} from '@/lib/api';

const DEPT_ICON: Record<HoldDepartment, React.ComponentType<{ className?: string }>> = {
  LIBRARY: BookOpen,
  HOSTEL: BedDouble,
  FEE_LEDGER: Receipt,
  TRANSPORT: Bus,
  LAB: FlaskConical,
};

const DEPT_LABEL: Record<HoldDepartment, string> = {
  LIBRARY: 'Library',
  HOSTEL: 'Hostel',
  FEE_LEDGER: 'Fee Ledger',
  TRANSPORT: 'Transport',
  LAB: 'Laboratory',
};

export default function StudentsPage() {
  const { auth, searchQuery, context } = useShell();

  const [tab, setTab] = useState<'tc' | 'active' | 'all'>('tc');
  const [directory, setDirectory] = useState<StudentsDirectoryResponse | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<Student360Detail | null>(null);

  const [loadingList, setLoadingList] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [error, setError] = useState<Error | ApiError | null>(null);
  const [drawerError, setDrawerError] = useState<string | null>(null);
  const [drawerNotice, setDrawerNotice] = useState<string | null>(null);

  const [justification, setJustification] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const loadDirectory = useCallback(async () => {
    setLoadingList(true);
    setError(null);
    try {
      const data = await fetchStudentsDirectory(auth, { tab, search: searchQuery });
      setDirectory(data);
      setSelectedId((prev) => {
        if (prev && data.items.some((i) => i.id === prev)) return prev;
        return data.items[0]?.id ?? null;
      });
    } catch (err) {
      setError(err instanceof Error ? err : new Error('Failed to load Student 360 directory'));
    } finally {
      setLoadingList(false);
    }
  }, [auth, tab, searchQuery]);

  const loadDetail = useCallback(
    async (studentId: string) => {
      setLoadingDetail(true);
      setDrawerError(null);
      try {
        const d = await fetchStudent360(auth, studentId);
        setDetail(d);
      } catch (err) {
        setDetail(null);
        setDrawerError(err instanceof Error ? err.message : 'Unable to load Student 360 profile');
      } finally {
        setLoadingDetail(false);
      }
    },
    [auth],
  );

  useEffect(() => {
    void loadDirectory();
  }, [loadDirectory]);

  useEffect(() => {
    if (selectedId) {
      void loadDetail(selectedId);
    } else {
      setDetail(null);
    }
  }, [selectedId, loadDetail]);

  const handleRequestWaiver = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail?.tcRequest) return;
    setDrawerError(null);
    setDrawerNotice(null);
    if (justification.trim().length < 5) {
      setDrawerError('Enter a brief waiver justification (at least 5 characters).');
      return;
    }
    setSubmitting(true);
    try {
      const totalHoldPaise = detail.holds
        .filter((h) => h.status === 'HOLD')
        .reduce((sum, h) => sum + h.amountDuePaise, 0);
      await requestTcWaiver(auth, detail.id, {
        tcRequestId: detail.tcRequest.id,
        waivedAmountPaise: totalHoldPaise,
        justification: justification.trim(),
        requiresCfoApproval: true,
      });
      setJustification('');
      setDrawerNotice('Waiver submitted by Maker. Awaiting distinct Principal & Trust CFO sign-off.');
      await loadDetail(detail.id);
    } catch (err) {
      setDrawerError(err instanceof Error ? err.message : 'Failed to submit waiver request');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReviewWaiver = async (decision: 'APPROVE' | 'REJECT') => {
    if (!detail?.waiver) return;
    setDrawerError(null);
    setDrawerNotice(null);
    setSubmitting(true);
    try {
      const updated = await reviewTcWaiver(auth, detail.id, detail.waiver.id, {
        decision,
        expectedVersion: detail.waiver.version,
        rejectionReason: decision === 'REJECT' ? 'Rejected during clearance review' : undefined,
      });
      setDrawerNotice(`Waiver updated to ${updated.status}.`);
      await loadDetail(detail.id);
    } catch (err) {
      setDrawerError(err instanceof Error ? err.message : 'Approval rejected by policy');
    } finally {
      setSubmitting(false);
    }
  };

  const handleIssueTc = async () => {
    if (!detail?.tcRequest || !detail.canIssueTc) return;
    setDrawerError(null);
    setDrawerNotice(null);
    setSubmitting(true);
    try {
      const res = await issueStudentTc(auth, detail.id, {
        tcRequestId: detail.tcRequest.id,
        expectedVersion: detail.tcRequest.version,
      });
      setDrawerNotice(`TC ${res.tcNo} issued and recorded in immutable audit log.`);
      await Promise.all([loadDetail(detail.id), loadDirectory()]);
    } catch (err) {
      setDrawerError(err instanceof Error ? err.message : 'TC issuance blocked');
    } finally {
      setSubmitting(false);
    }
  };

  const openHolds = detail?.holds.filter((h) => h.status === 'HOLD') ?? [];

  return (
    <AdminShell>
      <div className="flex-1 flex flex-col xl:flex-row min-w-0">
        {/* Main Directory Column */}
        <main className="flex-1 min-w-0 p-6 flex flex-col gap-5">
          <section className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <h1 className="text-[24px] font-semibold leading-8 tracking-[-0.25px] text-on-surface">
                Student 360 Directory &amp; TC Clearance
              </h1>
              <p className="text-[13px] text-on-surface-muted mt-0.5">
                Unified SIS records, fee standing, and maker-checker Transfer Certificate (TC) gates
              </p>
            </div>
            <Link
              href="/admissions"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-sm bg-primary text-on-primary border border-primary neu-btn-primary text-[12px] font-medium hover:bg-on-primary-container transition-colors duration-150"
            >
              <UserPlus className="w-4 h-4" aria-hidden="true" />
              <span>New Admission</span>
            </Link>
          </section>

          {error && <ErrorBanner error={error} onRetry={loadDirectory} />}

          {/* Filter Tabs & Hold Counters */}
          <section className="flex flex-wrap items-center justify-between gap-3">
            <div
              role="tablist"
              aria-label="Student directory filter"
              className="inline-flex items-center gap-1 p-1 rounded-sm bg-surface-recessed border border-border neu-recessed"
            >
              {[
                { key: 'tc' as const, label: 'TC Queue', count: directory?.counts.tcQueue ?? 0 },
                { key: 'active' as const, label: 'All Active', count: directory?.counts.active ?? 0 },
                { key: 'all' as const, label: 'All Students', count: directory?.counts.total ?? 0 },
              ].map((t) => (
                <button
                  key={t.key}
                  type="button"
                  role="tab"
                  aria-selected={tab === t.key}
                  onClick={() => setTab(t.key)}
                  className={`px-3 py-1 rounded-sm text-[12px] font-medium tabular-nums transition-colors duration-150 ${
                    tab === t.key
                      ? 'bg-surface text-primary border border-border neu-raised-sm'
                      : 'text-on-surface-muted hover:text-on-surface'
                  }`}
                >
                  {t.label} ({t.count.toLocaleString('en-IN')})
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2">
              <span className="px-3 py-1 rounded-full bg-danger-container text-on-danger-container border border-border text-[12px] font-medium tabular-nums">
                {directory?.counts.tcHolds ?? 0} TC Holds
              </span>
              <span className="px-3 py-1 rounded-full bg-success-container text-on-success-container border border-border text-[12px] font-medium tabular-nums">
                {directory?.counts.cleared ?? 0} Cleared
              </span>
            </div>
          </section>

          {/* Crisp 1px Hairline Data Table (no soft shadows on rows/cells) */}
          <section
            aria-label="Student Directory Table"
            className="bg-surface border border-border rounded-md neu-raised overflow-hidden"
          >
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead className="bg-surface-recessed border-b border-border">
                  <tr>
                    <th scope="col" className="px-5 py-3 text-[12px] font-medium text-on-surface-muted">
                      Student &amp; ID
                    </th>
                    <th scope="col" className="px-4 py-3 text-[12px] font-medium text-on-surface-muted">
                      Grade &amp; Campus
                    </th>
                    <th
                      scope="col"
                      className="px-4 py-3 text-[12px] font-medium text-on-surface-muted text-right"
                    >
                      Fee Balance
                    </th>
                    <th scope="col" className="px-5 py-3 text-[12px] font-medium text-on-surface-muted">
                      TC Clearance Status
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {loadingList ? (
                    [1, 2, 3, 4].map((n) => (
                      <tr key={n} className="animate-pulse">
                        <td className="px-5 py-4"><div className="h-4 w-40 bg-surface-recessed rounded-sm" /></td>
                        <td className="px-4 py-4"><div className="h-4 w-28 bg-surface-recessed rounded-sm" /></td>
                        <td className="px-4 py-4"><div className="h-4 w-20 bg-surface-recessed rounded-sm ml-auto" /></td>
                        <td className="px-5 py-4"><div className="h-5 w-24 bg-surface-recessed rounded-full" /></td>
                      </tr>
                    ))
                  ) : (directory?.items ?? []).length === 0 ? (
                    <tr>
                      <td colSpan={4} className="px-5 py-10 text-center text-[13px] text-on-surface-subtle">
                        No students found in this filter/campus scope.
                      </td>
                    </tr>
                  ) : (
                    directory?.items.map((row) => {
                      const isSelected = row.id === selectedId;
                      return (
                        <tr
                          key={row.id}
                          onClick={() => setSelectedId(row.id)}
                          aria-selected={isSelected}
                          className={`cursor-pointer transition-colors duration-150 ${
                            isSelected ? 'bg-primary-container' : 'hover:bg-surface-hover'
                          }`}
                        >
                          <td className="px-5 py-3.5">
                            <p
                              className={`text-[14px] font-semibold ${
                                isSelected ? 'text-on-primary-container' : 'text-on-surface'
                              }`}
                            >
                              {row.fullName}
                            </p>
                            <p
                              className={`text-[12px] tabular-nums ${
                                isSelected ? 'text-on-primary-container' : 'text-on-surface-subtle'
                              }`}
                            >
                              {row.admissionNo}
                              {row.guardianName ? ` • Guardian: ${row.guardianName}` : ''}
                            </p>
                          </td>
                          <td className="px-4 py-3.5">
                            <p
                              className={`text-[13px] ${
                                isSelected ? 'text-on-primary-container' : 'text-on-surface'
                              }`}
                            >
                              {row.gradeLabel ?? 'Unassigned'}
                              {row.sectionLabel ? `-${row.sectionLabel}` : ''}
                            </p>
                            <p
                              className={`text-[12px] ${
                                isSelected ? 'text-on-primary-container' : 'text-on-surface-subtle'
                              }`}
                            >
                              {row.campusName}
                            </p>
                          </td>
                          <td className="px-4 py-3.5 text-right tabular-nums">
                            <span
                              className={`text-[13px] font-semibold ${
                                row.outstandingFeePaise > 0
                                  ? 'text-danger'
                                  : isSelected
                                    ? 'text-on-primary-container'
                                    : 'text-on-surface'
                              }`}
                            >
                              {formatINRFromPaise(row.outstandingFeePaise)}
                            </span>
                          </td>
                          <td className="px-5 py-3.5">
                            {row.tcRequestStatus === 'ISSUED' ? (
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-success-container text-on-success-container border border-border text-[12px] font-medium whitespace-nowrap">
                                <span className="w-1.5 h-1.5 rounded-full bg-success" aria-hidden="true" />
                                TC Issued
                              </span>
                            ) : row.openHoldCount > 0 ? (
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-danger-container text-on-danger-container border border-border text-[12px] font-medium whitespace-nowrap tabular-nums">
                                <span className="w-1.5 h-1.5 rounded-full bg-danger" aria-hidden="true" />
                                TC Hold ({row.openHoldCount})
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-success-container text-on-success-container border border-border text-[12px] font-medium whitespace-nowrap">
                                <span className="w-1.5 h-1.5 rounded-full bg-success" aria-hidden="true" />
                                Cleared
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </main>

        {/* Right-Side Student 360 & TC Clearance Drawer */}
        <aside
          aria-label="Student 360 and Transfer Certificate Clearance Drawer"
          className="w-full xl:w-[410px] shrink-0 bg-surface border-t xl:border-t-0 xl:border-l border-border p-5 flex flex-col justify-between gap-5"
        >
          {loadingDetail ? (
            <div className="animate-pulse flex flex-col gap-3">
              <div className="h-5 w-32 bg-surface-recessed rounded-full" />
              <div className="h-7 w-48 bg-surface-recessed rounded-sm" />
              <div className="h-24 w-full bg-surface-recessed rounded-sm mt-2" />
              <div className="h-24 w-full bg-surface-recessed rounded-sm" />
            </div>
          ) : !detail ? (
            <p className="text-[13px] text-on-surface-subtle py-12 text-center">
              Select a student to inspect their 360 profile and TC clearance holds.
            </p>
          ) : (
            <>
              <div className="flex flex-col gap-4">
                <header className="flex items-start justify-between gap-2 pb-4 border-b border-border">
                  <div>
                    <span className="px-2.5 py-0.5 rounded-full bg-primary-container text-on-primary-container border border-border text-[11px] font-medium tabular-nums">
                      {detail.tcRequest ? `TC Request #${detail.tcRequest.tcNo}` : 'Student 360'}
                    </span>
                    <h2 className="text-[18px] font-semibold text-on-surface mt-1.5">
                      {detail.fullName}
                    </h2>
                    <p className="text-[12px] text-on-surface-muted tabular-nums">
                      {detail.admissionNo}
                      {detail.gradeLabel ? ` • ${detail.gradeLabel}` : ''}
                      {detail.sectionLabel ? `-${detail.sectionLabel}` : ''}
                      {detail.rollNo ? ` • Roll ${detail.rollNo}` : ''}
                    </p>
                    <p className="text-[11px] text-on-surface-subtle mt-0.5">
                      RFID: {detail.rfidCardStatus} • ID Ref:{' '}
                      {detail.idRefToken ? 'Tokenized' : 'Pending'}
                    </p>
                  </div>
                  <span
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-border text-[11px] font-medium whitespace-nowrap ${
                      detail.tcRequest?.status === 'ISSUED' || detail.canIssueTc
                        ? 'bg-success-container text-on-success-container'
                        : openHolds.length > 0
                          ? 'bg-danger-container text-on-danger-container'
                          : 'bg-warning-container text-on-warning-container'
                    }`}
                  >
                    {detail.tcRequest?.status === 'ISSUED' ? (
                      <>
                        <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                        Issued
                      </>
                    ) : detail.canIssueTc ? (
                      <>
                        <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                        Ready
                      </>
                    ) : (
                      <>
                        <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                        Blocked
                      </>
                    )}
                  </span>
                </header>

                {drawerError && (
                  <div
                    role="alert"
                    className="bg-danger-container border border-danger/30 rounded-sm px-3 py-2 text-[12px] text-on-danger-container flex items-start justify-between gap-2"
                  >
                    <span>{drawerError}</span>
                    <button type="button" onClick={() => setDrawerError(null)} aria-label="Dismiss error">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                {drawerNotice && (
                  <div
                    role="status"
                    className="bg-success-container border border-success/30 rounded-sm px-3 py-2 text-[12px] text-on-success-container"
                  >
                    {drawerNotice}
                  </div>
                )}

                {/* Departmental Clearance Checks */}
                <div className="flex flex-col gap-2.5">
                  <h3 className="text-[12px] font-medium text-on-surface-muted">
                    Departmental Clearance Checks
                  </h3>

                  {detail.holds.length === 0 ? (
                    <div className="bg-surface-recessed border border-border rounded-sm p-3.5 neu-recessed text-[12px] text-success-text font-medium flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                      All departments cleared (Library, Hostel, Fee Ledger).
                    </div>
                  ) : (
                    detail.holds.map((hold) => {
                      const Icon = DEPT_ICON[hold.department];
                      const isHold = hold.status === 'HOLD';
                      return (
                        <div
                          key={hold.id}
                          className="bg-surface-recessed border border-border rounded-sm p-3.5 neu-recessed flex flex-col gap-1"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <Icon
                                className={`w-4 h-4 ${isHold ? 'text-danger' : 'text-success'}`}
                                aria-hidden="true"
                              />
                              <span className="text-[13px] font-semibold text-on-surface">
                                {DEPT_LABEL[hold.department]}
                              </span>
                            </div>
                            <span
                              className={`px-2 py-0.5 rounded-full border border-border text-[11px] font-medium ${
                                isHold
                                  ? 'bg-danger-container text-on-danger-container'
                                  : 'bg-success-container text-on-success-container'
                              }`}
                            >
                              {hold.status === 'HOLD'
                                ? 'Hold'
                                : hold.status === 'WAIVED'
                                  ? 'Waived'
                                  : 'Cleared'}
                            </span>
                          </div>
                          <p className="text-[12px] text-on-surface-muted tabular-nums">
                            {hold.summary}
                            {hold.amountDuePaise > 0
                              ? ` • ${formatINRFromPaise(hold.amountDuePaise)}`
                              : ''}
                          </p>
                        </div>
                      );
                    })
                  )}
                </div>

                {/* Maker-Checker Dual-Approval Waiver Flow */}
                {detail.tcRequest && openHolds.length > 0 && (
                  <div className="bg-surface border border-border rounded-md p-4 neu-raised-sm flex flex-col gap-3">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h3 className="text-[13px] font-semibold text-on-surface">
                          Dual-Approval Waiver (Maker-Checker)
                        </h3>
                        <p className="text-[11px] text-on-surface-muted">
                          Distinct users required for Maker, Principal &amp; Trust CFO + step-up re-auth
                        </p>
                      </div>
                      <ShieldAlert className="w-4 h-4 text-warning shrink-0 mt-0.5" aria-hidden="true" />
                    </div>

                    {!detail.waiver ? (
                      <form onSubmit={handleRequestWaiver} className="flex flex-col gap-2 pt-2 border-t border-border">
                        <label className="text-[11px] font-medium text-on-surface-subtle">
                          Maker Justification (Bursar / HR Admin / Coordinator)
                          <textarea
                            rows={2}
                            value={justification}
                            onChange={(e) => setJustification(e.target.value)}
                            placeholder="Document hardship or settlement reference..."
                            className="mt-1 w-full px-2.5 py-1.5 rounded-sm bg-surface-recessed border border-border neu-recessed text-[12px] text-on-surface"
                          />
                        </label>
                        <button
                          type="submit"
                          disabled={submitting}
                          className="w-full px-3 py-1.5 rounded-sm bg-surface border border-border neu-btn-tactile text-[12px] font-medium text-primary hover:bg-surface-hover disabled:opacity-60"
                        >
                          Submit Waiver Request (Maker Step)
                        </button>
                      </form>
                    ) : (
                      <div className="flex flex-col gap-2 pt-2 border-t border-border">
                        <div className="flex items-center justify-between text-[12px]">
                          <span className="text-on-surface-muted">
                            Maker: {detail.waiver.makerName ?? detail.waiver.makerRoleCode}
                          </span>
                          <span className="px-2 py-0.5 rounded-full bg-primary-container text-on-primary-container text-[11px] font-medium">
                            Submitted
                          </span>
                        </div>

                        <div className="flex items-center justify-between text-[12px]">
                          <span className="text-on-surface-muted">
                            1. Principal{' '}
                            {detail.waiver.checker1Name ? `(${detail.waiver.checker1Name})` : ''}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
                              detail.waiver.checker1ApprovedAt
                                ? 'bg-success-container text-on-success-container'
                                : 'bg-warning-container text-on-warning-container'
                            }`}
                          >
                            {detail.waiver.checker1ApprovedAt
                              ? `Approved (${detail.waiver.checker1StepUp ?? 'OK'})`
                              : 'Pending'}
                          </span>
                        </div>

                        {detail.waiver.requiresCfoApproval && (
                          <div className="flex items-center justify-between text-[12px]">
                            <span className="text-on-surface-muted">
                              2. Trust CFO{' '}
                              {detail.waiver.checker2Name ? `(${detail.waiver.checker2Name})` : ''}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
                                detail.waiver.checker2ApprovedAt
                                  ? 'bg-success-container text-on-success-container'
                                  : 'bg-warning-container text-on-warning-container'
                              }`}
                            >
                              {detail.waiver.checker2ApprovedAt
                                ? `Approved (${detail.waiver.checker2StepUp ?? 'OK'})`
                                : 'Pending'}
                            </span>
                          </div>
                        )}

                        {(detail.waiver.status === 'PENDING' ||
                          detail.waiver.status === 'PARTIALLY_APPROVED') && (
                          <div className="flex gap-2 pt-2">
                            <button
                              type="button"
                              disabled={submitting}
                              onClick={() => void handleReviewWaiver('APPROVE')}
                              className="flex-1 px-3 py-1.5 rounded-sm bg-primary text-on-primary border border-primary neu-btn-primary text-[12px] font-medium disabled:opacity-60"
                            >
                              {detail.waiver.status === 'PENDING'
                                ? 'Approve as Principal'
                                : 'Final Approve as CFO'}
                            </button>
                            <button
                              type="button"
                              disabled={submitting}
                              onClick={() => void handleReviewWaiver('REJECT')}
                              className="px-3 py-1.5 rounded-sm bg-surface text-danger border border-danger/40 neu-btn-tactile text-[12px] font-medium disabled:opacity-60"
                            >
                              Reject
                            </button>
                          </div>
                        )}

                        <p className="text-[11px] text-on-surface-subtle">
                          Active session role: <strong>{context?.activeRole ?? 'None'}</strong>. Self-approval is rejected by both API and DB CHECK constraints.
                        </p>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Locked / Unlocked TC Issuance Action */}
              <div className="flex flex-col gap-2 pt-2">
                <button
                  type="button"
                  disabled={!detail.canIssueTc || submitting}
                  onClick={() => void handleIssueTc()}
                  className={`w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-sm border text-[13px] font-medium transition-colors duration-150 ${
                    detail.tcRequest?.status === 'ISSUED'
                      ? 'bg-success text-on-success border-success cursor-not-allowed'
                      : detail.canIssueTc
                        ? 'bg-primary text-on-primary border-primary neu-btn-primary hover:bg-on-primary-container'
                        : 'bg-surface-recessed text-on-surface-subtle border-border neu-recessed cursor-not-allowed'
                  }`}
                >
                  {detail.tcRequest?.status === 'ISSUED' ? (
                    <>
                      <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                      <span>TC #{detail.tcRequest.tcNo} Issued</span>
                    </>
                  ) : detail.canIssueTc ? (
                    <>
                      <ShieldCheck className="w-4 h-4" aria-hidden="true" />
                      <span>Generate &amp; Issue TC</span>
                    </>
                  ) : (
                    <>
                      <Lock className="w-4 h-4" aria-hidden="true" />
                      <span>Generate &amp; Issue TC (Locked)</span>
                    </>
                  )}
                </button>
                <p className="text-[11px] text-on-surface-subtle text-center">
                  {detail.tcRequest?.status === 'ISSUED'
                    ? 'Immutable issuance recorded in audit_logs & outbox_events'
                    : detail.canIssueTc
                      ? 'All holds cleared or dual-approval waiver verified'
                      : 'Resolve departmental holds or complete dual-approval waiver'}
                </p>
              </div>
            </>
          )}
        </aside>
      </div>
    </AdminShell>
  );
}
