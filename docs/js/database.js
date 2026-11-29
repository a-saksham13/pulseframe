const DB_NAME = 'PulseFrameDB';
const DB_VERSION = 4;

let dbPromise;

export function openDatabase() {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;

      if (!db.objectStoreNames.contains('sessions')) {
        const sessions = db.createObjectStore('sessions', {
          keyPath: 'id',
          autoIncrement: true
        });
        sessions.createIndex('startedAt', 'startedAt', { unique: false });
        sessions.createIndex('deviceSessionId', 'deviceSessionId', { unique: true });
      } else {
        const sessions = request.transaction.objectStore('sessions');
        if (!sessions.indexNames.contains('deviceSessionId')) {
          sessions.createIndex('deviceSessionId', 'deviceSessionId', { unique: true });
        }
      }

      if (!db.objectStoreNames.contains('chunks')) {
        const chunks = db.createObjectStore('chunks', {
          keyPath: 'id',
          autoIncrement: true
        });
        chunks.createIndex('sessionId', 'sessionId', { unique: false });
        chunks.createIndex('deviceBlockKey', 'deviceBlockKey', { unique: true });
      } else {
        const chunks = request.transaction.objectStore('chunks');
        if (!chunks.indexNames.contains('deviceBlockKey')) {
          chunks.createIndex('deviceBlockKey', 'deviceBlockKey', { unique: true });
        }
      }
    };

    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => reject(request.error || new Error('Could not open local database'));
    request.onblocked = () => reject(new Error('Close other PulseFrame tabs before upgrading local storage.'));
  });

  return dbPromise;
}

export async function createSession(session) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('sessions', 'readwrite');
    const request = tx.objectStore('sessions').add(session);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    tx.onabort = () => reject(tx.error || new Error('Session could not be saved'));
  });
}

export async function updateSession(session) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('sessions', 'readwrite');
    const request = tx.objectStore('sessions').put(session);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    tx.onabort = () => reject(tx.error || new Error('Session metadata could not be saved'));
  });
}

/** Persist a session aggregate and remove the source chunks in one transaction.
 * If the browser closes or the transaction aborts, neither side is committed. */
export async function updateSessionAndDeleteChunks(session, chunkIds) {
  const db = await openDatabase();
  const ids = [...new Set((chunkIds || []).map(Number).filter(Number.isFinite))];
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['sessions', 'chunks'], 'readwrite');
    tx.objectStore('sessions').put(session);
    const chunks = tx.objectStore('chunks');
    for (const id of ids) chunks.delete(id);
    tx.oncomplete = () => resolve(ids.length);
    tx.onerror = () => reject(tx.error || new Error('Session roll-up and chunk cleanup failed'));
    tx.onabort = () => reject(tx.error || new Error('Session roll-up and chunk cleanup were interrupted'));
  });
}

export async function addChunk(chunk) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('chunks', 'readwrite');
    const request = tx.objectStore('chunks').add(chunk);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    tx.onabort = () => reject(tx.error || new Error('Raw samples could not be saved'));
  });
}

/** Find a session created by this physical ESP32, including after a page reload. */
export async function findSessionByDeviceSessionId(deviceSessionId) {
  if (!Number.isFinite(Number(deviceSessionId))) return null;
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('sessions', 'readonly');
    const request = tx.objectStore('sessions').index('deviceSessionId').get(Number(deviceSessionId));
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
  });
}

/**
 * Atomically stores an ESP32 archive block and updates its parent session.
 * The unique block key makes retransmission after a lost ACK idempotent.
 */
