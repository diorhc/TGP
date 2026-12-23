// Save many files of one chat into a folder the user picked. Every file is written
// under a name built from its message, so a second run, even after the tab was closed,
// recognises what is already on disk and fetches only the rest.
import { randomId } from "../dom.js";
import { i18n } from "../i18n.js";
import {
  getDeliveryKind,
  hashCode,
  isPlainObject,
  mediaIdentity,
  safeJsonParse,
  sanitizeFileName,
  shouldRetryDownloadError,
} from "../pure.js";
import { MAX_RETRIES, RETRY_DELAY_BASE, state } from "../state.js";
import { createSha256 } from "./hash.js";
import { progressFactory } from "./progress-ui.js";
import { queueManager } from "./queue.js";
import { downloadTransport } from "./transport.js";

const INDEX_NAME = "index.json";
const INDEX_INTERVAL_MS = 5000;
const DB_NAME = "tel_plus_folders";
const STORE = "exports";

/**
 * @typedef {{
 *   url: string,
 *   handler: TelMediaHandler,
 *   name: string,
 *   size: number,
 *   mime: string,
 *   mid: string,
 *   message: number,
 *   date: number,
 *   author: string,
 *   caption: string,
 * }} TelFolderItem
 *
 * @typedef {{
 *   peer: string,
 *   title: string,
 *   folder: string,
 *   handle: FileSystemDirectoryHandle,
 *   options: Record<string, unknown>,
 *   updatedAt: number,
 * }} TelFolderRecord
 *
 * @typedef {{
 *   id: string, name: string, bytes: number, sha256?: string, mime: string,
 *   message: number, date: string, author: string, caption: string,
 * }} TelFolderEntry
 */

/**
 * Remembers the folder of an unfinished export. Handles survive a reload in IndexedDB;
 * the browser asks for permission again before anything is written.
 */
export const folderStore = (() => {
  /**
   * @template T
   * @param {IDBTransactionMode} mode
   * @param {(store: IDBObjectStore) => IDBRequest<T>} work
   * @returns {Promise<T | null>}
   */
  const use = (mode, work) =>
    new Promise((resolve) => {
      try {
        const open = indexedDB.open(DB_NAME, 1);
        open.onupgradeneeded = () => open.result.createObjectStore(STORE, { keyPath: "peer" });
        open.onerror = () => resolve(null);
        open.onblocked = () => resolve(null);
        open.onsuccess = () => {
          const db = open.result;
          try {
            const request = work(db.transaction(STORE, mode).objectStore(STORE));
            request.onsuccess = () => {
              resolve(request.result);
              db.close();
            };
            request.onerror = () => {
              resolve(null);
              db.close();
            };
          } catch {
            // A handle that cannot be cloned only loses the reminder.
            resolve(null);
            db.close();
          }
        };
      } catch {
        resolve(null);
      }
    });
  return {
    /** @param {TelFolderRecord} record */
    save: (record) => use("readwrite", (store) => store.put(record)),
    /** @param {string} peer @returns {Promise<TelFolderRecord | null>} */
    load: async (peer) => (await use("readonly", (store) => store.get(peer))) || null,
    /** @returns {Promise<TelFolderRecord[]>} */
    list: async () => (await use("readonly", (store) => store.getAll())) || [],
    /** @param {string} peer */
    remove: (peer) => use("readwrite", (store) => store.delete(peer)),
  };
})();

export const folderSupported = () => {
  try {
    return (
      typeof PAGE_WINDOW.showDirectoryPicker === "function" && PAGE_WINDOW.self === PAGE_WINDOW.top
    );
  } catch {
    return false;
  }
};

/** Must run inside a click. @returns {Promise<FileSystemDirectoryHandle | null>} */
export const pickFolder = async () => {
  const picker = PAGE_WINDOW.showDirectoryPicker;
  if (!picker) return null;
  try {
    return await picker.call(PAGE_WINDOW, { id: "telegram-plus", mode: "readwrite" });
  } catch (error) {
    if (error && typeof error === "object" && "name" in error && error.name === "AbortError")
      return null;
    throw error;
  }
};

/** @param {FileSystemDirectoryHandle} handle Must run inside a click when not yet granted. */
export const allowFolder = async (handle) => {
  const options = { mode: "readwrite" };
  if ((await handle.queryPermission?.(options)) === "granted") return true;
  return (await handle.requestPermission?.(options)) === "granted";
};

