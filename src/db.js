import { DB_NAME, DB_VERSION } from "./constants.js";

let dbPromise = null;

export function openDatabase() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("chunks")) {
        const store = db.createObjectStore("chunks", { keyPath: "id" });
        store.createIndex("downloadId", "downloadId", { unique: false });
      }
      if (!db.objectStoreNames.contains("handles")) {
        db.createObjectStore("handles", { keyPath: "key" });
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => {
      dbPromise = null;
      reject(request.error || new Error("Could not open the download database."));
    };
  });
  return dbPromise;
}

function chunkKey(downloadId, index) {
  return `${downloadId}:${index}`;
}

function requestPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("IndexedDB request failed."));
  });
}

function transactionDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("IndexedDB transaction failed."));
    tx.onabort = () => reject(tx.error || new Error("IndexedDB transaction was aborted."));
  });
}

export async function putChunk(downloadId, index, blob) {
  const db = await openDatabase();
  const tx = db.transaction("chunks", "readwrite", { durability: "relaxed" });
  tx.objectStore("chunks").put({
    id: chunkKey(downloadId, index),
    downloadId,
    index,
    blob,
    size: blob.size
  });
  await transactionDone(tx);
}

/**
 * Append data to a stored segment in a single read-modify-write transaction.
 * Relaxed durability avoids an fsync per flush; on a crash, reconciliation
 * restarts from the last stored segment bytes.
 */
export async function appendChunk(downloadId, index, piece) {
  const db = await openDatabase();
  const tx = db.transaction("chunks", "readwrite", { durability: "relaxed" });
  const store = tx.objectStore("chunks");
  const key = chunkKey(downloadId, index);
  const done = transactionDone(tx);
  const written = new Promise((resolve, reject) => {
    const request = store.get(key);
    request.onerror = () => reject(request.error || new Error("IndexedDB request failed."));
    request.onsuccess = () => {
      const existing = request.result;
      const blob = existing?.blob ? new Blob([existing.blob, piece]) : piece;
      const putRequest = store.put({
        id: key,
        downloadId,
        index,
        blob,
        size: blob.size
      });
      putRequest.onerror = () => reject(putRequest.error || new Error("IndexedDB request failed."));
      putRequest.onsuccess = () => resolve(blob.size);
    };
  });
  const [, size] = await Promise.all([done, written]);
  return size;
}

export async function getChunk(downloadId, index) {
  const db = await openDatabase();
  const tx = db.transaction("chunks", "readonly");
  const record = await requestPromise(tx.objectStore("chunks").get(chunkKey(downloadId, index)));
  return record || null;
}

export async function getChunks(downloadId) {
  const db = await openDatabase();
  const tx = db.transaction("chunks", "readonly");
  const store = tx.objectStore("chunks");
  const index = store.index("downloadId");
  const records = await requestPromise(index.getAll(IDBKeyRange.only(downloadId)));
  return records.sort((a, b) => a.index - b.index);
}

export async function deleteChunk(downloadId, index) {
  const db = await openDatabase();
  const tx = db.transaction("chunks", "readwrite");
  tx.objectStore("chunks").delete(chunkKey(downloadId, index));
  await transactionDone(tx);
}

export async function deleteChunksForDownload(downloadId) {
  const db = await openDatabase();
  const tx = db.transaction("chunks", "readwrite");
  const store = tx.objectStore("chunks");
  const index = store.index("downloadId");
  const request = index.openCursor(IDBKeyRange.only(downloadId));
  request.onsuccess = () => {
    const cursor = request.result;
    if (cursor) {
      cursor.delete();
      cursor.continue();
    }
  };
  await transactionDone(tx);
}

export async function getHandle(key) {
  const db = await openDatabase();
  const tx = db.transaction("handles", "readonly");
  const record = await requestPromise(tx.objectStore("handles").get(key));
  return record ? record.value : null;
}

export async function setHandle(key, value) {
  const db = await openDatabase();
  const tx = db.transaction("handles", "readwrite");
  tx.objectStore("handles").put({ key, value });
  await transactionDone(tx);
}

export async function deleteHandle(key) {
  const db = await openDatabase();
  const tx = db.transaction("handles", "readwrite");
  tx.objectStore("handles").delete(key);
  await transactionDone(tx);
}

export async function listHandleKeys(prefix = "") {
  const db = await openDatabase();
  const tx = db.transaction("handles", "readonly");
  const keys = await requestPromise(tx.objectStore("handles").getAllKeys());
  return keys.filter((key) => String(key).startsWith(prefix));
}
