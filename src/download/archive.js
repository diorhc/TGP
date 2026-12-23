// Local ZIP32 STORE writer. Fixed ASCII paths, no untrusted file names, no remote libraries.
// Payloads are already compressed media. One input buffer is hashed at a time.
import { randomId } from "../dom.js";
import { i18n } from "../i18n.js";
import { showNotification } from "../notifications.js";
import {
  getDeliveryKind,
  getExtensionFromMime,
  normalizeMediaUrl,
  shouldRetryDownloadError,
} from "../pure.js";
import { MAX_RETRIES, RETRY_DELAY_BASE } from "../state.js";
import { downloadCompatibility } from "./compat.js";
import { createCrc32, createSha256 } from "./hash.js";
import { opfsStaging, stagedCleanupDelay } from "./opfs.js";
import { progressFactory } from "./progress-ui.js";
import { queueManager } from "./queue.js";
import { downloadTransport } from "./transport.js";

// Without OPFS the whole archive lives in memory. With OPFS every entry streams
// to disk while CRC-32 and SHA-256 are computed on the fly, so the only cap is
// the ZIP32 format limit.
const MAX_MEMORY_BYTES = 128 * 1024 * 1024;
const MAX_STAGED_BYTES = 0xffffffff - 64 * 1024 * 1024;
export const MAX_ARCHIVE_FILES = 250;

/** @param {number} ms @param {AbortSignal} signal */
const pauseFor = (ms, signal) =>
  new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve(undefined);
    }, ms);
    signal.addEventListener("abort", stop, { once: true });
  });

/**
 * A dropped connection repeats one file, not the whole archive.
 * @template T
 * @param {() => Promise<T>} work
 * @param {AbortSignal} signal
 */
const withRetries = async (work, signal) => {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      if (signal.aborted || attempt > MAX_RETRIES || !shouldRetryDownloadError(error)) throw error;
      await pauseFor(RETRY_DELAY_BASE * 2 ** (attempt - 1), signal);
    }
  }
};

/** @param {Uint8Array} bytes @param {AbortSignal} signal */
async function crc32(bytes, signal) {
  const crc = createCrc32();
  for (let i = 0; i < bytes.length; ) {
    const end = Math.min(bytes.length, i + 2097152);
    crc.update(bytes.subarray(i, end));
    i = end;
    if (i < bytes.length) await new Promise((resolve) => setTimeout(resolve, 0));
    signal.throwIfAborted();
  }
  return crc.digest();
}

/** @param {Uint8Array<ArrayBuffer>} name @param {number} crc @param {number} size */
function localHeader(name, crc, size) {
  const header = new Uint8Array(30 + name.length);
  const view = new DataView(header.buffer);
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, 20, true);
  view.setUint16(12, 33, true); // 1980-01-01, no original time in directory
  view.setUint32(14, crc, true);
  view.setUint32(18, size, true);
  view.setUint32(22, size, true);
  view.setUint16(26, name.length, true);
  header.set(name, 30);
  return header;
}

/** @param {Uint8Array} header @param {Uint8Array<ArrayBuffer>} name @param {number} at */
function centralEntry(header, name, at) {
  const entry = new Uint8Array(46 + name.length);
  const record = new DataView(entry.buffer);
  record.setUint32(0, 0x02014b50, true);
  record.setUint16(4, 20, true);
  entry.set(header.subarray(4, 30), 6);
  record.setUint32(42, at, true);
  entry.set(name, 46);
  return entry;
}