/** Folder names follow the file rules, without an extension. @param {string} title */
export const chatFolderName = (title) =>
  sanitizeFileName(`${title || "chat"}.x`, "x")
    .slice(0, -2)
    .slice(0, 80)
    .replace(/[. ]+$/g, "") || "chat";

/** The same message always gets the same name. @param {TelFolderItem} item */
export const folderFileName = (item) => {
  const when = new Date(item.date * 1000);
  const pad = (/** @type {number} */ n) => String(n).padStart(2, "0");
  const day = item.date
    ? `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}_${pad(when.getHours())}-${pad(when.getMinutes())}_`
    : "";
  return sanitizeFileName(`${day}${item.message || item.mid}_${item.name}`, "bin");
};

/** @param {TelFolderItem} item */
const identityOf = (item) => mediaIdentity(item.url) || `message:${item.mid}`;

/**
 * Hash the bytes on their way to the disk. A rewind makes the hash meaningless, so it is
 * left out then instead of being wrong.
 * @param {FileSystemFileHandle} handle
 */
const hashingHandle = (handle) => {
  let sha = createSha256();
  let valid = true;
  return {
    handle: /** @type {FileSystemFileHandle} */ (
      /** @type {unknown} */ ({
        async createWritable() {
          const sink = /** @type {TelStagingWriter & { close: () => Promise<void> }} */ (
            /** @type {unknown} */ (await handle.createWritable())
          );
          sha = createSha256();
          valid = true;
          return {
            async write(/** @type {Uint8Array} */ bytes) {
              await sink.write(/** @type {BufferSource} */ (bytes));
              if (ArrayBuffer.isView(bytes)) sha.update(bytes);
              else valid = false;
            },
            async truncate(/** @type {number} */ size) {
              await sink.truncate(size);
              if (size === 0) sha = createSha256();
              else valid = false;
            },
            seek: (/** @type {number} */ position) => sink.seek(position),
            close: () => sink.close(),
            abort: () => sink.abort(),
          };
        },
      })
    ),
    digest: () => (valid ? sha.hex() : undefined),
  };
};

/** @param {FileSystemDirectoryHandle} directory @returns {Promise<Map<string, TelFolderEntry>>} */
const readIndex = async (directory) => {
  /** @type {Map<string, TelFolderEntry>} */
  const known = new Map();
  try {
    const file = await (await directory.getFileHandle(INDEX_NAME)).getFile();
    const data = safeJsonParse(await file.text(), null);
    if (!isPlainObject(data) || !Array.isArray(data.files)) return known;
    for (const entry of data.files)
      if (
        isPlainObject(entry) &&
        typeof entry.id === "string" &&
        typeof entry.name === "string" &&
        Number.isSafeInteger(entry.bytes)
      )
        known.set(entry.id, /** @type {TelFolderEntry} */ (/** @type {unknown} */ (entry)));
  } catch {}
  return known;
};

/** @param {FileSystemDirectoryHandle} directory @param {string} name */
const sizeOnDisk = async (directory, name) => {
  try {
    return (await (await directory.getFileHandle(name)).getFile()).size;
  } catch {
    return -1;
  }
};

/**
 * A tab closed before the index was written leaves complete files nobody has hashed.
 * @param {FileSystemDirectoryHandle} directory
 * @param {string} name
 * @param {AbortSignal} signal
 */
const hashOnDisk = async (directory, name, signal) => {
  try {
    const reader = (await (await directory.getFileHandle(name)).getFile()).stream().getReader();
    const sha = createSha256();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return sha.hex();
      if (signal.aborted) {
        await reader.cancel();
        return undefined;
      }
      sha.update(value);
    }
  } catch {
    return undefined;
  }
};

/** @param {FileSystemDirectoryHandle} directory @param {string} name */
const createFile = async (directory, name) => {
  try {
    return { name, handle: await directory.getFileHandle(name, { create: true }) };
  } catch (error) {
    // The browser refuses names such as "setup.lnk"; the content is still the user's.
    if (!(error instanceof TypeError) && /** @type {any} */ (error)?.name !== "TypeError")
      throw error;
    const safe = `${name}.download`;
    return { name: safe, handle: await directory.getFileHandle(safe, { create: true }) };
  }
};

/** @type {Set<string>} chats being written right now */
const busy = new Set();

/** @param {string} peer */
export const isExporting = (peer) => busy.has(peer);

