import assert from 'node:assert/strict';

const stores = { sessions: new Map(), chunks: new Map() };
let failNextTransaction = false;

class FakeTransaction {
  constructor() { this.operations = []; this.error = null; }
  objectStore(name) {
    return {
      put: value => this.operations.push(() => stores[name].set(value.id, structuredClone(value))),
      delete: key => this.operations.push(() => stores[name].delete(Number(key)))
    };
  }
  finish() {
    queueMicrotask(() => {
      if (failNextTransaction) {
        failNextTransaction = false;
        this.error = new Error('simulated IndexedDB abort');
        this.onabort?.();
        return;
      }
      for (const operation of this.operations) operation();
      this.oncomplete?.();
    });
  }
}

const database = {
  objectStoreNames: { contains: name => Object.hasOwn(stores, name) },
  createObjectStore(name) {
    return { createIndex() {}, indexNames: { contains: () => false } };
  },
  transaction() {
    const tx = new FakeTransaction();
    // Schedule completion after updateSessionAndDeleteChunks has registered its callbacks.
    const originalObjectStore = tx.objectStore.bind(tx);
    tx.objectStore = name => originalObjectStore(name);
    queueMicrotask(() => tx.finish());
    return tx;
  }
};

globalThis.indexedDB = {
  open() {
    const request = {};
    queueMicrotask(() => {
      request.result = database;
      request.transaction = {
        objectStore: () => ({ indexNames: { contains: () => true }, createIndex() {} })
      };
      request.onupgradeneeded?.();
      request.onsuccess?.();
    });
    return request;
  }
};

const { updateSessionAndDeleteChunks } = await import('../docs/js/database.js');
stores.sessions.set(7, { id: 7, dailySignalAggregates: [] });
stores.chunks.set(11, { id: 11, sessionId: 7 });
stores.chunks.set(12, { id: 12, sessionId: 7 });
const updated = { id: 7, dailySignalAggregates: [{ day: '2025-01-01', summaryCount: 2 }] };
const deletedCount = await updateSessionAndDeleteChunks(updated, [11, 12, 12]);
assert.equal(deletedCount, 2);
assert.deepEqual(stores.sessions.get(7), updated);
assert.equal(stores.chunks.has(11), false);
assert.equal(stores.chunks.has(12), false);

stores.chunks.set(13, { id: 13, sessionId: 7 });
const beforeAbort = structuredClone(stores.sessions.get(7));
failNextTransaction = true;
await assert.rejects(
  updateSessionAndDeleteChunks({ id: 7, dailySignalAggregates: [{ day: '2025-01-02' }] }, [13]),
  /simulated IndexedDB abort/
);
assert.deepEqual(stores.sessions.get(7), beforeAbort, 'an aborted transaction leaves the existing aggregate unchanged');
assert.equal(stores.chunks.has(13), true, 'an aborted transaction leaves its source chunk in place');

console.log('IndexedDB session-aggregate/source-chunk atomicity and abort rollback: PASS');