/** @param {AbortSignal} signal @param {TelStagingWriter | null} [sink] */
function zipWriter(signal, sink = null) {
  /** @type {BlobPart[]} */
  const data = [];
  /** @type {Uint8Array<ArrayBuffer>[]} */
  const directory = [];
  let offset = 0;
  let unfinished = false;
  /** @param {BlobPart} chunk */
  const write = async (chunk) => {
    if (sink) await sink.write(/** @type {BufferSource} */ (chunk));
    else data.push(chunk);
  };
  return {
    /** @param {string} path @param {Uint8Array<ArrayBuffer>} bytes */
    async add(path, bytes) {
      if (sink && unfinished) {
        await sink.truncate(offset);
        await sink.seek(offset);
        unfinished = false;
      }
      const name = new TextEncoder().encode(path);
      if (offset + 30 + name.length + bytes.byteLength > 0xffffffff)
        throw new Error(i18n.t("selection.zipLimit", "ZIP limit exceeded. Choose fewer files."));
      const crc = await crc32(bytes, signal);
      const header = localHeader(name, crc, bytes.byteLength);
      directory.push(centralEntry(header, name, offset));
      signal.throwIfAborted();
      await write(header);
      await write(new Blob([bytes]));
      offset += header.length + bytes.length;
    },
    /**
     * Stream an entry into the staged sink: write a provisional header, append the
     * bytes while hashing them, then patch CRC and sizes into the header in place.
     * @param {(mime: string) => string} nameFor
     * @param {(open: (mime: string) => Promise<{ write: (bytes: Uint8Array) => Promise<void> }>) => Promise<unknown>} produce
     */
    async addStream(nameFor, produce) {
      if (!sink) throw new Error("Streaming needs a staged archive");
      const staged = sink;
      const start = offset;
      if (unfinished) {
        // Drop what a failed attempt at this entry left behind.
        await staged.truncate(start);
        await staged.seek(start);
      }
      unfinished = true;
      /** @type {Uint8Array<ArrayBuffer> | null} */
      let name = null;
      const crc = createCrc32();
      const sha = createSha256();
      let size = 0;
      let path = "";
      let mime = "";
      await produce(async (type) => {
        mime = type;
        path = nameFor(type);
        name = new TextEncoder().encode(path);
        await staged.write(localHeader(name, 0, 0));
        return {
          async write(bytes) {
            signal.throwIfAborted();
            if (
              start + 30 + /** @type {Uint8Array} */ (name).length + size + bytes.byteLength >
              0xffffffff
            )
              throw new Error(
                i18n.t("selection.zipLimit", "ZIP limit exceeded. Choose fewer files."),
              );
            crc.update(bytes);
            sha.update(bytes);
            size += bytes.byteLength;
            await staged.write(/** @type {BufferSource} */ (bytes));
          },
        };
      });
      if (!name || !size) throw new Error("Empty media response");
      const header = localHeader(name, crc.digest(), size);
      await staged.seek(start);
      await staged.write(header);
      offset = start + header.length + size;
      await staged.seek(offset);
      unfinished = false;
      directory.push(centralEntry(header, name, start));
      return { name: path, bytes: size, mime, sha256: sha.hex() };
    },
    async finish() {
      const tail = new Uint8Array(22);
      const view = new DataView(tail.buffer);
      view.setUint32(0, 0x06054b50, true);
      view.setUint16(8, directory.length, true);
      view.setUint16(10, directory.length, true);
      view.setUint32(
        12,
        directory.reduce((sum, e) => sum + e.length, 0),
        true,
      );
      view.setUint32(16, offset, true);
      if (sink) {
        for (const entry of directory) await sink.write(entry);
        await sink.write(tail);
        return sink.finalize();
      }
      return new Blob([...data, ...directory, tail], { type: "application/zip" });
    },
  };
}

/**
 * @param {Map<string, TelMediaHandler>} files
 * @param {()=>void} release
 * @param {()=>void} [onComplete]
 * @param {string} [label] Tells apart archives created together, such as "1of2".
 * @param {Map<string, string>} [names] Only the extension of a document is taken from here.
 */
