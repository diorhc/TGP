// OPFS (Origin Private File System) staging for large browser-mode downloads
// so complete media files do not have to reside in RAM when supported.

const OPFS_TMP_DIR = "tel-plus-tmp";
// A staged part carries its creation time in the file name, so a crash cannot
// leave an untraceable file behind. Parts older than this are swept once per
// page session; the same limit is documented in SECURITY.md.
const STALE_PART_MS = 24 * 60 * 60 * 1000;
const PART_PREFIX = "tel-part-";
const PART_NAME_PATTERN = /^tel-part-(\d{10,16})-[a-z0-9]+-[a-z0-9_]*\.part$/i;
const SESSION_ID = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

/**
 * How long a finished staged file must survive after the browser took it over:
 * the browser is still copying it to the downloads folder. Sized for a slow disk.
 * @param {number} bytes
 */
export const stagedCleanupDelay = (bytes) =>
  Math.max(120000, Math.ceil(((Number(bytes) || 0) / (4 * 1024 * 1024)) * 1000));

export const opfsStaging = (() => {
  /** @type {Set<string>} */
  const createdParts = new Set();
  /** @type {Promise<number> | null} */
  let sweepTask = null;

  const isSupported = () => {
    try {
      return (
        typeof navigator !== "undefined" && typeof navigator.storage?.getDirectory === "function"
      );
    } catch {
      return false;
    }
  };

  /** @param {FileSystemDirectoryHandle | null | undefined} dirHandle */
  const listPartNames = async (dirHandle) => {
    if (typeof dirHandle?.keys !== "function") return null;
    const iterator = /** @type {AsyncIterable<string> | Iterable<string>} */ (dirHandle.keys());
    if (!iterator || (!(Symbol.asyncIterator in iterator) && !(Symbol.iterator in iterator)))
      return null;
    /** @type {string[]} */
    const names = [];
    for await (const name of iterator) names.push(String(name));
    return names;
  };

  /** @param {FileSystemDirectoryHandle} dirHandle */
  const sweepStaleParts = async (dirHandle) => {
    const names = await listPartNames(dirHandle);
    if (!names) return 0;
    let removed = 0;
    const now = Date.now();
    for (const name of names) {
      // Another tab may still be writing a recent part; only expired parts and
      // parts of this session are considered, and ours are never swept.
      if (createdParts.has(name)) continue;
      const match = PART_NAME_PATTERN.exec(name);
      if (!match) continue;
      const createdAt = Number(match[1]);
      if (!Number.isFinite(createdAt) || now - createdAt < STALE_PART_MS) continue;
      try {
        await dirHandle.removeEntry(name);
        removed += 1;
      } catch {}
    }
    return removed;
  };

  /** @param {FileSystemDirectoryHandle} dirHandle */
  const sweepOnce = (dirHandle) => {
    if (!sweepTask) sweepTask = sweepStaleParts(dirHandle).catch(() => 0);
    return sweepTask;
  };

  /**
   * @param {string} taskId
   * @returns {Promise<TelStagingWriter | null>}
   */
  const createStagingFile = async (taskId) => {
    if (!isSupported()) return null;
    const safeTask = String(taskId || "dl").replace(/[^a-z0-9_]/gi, "_");
    /** @type {FileSystemDirectoryHandle | null} */
    let dirHandle = null;
    /** @type {FileSystemFileHandle | null} */
    let fileHandle = null;
    /** @type {FileSystemWritableFileStream | null} */
    let writable = null;
    /** @type {string | null} */
    let safeName = null;

    try {
      const root = /** @type {FileSystemDirectoryHandle} */ (
        /** @type {unknown} */ (await navigator.storage.getDirectory())
      );
      dirHandle = await root.getDirectoryHandle(OPFS_TMP_DIR, { create: true });
      await sweepOnce(dirHandle);
      safeName = `${PART_PREFIX}${Date.now()}-${SESSION_ID}-${safeTask}.part`;
      createdParts.add(safeName);
      fileHandle = await dirHandle.getFileHandle(safeName, { create: true });
      if (typeof fileHandle.createWritable !== "function") {
        await dirHandle.removeEntry(safeName).catch(() => {});
        createdParts.delete(safeName);
        return null;
      }
      writable = await fileHandle.createWritable();
    } catch {
      if (safeName) createdParts.delete(safeName);
      if (dirHandle && fileHandle && safeName) {
        try {
          await dirHandle.removeEntry(safeName);
        } catch {}
      }
      return null;
    }

    const activeDir = dirHandle;
    const activeFile = fileHandle;
    const activeName = safeName;

    const cleanup = async () => {
      try {
        await activeDir.removeEntry(activeName);
      } catch {
      } finally {
        createdParts.delete(activeName);
      }
    };

    return {
      async write(chunk) {
        if (!writable) throw new Error("Staging writer is closed");
        await writable.write(chunk);
      },
      async truncate(size) {
        if (!writable) throw new Error("Staging writer is closed");
        await writable.truncate(size);
      },
      async seek(position) {
        if (!writable) throw new Error("Staging writer is closed");
        await /** @type {FileSystemWritableFileStream & { seek: (pos: number) => Promise<void> }} */ (
          writable
        ).seek(position);
      },
      async finalize() {
        if (!writable) throw new Error("Staging writer is closed");
        await writable.close();
        writable = null;
        return /** @type {FileSystemFileHandle & { getFile: () => Promise<File> }} */ (
          activeFile
        ).getFile();
      },
      async abort() {
        try {
          await writable?.abort?.();
        } catch {}
        writable = null;
        await cleanup();
      },
      cleanup,
    };
  };

  const pruneStale = async () => {
    if (!isSupported()) return;
    try {
      const root = /** @type {FileSystemDirectoryHandle} */ (
        /** @type {unknown} */ (await navigator.storage.getDirectory())
      );
      const dirHandle = await root.getDirectoryHandle(OPFS_TMP_DIR, { create: false });
      await sweepOnce(dirHandle);
    } catch {}
  };

  return { isSupported, createStagingFile, pruneStale };
})();
