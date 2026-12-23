import { DEFAULT_SETTINGS, isPlainObject, normalizeSettings, safeJsonParse } from "./pure.js";

export const logger = {
  /**
   * @param {string} message
   * @param {string} [file]
   */
  info: (message, file = "") => console.log(`[Tel Download]${file ? ` ${file}:` : ""} ${message}`),
  /**
   * @param {string} message
   * @param {string} [file]
   */
  error: (message, file = "") =>
    console.error(`[Tel Download]${file ? ` ${file}:` : ""} ${message}`),
  /**
   * @param {string} message
   * @param {string} [file]
   */
  warn: (message, file = "") => console.warn(`[Tel Download]${file ? ` ${file}:` : ""} ${message}`),
};

export const REFRESH_DELAY = 100;
export const MAX_NOTIFICATIONS = 5;
export const MAX_ACTIVE_DOWNLOADS = 2;
export const MAX_RETRIES = 3;
export const RETRY_DELAY_BASE = 1000;
export const SETTINGS_KEY = "tel_downloader_settings";
export const SETTINGS_SCHEMA_VERSION = 2;
export const PROGRESS_KEY = "tg_video_progress";
export const PROGRESS_CONTAINER_ID = "tel-downloader-progress-bar-container";

export const IS_SAFARI = (() => {
  const userAgent = navigator.userAgent;
  return (
    /Safari\//.test(userAgent) &&
    !/Chrome|Chromium|CriOS|Edg|OPR|YaBrowser|SamsungBrowser/.test(userAgent)
  );
})();

