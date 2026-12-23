import {
  hashCode,
  isValidMimeType,
  normalizeMediaUrl,
  resumeRecordKey,
  strongTag,
  validResumeRecord,
} from "../pure.js";
import { logger, state } from "../state.js";

const DB_NAME = "tel_downloader_resume";
const LEGACY_STORE = "chunks";
const INDEX_STORE = "resumeIndex";
const CHUNK_STORE = "resumeChunks";
const DB_VERSION = 2;
const RESUME_TTL_MS = 24 * 60 * 60 * 1000;
const RESUME_MAX_RECORDS = 50;
const RESUME_MAX_RECORD_BYTES = 128 * 1024 * 1024;
const RESUME_MAX_CACHE_BYTES = 256 * 1024 * 1024;

export const resumeStorage = (() => {
  /** @type {Promise<IDBDatabase | null> | null} */
  let dbPromise = null;

  const isSupported = () => {
    try {
      return typeof indexedDB !== "undefined";
    } catch {
      return false;
    }
  };

  const isEnabled = () => state.settings?.enableResumeCache !== false;

  /** @returns {Promise<IDBDatabase | null>} */
  const openDb = () => {
    if (!isSupported()) return Promise.resolve(null);
    if (dbPromise) return dbPromise;

    dbPromise = /** @type {Promise<IDBDatabase | null>} */ (
      new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = () => {
          const db = request.result;
          if (db.objectStoreNames.contains(LEGACY_STORE)) db.deleteObjectStore(LEGACY_STORE);
          if (!db.objectStoreNames.contains(INDEX_STORE)) {
            db.createObjectStore(INDEX_STORE, { keyPath: "key" });
          }
          if (!db.objectStoreNames.contains(CHUNK_STORE)) {
            db.createObjectStore(CHUNK_STORE, { keyPath: "key" });
          }
        };
        let expired = false;
        const timeout = setTimeout(() => {
          expired = true;
          dbPromise = null;
          resolve(null);
        }, 2000);
        request.onsuccess = () => {
          clearTimeout(timeout);
          const db = request.result;
          if (expired) {
            db.close();
            return;
          }
          db.onclose = () => {
            dbPromise = null;
          };
          db.onversionchange = () => {
            db.close();
            dbPromise = null;
          };
          resolve(db);
        };
        request.onerror = () => {
          clearTimeout(timeout);
          if (expired) return;
          reject(request.error || new Error("Failed to open resume DB"));
        };
      })
    ).catch((error) => {
      dbPromise = null;
      const msg = error instanceof Error ? error.message : String(error);
      logger.warn(`Resume DB unavailable: ${msg}`);
      return null;
    });

    return dbPromise;
  };

  /**
   * @template T
   * @param {IDBTransactionMode} mode
   * @param {string[]} storeNames
   * @param {(stores: IDBObjectStore[], tx: IDBTransaction) => IDBRequest<T> | undefined} work
   * @returns {Promise<T | null>}
   */
  const withStores = async (mode, storeNames, work) => {
    const db = await openDb();
    if (!db) return null;
    return new Promise((resolve, reject) => {
      /** @type {IDBRequest<T> | undefined} */
      let request;
      /** @type {IDBTransaction | undefined} */
      let tx;
      try {
        tx = db.transaction(storeNames, mode);
        const activeTx = tx;
        request = work(
          storeNames.map((name) => activeTx.objectStore(name)),
          activeTx,
        );
        activeTx.oncomplete = () => resolve(request ? request.result : null);
        activeTx.onabort = () => reject(activeTx.error || new Error("Resume transaction aborted"));
        if (request) {
          const activeReq = request;
          activeReq.onerror = () =>
            reject(activeReq.error || new Error("Resume DB request failed"));
        }
      } catch (error) {
        try {
          tx?.abort();
        } catch {}
        reject(error);
      }
    }).catch((error) => {
      const msg = error instanceof Error ? error.message : String(error);
      logger.warn(`Resume DB operation failed: ${msg}`);
      return null;
    });
  };

  /** @param {Record<string, any> | null | undefined} record */
  const updatedAtMs = (record) => Number(record?.updatedAt || 0);
  /**
   * @param {Record<string, any>} left
   * @param {Record<string, any>} right
   */
  const byUpdatedAtDesc = (left, right) => updatedAtMs(right) - updatedAtMs(left);
  /** @param {Record<string, any> | null | undefined} record */
  const hasResumeKey = (record) => Boolean(record?.key);
  /** @param {Record<string, any> | null | undefined} record */
  const hasResumeIdentity = (record) =>
    hasResumeKey(record) && Boolean(record?.url) && Boolean(record?.mediaKind);
  /** @param {Record<string, any> | null | undefined} record */
  const isValidMeta = (record) =>
    Boolean(
      record &&
        hasResumeIdentity(record) &&
        ["audio", "video"].includes(String(record.mediaKind)) &&
        typeof record.url === "string" &&
        record.url.startsWith("https:") &&
        normalizeMediaUrl(record.url, location.href) === record.url &&
        record.key === resumeRecordKey(record.mediaKind, record.url) &&
        strongTag(record.etag) &&
        isValidMimeType(record.mime, record.mediaKind) &&
        Number.isSafeInteger(record.totalSize) &&
        Number.isSafeInteger(record.nextOffset) &&
        record.nextOffset > 0 &&
        record.nextOffset <= RESUME_MAX_RECORD_BYTES &&
        record.nextOffset < record.totalSize,
    );
  /**
   * @param {Record<string, any> | null | undefined} record
   * @param {number} now
   */
  const isFreshIndex = (record, now) =>
    isValidMeta(record) && updatedAtMs(record) <= now && now - updatedAtMs(record) <= RESUME_TTL_MS;
  /** @param {Record<string, any>} record */
  const normalizeRecordForSave = (record) => ({
    ...record,
    updatedAt: Number(record?.updatedAt || Date.now()),
  });

  const readIndex = () =>
    withStores(
      "readonly",
      [INDEX_STORE],
      ([index]) => /** @type {IDBRequest<TelResumeRecord[]>} */ (index.getAll()),
    );

  /** @param {string[]} keys */
  const deleteKeys = (keys) => {
    const unique = [...new Set(keys.filter(Boolean))];
    if (unique.length === 0) return Promise.resolve(true);
    return withStores("readwrite", [INDEX_STORE, CHUNK_STORE], ([index, chunks]) => {
      /** @type {IDBRequest | undefined} */
      let request;
      for (const key of unique) {
        request = index.delete(key);
        chunks.delete(key);
      }
      return request;
    }).then((result) => result !== null);
  };

  // Decide and delete under the same lock so a concurrent save cannot be
  // mistaken for the stale entry it just replaced.
  const enforceBudget = () =>
    withStores("readwrite", [INDEX_STORE, CHUNK_STORE], ([index, chunks]) => {
      const request = index.getAll();
      request.onsuccess = () => {
        const now = Date.now();
        let count = 0;
        let bytes = 0;
        for (const record of request.result.sort(byUpdatedAtDesc)) {
          if (
            isFreshIndex(record, now) &&
            count < RESUME_MAX_RECORDS &&
            bytes + record.nextOffset <= RESUME_MAX_CACHE_BYTES
          ) {
            count++;
            bytes += record.nextOffset;
          } else {
            index.delete(record.key);
            chunks.delete(record.key);
          }
        }
      };
      return request;
    });

  return {
    hashCode,
    isSupported,
    isEnabled,
    /**
     * @param {string} key
     * @returns {Promise<TelResumeRecord | null>}
     */
    async load(key) {
      if (!isEnabled() || !key) return null;
      /** @type {IDBRequest<{ key: string, chunks?: Blob[] }> | undefined} */
      let chunkRequest;
      const meta = await withStores("readonly", [INDEX_STORE, CHUNK_STORE], ([index, chunks]) => {
        chunkRequest = chunks.get(key);
        return /** @type {IDBRequest<TelResumeRecord | undefined>} */ (index.get(key));
      });
      if (!isEnabled()) return null;
      const chunkRecord = meta && chunkRequest?.result;
      const record =
        meta && chunkRecord && Array.isArray(chunkRecord.chunks)
          ? { ...meta, chunks: chunkRecord.chunks }
          : null;

      if (!record || !isFreshIndex(meta, Date.now()) || !validResumeRecord(record, location.href)) {
        if (meta) await deleteKeys([key]);
        return null;
      }

      return record;
    },
    /** @param {Record<string, any>} record */
    async save(record) {
      if (!isEnabled() || !isValidMeta(record) || !validResumeRecord(record, location.href))
        return false;
      const { chunks, ...meta } = record;
      const saved = await withStores(
        "readwrite",
        [INDEX_STORE, CHUNK_STORE],
        ([index, chunkStore]) => {
          index.put(normalizeRecordForSave(meta));
          return chunkStore.put({ key: meta.key, chunks });
        },
      );

      // A transaction failure rolls back both stores; keep the earlier checkpoint.
      if (saved === null) return false;
      await enforceBudget();
      return true;
    },
    /** @param {string} key */
    async remove(key) {
      if (!key || !isEnabled()) return;
      await deleteKeys([key]);
    },
    /** @returns {Promise<TelResumeRecord[]>} */
    async list() {
      if (!isEnabled()) return [];
      await enforceBudget();
      const records = await readIndex();
      if (!Array.isArray(records)) return [];

      const now = Date.now();
      return records.filter((record) => isFreshIndex(record, now)).sort(byUpdatedAtDesc);
    },
    async stats() {
      const result = {
        supported: isSupported(),
        enabled: isEnabled(),
        records: 0,
        bytes: 0,
        limitBytes: RESUME_MAX_CACHE_BYTES,
      };
      if (!result.supported) return result;

      const records = await readIndex();
      if (!Array.isArray(records)) return { ...result, supported: false };
      const now = Date.now();
      const fresh = records.filter((record) => isFreshIndex(record, now));
      return {
        ...result,
        records: fresh.length,
        bytes: fresh.reduce((sum, record) => sum + record.nextOffset, 0),
      };
    },
    async clear() {
      const result = await withStores(
        "readwrite",
        [INDEX_STORE, CHUNK_STORE],
        ([index, chunks]) => {
          index.clear();
          return chunks.clear();
        },
      );
      return result !== null;
    },
  };
})();
