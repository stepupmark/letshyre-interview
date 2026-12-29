/**
 * The chunks of the voice answer being recorded, kept in IndexedDB so a reload
 * or a renderer crash doesn't lose the take before it is submitted.
 *
 * Every call resolves, never rejects: without IndexedDB (private mode, a full
 * disk) the take lives in memory only.
 */

import { logger } from "@/lib/logger";

const DB_NAME = "letshyre-voice";
const DB_VERSION = 1;
const STORE = "chunks";
const INDEX = "take";

let opening = null;

function openDb() {
  if (opening) return opening;
  opening = new Promise((resolve) => {
    if (typeof indexedDB === "undefined") {
      resolve(null);
      return;
    }
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore(STORE, { autoIncrement: true });
        store.createIndex(INDEX, "take");
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => {
        logger.warn("[AudioChunkStore] IndexedDB unavailable:", request.error?.message);
        resolve(null);
      };
      request.onblocked = () => resolve(null);
    } catch (err) {
      logger.warn("[AudioChunkStore] IndexedDB unavailable:", err?.message);
      resolve(null);
    }
  }).then((db) => {
    // A failed open is retried on the next call rather than remembered.
    if (!db) opening = null;
    return db;
  });
  return opening;
}

// Calls run in the order they were made: each waits on the same open.
async function run(mode, action, fallback) {
  const db = await openDb();
  if (!db) return fallback;
  return new Promise((resolve) => {
    const failed = (error) => {
      logger.warn("[AudioChunkStore] request failed:", error?.message);
      resolve(fallback);
    };
    try {
      const tx = db.transaction(STORE, mode);
      const request = action(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request?.result ?? fallback);
      tx.onerror = () => failed(tx.error);
      tx.onabort = () => failed(tx.error);
    } catch (err) {
      failed(err);
    }
  });
}

export function saveChunk(take, data) {
  return run("readwrite", (store) => store.add({ take, data }), undefined);
}

/** @returns {Promise<Blob | null>} the take's chunks joined, oldest first */
export async function loadTake(take) {
  const rows = await run("readonly", (store) => store.index(INDEX).getAll(take), []);
  if (!rows.length) return null;
  return new Blob(
    rows.map((row) => row.data),
    { type: rows[0].data.type },
  );
}

export function deleteTake(take) {
  return run(
    "readwrite",
    (store) => {
      const request = store.index(INDEX).getAllKeys(take);
      request.onsuccess = () => request.result.forEach((key) => store.delete(key));
      return null;
    },
    undefined,
  );
}

export function clearTakes() {
  return run("readwrite", (store) => store.clear(), undefined);
}
