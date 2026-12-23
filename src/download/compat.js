import { openWithFallback } from "../dom.js";
import { IS_SAFARI, state } from "../state.js";

export const downloadCompatibility = (() => {
  const anchorSupportsDownload = () => "download" in HTMLAnchorElement.prototype;
  const canUseGmDownload = () => typeof GM_download === "function";

  /**
   * @param {string} url
   * @param {string} name
   * @param {AbortSignal} [signal]
   * @returns {Promise<string>}
   */
  const saveWithGmDownload = (url, name, signal) =>
    new Promise((resolve, reject) => {
      /** @type {{ abort?: () => void } | Promise<void> | undefined} */
      let request;
      let settled = false;
      /** @param {unknown} [error] */
      const finish = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        if (error) reject(error);
        else resolve("gm-picker");
      };
      const cancel = () => {
        finish(new DOMException("Cancelled", "AbortError"));
        try {
          if (request && "abort" in request) request.abort?.();
        } catch {}
      };
      const timer = setTimeout(() => {
        finish(new Error("GM_download timed out"));
        try {
          if (request && "abort" in request) request.abort?.();
        } catch {}
        // saveAs keeps a native dialog open; people may take a while to pick a folder.
      }, 600000);
      if (signal?.aborted) {
        cancel();
        return;
      }
      signal?.addEventListener("abort", cancel, { once: true });
      try {
        request = GM_download({
          url,
          name,
          saveAs: true,
          onload: () => finish(),
          onabort: () => finish(new DOMException("Cancelled", "AbortError")),
          onerror: (/** @type {{ error?: unknown } | undefined} */ err) =>
            finish(new Error(String(err?.error || "GM_download failed"))),
          ontimeout: () => finish(new Error("GM_download timed out")),
        });
        if (request && "then" in request && typeof request.then === "function") {
          request.then(
            () => finish(),
            (error) => finish(error || new Error("GM_download failed")),
          );
        }
      } catch (error) {
        finish(error);
      }
    });

  const getPickerFunction = () => {
    const win = /** @type {Window & typeof globalThis} */ (PAGE_WINDOW);
    if (!win || typeof win.showSaveFilePicker !== "function") return null;
    return win.showSaveFilePicker.bind(win);
  };

  const canUseFileSystemPicker = () => {
    if (!getPickerFunction()) return false;
    try {
      return PAGE_WINDOW.self === PAGE_WINDOW.top;
    } catch {
      return false;
    }
  };

  const canUseSavePromptDialog = () => canUseFileSystemPicker() || canUseGmDownload();

  /** @param {string} [preferred] */
  const resolveStrategy = (preferred = state.settings.downloadLocation) => {
    switch (preferred) {
      case "gm-picker":
        return canUseGmDownload() ? "gm-picker" : "browser";
      case "picker":
        if (canUseFileSystemPicker()) return "picker";
        if (canUseGmDownload()) return "gm-picker";
        return anchorSupportsDownload() ? "browser" : "tab";
      case "tab":
        return "tab";
      case "auto":
        if (canUseFileSystemPicker()) return "picker";
        return IS_SAFARI || !anchorSupportsDownload() ? "tab" : "browser";
      default:
        return IS_SAFARI ? "tab" : anchorSupportsDownload() ? "browser" : "tab";
    }
  };

  /** @param {string} suggestedName */
  const pickHandle = async (suggestedName) => {
    const picker = getPickerFunction();
    if (!picker) throw new Error("File picker unavailable");
    return picker({ suggestedName });
  };

  /**
   * @param {Blob} blob
   * @param {string} fileName
   * @param {string} [preferredStrategy]
   * @param {AbortSignal} [signal]
   */
  const saveBlob = async (blob, fileName, preferredStrategy, signal) => {
    signal?.throwIfAborted();
    const strategy = resolveStrategy(preferredStrategy);
    if (strategy === "picker") {
      const handle = await pickHandle(fileName);
      const writable = await handle.createWritable();
      try {
        signal?.throwIfAborted();
        await writable.write(blob);
        signal?.throwIfAborted();
        await writable.close();
        return "picker";
      } catch (error) {
        try {
          await writable.abort();
        } catch {}
        throw error;
      }
    }
    const blobUrl = URL.createObjectURL(blob);
    try {
      if (strategy === "gm-picker") return await saveWithGmDownload(blobUrl, fileName, signal);
      const result = openWithFallback(blobUrl, fileName, strategy);
      if (result === "failed") throw new Error("Save failed");
      return result;
    } finally {
      setTimeout(() => URL.revokeObjectURL(blobUrl), 30000);
    }
  };

  return {
    saveBlob,
    resolveStrategy,
    pickHandle,
    isPickerSupported: () => canUseFileSystemPicker(),
    isSavePromptSupported: () => canUseSavePromptDialog(),
  };
})();
