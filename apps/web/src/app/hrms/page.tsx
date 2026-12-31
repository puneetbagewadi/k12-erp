'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  Download,
  Lock,
  ShieldAlert,
  ShieldCheck,
  Wallet,
  X,
} from 'lucide-react';
import {
  formatINRFromPaiseExact,
  type LeaveRequestItem,
  type PayrollRunDetail,
  type StaffDirectoryItem,
} from '@k12-erp/contracts';
import { AdminShell } from '@/components/admin-shell';
import { ErrorBanner } from '@/components/feedback';
import { useShell } from '@/components/shell-provider';
import {
  ApiError,
  calculatePayrollRun,
  fetchCurrentPayrollRun,
  fetchHrmsLeaves,
  fetchHrmsStaff,
  lockPayrollRun,
  reviewHrmsLeave,
} from '@/lib/api';
import { derivePayrollUiState } from '@/lib/hrms-ui-state';

type HrmsTab = 'staff' | 'leaves' | 'payroll';

export default function HrmsPayrollPage() {
  const { auth, context } = useShell();

  const [tab, setTab] = useState<HrmsTab>('payroll');
  const [staff, setStaff] = useState<StaffDirectoryItem[]>([]);
  const [selectedStaff, setSelectedStaff] = useState<StaffDirectoryItem | null>(null);
  const [leaves, setLeaves] = useState<LeaveRequestItem[]>([]);
  const [leaveFilter, setLeaveFilter] = useState<'PENDING' | 'APPROVED' | 'REJECTED' | undefined>('PENDING');
  const [run, setRun] = useState<PayrollRunDetail | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | ApiError | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [sRes, lRes, pRes] = await Promise.all([
        fetchHrmsStaff(auth),
        fetchHrmsLeaves(auth, leaveFilter),
        fetchCurrentPayrollRun(auth),
      ]);
      setStaff(sRes.items);
      setLeaves(lRes.items);
      setRun(pRes.run);
    } catch (err) {
      setError(err instanceof Error ? err : new Error('Failed to load HRMS & Payroll console'));
    } finally {
      setLoading(false);
    }
  }, [auth, leaveFilter]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleLeaveReview = async (item: LeaveRequestItem, decision: 'APPROVE' | 'REJECT') => {
    setBusy(true);
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await reviewHrmsLeave(auth, item.id, {
        decision,
        expectedVersion: item.version,
      });
      setActionNotice(
        res.routedToAdjustmentQueue
          ? `Approved ${item.staffName}'s ${item.leaveType}. Because ${item.payPeriodMonth} is LOCKED, the LOP delta routed to the next-cycle adjustment queue.`
          : `${decision === 'APPROVE' ? 'Approved' : 'Rejected'} ${item.staffName}'s ${item.leaveType} request.`,
      );
      await loadAll();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to review leave request');
    } finally {
      setBusy(false);
    }
  };

  const handleCalculatePayroll = async () => {
    if (!run) return;
    setBusy(true);
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await calculatePayrollRun(auth, run.id);
      setActionNotice(`Calculated statutory payroll for ${res.staffCount} active staff.`);
      await loadAll();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Calculation failed');
    } finally {
      setBusy(false);
    }
  };

  const handleLockPayroll = async () => {
    if (!run) return;
    setBusy(true);
    setActionError(null);
    setActionNotice(null);
    try {
      await lockPayrollRun(auth, run.id, { expectedVersion: run.version });
      setActionNotice(`Payroll run ${run.runCode} locked and marked immutable.`);
      await loadAll();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Lock rejected by maker-checker policy');
    } finally {
      setBusy(false);
    }
  };

  const handleExportCsv = () => {
    if (!run) return;
    const header = ['EmployeeCode', 'Name', 'PayCycle', 'BaseGrossPaise', 'LOPDays', 'LOPPaise', 'EPFPaise', 'ESICPaise', 'PTPaise', 'TDSPaise', 'NetPayPaise'];
    const rows = run.items.map((i) =>
      [i.employeeCode, `"${i.staffName}"`, i.employmentType, i.baseGrossPaise, i.lopDays, i.lopDeductionPaise, i.epfPaise, i.esicPaise, i.ptPaise, i.tdsPaise, i.netPayPaise].join(','),
    );
    const csv = [header.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${run.runCode}_NEFT_disbursement.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const uiState = run
    ? derivePayrollUiState({
        status: run.status,
        makerUserId: run.makerUserId,
        activeUserId: context?.user.id ?? null,
        activeRole: context?.activeRole ?? null,
        isSingleSchool: context?.tenant.isSingleSchool ?? false,
      })
    : null;

  return (
    <AdminShell>
      <main className="flex-1 p-6 flex flex-col gap-5">
        {/* Header & Dual-Calendar Strip */}
        <section className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-[24px] font-semibold leading-8 tracking-[-0.25px] text-on-surface">
              Academic-Year HRMS &amp; Payroll Console
            </h1>
            <p className="text-[13px] text-on-surface-muted mt-0.5">
              Credential vault, leave approvals, versioned Karnataka statutory slabs, and maker-checker payroll lock
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-primary-container text-on-primary-container border border-border text-[12px] font-medium tabular-nums whitespace-nowrap">
              <Calendar className="w-3.5 h-3.5" aria-hidden="true" />
              AY {run?.academicYearCode ?? '2026-27'} (Contracts)
            </span>
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-secondary-container text-on-secondary-container border border-border text-[12px] font-medium tabular-nums whitespace-nowrap">
              FY {run?.financialYear ?? '2026-27'} (Statutory Apr–Mar)
            </span>
          </div>
        </section>

        {error && <ErrorBanner error={error} onRetry={loadAll} />}

        {actionError && (
          <div role="alert" className="bg-danger-container border border-danger/30 rounded-sm px-4 py-2.5 text-[13px] text-on-danger-container flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 shrink-0" aria-hidden="true" />
              {actionError}
            </span>
            <button type="button" onClick={() => setActionError(null)} aria-label="Dismiss error">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {actionNotice && (
          <div role="status" className="bg-success-container border border-success/30 rounded-sm px-4 py-2.5 text-[13px] text-on-success-container flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
              {actionNotice}
            </span>
            <button type="button" onClick={() => setActionNotice(null)} aria-label="Dismiss notice">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* 1. Top Sub-Navigation (Phase 2/3 HRMS items clearly disabled) */}
        <nav aria-label="HRMS Modules" className="bg-surface border border-border rounded-md p-1.5 neu-raised-sm flex flex-wrap items-center gap-1.5">
          {(
            [
              { key: 'staff' as const, label: 'Staff Directory & Vault' },
              { key: 'leaves' as const, label: 'Leave Approvals' },
              { key: 'payroll' as const, label: 'Academic Payroll Run' },
            ]
          ).map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              aria-current={tab === t.key ? 'page' : undefined}
              className={`px-3.5 py-2 rounded-sm text-[12px] font-medium whitespace-nowrap transition-colors ${
                tab === t.key
                  ? 'bg-surface-recessed text-primary border border-border neu-recessed font-semibold'
                  : 'text-on-surface-muted hover:bg-surface-hover'
              }`}
            >
              {t.label}
            </button>
          ))}
          <span className="px-3 py-2 text-[11px] font-medium text-on-surface-subtle opacity-65 cursor-not-allowed whitespace-nowrap">
            Split-Shift Biometrics (Phase 2/3)
          </span>
          <span className="px-3 py-2 text-[11px] font-medium text-on-surface-subtle opacity-65 cursor-not-allowed whitespace-nowrap">
            50-Hr CPD Gates (Phase 2/3)
          </span>
        </nav>

        {/* 2. Staff Directory & Credential Vault Tab */}
        {tab === 'staff' && (
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
            <section className="xl:col-span-8 bg-surface border border-border rounded-md neu-raised overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead className="bg-surface-recessed border-b border-border">
                    <tr>
                      <th scope="col" className="px-4 py-3 text-[12px] font-medium text-on-surface-muted whitespace-nowrap">Staff ID</th>
                      <th scope="col" className="px-3 py-3 text-[12px] font-medium text-on-surface-muted">Name &amp; Track</th>
                      <th scope="col" className="px-3 py-3 text-[12px] font-medium text-on-surface-muted whitespace-nowrap">Pay Cycle</th>
                      <th scope="col" className="px-3 py-3 text-[12px] font-medium text-on-surface-muted whitespace-nowrap">B.Ed / TET</th>
                      <th scope="col" className="px-4 py-3 text-[12px] font-medium text-on-surface-muted">Leave Balance</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {loading ? (
                      <tr><td colSpan={5} className="px-4 py-8 text-center text-[13px] text-on-surface-subtle">Loading staff vault…</td></tr>
                    ) : staff.length === 0 ? (
                      <tr><td colSpan={5} className="px-4 py-8 text-center text-[13px] text-on-surface-subtle">No staff records in current campus scope.</td></tr>
                    ) : (
                      staff.map((s) => {
                        const eduCred = s.credentials.find((c) => c.credentialType === 'BED' || c.credentialType === 'TET');
                        return (
                          <tr
                            key={s.id}
                            onClick={() => setSelectedStaff(s)}
                            className={`cursor-pointer transition-colors ${selectedStaff?.id === s.id ? 'bg-primary-container' : 'hover:bg-surface-hover'}`}
                          >
                            <td className="px-4 py-3 text-[12px] font-semibold text-primary tabular-nums whitespace-nowrap">
                              {s.employeeCode}
                            </td>
                            <td className="px-3 py-3">
                              <p className="text-[13px] font-semibold text-on-surface">{s.fullName}</p>
                              <span
                                className={`inline-flex px-1.5 py-0.5 rounded-sm text-[10px] font-medium mt-0.5 ${
                                  s.isTeaching
                                    ? 'bg-primary-container text-on-primary-container'
                                    : 'bg-secondary-container text-on-secondary-container'
                                }`}
                              >
                                {s.isTeaching ? 'Teaching' : 'Non-Teaching'}
                              </span>
                            </td>
                            <td className="px-3 py-3 text-[12px] text-on-surface whitespace-nowrap">
                              {s.employmentType === 'CONTRACT_9M' ? '9-Month Contract' : '12-Month Permanent'}
                            </td>
                            <td className="px-3 py-3 whitespace-nowrap">
                              {eduCred ? (
                                <span
                                  className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
                                    eduCred.status === 'VALID'
                                      ? 'bg-success-container text-on-success-container'
                                      : eduCred.status === 'EXPIRING'
                                        ? 'bg-warning-container text-on-warning-container'
                                        : 'bg-danger-container text-on-danger-container'
                                  }`}
                                >
                                  {eduCred.credentialType} • {eduCred.expiresOn ?? eduCred.status}
                                </span>
                              ) : (
                                <span className="text-[11px] text-on-surface-subtle">Not uploaded</span>
                              )}
                            </td>
                            <td className="px-4 py-3 text-[12px] text-on-surface-muted tabular-nums">
                              {s.leaveBalances.length > 0
                                ? s.leaveBalances.map((b) => `${b.leaveType.slice(0, 2)}: ${b.remainingDays}d`).join(' • ')
                                : '—'}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Staff Profile Slide-Over Panel (DPDP tokenized ID ref only — never raw Aadhaar!) */}
            <aside className="xl:col-span-4 bg-surface border border-border rounded-md p-5 neu-raised flex flex-col gap-3">
              <h2 className="text-[16px] font-semibold text-on-surface">Staff Profile &amp; Statutory Vault</h2>
              {!selectedStaff ? (
                <p className="text-[12px] text-on-surface-subtle py-6">Select a staff row to inspect tokenized credentials and salary structure.</p>
              ) : (
                <>
                  <div className="bg-surface-recessed border border-border rounded-sm p-3 neu-recessed text-[12px] flex flex-col gap-1.5">
                    <p className="font-semibold text-on-surface text-[14px]">{selectedStaff.fullName}</p>
                    <p className="text-primary tabular-nums font-medium">{selectedStaff.employeeCode} • {selectedStaff.campusName}</p>
                    <p className="text-on-surface-muted">PAN (masked): {selectedStaff.panMasked ?? '—'}</p>
                    <p className="text-on-surface-muted">ID Ref Token (no raw Aadhaar): {selectedStaff.aadhaarRefToken ?? '—'}</p>
                    <p className="text-on-surface-muted">Bank: {selectedStaff.bankAccountMasked ?? '—'} ({selectedStaff.bankIfscMasked ?? '—'})</p>
                    <p className="font-semibold text-on-surface tabular-nums pt-1 border-t border-border">
                      Base Monthly Gross: {formatINRFromPaiseExact(selectedStaff.baseMonthlyPaise)}
                    </p>
                  </div>
                </>
              )}
            </aside>
          </div>
        )}

        {/* 3. Leave Approval Queue Tab */}
        {tab === 'leaves' && (
          <section className="bg-surface border border-border rounded-md neu-raised overflow-hidden">
            <div className="px-5 py-4 border-b border-border flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-[18px] font-semibold text-on-surface">Leave Approval Queue</h2>
              <div className="flex gap-1.5">
                {(['PENDING', 'APPROVED', 'REJECTED'] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setLeaveFilter(st)}
                    className={`px-2.5 py-1 rounded-full text-[12px] font-medium ${
                      leaveFilter === st ? 'bg-primary text-on-primary' : 'bg-surface-recessed text-on-surface-muted border border-border'
                    }`}
                  >
                    {st}
                  </button>
                ))}
              </div>
            </div>
            <div className="divide-y divide-border">
              {leaves.length === 0 ? (
                <p className="px-5 py-10 text-center text-[13px] text-on-surface-subtle">No leave requests in this status.</p>
              ) : (
                leaves.map((l) => (
                  <div key={l.id} className="px-5 py-4 flex flex-wrap items-center justify-between gap-4">
                    <div className="min-w-0 flex flex-col gap-1">
                      <p className="text-[14px] font-semibold text-on-surface">
                        {l.staffName}{' '}
                        <span className="text-[12px] font-medium text-primary tabular-nums">({l.employeeCode})</span>
                      </p>
                      <p className="text-[12px] text-on-surface-muted tabular-nums">
                        {l.leaveType} • {l.startsOn} → {l.endsOn} ({l.daysCount}d) • Period {l.payPeriodMonth}
                      </p>
                      {l.periodPayrollLocked && (
                        <p className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-sm bg-warning-container text-on-warning-container text-[11px] font-medium w-fit">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          Payroll for {l.payPeriodMonth} is LOCKED — approved LOP routes to next-cycle adjustment queue.
                        </p>
                      )}
                    </div>
                    {l.status === 'PENDING' ? (
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleLeaveReview(l, 'APPROVE')}
                          className="px-3 py-1.5 rounded-sm bg-success text-on-success text-[12px] font-medium disabled:opacity-60"
                        >
                          Approve
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleLeaveReview(l, 'REJECT')}
                          className="px-3 py-1.5 rounded-sm bg-surface text-danger border border-danger/40 text-[12px] font-medium disabled:opacity-60"
                        >
                          Reject
                        </button>
                      </div>
                    ) : (
                      <span className="px-2.5 py-1 rounded-full bg-surface-recessed border border-border text-[11px] font-medium text-on-surface-muted">
                        {l.status}
                        {l.routedToAdjustmentQueue ? ' • Queued Next Cycle' : ''}
                      </span>
                    )}
                  </div>
                ))
              )}
            </div>
          </section>
        )}

        {/* 4. Academic Payroll Run & Maker-Checker Lock Tab */}
        {tab === 'payroll' && (
          <section className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
            {/* 8-column Payroll Table */}
            <div className="xl:col-span-8 bg-surface border border-border rounded-md neu-raised overflow-hidden">
              <div className="px-5 py-4 border-b border-border flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-[18px] font-semibold text-on-surface">
                    {run ? `${run.payPeriodMonth} Academic Payroll Register` : 'No Payroll Run'}
                  </h2>
                  <p className="text-[12px] text-on-surface-muted">
                    Statutory deductions tagged with versioned Karnataka <code className="text-[11px]">effective_from</code> rules
                  </p>
                </div>
                {run?.statutoryRules.some((r) => !r.caVerified) && (
                  <span className="px-2.5 py-1 rounded-full bg-warning-container text-on-warning-container border border-border text-[11px] font-medium whitespace-nowrap">
                    CA Verification Pending on Starter Slabs
                  </span>
                )}
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead className="bg-surface-recessed border-b border-border">
                    <tr>
                      <th scope="col" className="px-4 py-3 text-[12px] font-medium text-on-surface-muted whitespace-nowrap">Staff ID</th>
                      <th scope="col" className="px-3 py-3 text-[12px] font-medium text-on-surface-muted text-right whitespace-nowrap">Base Gross</th>
                      <th scope="col" className="px-3 py-3 text-[12px] font-medium text-on-surface-muted text-right whitespace-nowrap">LOP (-INR)</th>
                      <th scope="col" className="px-3 py-3 text-[12px] font-medium text-on-surface-muted text-right whitespace-nowrap">EPF</th>
                      <th scope="col" className="px-3 py-3 text-[12px] font-medium text-on-surface-muted text-right whitespace-nowrap">ESIC</th>
                      <th scope="col" className="px-3 py-3 text-[12px] font-medium text-on-surface-muted text-right whitespace-nowrap">PT</th>
                      <th scope="col" className="px-3 py-3 text-[12px] font-medium text-on-surface-muted text-right whitespace-nowrap">TDS</th>
                      <th scope="col" className="px-4 py-3 text-[12px] font-medium text-on-surface-muted text-right whitespace-nowrap">Net Pay</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {!run || run.items.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="px-5 py-10 text-center text-[13px] text-on-surface-subtle">
                          No calculated payroll items yet.
                        </td>
                      </tr>
                    ) : (
                      run.items.map((item) => (
                        <tr key={item.id} className="hover:bg-surface-hover">
                          <td className="px-4 py-3 whitespace-nowrap">
                            <p className="text-[13px] font-semibold text-on-surface">{item.staffName}</p>
                            <p className="text-[11px] font-medium text-primary tabular-nums">{item.employeeCode}</p>
                          </td>
                          <td className="px-3 py-3 text-right tabular-nums whitespace-nowrap text-[12px] text-on-surface">
                            {formatINRFromPaiseExact(item.baseGrossPaise)}
                          </td>
                          <td className="px-3 py-3 text-right tabular-nums whitespace-nowrap text-[12px] text-danger">
                            {item.lopDays > 0
                              ? `${item.lopDays}d (-${formatINRFromPaiseExact(item.lopDeductionPaise)})`
                              : '₹0'}
                          </td>
                          <td className="px-3 py-3 text-right tabular-nums whitespace-nowrap text-[12px] text-on-surface-muted" title={item.ruleVersions.EPF}>
                            {formatINRFromPaiseExact(item.epfPaise)}
                          </td>
                          <td className="px-3 py-3 text-right tabular-nums whitespace-nowrap text-[12px] text-on-surface-muted" title={item.ruleVersions.ESIC}>
                            {formatINRFromPaiseExact(item.esicPaise)}
                          </td>
                          <td className="px-3 py-3 text-right tabular-nums whitespace-nowrap text-[12px] text-on-surface-muted" title={item.ruleVersions.PT}>
                            {formatINRFromPaiseExact(item.ptPaise)}
                          </td>
                          <td className="px-3 py-3 text-right tabular-nums whitespace-nowrap text-[12px] text-on-surface-muted" title={item.ruleVersions.TDS}>
                            {formatINRFromPaiseExact(item.tdsPaise)}
                          </td>
                          <td className="px-4 py-3 text-right tabular-nums whitespace-nowrap text-[13px] font-semibold text-on-surface">
                            {formatINRFromPaiseExact(item.netPayPaise)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* 4-column Payroll Run Control Card */}
            <aside className="xl:col-span-4 bg-surface border border-border rounded-md p-5 neu-raised flex flex-col gap-4">
              <header className="flex items-start justify-between gap-2 pb-3 border-b border-border">
                <div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] font-medium text-primary tabular-nums">
                      {run?.runCode ?? 'NO-RUN'}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full border border-border text-[11px] font-medium ${
                        run?.status === 'LOCKED' || run?.status === 'DISBURSED'
                          ? 'bg-danger-container text-on-danger-container'
                          : run?.status === 'CALCULATED'
                            ? 'bg-primary-container text-on-primary-container'
                            : 'bg-warning-container text-on-warning-container'
                      }`}
                    >
                      {run?.status ?? 'DRAFT'}
                    </span>
                  </div>
                  <h2 className="text-[18px] font-semibold text-on-surface mt-1">
                    Payroll Run Control
                  </h2>
                </div>
                <Wallet className="w-5 h-5 text-primary shrink-0" aria-hidden="true" />
              </header>

              <div className="bg-surface-recessed border border-border rounded-sm p-3.5 neu-recessed">
                <span className="text-[11px] text-on-surface-muted">Total Net Disbursement</span>
                <p className="text-[24px] font-semibold text-on-surface tabular-nums mt-0.5">
                  {formatINRFromPaiseExact(run?.totalNetPaise ?? 0)}
                </p>
                <div className="flex justify-between text-[11px] mt-2 pt-2 border-t border-border tabular-nums">
                  <span className="text-on-surface-muted">Gross: {formatINRFromPaiseExact(run?.totalGrossPaise ?? 0)}</span>
                  <span className="text-danger">LOP: -{formatINRFromPaiseExact(run?.totalLopPaise ?? 0)}</span>
                </div>
              </div>

              <div className="flex flex-col gap-1.5 text-[12px] tabular-nums">
                <div className="flex justify-between">
                  <span className="text-on-surface-muted">EPF</span>
                  <span className="font-semibold text-on-surface">{formatINRFromPaiseExact(run?.totalEpfPaise ?? 0)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-on-surface-muted">ESIC</span>
                  <span className="font-semibold text-on-surface">{formatINRFromPaiseExact(run?.totalEsicPaise ?? 0)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-on-surface-muted">Karnataka PT</span>
                  <span className="font-semibold text-on-surface">{formatINRFromPaiseExact(run?.totalPtPaise ?? 0)}</span>
                </div>
                <div className="flex justify-between pt-1.5 border-t border-border">
                  <span className="text-on-surface-muted">TDS (Sec 192)</span>
                  <span className="font-semibold text-on-surface">{formatINRFromPaiseExact(run?.totalTdsPaise ?? 0)}</span>
                </div>
              </div>

              {run && run.statutoryRules.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {run.statutoryRules.map((sr) => (
                    <span
                      key={sr.ruleCode}
                      className="px-2 py-0.5 rounded-sm bg-surface-recessed border border-border text-[10px] font-medium text-on-surface-subtle tabular-nums"
                    >
                      {sr.ruleCode}: {sr.effectiveFrom}
                    </span>
                  ))}
                </div>
              )}

              <div className="flex flex-col gap-2">
                <button
                  type="button"
                  disabled={!uiState?.canCalculate || busy}
                  onClick={() => void handleCalculatePayroll()}
                  className="w-full px-4 py-2 rounded-sm bg-surface text-on-surface border border-border neu-btn-tactile text-[12px] font-medium disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  Recalculate Draft
                </button>

                <button
                  type="button"
                  disabled={!uiState?.canLock || busy}
                  onClick={() => void handleLockPayroll()}
                  className={`w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-sm border text-[13px] font-medium transition-colors ${
                    uiState?.isReadOnly
                      ? 'bg-danger-container text-on-danger-container border-danger/30 cursor-not-allowed'
                      : 'bg-primary text-on-primary border-primary neu-btn-primary disabled:opacity-60 disabled:cursor-not-allowed'
                  }`}
                >
                  {uiState?.isReadOnly ? (
                    <>
                      <Lock className="w-4 h-4" aria-hidden="true" />
                      <span>Locked (Read-Only)</span>
                    </>
                  ) : (
                    <>
                      <ShieldCheck className="w-4 h-4" aria-hidden="true" />
                      <span>Lock &amp; Disburse Payroll</span>
                    </>
                  )}
                </button>

                {uiState?.lockDisabledReason && (
                  <p className="text-[11px] text-on-surface-subtle text-center">
                    {uiState.lockDisabledReason}
                  </p>
                )}

                <button
                  type="button"
                  disabled={!run || run.items.length === 0}
                  onClick={handleExportCsv}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-sm bg-surface-recessed text-on-surface border border-border text-[12px] font-medium disabled:opacity-50"
                >
                  <Download className="w-4 h-4" aria-hidden="true" />
                  <span>Export CSV / NEFT Bank File</span>
                </button>
              </div>
            </aside>
          </section>
        )}
      </main>
    </AdminShell>
  );
}
