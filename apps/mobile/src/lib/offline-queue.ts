import type { AttendanceSyncEvent } from '@k12-erp/contracts';

export interface QueuedAttendanceItem extends AttendanceSyncEvent {
  queuedAt: string;
}

export interface QueueStorageAdapter {
  getAll(): Promise<QueuedAttendanceItem[]>;
  put(item: QueuedAttendanceItem): Promise<void>;
  deleteMany(clientEventIds: string[]): Promise<void>;
}

const DB_NAME = 'k12-erp-offline-v1';
const STORE_NAME = 'attendance_queue';

export function createIndexedDbAdapter(): QueueStorageAdapter {
  function openDb(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('IndexedDB is unavailable in this environment'));
        return;
      }
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'clientEventId' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
    });
  }

  return {
    async getAll() {
      const db = await openDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).getAll();
        req.onsuccess = () => resolve((req.result ?? []) as QueuedAttendanceItem[]);
        req.onerror = () => reject(req.error ?? new Error('Failed to read queue'));
      });
    },
    async put(item) {
      const db = await openDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(item);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('Failed to persist queue item'));
      });
    },
    async deleteMany(clientEventIds) {
      if (clientEventIds.length === 0) return;
      const db = await openDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        for (const id of clientEventIds) {
          store.delete(id);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('Failed to acknowledge queue items'));
      });
    },
  };
}

/** Deduplicating offline attendance queue backed by IndexedDB (or an adapter in tests). */
export class OfflineAttendanceQueue {
  constructor(private readonly adapter: QueueStorageAdapter) {}

  async listPending(): Promise<QueuedAttendanceItem[]> {
    const items = await this.adapter.getAll();
    return items.sort((a, b) => Date.parse(a.recordedAt) - Date.parse(b.recordedAt));
  }

  /** Enqueues events deduplicated by clientEventId; safe to replay across reloads. */
  async enqueueBatch(events: AttendanceSyncEvent[]): Promise<{ added: number; totalPending: number }> {
    const existing = await this.adapter.getAll();
    const seen = new Set(existing.map((e) => e.clientEventId));
    let added = 0;

    for (const evt of events) {
      if (seen.has(evt.clientEventId)) continue;
      seen.add(evt.clientEventId);
      await this.adapter.put({ ...evt, queuedAt: new Date().toISOString() });
      added += 1;
    }

    const updated = await this.adapter.getAll();
    return { added, totalPending: updated.length };
  }

  /** Removes only server-acknowledged clientEventIds; leaves unacked rows queued safely. */
  async acknowledge(clientEventIds: string[]): Promise<number> {
    await this.adapter.deleteMany(clientEventIds);
    const remaining = await this.adapter.getAll();
    return remaining.length;
  }
}