export async function commitDeviceArchiveRecord(sessionSnapshot, chunk) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['sessions', 'chunks'], 'readwrite');
    const sessions = tx.objectStore('sessions');
    const chunks = tx.objectStore('chunks');
    let result = { duplicate: false, sessionId: null };
    const duplicateRequest = chunks.index('deviceBlockKey').getKey(chunk.deviceBlockKey);
    duplicateRequest.onsuccess = () => {
      if (duplicateRequest.result !== undefined) {
        // A previous phone commit may have succeeded while its BLE ACK was
        // lost. Resolve the owning session before allowing the device retry.
        const lookupExisting = sessions.index('deviceSessionId').get(Number(sessionSnapshot.deviceSessionId));
        lookupExisting.onsuccess = () => {
          result = {
            duplicate: true,
            sessionId: Number(lookupExisting.result?.id || chunk.sessionId || sessionSnapshot.id) || null
          };
        };
        return;
      }
      const lookup = sessions.index('deviceSessionId').get(Number(sessionSnapshot.deviceSessionId));
      lookup.onsuccess = () => {
        const existing = lookup.result || null;
        const merged = existing
          ? { ...existing, ...sessionSnapshot, id: existing.id }
          : { ...sessionSnapshot };
        const saveSession = existing ? sessions.put(merged) : sessions.add(merged);
        saveSession.onsuccess = () => {
          const sessionId = Number(saveSession.result);
          chunk.sessionId = sessionId;
          chunks.add(chunk);
          result = { duplicate: false, sessionId };
        };
      };
    };
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error || new Error('Offline archive block could not be committed'));
    tx.onabort = () => reject(tx.error || new Error('Offline archive commit was interrupted'));
  });
}

export async function deleteChunk(chunkId) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('chunks', 'readwrite');
    tx.objectStore('chunks').delete(Number(chunkId));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Chunk deletion was interrupted'));
  });
}

export async function getAllSessions() {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('sessions', 'readonly');
    const request = tx.objectStore('sessions').getAll();
    request.onsuccess = () => resolve((request.result || []).sort((a, b) => b.startedAt - a.startedAt));
    request.onerror = () => reject(request.error);
  });
}

export async function getSession(sessionId) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('sessions', 'readonly');
    const request = tx.objectStore('sessions').get(Number(sessionId));
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
  });
}

export async function getSessionChunks(sessionId) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('chunks', 'readonly');
    const index = tx.objectStore('chunks').index('sessionId');
    const request = index.getAll(IDBKeyRange.only(Number(sessionId)));
    request.onsuccess = () => resolve((request.result || []).sort((a, b) => a.chunkNo - b.chunkNo));
    request.onerror = () => reject(request.error);
  });
}

export async function deleteSessionChunks(sessionId) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('chunks', 'readwrite');
    const store = tx.objectStore('chunks');
    const index = store.index('sessionId');
    const cursorRequest = index.openKeyCursor(IDBKeyRange.only(Number(sessionId)));
    cursorRequest.onsuccess = () => {
      const cursor = cursorRequest.result;
      if (cursor) {
        store.delete(cursor.primaryKey);
        cursor.continue();
      }
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Raw sample cleanup was interrupted'));
  });
}

export async function deleteSession(sessionId) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['sessions', 'chunks'], 'readwrite');
    const sessions = tx.objectStore('sessions');
    const chunks = tx.objectStore('chunks');
    const index = chunks.index('sessionId');
    const cursorRequest = index.openKeyCursor(IDBKeyRange.only(Number(sessionId)));

    cursorRequest.onsuccess = () => {
      const cursor = cursorRequest.result;
      if (cursor) {
        chunks.delete(cursor.primaryKey);
        cursor.continue();
      } else {
        sessions.delete(Number(sessionId));
      }
    };

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Delete transaction aborted'));
  });
}

/** Replace the local archive atomically after the caller validates the backup. */
export async function replaceAllData(entries) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['sessions', 'chunks'], 'readwrite');
    const sessions = tx.objectStore('sessions');
    const chunks = tx.objectStore('chunks');
    sessions.clear();
    chunks.clear();
    for (const entry of entries) {
      sessions.put(entry.session);
      for (const chunk of entry.chunks) chunks.put(chunk);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Backup restore was interrupted; local data was not replaced'));
  });
}

export async function getStorageEstimate() {
  if (!navigator.storage || !navigator.storage.estimate) return null;
  return navigator.storage.estimate();
}

export async function requestPersistentStorage() {
  if (!navigator.storage?.persist) return false;
  return navigator.storage.persist();
}