/**
 * One queue task that writes all items. A failed file does not stop the others: it is
 * listed in the index, and "Retry" on the task fetches only what is missing.
 * @param {{
 *   peer: string,
 *   title: string,
 *   root: FileSystemDirectoryHandle,
 *   folder: string,
 *   items: TelFolderItem[],
 *   refresh: (item: TelFolderItem) => Promise<{ url: string, release?: () => void } | null>,
 *   onFile?: (url: string) => void,
 *   release?: () => void,
 * }} job `refresh` gives a photo its bytes and renews an expired file reference
 */
export const enqueueFolder = (job) => {
  const id = randomId("folder");
  const total = job.items.length;
  const label = job.folder;
  busy.add(job.peer);
  /** @type {Map<TelFolderItem, { task: TelDownloadTask, digest: () => string | undefined, file: string }>} running, or interrupted by a pause */
  const started = new Map();
  /** @type {Set<TelFolderItem>} */
  const done = new Set();
  const dropStarted = () => {
    for (const { task } of started.values()) {
      const sink = task.pausedSink;
      task.pausedSink = null;
      if (sink) void Promise.resolve(sink.writable.abort()).catch(() => {});
      task.release?.();
    }
    started.clear();
  };
  return queueManager.enqueue({
    id,
    url: id,
    handle: null,
    strategy: "picker",
    fileName: label,
    mediaKind: "folder",
    defaultExtension: "",
    resumeKey: "",
    status: "queued",
    retryCount: 0,
    clearResume: dropStarted,
    release: () => {
      dropStarted();
      busy.delete(job.peer);
      job.release?.();
    },
    async execute(task) {
      const signal = task.abortController?.signal;
      if (!signal) throw new Error("Missing folder signal");
      busy.add(job.peer);
      const directory = await job.root.getDirectoryHandle(job.folder, { create: true });
      const index = await readIndex(directory);
      /** @type {Map<TelFolderItem, string>} */
      const failed = new Map();
      /** @type {Map<TelFolderItem, number>} */
      const partial = new Map();
      let lastIndex = Date.now();
      let writing = Promise.resolve();
      const writeIndex = () => {
        lastIndex = Date.now();
        writing = writing.then(async () => {
          const files = [...index.values()].sort((a, b) => a.message - b.message);
          const sink = await (
            await directory.getFileHandle(INDEX_NAME, { create: true })
          ).createWritable();
          await sink.write(
            JSON.stringify(
              {
                version: 1,
                chat: job.title,
                savedAt: new Date().toISOString(),
                files,
                missing: [...failed].map(([item, reason]) => ({
                  message: item.message,
                  name: item.name,
                  bytes: item.size,
                  reason,
                })),
              },
              null,
              2,
            ),
          );
          await sink.close();
        });
        return writing;
      };
      const report = () => {
        let fraction = 0;
        for (const value of partial.values()) fraction += value;
        progressFactory.update(
          id,
          label,
          Math.min(99, Math.floor((100 * (done.size + fraction)) / total)),
          ` · ${done.size}/${total}`,
        );
      };
      /** @param {TelFolderItem} item @param {string} name @param {number} bytes @param {string} [sha256] */
      const record = (item, name, bytes, sha256) => {
        index.set(identityOf(item), {
          id: identityOf(item),
          name,
          bytes,
          sha256,
          mime: item.mime,
          message: item.message,
          date: item.date ? new Date(item.date * 1000).toISOString() : "",
          author: item.author,
          caption: item.caption,
        });
        done.add(item);
        job.onFile?.(item.url);
      };
      /** @param {TelFolderItem} item */
      const onDisk = async (item) => {
        // A file appears here only when complete, so anything with content is finished.
        // One the user has edited since must not be overwritten either.
        const known = index.get(identityOf(item));
        const name = known?.name || folderFileName(item);
        const size = await sizeOnDisk(directory, name);
        if (size <= 0) return false;
        const edited = known && known.bytes !== size;
        const sha256 = edited
          ? undefined
          : known?.sha256 || (await hashOnDisk(directory, name, signal));
        signal.throwIfAborted();
        record(item, name, size, sha256);
        return true;
      };
      /** @param {TelFolderItem} item */
      const save = async (item) => {
        let transfer = started.get(item);
        const target = transfer
          ? { name: transfer.file, handle: null }
          : await createFile(directory, folderFileName(item));
        const dropEmpty = async () => {
          if ((await sizeOnDisk(directory, target.name)) === 0)
            await directory.removeEntry(target.name).catch(() => {});
        };
        for (let attempt = 1; ; attempt++) {
          signal.throwIfAborted();
          try {
            if (!transfer) {
              // A photo has no address of its own; a file reference may have expired.
              const source =
                item.url.startsWith("blob:") || attempt > 1 ? await job.refresh(item) : null;
              if (!source && item.url.startsWith("blob:")) throw new Error("Unavailable");
              const file =
                target.handle || (await directory.getFileHandle(target.name, { create: true }));
              const hashed = hashingHandle(file);
              /** @type {TelDownloadTask} */
              const transferTask = {
                id,
                url: source?.url || item.url,
                fileName: target.name,
                handle: hashed.handle,
                release: source?.release,
                strategy: "picker",
                mediaKind:
                  item.handler === "downloadVideo"
                    ? "video"
                    : item.handler === "downloadAudio"
                      ? "audio"
                      : item.handler === "downloadImage"
                        ? "image"
                        : "document",
                defaultExtension: "bin",
                resumeKey: `folder:${hashCode(identityOf(item)).toString(36)}`,
                status: "active",
                retryCount: 0,
                execute: downloadTransport.executeQueuedDownload,
                onProgress: (fraction) => {
                  partial.set(item, Math.min(1, fraction));
                  report();
                },
              };
              transfer = { task: transferTask, digest: hashed.digest, file: target.name };
              started.set(item, transfer);
            }
            const current = transfer.task;
            current.abortController = task.abortController;
            Object.defineProperty(current, "pauseRequested", {
              configurable: true,
              get: () => Boolean(task.pauseRequested),
            });
            await downloadTransport.executeQueuedDownload(current);
            started.delete(item);
            current.release?.();
            const bytes = await sizeOnDisk(directory, target.name);
            record(item, target.name, bytes, transfer.digest());
            return;
          } catch (error) {
            // A pause keeps the open file for the next run of this task.
            if (signal.aborted) {
              if (!task.pauseRequested) await dropEmpty();
              throw error;
            }
            const kept = Boolean(transfer?.task.pausedSink);
            const retry = shouldRetryDownloadError(/** @type {TelErrorLike} */ (error));
            const expired = /^Unexpected response: 4\d\d$/.test(
              String(/** @type {any} */ (error)?.message),
            );
            if (attempt > MAX_RETRIES || (!retry && !expired)) {
              await transfer?.task.pausedSink?.writable.abort().catch(() => {});
              transfer?.task.release?.();
              started.delete(item);
              await dropEmpty();
              throw error;
            }
            if (!kept) {
              transfer?.task.release?.();
              started.delete(item);
              transfer = undefined;
            }
            await new Promise((resolve) =>
              setTimeout(resolve, RETRY_DELAY_BASE * 2 ** (attempt - 1)),
            );
          } finally {
            partial.delete(item);
          }
        }
      };
      const queue = job.items.filter((item) => !done.has(item));
      const worker = async () => {
        for (let item = queue.shift(); item; item = queue.shift()) {
          signal.throwIfAborted();
          try {
            if (started.has(item) || !(await onDisk(item))) await save(item);
          } catch (error) {
            const name = String(/** @type {any} */ (error)?.name || "");
            // The folder itself is gone, full or forbidden: every other file would fail too.
            if (
              signal.aborted ||
              ["NotAllowedError", "QuotaExceededError", "NoModificationAllowedError"].includes(name)
            )
              throw error;
            const message = String(/** @type {any} */ (error)?.message || "");
            failed.set(
              item,
              /^Unexpected response: \d{3}$/.test(message) ? message : "unavailable",
            );
          }
          report();
          if (Date.now() - lastIndex > INDEX_INTERVAL_MS) await writeIndex();
        }
      };
      report();
      try {
        const workers = Math.min(4, Math.max(1, Number(state.settings.maxActiveDownloads) || 1));
        const results = await Promise.allSettled(Array.from({ length: workers }, worker));
        await writeIndex();
        const stopped = results.find((result) => result.status === "rejected");
        if (stopped) throw /** @type {PromiseRejectedResult} */ (stopped).reason;
        if (failed.size)
          throw new Error(
            i18n
              .t("folder.missing", "Saved {done} of {total}. Retry fetches the rest.")
              .replace("{done}", String(done.size))
              .replace("{total}", String(total)),
          );
        task.delivery = getDeliveryKind("picker");
        await folderStore.remove(job.peer);
      } finally {
        // A failed export may be started again from the chat as well as retried here.
        if (!task.pauseRequested) busy.delete(job.peer);
      }
    },
  });
};
