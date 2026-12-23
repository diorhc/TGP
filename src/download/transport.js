import { i18n } from "../i18n.js";
import { showNotificationIfEnabled } from "../notifications.js";
import {
  formatRemaining,
  getDeliveryKind,
  getExtensionFromMime,
  isValidMimeType,
  parseDownloadRange,
  shouldRetryDownloadError,
  strongTag,
  validResumeRecord,
} from "../pure.js";
import { downloadCompatibility } from "./compat.js";
import { opfsStaging, stagedCleanupDelay } from "./opfs.js";
import { progressFactory } from "./progress-ui.js";
import { resumeStorage } from "./resume-storage.js";

const MAX_STAGING_RESTART_BYTES = 128 * 1024 * 1024;
// Telegram's service worker answers one range request with at most 512 KiB, so a
// large file is hundreds of round trips. A few in flight at once roughly halve the
// time; bytes are still written strictly in order, so the sink always holds a
// contiguous prefix and pause, resume and OPFS staging keep working unchanged.
const SEGMENT_BYTES = 512 * 1024;
const PARALLEL_SEGMENTS = 4;
const SEGMENT_WINDOW = 16;
const LARGE_FILE_WARN_BYTES = 500 * 1024 * 1024;

/**
 * @typedef {{
 *   key: string,
 *   url: string,
 *   mediaKind: string,
 *   nextOffset: number,
 *   totalSize: number | null,
 *   mime?: string,
 *   etag?: string | null,
 *   chunks: BlobPart[],
 *   ranges?: number,
 * }} TelTransferPart
 */

/**
 * @param {TelTransferPart | null | undefined} part
 * @param {TelDownloadTask} task
 */
const sessionResumable = (part, task) =>
  Boolean(part) &&
  /** @type {TelTransferPart} */ (part).url === task.url &&
  /** @type {TelTransferPart} */ (part).mediaKind === task.mediaKind &&
  typeof (/** @type {TelTransferPart} */ (part).mime) === "string" &&
  Number.isSafeInteger(/** @type {TelTransferPart} */ (part).totalSize) &&
  /** @type {TelTransferPart} */ (part).nextOffset > 0 &&
  /** @type {TelTransferPart} */ (part).nextOffset <
    /** @type {number} */ (/** @type {TelTransferPart} */ (part).totalSize) &&
  /** @type {TelTransferPart} */ (part).chunks.reduce(
    (/** @type {number} */ size, /** @type {BlobPart} */ chunk) =>
      size + (chunk instanceof Blob ? chunk.size : Number.NaN),
    0,
  ) === /** @type {TelTransferPart} */ (part).nextOffset;

/**
 * Only Telegram's own media endpoints are known to serve bounded ranges well.
 * @param {TelDownloadTask} task
 * @param {TelTransferPart} part
 */
const parallelEligible = (task, part) => {
  if (part.totalSize === null || !part.mime || part.nextOffset <= 0) return false;
  if (part.totalSize - part.nextOffset <= 2 * SEGMENT_BYTES) return false;
  try {
    const url = new URL(task.url);
    return (
      url.origin === location.origin && /^\/[akz]\/(?:stream|progressive)\//.test(url.pathname)
    );
  } catch {
    return false;
  }
};

