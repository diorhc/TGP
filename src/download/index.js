import { randomId } from "../dom.js";
import { i18n } from "../i18n.js";
import { confirmNotch } from "../notifications.js";
import {
  applyFileNameTemplate,
  extractFileName,
  hashCode,
  makeUniqueFileName,
  mediaIdentity,
  normalizeMediaUrl,
  resumeRecordKey,
  sanitizeFileName,
} from "../pure.js";
import { state } from "../state.js";
import { downloadCompatibility } from "./compat.js";
import { queueManager } from "./queue.js";
import { resumeStorage } from "./resume-storage.js";
import { captureStreamedVideo } from "./stream-capture.js";
import { downloadTransport } from "./transport.js";

export const downloadsModule = (() => {
  const FILE_NAME_HISTORY_KEY = "tel_file_names";
  const FILE_NAME_HISTORY_LIMIT = 200;
  /** @type {Set<string>} */
  const sessionNames = new Set();
  /** @type {Map<string, number>} */
  const batchCounters = new Map();
  let unnamedCounter = 0;
  const DOWNLOADED_KEY = "tel_media_seen";
  const DOWNLOADED_LIMIT = 5000;
  /** @type {Set<string>} identities finished in this page session */
  const downloadedThisSession = new Set();

  /** Stored as hashes, so the list does not reveal which files were saved. */
  const storedDownloads = () => {
    if (!state.settings.rememberFileNames) return new Set();
    try {
      const parsed = JSON.parse(localStorage.getItem(DOWNLOADED_KEY) || "[]");
      return new Set(
        Array.isArray(parsed) ? parsed.filter((item) => typeof item === "string") : [],
      );
    } catch {
      return new Set();
    }
  };

  /** @param {string} url */
  const identityHash = (url) => {
    const identity = mediaIdentity(url);
    return identity ? hashCode(identity).toString(36) : "";
  };

  /** @param {string} url */
  const markDownloaded = (url) => {
    const key = identityHash(url);
    if (!key) return;
    downloadedThisSession.add(key);
    if (!state.settings.rememberFileNames) return;
    try {
      const keys = storedDownloads();
      keys.delete(key);
      keys.add(key);
      localStorage.setItem(DOWNLOADED_KEY, JSON.stringify([...keys].slice(-DOWNLOADED_LIMIT)));
    } catch {}
  };

  /** @param {string} url */
  const wasDownloaded = (url) => {
    const key = identityHash(url);
    if (!key) return false;
    return downloadedThisSession.has(key) || storedDownloads().has(key);
  };

  /** @returns {Set<string>} lower-cased names already in use */
  const usedFileNames = () => {
    const used = new Set(sessionNames);
    if (!state.settings.rememberFileNames) return used;
    try {
      const raw = localStorage.getItem(FILE_NAME_HISTORY_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      if (Array.isArray(parsed))
        for (const name of parsed) if (typeof name === "string") used.add(name.toLowerCase());
    } catch {}
    return used;
  };

  /** @param {string} name */
  const rememberFileName = (name) => {
    const key = name.toLowerCase();
    sessionNames.add(key);
    if (!state.settings.rememberFileNames) return;
    try {
      const names = usedFileNames();
      names.delete(key);
      names.add(key);
      localStorage.setItem(
        FILE_NAME_HISTORY_KEY,
        JSON.stringify(Array.from(names).slice(-FILE_NAME_HISTORY_LIMIT)),
      );
    } catch {}
  };

  /** @param {string} name A name reserved for a save that never started. */
  const forgetFileName = (name) => {
    const key = name.toLowerCase();
    sessionNames.delete(key);
    if (!state.settings.rememberFileNames) return;
    try {
      const raw = localStorage.getItem(FILE_NAME_HISTORY_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(parsed)) return;
      localStorage.setItem(
        FILE_NAME_HISTORY_KEY,
        JSON.stringify(parsed.filter((item) => item !== key)),
      );
    } catch {}
  };

  const clearFileNameHistory = () => {
    sessionNames.clear();
    downloadedThisSession.clear();
    try {
      localStorage.removeItem(DOWNLOADED_KEY);
      localStorage.removeItem(FILE_NAME_HISTORY_KEY);
    } catch {}
  };

  /** @param {string | undefined} batchId */
  const nextFileIndex = (batchId) => {
    if (!batchId) {
      unnamedCounter += 1;
      return unnamedCounter;
    }
    const index = (batchCounters.get(batchId) || 0) + 1;
    batchCounters.set(batchId, index);
    return index;
  };

  /**
   * @param {string} url
   * @param {string} defaultExtension
   * @param {string | undefined} batchId
   * @param {string} [hint] A name Telegram itself gave the file.
   */
  const nextFileName = (url, defaultExtension, batchId, hint) => {
    const suggested = hint
      ? sanitizeFileName(hint, defaultExtension)
      : extractFileName(url, defaultExtension);
    const parts = suggested.match(/^(.+)\.([a-z0-9]{1,10})$/i);
    const base = parts?.[1] || suggested;
    const extension = parts?.[2] || defaultExtension;
    const template = state.settings.fileNameTemplate || "{name}";
    const expanded = applyFileNameTemplate(template, {
      base,
      extension,
      index: nextFileIndex(batchId),
      now: new Date(),
      chat: /\{chat\}/i.test(template) ? currentChatTitle() : "",
    });
    const unique = makeUniqueFileName(expanded, usedFileNames());
    rememberFileName(unique);
    return unique;
  };
  const currentChatTitle = () =>
    (
      document.querySelector(
        "#column-center .chat-info .peer-title,#MiddleColumn .ChatInfo .fullName,#MiddleColumn .ChatInfo h3",
      )?.textContent || ""
    ).trim();

  /** @param {string} url */
  const requireDownloadUrl = (url) => {
    const safe = normalizeMediaUrl(url, location.href);
    if (!safe) throw new Error("Invalid media URL");
    return safe;
  };

  /** @type {Record<string, { defaultExtension: string }>} */
  const mediaDefaults = {
    video: { defaultExtension: "mp4" },
    audio: { defaultExtension: "ogg" },
    image: { defaultExtension: "jpg" },
    gif: { defaultExtension: "gif" },
    sticker: { defaultExtension: "webp" },
    document: { defaultExtension: "bin" },
  };

  /**
   * @param {string} kind
   * @param {string} source
   * @param {{ strategy?: string, batchId?: string, release?:()=>void, name?: string }} [options]
   */
  const start = async (kind, source, options = {}) => {
    const url = requireDownloadUrl(source);
    const defaults = mediaDefaults[kind] || mediaDefaults.video;
    const fileName = nextFileName(url, defaults.defaultExtension, options.batchId, options.name);
    const strategy = downloadCompatibility.resolveStrategy(options.strategy);
    /** @type {FileSystemFileHandle | null} */
    let handle = null;
    if (strategy === "picker") {
      try {
        handle = await downloadCompatibility.pickHandle(fileName);
      } catch (error) {
        forgetFileName(fileName);
        if (error && typeof error === "object" && "name" in error && error.name === "AbortError") {
          return null;
        }
        throw error;
      }
    }
    /** @type {TelDownloadTask} */
    const task = {
      id: randomId(kind),
      url,
      fileName,
      handle,
      release: options.release,
      strategy,
      mediaKind: ["gif", "sticker"].includes(kind) ? "image" : kind,
      defaultExtension: defaults.defaultExtension,
      resumeKey: resumeRecordKey(kind, url),
      status: "queued",
      retryCount: 0,
      execute: downloadTransport.executeQueuedDownload,
      onComplete: () => markDownloaded(url),
      clearResume() {
        this.resumeState = null;
        const sink = this.pausedSink;
        this.pausedSink = null;
        if (sink) {
          // A cancelled pause must not leave a staged part or a half-written picked file.
          void Promise.resolve(sink.writable.abort()).catch(() => {});
          if (sink.opfsWriter && sink.opfsWriter !== sink.writable)
            void sink.opfsWriter.abort().catch(() => {});
        }
        if (this.url.startsWith("https:") && this.mediaKind !== "image") {
          void resumeStorage.remove(this.resumeKey);
        }
      },
    };
    const id = queueManager.enqueue(task, { batchId: options.batchId });
    // The queue already had this file: the name reserved for the copy is free again.
    if (id !== task.id) forgetFileName(fileName);
    return id;
  };

  const restorePendingDownloads = async () => {
    const records = await resumeStorage.list();
    if (!records.length) return;
    const prompt = i18n
      .t("progress.resumePrompt", "Resume {count} downloads?")
      .replace("{count}", String(records.length));
    const accepted = await confirmNotch({ message: prompt });
    if (!accepted) return;
    const current = new Map((await resumeStorage.list()).map((record) => [record.key, record]));
    for (const record of records) {
      const latest = current.get(record.key);
      if (
        !latest ||
        latest.url !== record.url ||
        latest.etag !== record.etag ||
        latest.updatedAt !== record.updatedAt
      )
        continue;
      await start(record.mediaKind, record.url, { strategy: "browser" });
    }
  };

  /**
   * @param {string} kind
   * @returns {(url: string, options?: { strategy?: string, batchId?: string, release?:()=>void, name?: string }) => Promise<string | null>}
   */
  const download = (kind) => (url, options) => start(kind, url, options);
  return {
    /** @param {number} [total] */
    createDownloadBatch: (total) => queueManager.createBatch(total),
    downloadVideo: download("video"),
    downloadAudio: download("audio"),
    downloadImage: download("image"),
    downloadGif: download("gif"),
    downloadSticker: download("sticker"),
    downloadDocument: download("document"),
    currentChatTitle,
    getResumeCacheStats: () => resumeStorage.stats(),
    clearResumeCache: () => resumeStorage.clear(),
    clearFileNameHistory,
    wasDownloaded,
    markDownloaded,
    captureStreamedVideo,
    restorePendingDownloads,
  };
})();
