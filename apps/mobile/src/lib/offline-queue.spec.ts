import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  OfflineAttendanceQueue,
  type QueueStorageAdapter,
  type QueuedAttendanceItem,
} from './offline-queue';

function createMemoryAdapter(backing = new Map<string, QueuedAttendanceItem>()): QueueStorageAdapter {
  return {
    async getAll() {
      return Array.from(backing.values());
    },
    async put(item) {
      backing.set(item.clientEventId, item);
    },
    async deleteMany(ids) {
      for (const id of ids) backing.delete(id);
    },
  };
}

describe('OfflineAttendanceQueue (IndexedDB contract)', () => {
  it('persists queued roll-call events across simulated reload and deduplicates client_event_id', async () => {
    const backing = new Map<string, QueuedAttendanceItem>();
    const queueBeforeReload = new OfflineAttendanceQueue(createMemoryAdapter(backing));

    const evt1 = {
      clientEventId: 'att:2026-12-31:stu-1:ABSENT:1000',
      campusId: '22222222-0000-0000-0000-0000000000a1',
      academicYearId: '32222222-0000-0000-0000-000000000002',
      studentId: '52222222-0000-0000-0000-0000000000a1',
      classSection: 'Grade 8-B',
      attendanceDate: '2026-12-31',
      status: 'ABSENT' as const,
      recordedAt: '2026-12-31T03:45:00.000Z',
    };

    const first = await queueBeforeReload.enqueueBatch([evt1]);
    assert.deepEqual(first, { added: 1, totalPending: 1 });

    // Replaying exact same clientEventId must not create a duplicate row
    const dup = await queueBeforeReload.enqueueBatch([evt1]);
    assert.deepEqual(dup, { added: 0, totalPending: 1 });

    // Simulate page reload: fresh queue instance reading same persistent store
    const queueAfterReload = new OfflineAttendanceQueue(createMemoryAdapter(backing));
    const pending = await queueAfterReload.listPending();
    assert.equal(pending.length, 1);
    assert.equal(pending[0].clientEventId, evt1.clientEventId);

    // Partial ack removes only acknowledged items
    const evt2 = {
      ...evt1,
      clientEventId: 'att:2026-12-31:stu-2:PRESENT:2000',
      studentId: '52222222-0000-0000-0000-0000000000a2',
      status: 'PRESENT' as const,
      recordedAt: '2026-12-31T03:45:02.000Z',
    };
    await queueAfterReload.enqueueBatch([evt2]);
    const remaining = await queueAfterReload.acknowledge([evt1.clientEventId]);
    assert.equal(remaining, 1);
    const stillPending = await queueAfterReload.listPending();
    assert.equal(stillPending[0].clientEventId, evt2.clientEventId);
  });
});
