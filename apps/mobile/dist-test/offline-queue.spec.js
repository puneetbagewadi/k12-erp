"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = require("node:test");
const strict_1 = __importDefault(require("node:assert/strict"));
const offline_queue_1 = require("./offline-queue");
function createMemoryAdapter(backing = new Map()) {
    return {
        async getAll() {
            return Array.from(backing.values());
        },
        async put(item) {
            backing.set(item.clientEventId, item);
        },
        async deleteMany(ids) {
            for (const id of ids)
                backing.delete(id);
        },
    };
}
(0, node_test_1.describe)('OfflineAttendanceQueue (IndexedDB contract)', () => {
    (0, node_test_1.it)('persists queued roll-call events across simulated reload and deduplicates client_event_id', async () => {
        const backing = new Map();
        const queueBeforeReload = new offline_queue_1.OfflineAttendanceQueue(createMemoryAdapter(backing));
        const evt1 = {
            clientEventId: 'att:2026-12-31:stu-1:ABSENT:1000',
            campusId: '22222222-0000-0000-0000-0000000000a1',
            academicYearId: '32222222-0000-0000-0000-000000000002',
            studentId: '52222222-0000-0000-0000-0000000000a1',
            classSection: 'Grade 8-B',
            attendanceDate: '2026-12-31',
            status: 'ABSENT',
            recordedAt: '2026-12-31T03:45:00.000Z',
        };
        const first = await queueBeforeReload.enqueueBatch([evt1]);
        strict_1.default.deepEqual(first, { added: 1, totalPending: 1 });
        // Replaying exact same clientEventId must not create a duplicate row
        const dup = await queueBeforeReload.enqueueBatch([evt1]);
        strict_1.default.deepEqual(dup, { added: 0, totalPending: 1 });
        // Simulate page reload: fresh queue instance reading same persistent store
        const queueAfterReload = new offline_queue_1.OfflineAttendanceQueue(createMemoryAdapter(backing));
        const pending = await queueAfterReload.listPending();
        strict_1.default.equal(pending.length, 1);
        strict_1.default.equal(pending[0].clientEventId, evt1.clientEventId);
        // Partial ack removes only acknowledged items
        const evt2 = {
            ...evt1,
            clientEventId: 'att:2026-12-31:stu-2:PRESENT:2000',
            studentId: '52222222-0000-0000-0000-0000000000a2',
            status: 'PRESENT',
            recordedAt: '2026-12-31T03:45:02.000Z',
        };
        await queueAfterReload.enqueueBatch([evt2]);
        const remaining = await queueAfterReload.acknowledge([evt1.clientEventId]);
        strict_1.default.equal(remaining, 1);
        const stillPending = await queueAfterReload.listPending();
        strict_1.default.equal(stillPending[0].clientEventId, evt2.clientEventId);
    });
});
