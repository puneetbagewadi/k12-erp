'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Award,
  Bell,
  CalendarDays,
  CheckCircle2,
  ClipboardCheck,
  CloudOff,
  Home,
  IdCard,
  RefreshCw,
  Save,
  Search,
  Wifi,
} from 'lucide-react';
import {
  buildClientEventId,
  type AttendanceRosterResponse,
  type AttendanceStatus,
  type AttendanceSyncEvent,
  type RowSyncState,
} from '@k12-erp/contracts';
import { fetchAttendanceRoster, syncAttendanceBatch, type MobileAuthContext } from '@/lib/api';
import { OfflineAttendanceQueue, createIndexedDbAdapter } from '@/lib/offline-queue';

const TODAY_ISO = new Date().toISOString().slice(0, 10);

export default function TeacherRollCallPage() {
  const queueRef = useRef<OfflineAttendanceQueue | null>(null);
  const sheetRef = useRef<HTMLElement | null>(null);

  const [tab, setTab] = useState<'home' | 'classes'>('home');
  const [online, setOnline] = useState(true);
  const [auth, setAuth] = useState<MobileAuthContext>({});
  const [roster, setRoster] = useState<AttendanceRosterResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');

  // Draft selections (unsaved local toggles) + per-row sync state
  const [drafts, setDrafts] = useState<Record<string, AttendanceStatus>>({});
  const [queuedMap, setQueuedMap] = useState<Record<string, AttendanceStatus>>({});
  const [syncedState, setSyncedState] = useState<Record<string, { status: AttendanceStatus; conflict: boolean }>>({});
  const [pendingCount, setPendingCount] = useState(0);

  const [syncing, setSyncing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [syncBanner, setSyncBanner] = useState<{ kind: 'ok' | 'conflict' | 'err'; text: string } | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    queueRef.current = new OfflineAttendanceQueue(createIndexedDbAdapter());
    setOnline(navigator.onLine);
    setAuth({
      token: window.localStorage.getItem('k12_access_token'),
      tenantId: window.localStorage.getItem('k12_tenant_id') ?? process.env.NEXT_PUBLIC_DEFAULT_TENANT_ID ?? null,
      campusId: window.localStorage.getItem('k12_campus_id') ?? null,
    });

    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const refreshQueueState = useCallback(async () => {
    if (!queueRef.current) return;
    try {
      const pending = await queueRef.current.listPending();
      setPendingCount(pending.length);
      const qm: Record<string, AttendanceStatus> = {};
      for (const item of pending) qm[item.studentId] = item.status;
      setQueuedMap(qm);
    } catch {
      // IndexedDB unavailable in private sandboxed iframe
    }
  }, []);

  const loadRoster = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchAttendanceRoster(auth, TODAY_ISO);
      setRoster(data);
      const initialSynced: Record<string, { status: AttendanceStatus; conflict: boolean }> = {};
      for (const s of data.students) {
        if (s.currentStatus) {
          initialSynced[s.studentId] = {
            status: s.currentStatus,
            conflict: s.conflictResolved,
          };
        }
      }
      setSyncedState(initialSynced);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load roster');
    } finally {
      setLoading(false);
    }
  }, [auth]);

  useEffect(() => {
    void refreshQueueState();
    void loadRoster();
  }, [refreshQueueState, loadRoster]);

  const students = useMemo(() => {
    const list = roster?.students ?? [];
    const q = search.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (s) =>
        s.fullName.toLowerCase().includes(q) ||
        s.admissionNo.toLowerCase().includes(q) ||
        s.rollNo.toLowerCase().includes(q),
    );
  }, [roster, search]);

  const getRowStatus = (studentId: string): AttendanceStatus | null =>
    drafts[studentId] ?? queuedMap[studentId] ?? syncedState[studentId]?.status ?? null;

  const getRowSyncState = (studentId: string): RowSyncState => {
    if (drafts[studentId]) return 'DRAFT';
    if (queuedMap[studentId]) return 'QUEUED';
    const syn = syncedState[studentId];
    if (syn) return syn.conflict ? 'CONFLICT_LWW' : 'SYNCED';
    return 'UNMARKED';
  };

  const markedCount = (roster?.students ?? []).filter((s) => getRowStatus(s.studentId) !== null).length;

  const handleToggle = (studentId: string, status: AttendanceStatus) => {
    setSyncBanner(null);
    setDrafts((prev) => ({ ...prev, [studentId]: status }));
  };

  const handleSaveToIndexedDb = async () => {
    if (!queueRef.current || !roster) return;
    const entries = Object.entries(drafts);
    if (entries.length === 0) {
      setSyncBanner({ kind: 'ok', text: 'No unsaved draft changes to queue.' });
      return;
    }
    setSaving(true);
    try {
      const nowIso = new Date().toISOString();
      const events: AttendanceSyncEvent[] = entries.map(([studentId, status]) => ({
        clientEventId: buildClientEventId({
          studentId,
          attendanceDate: roster.attendanceDate,
          status,
          recordedAt: nowIso,
        }),
        campusId: roster.campusId,
        academicYearId: roster.academicYearId,
        studentId,
        classSection: roster.classSection,
        attendanceDate: roster.attendanceDate,
        status,
        recordedAt: nowIso,
      }));
      const res = await queueRef.current.enqueueBatch(events);
      setDrafts({});
      await refreshQueueState();
      setSyncBanner({
        kind: 'ok',
        text: `Saved ${res.added} roll-call event(s) to IndexedDB (${res.totalPending} pending). Survives reload.`,
      });
    } catch (err) {
      setSyncBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to write IndexedDB queue',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleSyncNow = async () => {
    if (!queueRef.current) return;
    setSyncing(true);
    setSyncBanner(null);
    try {
      const pending = await queueRef.current.listPending();
      if (pending.length === 0) {
        setSyncBanner({ kind: 'ok', text: 'IndexedDB queue is empty — all entries synced.' });
        return;
      }
      const res = await syncAttendanceBatch(auth, {
        events: pending.map((p) => ({
          clientEventId: p.clientEventId,
          campusId: p.campusId,
          academicYearId: p.academicYearId,
          studentId: p.studentId,
          classSection: p.classSection,
          attendanceDate: p.attendanceDate,
          status: p.status,
          recordedAt: p.recordedAt,
        })),
      });
      await queueRef.current.acknowledge(res.results.map((r) => r.clientEventId));
      setSyncedState((prev) => {
        const next = { ...prev };
        for (const r of res.results) {
          next[r.studentId] = {
            status: r.effectiveStatus,
            conflict: r.outcome === 'CONFLICT_LWW_APPLIED',
          };
        }
        return next;
      });
      await refreshQueueState();

      if (res.conflictResolvedCount > 0) {
        setSyncBanner({
          kind: 'conflict',
          text: `Synced ${res.appliedCount} row(s), ${res.duplicateCount} replay(s) deduplicated. ${res.conflictResolvedCount} concurrent edit(s) resolved via LWW & audited.`,
        });
      } else {
        setSyncBanner({
          kind: 'ok',
          text: `Synced ${res.appliedCount} row(s), ${res.duplicateCount} replay(s) deduplicated, ${res.alertsQueuedCount} SMS/Push alert(s) queued.`,
        });
      }
    } catch (err) {
      setSyncBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Sync failed — events remain safely queued in IndexedDB.',
      });
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="min-h-screen w-full max-w-[390px] mx-auto bg-canvas flex flex-col justify-between shadow-sm">
      {/* 1. Mobile Top Bar & Offline Sync Pill */}
      <header className="sticky top-0 z-20 bg-surface border-b border-border px-3.5 py-2.5 flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-full bg-secondary text-on-secondary flex items-center justify-center shrink-0 text-[12px] font-semibold">
              TR
            </div>
            <div className="min-w-0">
              <p className="text-[13px] font-semibold text-on-surface leading-tight truncate">
                Teacher Companion
              </p>
              <p className="text-[11px] font-medium text-on-surface-subtle truncate">
                {roster?.campusName ?? 'Campus'} • AY {roster?.academicYearCode ?? '2026-27'}
              </p>
            </div>
          </div>

          <span
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-border text-[11px] font-medium whitespace-nowrap shrink-0 ${
              online
                ? 'bg-success-container text-on-success-container'
                : 'bg-danger-container text-on-danger-container'
            }`}
          >
            {online ? (
              <Wifi className="w-3 h-3" aria-hidden="true" />
            ) : (
              <CloudOff className="w-3 h-3" aria-hidden="true" />
            )}
            {online ? 'Online' : 'Offline'}
          </span>
        </div>

        <button
          type="button"
          onClick={() => void handleSyncNow()}
          disabled={syncing}
          className={`w-full min-h-[44px] inline-flex items-center justify-between gap-2 px-3 py-2 rounded-full border border-border neu-btn-tactile text-[12px] font-medium ${
            pendingCount > 0
              ? 'bg-warning-container text-on-warning-container'
              : 'bg-success-container text-on-success-container'
          }`}
        >
          <span className="inline-flex items-center gap-1.5 min-w-0">
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${pendingCount > 0 ? 'bg-warning' : 'bg-success'}`}
              aria-hidden="true"
            />
            <span className="tabular-nums truncate">
              {pendingCount > 0
                ? `Offline Queue: ${pendingCount} Pending (IndexedDB)`
                : 'IndexedDB Synced: 0 Pending'}
            </span>
          </span>
          <span className="inline-flex items-center gap-1 shrink-0 font-semibold">
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} aria-hidden="true" />
            Sync Now
          </span>
        </button>
      </header>

      {/* Main Content */}
      <main className="flex-1 px-3.5 py-3.5 flex flex-col gap-3.5">
        {syncBanner && (
          <div
            role={syncBanner.kind === 'err' ? 'alert' : 'status'}
            className={`rounded-sm border px-3 py-2 text-[12px] flex items-start gap-2 ${
              syncBanner.kind === 'err'
                ? 'bg-danger-container border-danger/30 text-on-danger-container'
                : syncBanner.kind === 'conflict'
                  ? 'bg-warning-container border-warning/30 text-on-warning-container'
                  : 'bg-success-container border-success/30 text-on-success-container'
            }`}
          >
            {syncBanner.kind === 'ok' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            )}
            <span>{syncBanner.text}</span>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="bg-danger-container border border-danger/30 rounded-sm p-3 text-[12px] text-on-danger-container"
          >
            {error}
          </div>
        )}

        {/* 2. Teacher Home & Active Class Card */}
        {tab === 'home' && (
          <section
            aria-label="Active Homeroom Class"
            className="bg-surface border border-border rounded-md p-3.5 neu-raised flex flex-col gap-2.5"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="px-2 py-0.5 rounded-full bg-primary-container text-on-primary-container text-[11px] font-semibold">
                Daily Roll Call
              </span>
              <span className="text-[11px] text-on-surface-subtle tabular-nums">
                {roster?.attendanceDate ?? TODAY_ISO}
              </span>
            </div>
            <div>
              <h1 className="text-[18px] font-semibold text-on-surface">
                {roster?.classSection ?? 'Grade 8-B'}
              </h1>
              <p className="text-[12px] text-on-surface-muted tabular-nums">
                {markedCount} / {roster?.students.length ?? 0} marked today
              </p>
            </div>
            <button
              type="button"
              onClick={() => sheetRef.current?.scrollIntoView({ behavior: 'smooth' })}
              className="w-full min-h-[44px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-sm bg-primary text-on-primary border border-primary neu-btn-primary text-[13px] font-medium"
            >
              <ClipboardCheck className="w-4 h-4" aria-hidden="true" />
              <span>Take Daily Roll Call</span>
            </button>

            <div className="bg-surface-recessed border border-border rounded-sm px-2.5 py-2 flex items-center gap-2 opacity-80">
              <ArrowLeftRight className="w-4 h-4 text-on-surface-subtle shrink-0" aria-hidden="true" />
              <p className="text-[11px] text-on-surface-subtle leading-snug">
                Period-wise &amp; Substitution alerts move to Phase 2
              </p>
            </div>
          </section>
        )}

        {/* 3. Daily Roll-Call Sheet */}
        <section ref={sheetRef} aria-label="Daily Roll-Call Sheet" className="flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[14px] font-semibold text-on-surface">Daily Attendance Sheet</h2>
            <span className="text-[11px] text-on-surface-subtle tabular-nums">
              {students.length} Shown
            </span>
          </div>

          <div className="relative">
            <Search
              className="w-4 h-4 text-on-surface-subtle absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <label htmlFor="roster-search" className="sr-only">
              Search roster
            </label>
            <input
              id="roster-search"
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, Roll #, Student ID..."
              className="w-full min-h-[44px] pl-9 pr-3 py-2 rounded-sm bg-surface-recessed border border-border neu-recessed text-[13px] text-on-surface placeholder:text-on-surface-subtle"
            />
          </div>

          {loading ? (
            <div className="animate-pulse flex flex-col gap-2">
              <div className="h-24 bg-surface rounded-md border border-border" />
              <div className="h-24 bg-surface rounded-md border border-border" />
            </div>
          ) : students.length === 0 ? (
            <div className="bg-surface-recessed border border-border rounded-md p-6 text-center text-[12px] text-on-surface-subtle">
              No students found for this campus/search filter.
            </div>
          ) : (
            students.map((stu) => {
              const active = getRowStatus(stu.studentId);
              const syncState = getRowSyncState(stu.studentId);

              return (
                <article
                  key={stu.studentId}
                  className="bg-surface border border-border rounded-md p-3 neu-raised flex flex-col gap-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-[14px] font-semibold text-on-surface truncate">
                        {stu.fullName}
                      </p>
                      <p className="text-[12px] text-on-surface-subtle tabular-nums">
                        Roll #{stu.rollNo} • {stu.admissionNo}
                      </p>
                    </div>
                    {syncState !== 'UNMARKED' && (
                      <span
                        className={`px-2 py-0.5 rounded-full border border-border text-[10px] font-medium whitespace-nowrap ${
                          syncState === 'SYNCED'
                            ? 'bg-success-container text-on-success-container'
                            : syncState === 'CONFLICT_LWW'
                              ? 'bg-warning-container text-on-warning-container'
                              : 'bg-surface-recessed text-on-surface-muted'
                        }`}
                      >
                        {syncState === 'DRAFT'
                          ? 'Draft'
                          : syncState === 'QUEUED'
                            ? 'Queued'
                            : syncState === 'CONFLICT_LWW'
                              ? 'LWW Resolved'
                              : 'Synced'}
                      </span>
                    )}
                  </div>

                  {/* >= 44x44px tactile toggle targets */}
                  <div
                    role="group"
                    aria-label={`Attendance for ${stu.fullName}`}
                    className="grid grid-cols-3 gap-1.5 p-1 rounded-sm bg-surface-recessed border border-border neu-recessed"
                  >
                    {(
                      [
                        { key: 'PRESENT' as const, label: 'Present', activeCls: 'bg-success text-on-success' },
                        { key: 'ABSENT' as const, label: 'Absent', activeCls: 'bg-danger text-on-danger' },
                        { key: 'LATE' as const, label: 'Late', activeCls: 'bg-warning text-on-warning' },
                      ]
                    ).map((opt) => (
                      <button
                        key={opt.key}
                        type="button"
                        aria-pressed={active === opt.key}
                        onClick={() => handleToggle(stu.studentId, opt.key)}
                        className={`min-h-[44px] rounded-sm text-[12px] font-semibold transition-colors ${
                          active === opt.key
                            ? opt.activeCls
                            : 'text-on-surface-muted hover:text-on-surface'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  {active === 'ABSENT' && (
                    <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-sm bg-danger-container text-on-danger-container border border-border text-[11px] font-medium">
                      <Bell className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>Triggers Parent SMS (DLT) / Push Alert</span>
                    </div>
                  )}
                </article>
              );
            })
          )}

          <button
            type="button"
            disabled={saving || Object.keys(drafts).length === 0}
            onClick={() => void handleSaveToIndexedDb()}
            className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-sm bg-secondary text-on-secondary border border-secondary neu-btn-tactile text-[13px] font-semibold disabled:opacity-60"
          >
            <Save className="w-4 h-4" aria-hidden="true" />
            <span>
              {saving
                ? 'Saving to IndexedDB...'
                : `Save & Queue Roll Call (${Object.keys(drafts).length})`}
            </span>
          </button>
        </section>
      </main>

      {/* 4. Bottom 4-Tab Shell */}
      <nav
        aria-label="Mobile Bottom Navigation"
        className="sticky bottom-0 z-20 bg-surface border-t border-border px-2 py-1.5 grid grid-cols-4 gap-1"
      >
        <button
          type="button"
          onClick={() => setTab('home')}
          aria-current={tab === 'home' ? 'page' : undefined}
          className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 rounded-sm text-[11px] font-medium ${
            tab === 'home'
              ? 'bg-surface-recessed text-primary border border-border neu-recessed'
              : 'text-on-surface-muted'
          }`}
        >
          <Home className="w-4 h-4" aria-hidden="true" />
          <span>Home</span>
        </button>

        <button
          type="button"
          onClick={() => setTab('classes')}
          aria-current={tab === 'classes' ? 'page' : undefined}
          className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 rounded-sm text-[11px] font-medium ${
            tab === 'classes'
              ? 'bg-surface-recessed text-primary border border-border neu-recessed'
              : 'text-on-surface-muted'
          }`}
        >
          <CalendarDays className="w-4 h-4" aria-hidden="true" />
          <span>Classes</span>
        </button>

        <div
          aria-disabled="true"
          title="NEP 2020 HPC Marks moves to Phase 2"
          className="min-h-[44px] flex flex-col items-center justify-center gap-0.5 rounded-sm text-[10px] font-medium text-on-surface-subtle opacity-60 cursor-not-allowed"
        >
          <Award className="w-4 h-4" aria-hidden="true" />
          <span>Marks (P2)</span>
        </div>

        <div
          aria-disabled="true"
          title="Staff ESS moves to Slice 4"
          className="min-h-[44px] flex flex-col items-center justify-center gap-0.5 rounded-sm text-[10px] font-medium text-on-surface-subtle opacity-60 cursor-not-allowed"
        >
          <IdCard className="w-4 h-4" aria-hidden="true" />
          <span>ESS (S4)</span>
        </div>
      </nav>
    </div>
  );
}