export const downloadTransport = (() => {
  /**
   * Fetch the rest of a file in bounded ranges, several at a time, and append
   * them to the sink in order.
   * @param {TelDownloadTask} task
   * @param {TelTransferPart} part
   * @param {FileSystemWritableFileStream | TelStagingWriter | null} writable
   * @param {{ budget?: number, onProgress?:(fraction:number)=>void, warnedLarge?: boolean, declaredSize?: number | null, restarted?: boolean }} memoryState
   */
  const readParallel = async (task, part, writable, memoryState) => {
    const signal = task.abortController?.signal;
    if (!signal) throw new Error("Missing task AbortController");
    signal.throwIfAborted();
    const total = /** @type {number} */ (part.totalSize);
    const controller = new AbortController();
    const abort = () => controller.abort(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    /** @type {Map<number, Uint8Array[]>} */
    const ready = new Map();
    let next = part.nextOffset;
    let written = part.nextOffset;
    /** @type {Promise<void>} */
    let chain = Promise.resolve();
    /** @type {Array<() => void>} */
    let waiters = [];
    const wake = () => {
      const list = waiters;
      waiters = [];
      for (const resolve of list) resolve();
    };
    const startedAt = Date.now();
    const startedBytes = written;
    let lastReport = 0;
    const report = () => {
      const now = Date.now();
      if (now - lastReport < 500 && written < total) return;
      lastReport = now;
      if (memoryState.onProgress) {
        memoryState.onProgress(written / total);
        return;
      }
      const elapsed = (now - startedAt) / 1000;
      const rate = elapsed > 0 ? (written - startedBytes) / elapsed : 0;
      const clock = elapsed >= 1 ? formatRemaining(total, written, rate) : "";
      progressFactory.update(
        task.id,
        task.fileName,
        Math.min(99, Math.floor((100 * written) / total)),
        `${rate ? ` (${(rate / (1024 * 1024)).toFixed(2)} MiB/s)` : ""}${clock ? ` · ~${clock}` : ""}`,
      );
    };
    const drain = async () => {
      while (ready.has(written)) {
        const pieces = /** @type {Uint8Array[]} */ (ready.get(written));
        ready.delete(written);
        let length = 0;
        for (const piece of pieces) {
          if (writable) await writable.write(/** @type {BufferSource} */ (piece));
          length += piece.byteLength;
        }
        if (!writable)
          part.chunks.push(new Blob(/** @type {BlobPart[]} */ (pieces), { type: part.mime }));
        written += length;
        part.nextOffset = written;
        report();
        wake();
      }
    };
    /** @param {number} offset */
    const fetchSegment = async (offset) => {
      const end = Math.min(total, offset + SEGMENT_BYTES) - 1;
      /** @type {Uint8Array[]} */
      const pieces = [];
      let position = offset;
      while (position <= end) {
        controller.signal.throwIfAborted();
        const timer = setTimeout(
          () => controller.abort(new DOMException("Download stalled", "TimeoutError")),
          45000,
        );
        try {
          const response = await fetch(task.url, {
            headers: { Range: `bytes=${position}-${end}` },
            signal: controller.signal,
            referrerPolicy: "no-referrer",
            redirect: "error",
          });
          if (response.status !== 206) {
            const error = /** @type {Error & { retryAfterMs?: number }} */ (
              new Error(`Unexpected response: ${response.status}`)
            );
            const retry = response.headers.get("Retry-After");
            if (retry && /^\d+$/.test(retry)) error.retryAfterMs = Number(retry) * 1000;
            throw error;
          }
          const mime = (response.headers.get("Content-Type") || "")
            .split(";")[0]
            .trim()
            .toLowerCase();
          if (mime !== part.mime) throw new Error("Media changed during download");
          const range = parseDownloadRange(response.headers.get("Content-Range"), position, total);
          const bytes = new Uint8Array(await response.arrayBuffer());
          if (bytes.byteLength !== range.length) throw new Error("Range length mismatch");
          const take = Math.min(bytes.byteLength, end - position + 1);
          if (take <= 0) throw new Error("Incomplete media response");
          pieces.push(bytes.subarray(0, take));
          position += take;
        } finally {
          clearTimeout(timer);
        }
      }
      return pieces;
    };
    const worker = async () => {
      while (next < total) {
        controller.signal.throwIfAborted();
        if (next - written >= SEGMENT_WINDOW * SEGMENT_BYTES) {
          await new Promise((resolve) => {
            waiters.push(() => resolve(undefined));
          });
          continue;
        }
        const offset = next;
        next = Math.min(total, next + SEGMENT_BYTES);
        ready.set(offset, await fetchSegment(offset));
        chain = chain.then(drain);
        await chain;
      }
    };
    try {
      const results = await Promise.allSettled(
        Array.from({ length: PARALLEL_SEGMENTS }, () =>
          worker().catch((error) => {
            controller.abort(controller.signal.reason || error);
            wake();
            throw error;
          }),
        ),
      );
      await chain.catch(() => {});
      const failed = results.find((result) => result.status === "rejected");
      if (failed)
        throw controller.signal.reason || /** @type {PromiseRejectedResult} */ (failed).reason;
      if (written !== total) throw new Error("Incomplete media response");
      part.ranges = (part.ranges || 0) + 1;
    } finally {
      signal.removeEventListener("abort", abort);
      ready.clear();
    }
  };

  /**
   * @param {TelDownloadTask} task
   * @param {TelTransferPart} part
   * @param {FileSystemWritableFileStream | TelStagingWriter | null} writable
   * @param {{ warnedLarge: boolean, declaredSize: number | null, restarted: boolean, budget?: number, onProgress?:(fraction:number)=>void }} memoryState
   * @param {(() => Promise<TelStagingWriter | null>) | null} [promoteToOpfs]
   */
  const readPart = async (task, part, writable, memoryState, promoteToOpfs = null) => {
    const abortController = task.abortController;
    if (!abortController) throw new Error("Missing task AbortController");
    const signal = abortController.signal;
    const controller = new AbortController();
    const abort = () => controller.abort(signal.reason);
    signal.throwIfAborted();
    signal.addEventListener("abort", abort, { once: true });
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    const renew = () => {
      clearTimeout(timer);
      timer = setTimeout(
        () => controller.abort(new DOMException("Download stalled", "TimeoutError")),
        45000,
      );
    };
    /** @type {ReadableStreamDefaultReader<Uint8Array> | undefined} */
    let reader;
    let flush = () => {};
    try {
      const offset = part.nextOffset;
      /** @type {Record<string, string>} */
      const headers = {};
      if (task.url.startsWith("https:") && (task.mediaKind !== "image" || offset)) {
        headers.Range = `bytes=${offset}-`;
        if (offset && part.etag) headers["If-Range"] = part.etag;
      }
      renew();
      const response = await fetch(task.url, {
        headers,
        signal: controller.signal,
        referrerPolicy: "no-referrer",
        redirect: "error",
      });
      clearTimeout(timer);
      controller.signal.throwIfAborted();
      if (![200, 206].includes(response.status)) {
        const error = /** @type {Error & { retryAfterMs?: number }} */ (
          new Error(`Unexpected response: ${response.status}`)
        );
        const retry = response.headers.get("Retry-After");
        if (retry) {
          error.retryAfterMs = /^\d+$/.test(retry)
            ? Number(retry) * 1000
            : Date.parse(retry) - Date.now();
        }
        throw error;
      }
      const mime = (response.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
      if (!isValidMimeType(mime, task.mediaKind)) throw new Error("Unexpected media type");
      const rangeHeader = response.headers.get("Content-Range");
      const etag = response.headers.get("ETag");
      const length = response.headers.get("Content-Length");
      const encoded = (response.headers.get("Content-Encoding") || "identity") !== "identity";
      /** @type {number | null} */
      let expected = null;
      /** @type {number | null} */
      let total = null;
      let base = offset;
      if (length !== null && !/^\d+$/.test(length)) throw new Error("Invalid Content-Length");
      if (response.status === 206) {
        const range = parseDownloadRange(rangeHeader, offset, part.totalSize);
        if (encoded || (length !== null && Number(length) !== range.length)) {
          throw new Error("Range length mismatch");
        }
        if (offset && (part.mime !== mime || (part.etag && etag !== part.etag))) {
          throw new Error("Media changed during download");
        }
        expected = range.length;
        total = range.size;
      } else {
        if (rangeHeader !== null) throw new Error("Unexpected Content-Range");
        if (length !== null && !encoded) {
          expected = Number(length);
          if (!Number.isSafeInteger(expected) || expected <= 0) {
            throw new Error("Invalid Content-Length");
          }
          total = expected;
        }
        if (offset && writable && "truncate" in writable) {
          await writable.truncate(0);
          await writable.seek(0);
        }
        // A server that ignored the range starts over, so the buffered prefix is stale.
        if (offset && !writable) part.chunks.length = 0;
        base = 0;
        part.nextOffset = 0;
      }

      if (
        !writable &&
        base === 0 &&
        typeof promoteToOpfs === "function" &&
        (total === null || total > MAX_STAGING_RESTART_BYTES)
      ) {
        const opfs = await promoteToOpfs();
        if (opfs) writable = opfs;
      }

      memoryState.declaredSize = total;
      /** @param {number | null} size */
      const checkMemory = (size) => {
        if (size === null) return;
        if (memoryState.budget !== undefined && size > memoryState.budget)
          throw new Error(i18n.t("selection.zipLimit", "ZIP limit exceeded. Choose fewer files."));
        if (memoryState.restarted && size > MAX_STAGING_RESTART_BYTES)
          throw new Error("Memory retry limit exceeded");
        if (!writable && !memoryState.warnedLarge && size > LARGE_FILE_WARN_BYTES) {
          memoryState.warnedLarge = true;
          showNotificationIfEnabled(
            i18n.t(
              "notification.largeFileMemory",
              "Large file (>500 MiB): buffering in memory because direct storage is unavailable.",
            ),
            "warning",
            5000,
          );
        }
      };
      checkMemory(total);
      const extension = getExtensionFromMime(mime, task.defaultExtension);
      // A document is served as an opaque stream: its own name is the only good one.
      if (task.mediaKind !== "document")
        task.fileName = task.fileName.replace(/\.[^.]+$/, `.${extension}`);
      // Keep the resume point valid after every chunk so a pause mid-response can continue.
      part.totalSize = total ?? part.totalSize;
      part.mime = mime;
      if (strongTag(etag)) part.etag = etag;
      let received = 0;
      if (!base) {
        task.lastProgressTime = Date.now();
        task.lastProgressBytes = 0;
      }
      /** @param {number} loaded */
      const remainingText = (loaded) => {
        const startedAt = task.progressStartTime ?? Date.now();
        const startedBytes = task.progressStartBytes ?? 0;
        const elapsed = (Date.now() - startedAt) / 1000;
        if (elapsed < 1) return "";
        const clock = formatRemaining(total, loaded, (loaded - startedBytes) / elapsed);
        return clock ? ` · ~${clock}` : "";
      };
      /** @type {BlobPart[]} */
      let pieces = [];
      flush = () => {
        if (!pieces.length) return;
        part.chunks.push(new Blob(pieces, mime ? { type: mime } : undefined));
        pieces = [];
      };
      // A pause aborts the response mid-flight; flush first so no byte is lost.
      signal.addEventListener("abort", flush, { once: true });
      const progress = (force = false) => {
        const loaded = base + received;
        const now = Date.now();
        const prevTime = task.lastProgressTime ?? now;
        const prevBytes = task.lastProgressBytes ?? 0;
        const delta = now - prevTime;
        if (delta < 500 && !force) return;
        const speed =
          delta >= 500 ? ((loaded - prevBytes) / (1024 * 1024) / (delta / 1000)).toFixed(2) : "";
        if (memoryState.onProgress) {
          memoryState.onProgress(total ? loaded / total : 0);
          task.lastProgressTime = now;
          task.lastProgressBytes = loaded;
          return;
        }
        progressFactory.update(
          task.id,
          task.fileName,
          total ? Math.min(99, Math.floor((100 * loaded) / total)) : 0,
          `${speed ? ` (${speed} MiB/s)` : ""}${remainingText(loaded)}`,
        );
        task.lastProgressTime = now;
        task.lastProgressBytes = loaded;
      };
      reader = response.body?.getReader?.();
      if (!reader) throw new Error("Empty media response");
      while (true) {
        controller.signal.throwIfAborted();
        renew();
        const { done, value } = await reader.read();
        clearTimeout(timer);
        controller.signal.throwIfAborted();
        if (done) break;
        if (!value) continue;
        received += value.byteLength;
        checkMemory(base + received);
        if (expected !== null && received > expected) throw new Error("Excess media bytes");
        if (writable) {
          await writable.write(/** @type {BufferSource} */ (value));
          // The sink holds every byte up to here, so a pause can continue from it.
          part.nextOffset = base + received;
        } else {
          pieces.push(/** @type {BlobPart} */ (value));
          part.nextOffset = base + received;
          if (pieces.length >= 256) flush();
        }
        progress();
      }
      if (!received || (expected !== null && received !== expected)) {
        throw new Error("Incomplete media response");
      }
      progress(total === null || base + received === total);
      flush();
      part.nextOffset = base + received;
      part.totalSize = total ?? received;
      part.mime = mime;
      part.ranges = (part.ranges || 0) + 1;
    } catch (error) {
      const errName = error && typeof error === "object" && "name" in error ? error.name : "";
      const reason =
        controller.signal.reason ||
        (task.url.startsWith("blob:") && errName === "TypeError"
          ? new Error(i18n.t("notification.streamBlobUnsupported", "Stream unavailable"))
          : error);
      controller.abort();
      // Bytes received before a dropped connection stay valid for the next attempt.
      flush();
      try {
        await reader?.cancel();
      } catch {}
      throw reason;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      reader?.releaseLock();
    }
  };

  /**
   * @param {TelDownloadTask} task
   * @param {boolean} [restarted]
   * @returns {Promise<void>}
   */
  const executeQueuedDownload = async (task, restarted = false) => {
    const abortController = task.abortController;
    if (!abortController) throw new Error("Missing task AbortController");
    const signal = abortController.signal;
    // A paused task hands back its open sink, so resuming appends instead of starting over.
    const carried = task.pausedSink || null;
    task.pausedSink = null;
    /** @type {FileSystemWritableFileStream | TelStagingWriter | null} */
    let writable = carried?.writable || null;
    /** @type {TelStagingWriter | null} */
    let opfsWriter = carried?.opfsWriter || null;
    /** @type {{ warnedLarge: boolean, declaredSize: number | null, restarted: boolean, onProgress?: (fraction: number) => void }} */
    const memoryState = {
      warnedLarge: false,
      declaredSize: null,
      restarted,
      onProgress: task.onProgress,
    };
    const persistable =
      !task.handle &&
      task.url.startsWith("https:") &&
      (task.mediaKind === "video" || task.mediaKind === "audio");
    // Bytes kept in memory by a pause in this page session. Telegram's media
    // endpoints send no ETag, so the strong-validator rule for persisted
    // checkpoints would always discard them; Content-Range and the MIME type
    // are still checked against them when the transfer continues.
    const session =
      !carried && !restarted && sessionResumable(task.resumeState, task)
        ? /** @type {TelTransferPart} */ (task.resumeState)
        : null;
    const stored =
      persistable && !restarted && !carried && !session
        ? /** @type {TelTransferPart | null} */ (task.resumeState) ||
          (await resumeStorage.load(task.resumeKey))
        : null;
    /** @type {TelTransferPart} */
    const part = carried
      ? carried.part
      : session
        ? session
        : stored &&
            validResumeRecord(stored, location.href) &&
            stored.url === task.url &&
            stored.mediaKind === task.mediaKind
          ? stored
          : {
              key: task.resumeKey,
              url: task.url,
              mediaKind: task.mediaKind,
              nextOffset: 0,
              totalSize: null,
              chunks: [],
            };
    let lastCheckpoint = part.nextOffset;
    task.lastProgressBytes = part.nextOffset;
    task.lastProgressTime = Date.now();
    task.progressStartBytes = part.nextOffset;
    task.progressStartTime = Date.now();
    let handingOff = false;
    const shouldUseResumeCache =
      persistable && resumeStorage.isEnabled() && resumeStorage.isSupported();
    const canStageToOpfs =
      !task.handle &&
      !stored &&
      !restarted &&
      task.mediaKind !== "image" &&
      downloadCompatibility.resolveStrategy(task.strategy) !== "picker";
    const promoteToOpfs = async () => {
      if (opfsWriter || !canStageToOpfs) return opfsWriter;
      opfsWriter = await opfsStaging.createStagingFile(task.id);
      if (opfsWriter) writable = opfsWriter;
      return opfsWriter;
    };
    const getOpfsWriter = () => opfsWriter;
    try {
      signal.throwIfAborted();
      if (writable) {
        // Continue in the sink kept by a pause.
      } else if (task.handle) {
        writable = await task.handle.createWritable();
      } else if (canStageToOpfs && !shouldUseResumeCache && !session) {
        await promoteToOpfs();
      }

      do {
        if (parallelEligible(task, part)) await readParallel(task, part, writable, memoryState);
        else await readPart(task, part, writable, memoryState, promoteToOpfs);
        signal.throwIfAborted();
        if (
          persistable &&
          !getOpfsWriter() &&
          part.etag &&
          part.totalSize !== null &&
          part.nextOffset < part.totalSize &&
          part.chunks.length <= 4096
        ) {
          task.resumeState = part;
          if (
            part.nextOffset <= 128 * 1024 * 1024 &&
            (!lastCheckpoint || part.nextOffset - lastCheckpoint >= 8388608)
          ) {
            await resumeStorage.save({ ...part, updatedAt: Date.now() });
            lastCheckpoint = part.nextOffset;
          }
        }
      } while (part.totalSize === null || part.nextOffset < part.totalSize);
      signal.throwIfAborted();
      task.resumeState = null;

      const activeOpfs = getOpfsWriter();
      if (activeOpfs) {
        const stagedFile = await activeOpfs.finalize();
        if (stagedFile.size !== part.totalSize) throw new Error("Final file size mismatch");
        signal.throwIfAborted();
        handingOff = true;
        const media = stagedFile.slice(0, stagedFile.size, part.mime);
        const saved = await downloadCompatibility.saveBlob(
          media,
          task.fileName,
          task.strategy,
          signal,
        );
        task.delivery = getDeliveryKind(saved);
        task.committing = true;
        writable = null;
        setTimeout(() => void activeOpfs.cleanup(), stagedCleanupDelay(stagedFile.size));
      } else if (writable) {
        task.committing = true;
        await /** @type {FileSystemWritableFileStream} */ (writable).close();
        writable = null;
        task.delivery = getDeliveryKind("picker");
      } else {
        const output = new Blob(part.chunks, { type: part.mime });
        if (output.size !== part.totalSize) throw new Error("Final file size mismatch");
        const saved = await downloadCompatibility.saveBlob(
          output,
          task.fileName,
          task.strategy,
          signal,
        );
        task.delivery = getDeliveryKind(saved);
        task.committing = true;
      }
      if (persistable || task.handle) await resumeStorage.remove(task.resumeKey);
    } catch (error) {
      // A dropped connection keeps its bytes exactly like a pause does, so the retry
      // continues instead of fetching a large file from the start.
      const keepBytes =
        !handingOff &&
        !task.committing &&
        (task.pauseRequested || (!signal.aborted && shouldRetryDownloadError(error)));
      if (keepBytes && writable) {
        task.pausedSink = { writable, opfsWriter, part };
        throw error;
      }
      task.committing = false;
      if (writable) {
        try {
          await writable.abort();
        } catch {}
      }
      // The sink was never used, so the parts in memory stay valid.
      if (keepBytes && !writable) {
        task.resumeState = part;
        if (persistable) {
          try {
            await resumeStorage.save({ ...part, updatedAt: Date.now() });
          } catch {}
        }
        throw error;
      }
      const errName =
        error && typeof error === "object" && "name" in error ? String(error.name) : "";
      if (
        opfsWriter &&
        !handingOff &&
        !signal.aborted &&
        !restarted &&
        ["QuotaExceededError", "NotSupportedError"].includes(errName) &&
        memoryState.declaredSize !== null &&
        memoryState.declaredSize > 0 &&
        memoryState.declaredSize <= MAX_STAGING_RESTART_BYTES
      ) {
        // Retry from byte zero only once, never after calling a save API.
        task.resumeState = null;
        return executeQueuedDownload(task, true);
      }
      if (signal.aborted || !shouldRetryDownloadError(error)) {
        task.resumeState = null;
        if (persistable) await resumeStorage.remove(task.resumeKey);
      }
      throw error;
    }
  };

  // Share all transport checks with single-file saves. No partial handoff for archives.
  /**
   * @param {TelDownloadTask} task
   * @param {number} budget
   * @param {(fraction:number)=>void} onProgress
   */
  const readArchiveEntry = async (task, budget, onProgress) => {
    /** @type {TelTransferPart} */
    const part = {
      key: "",
      url: task.url,
      mediaKind: task.mediaKind,
      nextOffset: 0,
      totalSize: null,
      chunks: [],
    };
    const memory = { warnedLarge: false, declaredSize: null, restarted: false, budget, onProgress };
    do {
      if (parallelEligible(task, part)) await readParallel(task, part, null, memory);
      else await readPart(task, part, null, memory);
      task.abortController?.signal.throwIfAborted();
      if (part.chunks.length > 4096) throw new Error("Too many media ranges");
    } while (part.totalSize === null || part.nextOffset < part.totalSize);
    const output = new Blob(part.chunks, { type: part.mime });
    if (output.size !== part.totalSize) throw new Error("Final file size mismatch");
    return output;
  };
  /**
   * Stream one archive entry into a caller-provided sink without keeping the file
   * in memory. `open` receives the verified MIME type before the first byte.
   * @param {TelDownloadTask} task
   * @param {(mime: string) => Promise<{ write: (bytes: Uint8Array) => Promise<void> }>} open
   * @param {number} budget
   * @param {(fraction:number)=>void} onProgress
   */
  const streamArchiveEntry = async (task, open, budget, onProgress) => {
    /** @type {TelTransferPart} */
    const part = {
      key: "",
      url: task.url,
      mediaKind: task.mediaKind,
      nextOffset: 0,
      totalSize: null,
      chunks: [],
    };
    /** @type {{ write: (bytes: Uint8Array) => Promise<void> } | null} */
    let sink = null;
    // A server that ignores Range halfway would need the written prefix undone;
    // an archive entry cannot be rewound, so that entry fails instead.
    const writable = /** @type {TelStagingWriter} */ (
      /** @type {unknown} */ ({
        async write(/** @type {Uint8Array} */ bytes) {
          if (!sink) sink = await open(String(part.mime || ""));
          await sink.write(bytes);
        },
        async truncate() {
          throw new Error("Range ignored during archive entry");
        },
        async seek() {
          throw new Error("Range ignored during archive entry");
        },
      })
    );
    const memory = { warnedLarge: true, declaredSize: null, restarted: false, budget, onProgress };
    do {
      if (parallelEligible(task, part)) await readParallel(task, part, writable, memory);
      else await readPart(task, part, writable, memory);
      task.abortController?.signal.throwIfAborted();
    } while (part.totalSize === null || part.nextOffset < part.totalSize);
    if (!sink) throw new Error("Empty media response");
    return { mime: String(part.mime || ""), size: /** @type {number} */ (part.totalSize) };
  };
  return { executeQueuedDownload, readArchiveEntry, streamArchiveEntry };
})();
