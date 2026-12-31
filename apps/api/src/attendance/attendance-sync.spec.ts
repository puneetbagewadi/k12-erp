import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildClientEventId } from '@k12-erp/contracts';
import { resolveLwwTransition } from './attendance-sync';

describe('Slice 3: offline attendance client_event_id dedup & LWW resolution', () => {
  it('generates deterministic client_event_id values', () => {
    const a = buildClientEventId({
      studentId: 'stu-1',
      attendanceDate: '2026-12-31',
      status: 'ABSENT',
      recordedAt: '2026-12-31T03:45:00.000Z',
    });
    const b = buildClientEventId({
      studentId: 'stu-1',
      attendanceDate: '2026-12-31',
      status: 'ABSENT',
      recordedAt: '2026-12-31T03:45:00.000Z',
    });
    assert.equal(a, b);
  });

  it('ignores duplicate client_event_id replays without double-alerting', () => {
    const res = resolveLwwTransition({
      alreadySeenEventIds: new Set(['evt-1']),
      existing: { status: 'ABSENT', recordedAtMs: 1000, clientEventId: 'evt-1' },
      incomingStatus: 'ABSENT',
      incomingClientEventId: 'evt-1',
      incomingRecordedAtMs: 1000,
    });
    assert.equal(res.outcome, 'DUPLICATE_IGNORED');
    assert.equal(res.shouldPersist, false);
    assert.equal(res.shouldQueueAlert, false);
  });

  it('applies newer conflicting edit via last-writer-wins and flags conflict', () => {
    const res = resolveLwwTransition({
      alreadySeenEventIds: new Set(),
      existing: { status: 'PRESENT', recordedAtMs: 1000, clientEventId: 'evt-1' },
      incomingStatus: 'ABSENT',
      incomingClientEventId: 'evt-2',
      incomingRecordedAtMs: 2000,
    });
    assert.equal(res.outcome, 'CONFLICT_LWW_APPLIED');
    assert.equal(res.previousStatus, 'PRESENT');
    assert.equal(res.effectiveStatus, 'ABSENT');
    assert.equal(res.shouldQueueAlert, true);
  });

  it('ignores stale offline writes older than the authoritative record', () => {
    const res = resolveLwwTransition({
      alreadySeenEventIds: new Set(),
      existing: { status: 'LATE', recordedAtMs: 5000, clientEventId: 'evt-new' },
      incomingStatus: 'PRESENT',
      incomingClientEventId: 'evt-old',
      incomingRecordedAtMs: 2000,
    });
    assert.equal(res.outcome, 'STALE_IGNORED');
    assert.equal(res.effectiveStatus, 'LATE');
    assert.equal(res.shouldPersist, false);
  });
});
