'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Award,
  BadgeCheck,
  CheckCircle2,
  ClipboardCheck,
  FileText,
  IdCard,
  Plus,
  ShieldCheck,
  Upload,
  UserCheck,
  X,
} from 'lucide-react';
import {
  CreateInquiryInputSchema,
  KANBAN_STAGES,
  STAGE_LABELS,
  formatCompactINRFromPaise,
  formatINRFromPaise,
  type AdmissionInquiry,
  type AdmissionStage,
  type AdmissionsKpis,
  type Board,
} from '@k12-erp/contracts';
import { AdminShell } from '@/components/admin-shell';
import { CardSkeleton, ErrorBanner } from '@/components/feedback';
import { useShell } from '@/components/shell-provider';
import {
  ApiError,
  createInquiry,
  enrollInquiry,
  fetchAdmissionsInquiries,
  fetchAdmissionsKpis,
  updateInquiryStage,
} from '@/lib/api';

type KanbanStage = Exclude<AdmissionStage, 'WITHDRAWN'>;

export default function AdmissionsPage() {
  const { context, auth, activeAcademicYearId, searchQuery, reloadContext } = useShell();

  const [kpis, setKpis] = useState<AdmissionsKpis | null>(null);
  const [items, setItems] = useState<AdmissionInquiry[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | ApiError | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  const [feeTrigger, setFeeTrigger] = useState(true);
  const [rfidTrigger, setRfidTrigger] = useState(true);
  const [submittingEnroll, setSubmittingEnroll] = useState(false);

  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newName, setNewName] = useState('');
  const [newGrade, setNewGrade] = useState('Grade 4');
  const [newBoard, setNewBoard] = useState<Board>('CBSE');
  const [newGuardian, setNewGuardian] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newTerm1Rupees, setNewTerm1Rupees] = useState('48500');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [kpiData, listData] = await Promise.all([
        fetchAdmissionsKpis(auth, activeAcademicYearId),
        fetchAdmissionsInquiries(auth, {
          academicYearId: activeAcademicYearId,
          search: searchQuery,
        }),
      ]);
      setKpis(kpiData);
      setItems(listData.items);
      setSelectedId((prev) => {
        if (prev && listData.items.some((i) => i.id === prev)) return prev;
        const preferred =
          listData.items.find((i) => i.stage === 'FEE_CLEARANCE') ??
          listData.items[0] ??
          null;
        return preferred?.id ?? null;
      });
    } catch (err) {
      setError(err instanceof Error ? err : new Error('Failed to load admissions pipeline'));
    } finally {
      setLoading(false);
    }
  }, [auth, activeAcademicYearId, searchQuery]);

  useEffect(() => {
    void load();
  }, [load]);

  const grouped = useMemo(() => {
    const map: Record<KanbanStage, AdmissionInquiry[]> = {
      INQUIRY: [],
      FORM_DOCS: [],
      ASSESSMENT: [],
      MERIT_LIST: [],
      FEE_CLEARANCE: [],
      ENROLLED: [],
    };
    for (const item of items) {
      if (item.stage !== 'WITHDRAWN') {
        map[item.stage].push(item);
      }
    }
    return map;
  }, [items]);

  const selected = useMemo(
    () => items.find((i) => i.id === selectedId) ?? null,
    [items, selectedId],
  );

  const handleAdvanceStage = async (inq: AdmissionInquiry, nextStage: Exclude<AdmissionStage, 'ENROLLED' | 'WITHDRAWN'>) => {
    setActionError(null);
    setActionSuccess(null);
    try {
      await updateInquiryStage(auth, inq.id, {
        stage: nextStage,
        expectedVersion: inq.version,
      });
      setActionSuccess(`Moved ${inq.inquiryNo} to ${STAGE_LABELS[nextStage]}.`);
      await load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to update stage');
    }
  };

  const handleEnroll = async () => {
    if (!selected || selected.stage === 'ENROLLED') return;
    setSubmittingEnroll(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      const res = await enrollInquiry(auth, selected.id, {
        expectedVersion: selected.version,
        feeScheduleTriggered: feeTrigger,
        rfidPrintQueueFlagged: rfidTrigger,
      });
      setActionSuccess(
        `Enrolled ${res.admissionNo} (Roll ${res.rollNo}). Outbox event queued atomically.`,
      );
      await Promise.all([load(), reloadContext()]);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Enrollment failed');
    } finally {
      setSubmittingEnroll(false);
    }
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError(null);
    const campusId = auth.campusId ?? context?.campuses[0]?.id;
    const academicYearId = activeAcademicYearId ?? context?.activeAcademicYearId;
    if (!campusId || !academicYearId) {
      setCreateError('Select a campus and academic year before creating an inquiry.');
      return;
    }
    const rupeesNum = Number(newTerm1Rupees);
    const parsed = CreateInquiryInputSchema.safeParse({
      campusId,
      academicYearId,
      applicantName: newName,
      gradeApplied: newGrade,
      board: newBoard,
      source: 'WALK_IN',
      guardianName: newGuardian,
      guardianPhone: newPhone || undefined,
      term1FeePaise: Number.isFinite(rupeesNum) && rupeesNum >= 0 ? Math.round(rupeesNum * 100) : 0,
    });
    if (!parsed.success) {
      setCreateError(parsed.error.issues[0]?.message ?? 'Please check inquiry fields.');
      return;
    }
    setCreating(true);
    try {
      const created = await createInquiry(auth, parsed.data);
      setShowCreateModal(false);
      setNewName('');
      setNewGuardian('');
      setNewPhone('');
      setSelectedId(created.id);
      setActionSuccess(`Created inquiry ${created.inquiryNo}.`);
      await load();
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Failed to create inquiry');
    } finally {
      setCreating(false);
    }
  };

  return (
    <AdminShell>
      <main className="flex-1 p-6 flex flex-col gap-6">
        {/* Page Header */}
        <section className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-[24px] font-semibold leading-8 tracking-[-0.25px] text-on-surface">
              Admissions CRM &amp; Inquiry Pipeline
            </h1>
            <p className="text-[13px] text-on-surface-muted mt-0.5">
              6-stage enrollment funnel with atomic Student Master provisioning &amp; outbox events
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled
              title="CSV bulk import arrives in Slice 1.2"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-sm bg-surface-recessed text-on-surface-subtle border border-border text-[12px] font-medium cursor-not-allowed opacity-75"
            >
              <Upload className="w-4 h-4" aria-hidden="true" />
              <span>Import Walk-In CSV</span>
            </button>
            <button
              type="button"
              onClick={() => setShowCreateModal(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-sm bg-primary text-on-primary border border-primary neu-btn-primary text-[12px] font-medium hover:bg-on-primary-container transition-colors duration-150"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>New Inquiry</span>
            </button>
          </div>
        </section>

        {error && <ErrorBanner error={error} onRetry={load} />}

        {actionError && (
          <div
            role="alert"
            className="bg-danger-container border border-danger/30 rounded-sm px-4 py-2.5 text-[13px] text-on-danger-container flex items-center justify-between gap-2"
          >
            <span>{actionError}</span>
            <button type="button" onClick={() => setActionError(null)} aria-label="Dismiss error">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {actionSuccess && (
          <div
            role="status"
            className="bg-success-container border border-success/30 rounded-sm px-4 py-2.5 text-[13px] text-on-success-container flex items-center justify-between gap-2"
          >
            <span className="inline-flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
              {actionSuccess}
            </span>
            <button type="button" onClick={() => setActionSuccess(null)} aria-label="Dismiss notice">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Top 4 Soft-Extruded KPI Cards */}
        <section
          aria-label="Admissions Pipeline KPIs"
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
                  <h2 className="text-[12px] font-medium text-on-surface-muted">Total Inquiries</h2>
                  <FileText className="w-[18px] h-[18px] text-primary" aria-hidden="true" />
                </header>
                <div className="bg-surface-recessed border border-border rounded-sm px-3 py-2 neu-recessed">
                  <p className="text-[24px] font-semibold text-on-surface tabular-nums">
                    {(kpis?.totalInquiries ?? 0).toLocaleString('en-IN')}
                  </p>
                </div>
                <p className="text-[12px] text-on-surface-subtle tabular-nums">
                  {activeAcademicYearId ? 'Scoped to selected AY' : 'All academic years'}
                </p>
              </article>

              <article className="h-full bg-surface border border-border rounded-md p-5 neu-raised flex flex-col justify-between gap-2.5">
                <header className="flex items-center justify-between gap-2">
                  <h2 className="text-[12px] font-medium text-on-surface-muted">Forms Verified</h2>
                  <ClipboardCheck className="w-[18px] h-[18px] text-secondary" aria-hidden="true" />
                </header>
                <div className="bg-surface-recessed border border-border rounded-sm px-3 py-2 neu-recessed">
                  <p className="text-[24px] font-semibold text-on-surface tabular-nums">
                    {(kpis?.formsVerified ?? 0).toLocaleString('en-IN')}
                  </p>
                </div>
                <p className="text-[12px] text-on-surface-subtle tabular-nums">
                  {(kpis?.formsVerifiedPct ?? 0).toFixed(1)}% KYC &amp; Tokenized ID OK
                </p>
              </article>

              <article className="h-full bg-surface border border-border rounded-md p-5 neu-raised flex flex-col justify-between gap-2.5">
                <header className="flex items-center justify-between gap-2">
                  <h2 className="text-[12px] font-medium text-on-surface-muted">Merit Shortlisted</h2>
                  <Award className="w-[18px] h-[18px] text-primary" aria-hidden="true" />
                </header>
                <div className="bg-surface-recessed border border-border rounded-sm px-3 py-2 neu-recessed">
                  <p className="text-[24px] font-semibold text-on-surface tabular-nums">
                    {(kpis?.meritShortlisted ?? 0).toLocaleString('en-IN')}
                  </p>
                </div>
                <p className="text-[12px] text-on-surface-subtle tabular-nums">
                  {kpis?.avgAssessmentScore !== null && kpis?.avgAssessmentScore !== undefined
                    ? `Entrance Avg: ${kpis.avgAssessmentScore.toFixed(1)}%`
                    : 'No scores recorded yet'}
                </p>
              </article>

              <article className="h-full bg-surface border border-border rounded-md p-5 neu-raised flex flex-col justify-between gap-2.5">
                <header className="flex items-center justify-between gap-2">
                  <h2 className="text-[12px] font-medium text-on-surface-muted">Fee Cleared &amp; Enrolled</h2>
                  <UserCheck className="w-[18px] h-[18px] text-success" aria-hidden="true" />
                </header>
                <div className="bg-surface-recessed border border-border rounded-sm px-3 py-2 neu-recessed">
                  <p className="text-[24px] font-semibold text-success-text tabular-nums">
                    {(kpis?.enrolledCount ?? 0).toLocaleString('en-IN')}
                  </p>
                </div>
                <p className="text-[12px] text-on-surface-subtle tabular-nums">
                  {formatCompactINRFromPaise(kpis?.term1ClearedPaise ?? 0)} Term 1 Cleared
                </p>
              </article>
            </>
          )}
        </section>

        {/* Main Split: 8-col Kanban Pipeline | 4-col Convert to Student Master Drawer */}
        <section className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
          {/* Kanban Board */}
          <div className="xl:col-span-8 bg-surface border border-border rounded-md p-5 neu-raised flex flex-col gap-4 min-w-0">
            <header className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-border">
              <div>
                <h2 className="text-[18px] font-semibold text-on-surface">
                  Stage-Progression Board
                </h2>
                <p className="text-[12px] text-on-surface-muted">
                  Scroll horizontally across all 6 stages. Select an applicant to convert into Student Master.
                </p>
              </div>
              <span className="px-2.5 py-1 rounded-full bg-primary-container text-on-primary-container border border-border text-[12px] font-medium tabular-nums whitespace-nowrap">
                6 Stages
              </span>
            </header>

            {loading ? (
              <div className="grid grid-cols-3 gap-3">
                <CardSkeleton />
                <CardSkeleton />
                <CardSkeleton />
              </div>
            ) : items.length === 0 ? (
              <div className="bg-surface-recessed border border-border rounded-md p-10 text-center neu-recessed">
                <p className="text-[14px] font-semibold text-on-surface">
                  No inquiries match the current scope
                </p>
                <p className="text-[12px] text-on-surface-muted mt-1">
                  Switch campus/search filters or create a new inquiry to populate the funnel.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto pb-2">
                <div className="grid grid-cols-6 gap-3 min-w-[1440px]">
                  {KANBAN_STAGES.map((stage, stageIdx) => {
                    const cards = grouped[stage];
                    const nextStage =
                      stageIdx < 4
                        ? (KANBAN_STAGES[stageIdx + 1] as Exclude<AdmissionStage, 'ENROLLED' | 'WITHDRAWN'>)
                        : null;

                    return (
                      <div
                        key={stage}
                        className="bg-surface-recessed border border-border rounded-sm p-2.5 neu-recessed flex flex-col gap-2.5"
                      >
                        <div className="flex items-center justify-between px-1 gap-1">
                          <span
                            className={`text-[12px] font-semibold whitespace-nowrap ${
                              stage === 'FEE_CLEARANCE'
                                ? 'text-primary'
                                : stage === 'ENROLLED'
                                  ? 'text-success-text'
                                  : 'text-on-surface'
                            }`}
                          >
                            {STAGE_LABELS[stage]}
                          </span>
                          <span className="px-2 py-0.5 rounded-full bg-surface border border-border text-[11px] font-medium text-on-surface-muted tabular-nums">
                            {cards.length}
                          </span>
                        </div>

                        {cards.length === 0 ? (
                          <p className="text-[11px] text-on-surface-subtle px-1 py-4 text-center">
                            No applicants
                          </p>
                        ) : (
                          cards.map((card) => {
                            const isSelected = card.id === selectedId;
                            return (
                              <article
                                key={card.id}
                                onClick={() => setSelectedId(card.id)}
                                role="button"
                                tabIndex={0}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter' || e.key === ' ') {
                                    e.preventDefault();
                                    setSelectedId(card.id);
                                  }
                                }}
                                className={`rounded-sm p-2.5 flex flex-col gap-1.5 cursor-pointer transition-colors duration-150 ${
                                  isSelected
                                    ? 'bg-primary-container border-2 border-primary'
                                    : 'bg-surface border border-border hover:bg-surface-hover'
                                }`}
                              >
                                <div className="flex items-center justify-between gap-1.5">
                                  <span className="text-[11px] font-semibold text-primary tabular-nums whitespace-nowrap">
                                    {card.stage === 'ENROLLED' && card.proposedStudentCode
                                      ? card.proposedStudentCode
                                      : card.inquiryNo}
                                  </span>
                                  <span
                                    className={`px-1.5 py-0.5 rounded-full text-[10px] font-medium whitespace-nowrap ${
                                      card.stage === 'ENROLLED'
                                        ? 'bg-success-container text-on-success-container'
                                        : card.kycStatus === 'VERIFIED'
                                          ? 'bg-success-container text-on-success-container'
                                          : 'bg-warning-container text-on-warning-container'
                                    }`}
                                  >
                                    {card.stage === 'ENROLLED'
                                      ? 'Enrolled'
                                      : card.kycStatus === 'VERIFIED'
                                        ? 'KYC OK'
                                        : 'Pending'}
                                  </span>
                                </div>
                                <p className="text-[13px] font-semibold text-on-surface leading-snug">
                                  {card.applicantName}
                                </p>
                                <p className="text-[11px] text-on-surface-muted">
                                  {card.gradeApplied} • {card.board}
                                </p>
                                <div className="flex items-center justify-between gap-1 pt-1 border-t border-border/70">
                                  <span className="text-[11px] font-medium text-on-surface-subtle tabular-nums whitespace-nowrap">
                                    {formatINRFromPaise(card.term1FeePaise)}
                                  </span>
                                  {nextStage && (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        void handleAdvanceStage(card, nextStage);
                                      }}
                                      title={`Advance to ${STAGE_LABELS[nextStage]}`}
                                      className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-sm bg-surface border border-border text-[10px] font-medium text-primary hover:bg-primary-container"
                                    >
                                      Next
                                      <ArrowRight className="w-2.5 h-2.5" aria-hidden="true" />
                                    </button>
                                  )}
                                </div>
                              </article>
                            );
                          })
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Right 4-col: Convert to Student Master Drawer */}
          <aside
            aria-label="Convert to Student Master Drawer"
            className="xl:col-span-4 bg-surface border border-border rounded-md p-5 neu-raised flex flex-col gap-4"
          >
            <header className="flex items-start justify-between gap-2 pb-3 border-b border-border">
              <div>
                <span className="px-2 py-0.5 rounded-full bg-primary-container text-on-primary-container border border-border text-[11px] font-medium tabular-nums">
                  {selected?.inquiryNo ?? 'No Selection'}
                </span>
                <h2 className="text-[18px] font-semibold text-on-surface mt-1.5">
                  Convert to Student Master
                </h2>
                <p className="text-[12px] text-on-surface-muted">
                  {selected
                    ? `${selected.applicantName} • ${selected.gradeApplied} • ${selected.board}`
                    : 'Select an applicant card from the board'}
                </p>
              </div>
              <IdCard className="w-5 h-5 text-primary shrink-0" aria-hidden="true" />
            </header>

            {selected ? (
              <>
                <div className="bg-surface-recessed border border-border rounded-sm p-3.5 neu-recessed flex flex-col gap-2">
                  <p className="text-[11px] font-medium text-on-surface-muted uppercase tracking-wide">
                    Auto-Generated Master Identifiers
                  </p>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12px] text-on-surface-subtle">Student ID</span>
                    <span className="text-[13px] font-semibold text-primary tabular-nums">
                      {selected.proposedStudentCode ?? 'Generated on commit'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12px] text-on-surface-subtle">Assigned Roll No</span>
                    <span className="text-[13px] font-semibold text-on-surface tabular-nums">
                      {selected.proposedRollNo ?? 'Auto-assigned'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-border">
                    <span className="text-[12px] text-on-surface-subtle">Assigned Campus</span>
                    <span className="text-[12px] font-medium text-on-surface text-right">
                      {selected.campusName}
                    </span>
                  </div>
                </div>

                <div className="flex flex-col gap-2.5">
                  <label className="bg-surface border border-border rounded-sm p-3 neu-raised-sm flex items-center justify-between gap-3 cursor-pointer">
                    <div className="min-w-0">
                      <p className="text-[13px] font-semibold text-on-surface">
                        Fee Schedule Trigger
                      </p>
                      <p className="text-[12px] text-on-surface-muted tabular-nums">
                        Term 1 • {formatINRFromPaise(selected.term1FeePaise)}
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      checked={selected.stage === 'ENROLLED' ? selected.feeScheduleTriggered : feeTrigger}
                      disabled={selected.stage === 'ENROLLED'}
                      onChange={(e) => setFeeTrigger(e.target.checked)}
                      className="w-4 h-4 rounded text-primary focus:ring-primary border-border-strong"
                    />
                  </label>

                  <label className="bg-surface border border-border rounded-sm p-3 neu-raised-sm flex items-center justify-between gap-3 cursor-pointer">
                    <div className="min-w-0">
                      <p className="text-[13px] font-semibold text-on-surface">
                        RFID Card Print Queue
                      </p>
                      <p className="text-[12px] text-on-surface-muted">
                        Emits Phase 2/3 feature-flagged outbox payload
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      checked={selected.stage === 'ENROLLED' ? selected.rfidPrintQueueFlagged : rfidTrigger}
                      disabled={selected.stage === 'ENROLLED'}
                      onChange={(e) => setRfidTrigger(e.target.checked)}
                      className="w-4 h-4 rounded text-secondary focus:ring-secondary border-border-strong"
                    />
                  </label>
                </div>

                <div
                  className={`border border-border rounded-sm px-3 py-2 flex items-center gap-2 text-[12px] font-medium ${
                    selected.kycStatus === 'VERIFIED'
                      ? 'bg-success-container text-on-success-container'
                      : 'bg-warning-container text-on-warning-container'
                  }`}
                >
                  {selected.kycStatus === 'VERIFIED' ? (
                    <BadgeCheck className="w-4 h-4 shrink-0" aria-hidden="true" />
                  ) : (
                    <ShieldCheck className="w-4 h-4 shrink-0" aria-hidden="true" />
                  )}
                  <span>
                    {selected.kycStatus === 'VERIFIED'
                      ? 'Birth Cert & Tokenized ID Ref Verified (no raw Aadhaar stored)'
                      : 'KYC / Tokenized ID Ref verification pending'}
                  </span>
                </div>

                <button
                  type="button"
                  disabled={selected.stage === 'ENROLLED' || submittingEnroll}
                  onClick={() => void handleEnroll()}
                  className={`w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-sm border text-[13px] font-medium transition-colors duration-150 ${
                    selected.stage === 'ENROLLED'
                      ? 'bg-success text-on-success border-success cursor-not-allowed'
                      : 'bg-primary text-on-primary border-primary neu-btn-primary hover:bg-on-primary-container disabled:opacity-60'
                  }`}
                >
                  <UserCheck className="w-4 h-4" aria-hidden="true" />
                  <span>
                    {selected.stage === 'ENROLLED'
                      ? 'Enrolled • Student Master Created'
                      : submittingEnroll
                        ? 'Provisioning Student Master...'
                        : 'Finalize Enrollment'}
                  </span>
                </button>
              </>
            ) : (
              <p className="text-[12px] text-on-surface-subtle py-8 text-center">
                No applicant selected.
              </p>
            )}
          </aside>
        </section>
      </main>

      {/* New Inquiry Modal */}
      {showCreateModal && (
        <div
          className="fixed inset-0 z-50 bg-on-surface/35 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="new-inquiry-title"
        >
          <form
            onSubmit={handleCreateSubmit}
            className="w-full max-w-md bg-surface border border-border rounded-lg p-6 neu-raised flex flex-col gap-4"
          >
            <div className="flex items-center justify-between">
              <h2 id="new-inquiry-title" className="text-[18px] font-semibold text-on-surface">
                New Admission Inquiry
              </h2>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                aria-label="Close modal"
                className="p-1 rounded-sm hover:bg-surface-recessed"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {createError && (
              <p role="alert" className="text-[12px] text-on-danger-container bg-danger-container rounded-sm px-3 py-2">
                {createError}
              </p>
            )}

            <label className="flex flex-col gap-1 text-[12px] font-medium text-on-surface-muted">
              Applicant Full Name
              <input
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                className="px-3 py-2 rounded-sm bg-surface-recessed border border-border neu-recessed text-[13px] text-on-surface"
              />
            </label>

            <div className="grid grid-cols-2 gap-3">
              <label className="flex flex-col gap-1 text-[12px] font-medium text-on-surface-muted">
                Grade Applied
                <input
                  required
                  value={newGrade}
                  onChange={(e) => setNewGrade(e.target.value)}
                  className="px-3 py-2 rounded-sm bg-surface-recessed border border-border neu-recessed text-[13px] text-on-surface"
                />
              </label>
              <label className="flex flex-col gap-1 text-[12px] font-medium text-on-surface-muted">
                Board
                <select
                  value={newBoard}
                  onChange={(e) => setNewBoard(e.target.value as Board)}
                  className="px-3 py-2 rounded-sm bg-surface-recessed border border-border neu-recessed text-[13px] text-on-surface"
                >
                  <option value="CBSE">CBSE</option>
                  <option value="ICSE">ICSE</option>
                  <option value="STATE">STATE</option>
                  <option value="MONTESSORI">MONTESSORI</option>
                  <option value="IB">IB</option>
                </select>
              </label>
            </div>

            <label className="flex flex-col gap-1 text-[12px] font-medium text-on-surface-muted">
              Guardian Name
              <input
                required
                value={newGuardian}
                onChange={(e) => setNewGuardian(e.target.value)}
                className="px-3 py-2 rounded-sm bg-surface-recessed border border-border neu-recessed text-[13px] text-on-surface"
              />
            </label>

            <div className="grid grid-cols-2 gap-3">
              <label className="flex flex-col gap-1 text-[12px] font-medium text-on-surface-muted">
                Guardian Phone
                <input
                  value={newPhone}
                  onChange={(e) => setNewPhone(e.target.value)}
                  className="px-3 py-2 rounded-sm bg-surface-recessed border border-border neu-recessed text-[13px] text-on-surface tabular-nums"
                />
              </label>
              <label className="flex flex-col gap-1 text-[12px] font-medium text-on-surface-muted">
                Term 1 Fee (₹)
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={newTerm1Rupees}
                  onChange={(e) => setNewTerm1Rupees(e.target.value)}
                  className="px-3 py-2 rounded-sm bg-surface-recessed border border-border neu-recessed text-[13px] text-on-surface tabular-nums"
                />
              </label>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="px-3.5 py-2 rounded-sm bg-surface border border-border neu-btn-tactile text-[12px] font-medium text-on-surface"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creating}
                className="px-3.5 py-2 rounded-sm bg-primary text-on-primary border border-primary neu-btn-primary text-[12px] font-medium disabled:opacity-60"
              >
                {creating ? 'Saving...' : 'Create Inquiry'}
              </button>
            </div>
          </form>
        </div>
      )}
    </AdminShell>
  );
}