export const storageAdapter = (() => {
  /** @type {Map<string, string>} */
  const memory = new Map();

  /** @param {string} key */
  const getFromLocalStorage = (key) => {
    try {
      if (typeof localStorage === "undefined") return null;
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  };

  /**
   * @param {string} key
   * @param {string} value
   */
  const setToLocalStorage = (key, value) => {
    try {
      if (typeof localStorage === "undefined") return false;
      localStorage.setItem(key, value);
      return true;
    } catch {
      return false;
    }
  };

  /** @param {string} key */
  const getFromGM = (key) => {
    try {
      if (typeof GM_getValue !== "function") return null;
      const value = GM_getValue(key, null);
      if (value === null || typeof value === "undefined") return null;
      return String(value);
    } catch {
      return null;
    }
  };

  /**
   * @param {string} key
   * @param {string} value
   */
  const setToGM = (key, value) => {
    try {
      if (typeof GM_setValue !== "function") return false;
      GM_setValue(key, value);
      return true;
    } catch {
      return false;
    }
  };

  /** @param {string} key */
  const getFromMemory = (key) => memory.get(key) ?? null;
  /**
   * @param {string} key
   * @param {string} value
   */
  const setToMemory = (key, value) => {
    memory.set(key, value);
    return true;
  };

  return {
    /** @param {string} key */
    getItem(key) {
      const localValue = getFromLocalStorage(key);
      if (localValue !== null) return localValue;

      const gmValue = getFromGM(key);
      if (gmValue !== null) return gmValue;

      return getFromMemory(key);
    },
    /**
     * @param {string} key
     * @param {string} value
     */
    setItem(key, value) {
      if (setToLocalStorage(key, value)) return "localStorage";
      if (setToGM(key, value)) {
        // A stale local value would otherwise mask a successful fallback write.
        try {
          localStorage.removeItem(key);
        } catch {}
        return "gm";
      }
      setToMemory(key, value);
      return "memory";
    },
    detectAvailable() {
      if (setToLocalStorage("__tel_probe__", "1")) {
        try {
          localStorage.removeItem("__tel_probe__");
        } catch {}
        return "localStorage";
      }
      if (typeof GM_getValue === "function" && typeof GM_setValue === "function") {
        return "gm";
      }
      return "memory";
    },
  };
})();

export const storageCache = (() => {
  /** @type {TelSettings | null} */
  let _settings = null;
  /** @type {Record<string, number> | null} */
  let _progress = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let _flushTimer = null;
  const _dirty = new Set();

  const flushNow = () => {
    if (_flushTimer !== null) clearTimeout(_flushTimer);
    _flushTimer = null;
    if (_dirty.has("settings") && _settings !== null) {
      try {
        storageAdapter.setItem(SETTINGS_KEY, JSON.stringify(_settings));
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        logger.error(`storageCache flush settings: ${msg}`);
        return;
      }
      _dirty.delete("settings");
    }
    if (_dirty.has("progress") && _progress !== null) {
      try {
        storageAdapter.setItem(PROGRESS_KEY, JSON.stringify(_progress));
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        logger.error(`storageCache flush progress: ${msg}`);
        return;
      }
      _dirty.delete("progress");
    }
    _flushTimer = null;
  };

  const scheduleFlush = () => {
    if (_flushTimer) return;
    _flushTimer = setTimeout(flushNow, 2000);
  };

  window.addEventListener("pagehide", flushNow);

  return {
    getSettings() {
      if (_settings !== null) return _settings;
      try {
        const raw = storageAdapter.getItem(SETTINGS_KEY);
        if (!raw) {
          _settings = { ...DEFAULT_SETTINGS, _schemaVersion: SETTINGS_SCHEMA_VERSION };
          return _settings;
        }

        const parsed = safeJsonParse(raw, null);
        if (!isPlainObject(parsed)) {
          _settings = { ...DEFAULT_SETTINGS, _schemaVersion: SETTINGS_SCHEMA_VERSION };
          return _settings;
        }
        /** @type {TelSettings} */
        const normalized = {
          ...normalizeSettings(parsed),
          _schemaVersion: Number(parsed._schemaVersion || 0),
        };
        const previousSchema = Number(parsed._schemaVersion || 0);

        if (!Number.isFinite(previousSchema) || previousSchema < SETTINGS_SCHEMA_VERSION) {
          normalized.enableAdBlocking = false;
          normalized._schemaVersion = SETTINGS_SCHEMA_VERSION;
          storageAdapter.setItem(SETTINGS_KEY, JSON.stringify(normalized));
          logger.info("Settings migrated to safe defaults");
        }

        _settings = normalized;
      } catch {
        _settings = { ...DEFAULT_SETTINGS, _schemaVersion: SETTINGS_SCHEMA_VERSION };
      }
      return _settings;
    },
    /** @param {Record<string, unknown>} s */
    setSettings(s) {
      _settings = { ...normalizeSettings(s), _schemaVersion: SETTINGS_SCHEMA_VERSION };
      _dirty.add("settings");
      scheduleFlush();
    },
    getProgress() {
      if (_progress !== null) return _progress;
      try {
        const raw = storageAdapter.getItem(PROGRESS_KEY);
        const parsed = raw ? safeJsonParse(raw, {}) : {};
        _progress = isPlainObject(parsed)
          ? Object.fromEntries(
              Object.entries(parsed)
                .filter(
                  (entry) =>
                    typeof entry[1] === "number" && Number.isFinite(entry[1]) && entry[1] > 0,
                )
                .slice(-300),
            )
          : {};
      } catch {
        _progress = {};
      }
      return _progress;
    },
    /** @param {Record<string, number>} p */
    setProgress(p) {
      _progress = p;
      _dirty.add("progress");
      scheduleFlush();
    },
    flush: flushNow,
  };
})();

export function loadSettings() {
  return storageCache.getSettings();
}

/** @param {Record<string, unknown>} settings */
export function saveSettings(settings) {
  storageCache.setSettings(settings);
  storageCache.flush();
  logger.info("Settings saved");
}

export const detectTelegramDark = () =>
  Boolean(
    document.documentElement.matches(".night,.theme-dark") ||
      document.body?.matches(".night,.theme-dark"),
  );
export const state = {
  settings: loadSettings(),
  themeIsDark: detectTelegramDark(),
};

logger.info(`Storage backend detected: ${storageAdapter.detectAvailable()}`);