export const enqueueArchive = (files, release, onComplete, label = "", names = new Map()) => {
  const items = Array.from(files);
  if (!items.length || items.length > MAX_ARCHIVE_FILES)
    throw new Error(i18n.t("selection.zipLimit", "ZIP limit exceeded. Choose fewer files."));
  const id = randomId("zip");
  const fileName = `TelegramPlus-${new Date().toISOString().replace(/[:.]/g, "-")}${label ? `-${label}` : ""}.zip`;
  return queueManager.enqueue({
    id,
    release,
    url: id,
    handle: null,
    strategy: "browser",
    fileName,
    mediaKind: "zip",
    defaultExtension: "zip",
    resumeKey: "",
    onComplete,
    status: "queued",
    retryCount: 0,
    async execute(task) {
      const signal = task.abortController?.signal;
      if (!signal) throw new Error("Missing archive signal");
      // Stream the archive into OPFS when the browser provides it, so the finished
      // ZIP lives on disk instead of a second copy in memory.
      /** @type {TelStagingWriter | null} */
      let sink = null;
      try {
        sink = await opfsStaging.createStagingFile(task.id);
      } catch {
        sink = null;
      }
      const zip = zipWriter(signal, sink);
      const manifest = [];
      /** @type {Array<{ position: number, reason: string }>} */
      const skipped = [];
      /** @param {string} mime @param {string} url */
      const entryName = (mime, url) => {
        const own = /\.([a-z0-9]{1,10})$/i.exec(names.get(url) || "")?.[1].toLowerCase();
        const extension = getExtensionFromMime(mime, own || "bin");
        return `${String(manifest.length + 1).padStart(3, "0")}.${extension}`;
      };
      /**
       * A file Telegram no longer gives out must not cost the user the other 200.
       * Limits, a full disk and cancelling still stop the archive.
       * @param {unknown} error @param {number} position
       */
      const skip = (error, position) => {
        const message = String(/** @type {any} */ (error)?.message || "");
        const missing =
          /^Unexpected response: \d{3}$/.test(message) ||
          message === "Unexpected media type" ||
          shouldRetryDownloadError(/** @type {TelErrorLike} */ (error));
        if (signal.aborted || !missing) throw error;
        skipped.push({
          position: position + 1,
          reason: /^Unexpected response/.test(message) ? message : "unavailable",
        });
      };
      let budget = sink ? MAX_STAGED_BYTES : MAX_MEMORY_BYTES;
      try {
        for (const [i, [url, handler]] of items.entries()) {
          signal.throwIfAborted();
          if (normalizeMediaUrl(url, location.href) !== url) throw new Error("Invalid media URL");
          const mediaKind =
            handler === "downloadVideo"
              ? "video"
              : handler === "downloadAudio"
                ? "audio"
                : handler === "downloadDocument"
                  ? "document"
                  : "image";
          const progress = (/** @type {number} */ fraction) =>
            progressFactory.update(
              id,
              fileName,
              Math.min(99, Math.floor((100 * (i + fraction)) / items.length)),
              ` · ${i + 1}/${items.length}`,
            );
          progress(0);
          const entryTask = { ...task, url, mediaKind, defaultExtension: "bin" };
          if (sink) {
            const entry = await withRetries(
              () =>
                zip.addStream(
                  (mime) => entryName(mime, url),
                  (open) => downloadTransport.streamArchiveEntry(entryTask, open, budget, progress),
                ),
              signal,
            ).catch((error) => skip(error, i));
            if (!entry) continue;
            budget -= entry.bytes;
            manifest.push(entry);
            continue;
          }
          const file = await withRetries(
            () => downloadTransport.readArchiveEntry(entryTask, budget, progress),
            signal,
          ).catch((error) => skip(error, i));
          if (!file) continue;
          budget -= file.size;
          const name = entryName(file.type, url);
          const bytes = new Uint8Array(await file.arrayBuffer());
          signal.throwIfAborted();
          const hash = await crypto.subtle.digest("SHA-256", bytes);
          const sha256 = Array.from(new Uint8Array(hash), (x) =>
            x.toString(16).padStart(2, "0"),
          ).join("");
          await zip.add(name, bytes);
          manifest.push({ name, bytes: file.size, mime: file.type, sha256 });
        }
        if (!manifest.length)
          throw new Error(i18n.t("notification.downloadFailed", "Download failed"));
        await zip.add(
          "manifest.json",
          new TextEncoder().encode(
            JSON.stringify(
              { version: 1, files: manifest, ...(skipped.length ? { skipped } : {}) },
              null,
              2,
            ),
          ),
        );
        signal.throwIfAborted();
        const output = await zip.finish();
        const saved = await downloadCompatibility.saveBlob(output, fileName, "browser", signal);
        task.delivery = getDeliveryKind(saved);
        task.committing = true;
        if (skipped.length)
          showNotification(
            i18n
              .t("selection.zipSkipped", "ZIP saved without {count} unavailable file(s)")
              .replace("{count}", String(skipped.length)),
            "warning",
            8000,
          );
        if (sink) setTimeout(() => void sink?.cleanup(), stagedCleanupDelay(output.size));
      } catch (error) {
        // Cancelling or failing must not leave a staged archive behind.
        if (sink) {
          try {
            await sink.abort();
          } catch {}
        }
        throw error;
      }
    },
  });
};
