// ───────────────────────────────────────────────────────────────────────────
// Pure, side-effect-free helpers. No DOM or window access.
// Concatenated into the userscript bundle AND re-exported via CommonJS for
// Node-based unit tests in test/.
// ───────────────────────────────────────────────────────────────────────────

/** @param {string} text */
const hashCode = (text) => {
  let hash = 0;
  for (let index = 0; index < text.length; index += 1) {
    hash = (hash << 5) - hash + text.charCodeAt(index);
    hash |= 0;
  }
  return hash >>> 0;
};

const DANGEROUS_JSON_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/**
 * @param {string} key
 * @param {unknown} value
 */
const safeJsonReviver = (key, value) => {
  if (DANGEROUS_JSON_KEYS.has(key)) return undefined;
  return value;
};

/**
 * @param {unknown} raw
 * @param {any} [fallback]
 */
const safeJsonParse = (raw, fallback = null) => {
  if (typeof raw !== "string") return fallback;
  try {
    return JSON.parse(raw, safeJsonReviver);
  } catch {
    return fallback;
  }
};

/** @param {unknown} value */
const isPlainObject = (value) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

/** @param {unknown} value */
const strongTag = (value) => typeof value === "string" && /^"[^"\r\n]+"$/.test(value);

/**
 * A stable identity for a Telegram file across page loads, independent of the
 * short-lived file reference inside its URL. Blob URLs have none, except Web K
 * photos from the page bridge, which carry "#photo=<id>".
 * @param {string} url
 * @returns {string}
 */
const mediaIdentity = (url) => {
  try {
    const parsed = new URL(url);
    // Web K photos resolved by the page bridge: a blob tagged with the photo id.
    const photo = parsed.protocol === "blob:" ? /^#photo=(\d+)$/.exec(parsed.hash) : null;
    if (photo) return `photo:${photo[1]}`;
    if (parsed.protocol !== "https:") return "";
    const progressive = /\/progressive\/document(\d+)$/.exec(parsed.pathname);
    if (progressive) return `doc:${progressive[1]}`;
    const stream = /\/stream\/([^/]+)$/.exec(parsed.pathname);
    if (stream) {
      const meta = safeJsonParse(decodeURIComponent(stream[1]));
      const id = isPlainObject(meta) && isPlainObject(meta.location) ? meta.location.id : null;
      if (typeof id === "string" || Number.isSafeInteger(id)) return `doc:${id}`;
    }
    return `url:${hashCode(parsed.origin + parsed.pathname).toString(36)}`;
  } catch {
    return "";
  }
};

/**
 * @param {string} kind
 * @param {string} url
 */
const resumeRecordKey = (kind, url) => `${kind}:${hashCode(url).toString(36)}`;

/**
 * @param {any} record
 * @param {string} [base]
 */
const validResumeRecord = (record, base = "") => {
  if (
    !record ||
    !["video", "audio"].includes(record.mediaKind) ||
    typeof record.url !== "string" ||
    !record.url.startsWith("https:") ||
    normalizeMediaUrl(record.url, base) !== record.url ||
    record.key !== resumeRecordKey(record.mediaKind, record.url) ||
    !strongTag(record.etag) ||
    !isValidMimeType(record.mime, record.mediaKind)
  )
    return false;
  return (
    Number.isSafeInteger(record.totalSize) &&
    Number.isSafeInteger(record.nextOffset) &&
    record.nextOffset > 0 &&
    record.nextOffset < record.totalSize &&
    Array.isArray(record.chunks) &&
    record.chunks.length <= 4096 &&
    record.chunks.every(
      (/** @type {unknown} */ chunk) => chunk instanceof Blob && chunk.size > 0,
    ) &&
    record.chunks.reduce(
      (/** @type {number} */ size, /** @type {Blob} */ chunk) => size + chunk.size,
      0,
    ) === record.nextOffset
  );
};

/** @type {Record<string, Record<string, string>>} */
const SUPPORTED_MIMES = {
  video: {
    "video/mp4": "mp4",
    "video/webm": "webm",
    "video/ogg": "ogv",
    "video/quicktime": "mov",
    "video/x-matroska": "mkv",
    "video/mpeg": "mpeg",
    "video/x-msvideo": "avi",
  },
  audio: {
    "audio/ogg": "ogg",
    "audio/mpeg": "mp3",
    "audio/mp4": "m4a",
    "audio/x-m4a": "m4a",
    "audio/wav": "wav",
    "audio/webm": "weba",
    "audio/aac": "aac",
    "audio/flac": "flac",
  },
  image: {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/gif": "gif",
    "image/webp": "webp",
    "image/avif": "avif",
    "image/bmp": "bmp",
  },
};

/** @type {TelSettings} */
const DEFAULT_SETTINGS = {
  enableNotifications: true,
  enableKeyboardShortcuts: true,
  // Conservative default: ad blocking can interfere with Telegram's virtual DOM updates.
  enableAdBlocking: false,
  enableExperimentalStreamCapture: false,
  enableResumeCache: true,
  hasSeenOnboarding: false,
  downloadLocation: "browser",
  maxActiveDownloads: 2,
  fileNameTemplate: "{name}",
  rememberFileNames: false,
  seekStep: 5,
  rememberPlayback: false,
  confirmSend: false,
  messageDetails: false,
  hideStories: false,
  hideReactions: false,
  streamerMode: false,
  messageFilters: "",
  uiLanguage: "auto",
  uiStyle: "convex",
  uiTheme: "auto",
  uiSurface: "native",
};

const SEEK_STEPS = [5, 10, 15, 30];
const MAX_FILTER_TEXT = 20000;
const MIN_ACTIVE_DOWNLOADS = 1;
const MAX_ACTIVE_DOWNLOADS_LIMIT = 4;

const ALLOWED_DOWNLOAD_LOCATIONS = new Set(["browser", "picker", "tab", "auto"]);
const ALLOWED_UI_STYLES = new Set(["convex", "island"]);
/** @type {Record<string, TelUiStyle>} */
const LEGACY_STYLE_ALIASES = {
  caelestia: "convex",
  minflair: "island",
};
const ALLOWED_UI_THEMES = new Set(["auto", "dark", "light"]);
const ALLOWED_UI_SURFACES = new Set(["native", "acrylic"]);
/** @type {Record<string, TelUiSurface>} */
const LEGACY_SURFACE_ALIASES = {
  glass: "acrylic",
  glassmorphism: "acrylic",
  solid: "native",
};
const ALLOWED_UI_LANGUAGES = new Set([
  "auto",
  "ar",
  "az",
  "be",
  "bg",
  "cn",
  "de",
  "du",
  "en",
  "es",
  "fr",
  "hi",
  "id",
  "it",
  "jp",
  "kk",
  "kr",
  "ky",
  "pl",
  "pt",
  "ru",
  "tr",
  "tw",
  "uk",
  "uz",
  "vi",
]);

/** @type {Record<string, string>} */
const DEFAULT_LOCALE_ALIAS_MAP = {
  ko: "kr",
  ja: "jp",
  zh: "cn",
  "zh-cn": "cn",
  "zh-sg": "cn",
  "zh-tw": "tw",
  "zh-hk": "tw",
  nl: "du",
};

/**
 * @param {Record<string, unknown>} [rawSettings]
 * @returns {TelSettings}
 */
const normalizeSettings = (rawSettings = {}) => {
  /**
   * @param {unknown} value
   * @param {boolean} fallback
   */
  const flag = (value, fallback) => {
    if (value === true || value === 1 || value === "true" || value === "1") return true;
    if (value === false || value === 0 || value === "false" || value === "0") return false;
    return fallback;
  };
  /** @type {Record<string, unknown>} */
  const candidate = { ...DEFAULT_SETTINGS, ...rawSettings };
  const rawStyle = String(candidate.uiStyle || "").toLowerCase();
  const normalizedStyle = LEGACY_STYLE_ALIASES[rawStyle] || rawStyle;
  const rawLocation = String(candidate.downloadLocation || "");
  const rawTheme = String(candidate.uiTheme || "").toLowerCase();
  const rawSurface = String(candidate.uiSurface || "").toLowerCase();
  const normalizedSurface = LEGACY_SURFACE_ALIASES[rawSurface] || rawSurface;
  return {
    ...DEFAULT_SETTINGS,
    enableNotifications: flag(candidate.enableNotifications, true),
    enableKeyboardShortcuts: flag(candidate.enableKeyboardShortcuts, true),
    enableAdBlocking: flag(candidate.enableAdBlocking, false),
    enableExperimentalStreamCapture: flag(candidate.enableExperimentalStreamCapture, false),
    enableResumeCache: flag(candidate.enableResumeCache, true),
    hasSeenOnboarding: flag(candidate.hasSeenOnboarding, false),
    downloadLocation: ALLOWED_DOWNLOAD_LOCATIONS.has(rawLocation)
      ? /** @type {TelDownloadLocation} */ (rawLocation)
      : DEFAULT_SETTINGS.downloadLocation,
    maxActiveDownloads: (() => {
      const value = Number(candidate.maxActiveDownloads);
      if (!Number.isFinite(value)) return DEFAULT_SETTINGS.maxActiveDownloads;
      return Math.min(
        MAX_ACTIVE_DOWNLOADS_LIMIT,
        Math.max(MIN_ACTIVE_DOWNLOADS, Math.round(value)),
      );
    })(),
    fileNameTemplate: (() => {
      const value =
        typeof candidate.fileNameTemplate === "string" ? candidate.fileNameTemplate : "";
      const trimmed = value.trim().slice(0, 200);
      return trimmed || DEFAULT_SETTINGS.fileNameTemplate;
    })(),
    rememberFileNames: flag(candidate.rememberFileNames, false),
    seekStep: SEEK_STEPS.includes(Number(candidate.seekStep)) ? Number(candidate.seekStep) : 5,
    rememberPlayback: flag(candidate.rememberPlayback, false),
    confirmSend: flag(candidate.confirmSend, false),
    messageDetails: flag(candidate.messageDetails, false),
    hideStories: flag(candidate.hideStories, false),
    hideReactions: flag(candidate.hideReactions, false),
    streamerMode: flag(candidate.streamerMode, false),
    messageFilters:
      typeof candidate.messageFilters === "string"
        ? candidate.messageFilters.slice(0, MAX_FILTER_TEXT)
        : "",
    uiLanguage: ALLOWED_UI_LANGUAGES.has(String(candidate.uiLanguage || "").toLowerCase())
      ? String(candidate.uiLanguage).toLowerCase()
      : DEFAULT_SETTINGS.uiLanguage,
    uiStyle: ALLOWED_UI_STYLES.has(normalizedStyle)
      ? /** @type {TelUiStyle} */ (normalizedStyle)
      : DEFAULT_SETTINGS.uiStyle,
    uiTheme: ALLOWED_UI_THEMES.has(rawTheme)
      ? /** @type {TelUiTheme} */ (rawTheme)
      : DEFAULT_SETTINGS.uiTheme,
    uiSurface: ALLOWED_UI_SURFACES.has(normalizedSurface)
      ? /** @type {TelUiSurface} */ (normalizedSurface)
      : DEFAULT_SETTINGS.uiSurface,
  };
};

/**
 * @param {string | null | undefined} mimeType
 * @param {string} [defaultExt]
 */
const getExtensionFromMime = (mimeType, defaultExt = "bin") => {
  const mime = String(mimeType || "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  for (const category of Object.values(SUPPORTED_MIMES)) {
    if (Object.hasOwn(category, mime)) return category[mime];
  }
  return defaultExt;
};

/**
 * @param {string | null | undefined} mimeType
 * @param {string} category
 */
const isValidMimeType = (mimeType, category) => {
  const mime = String(mimeType || "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  // Any attachment is a document; only a page served in place of the file is refused.
  if (category === "document")
    return /^[a-z]+\/[a-z0-9][a-z0-9.+-]*$/.test(mime) && mime !== "text/html";
  return (
    Object.hasOwn(SUPPORTED_MIMES, category) &&
    mime.startsWith(`${category}/`) &&
    /^(?:video|image|audio)\/[a-z0-9][a-z0-9.+-]*$/.test(mime) &&
    !mime.includes("svg") &&
    !mime.includes("xml")
  );
};

/**
 * @param {string} url
 * @param {string} [defaultExt]
 */
const extractFileName = (url, defaultExt = "mp4") => {
  // Never pass a path, a bidi override, or an executable suffix to a picker.
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      let name = parsed.pathname.split("/").pop() || "";
      try {
        name = decodeURIComponent(name);
      } catch {}
      const meta = safeJsonParse(name);
      if (isPlainObject(meta)) name = meta.fileName;
      if (typeof name === "string" && (meta || /\.[a-z0-9]{1,10}$/i.test(name))) {
        name = (name.split(/[\\/]/).pop() || "")
          .normalize("NFC")
          .replace(/[<>:"|?*\p{Cc}\p{Cf}]/gu, "_")
          .replace(/^[ .]+|[ .]+$/g, "");
        const parts = name.match(/^(.+)\.([a-z0-9]{1,10})$/i);
        let stem = (parts?.[1] || name).trim();
        const ext = parts?.[2]?.toLowerCase() || defaultExt;
        const allowed = Object.values(SUPPORTED_MIMES).some((m) => Object.values(m).includes(ext));
        if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(stem)) stem = `_${stem}`;
        if (stem) return `${Array.from(stem).slice(0, 120).join("")}.${allowed ? ext : defaultExt}`;
      }
    }
  } catch {}
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, -5);
  return `telegram_${timestamp}_${hashCode(url).toString(36)}.${defaultExt}`;
};

const RESERVED_WINDOWS_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const FILE_NAME_EXTENSION = /^(.+)\.([a-z0-9]{1,10})$/i;

/**
 * Make an arbitrary user-supplied string safe on Windows, macOS and Android.
 * @param {string} name
 * @param {string} [fallbackExtension]
 */
const sanitizeFileName = (name, fallbackExtension = "bin") => {
  const fallback = String(fallbackExtension || "bin")
    .replace(/^\./, "")
    .toLowerCase();
  const cleaned = String(name || "")
    .normalize("NFC")
    .replace(/[<>:"/\\|?*\p{Cc}\p{Cf}]/gu, "-")
    .replace(/\s+/g, " ")
    .trim();
  const parts = cleaned.match(FILE_NAME_EXTENSION);
  let stem = (parts?.[1] || cleaned).replace(/[. ]+$/g, "");
  const suffix = parts ? `.${parts[2].toLowerCase()}` : `.${fallback}`;
  if (!stem) stem = "file";
  if (RESERVED_WINDOWS_NAME.test(stem)) stem = `_${stem}`;
  const budget = Math.max(1, 120 - suffix.length);
  return `${Array.from(stem).slice(0, budget).join("")}${suffix}`;
};

/**
 * Expand a user pattern such as `{name}-{date}-{index}` into a safe file name.
 * @param {string} template
 * @param {{ base?: string, extension?: string, index?: number, now?: Date, chat?: string }} [values]
 */
const applyFileNameTemplate = (template, values = {}) => {
  const { base = "file", extension = "bin", index = 1, now = new Date(), chat = "" } = values;
  // A chat title is untrusted text: no path separators, no control characters.
  const chatName =
    Array.from(
      String(chat || "")
        .normalize("NFC")
        .replace(/[<>:"/\\|?*\p{Cc}\p{Cf}]/gu, "-")
        .replace(/\s+/g, " ")
        .trim(),
    )
      .slice(0, 60)
      .join("") || "chat";
  const ext = String(extension || "bin")
    .replace(/^\./, "")
    .toLowerCase();
  const date = new Date(now);
  const pad = (/** @type {number} */ value) => String(value).padStart(2, "0");
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const time = `${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
  const pattern = (typeof template === "string" ? template : "").trim() || "{name}";
  const fields = new Map([
    ["name", base],
    ["ext", ext],
    ["date", day],
    ["time", time],
    ["index", String(index).padStart(3, "0")],
    ["chat", chatName],
  ]);
  const expanded = pattern
    // One pass: braces inside the file's own name or the chat title stay as they are.
    .replace(/\{([a-z]+)\}/gi, (_, key) => fields.get(key.toLowerCase()) ?? "");
  const safe = sanitizeFileName(expanded, ext);
  return FILE_NAME_EXTENSION.test(safe) ? safe : `${safe}.${ext}`;
};

/**
 * A regular expression typed by hand must not be able to freeze the tab: refuse
 * repeated groups that repeat or branch inside, and long chains of repeats.
 * @param {string} source
 */
const isSafePattern = (source) => {
  if (!source || source.length > 300) return false;
  /** @type {boolean[]} whether each open group already repeats or branches */
  const groups = [];
  let repeats = 0;
  let inClass = false;
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (char === "\\") {
      i++;
      continue;
    }
    if (inClass) {
      if (char === "]") inClass = false;
      continue;
    }
    if (char === "[") inClass = true;
    else if (char === "(") groups.push(false);
    else if (char === "|" && groups.length) groups[groups.length - 1] = true;
    else if (char === "*" || char === "+" || /^\{\d+,/.test(source.slice(i, i + 8))) {
      repeats++;
      if (groups.length) groups[groups.length - 1] = true;
    } else if (char === ")") {
      const risky = groups.pop() || false;
      if (risky && /^(?:[*+]|\{)/.test(source.slice(i + 1))) return false;
      if (risky && groups.length) groups[groups.length - 1] = true;
    }
  }
  return repeats <= 3;
};

/**
 * Message filters: one rule per line, plain words or `/regex/flags`. A line such as
 * `[Chat name]` limits the rules below it to that chat, `[*]` returns to all chats,
 * and a line starting with `#` is a comment.
 * @param {string} text
 * @returns {{ rules: Array<{ chat: string, matches: (message: string) => boolean }>, errors: string[] }}
 */
const parseFilterRules = (text) => {
  /** @type {Array<{ chat: string, matches: (message: string) => boolean }>} */
  const rules = [];
  /** @type {string[]} */
  const errors = [];
  let chat = "";
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const section = /^\[(.+)\]$/.exec(line);
    if (section) {
      chat = section[1].trim() === "*" ? "" : section[1].trim().toLowerCase();
      continue;
    }
    const pattern = /^\/(.+)\/([a-z]*)$/i.exec(line);
    if (!pattern) {
      const word = line.toLowerCase();
      rules.push({ chat, matches: (message) => message.toLowerCase().includes(word) });
      continue;
    }
    try {
      if (!isSafePattern(pattern[1]) || /[^imsu]/.test(pattern[2])) throw new Error("unsafe");
      const regex = new RegExp(pattern[1], pattern[2]);
      rules.push({ chat, matches: (message) => regex.test(message.slice(0, 1000)) });
    } catch {
      errors.push(line);
    }
  }
  return { rules, errors };
};

/**
 * @param {Array<{ chat: string, matches: (message: string) => boolean }>} rules
 * @param {string} chat
 * @param {string} message
 */
const isFilteredMessage = (rules, chat, message) => {
  const title = chat.trim().toLowerCase();
  return rules.some((rule) => (!rule.chat || rule.chat === title) && rule.matches(message));
};

/** @param {number} bytes */
const formatBytes = (bytes) => {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let value = Math.max(0, Number(bytes) || 0);
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${unit && value < 100 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
};

/**
 * Add ` (2)`, ` (3)` and so on until the name is free. Comparison is case-insensitive
 * because Windows and macOS treat such names as the same file.
 * @param {string} name
 * @param {Set<string>} used lower-cased names that are already taken
 */
const makeUniqueFileName = (name, used) => {
  const safe = String(name || "file");
  if (!used.has(safe.toLowerCase())) return safe;
  const parts = safe.match(FILE_NAME_EXTENSION);
  const stem = parts?.[1] || safe;
  const suffix = parts ? `.${parts[2]}` : "";
  for (let attempt = 2; attempt <= 999; attempt += 1) {
    const candidate = `${stem} (${attempt})${suffix}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
  return safe;
};

/**
 * @param {unknown} value
 * @param {string} base
 */
const normalizeMediaUrl = (value, base) => {
  const raw = String(value || "").trim();
  if (!raw) return null;
  try {
    const url = new URL(raw, base);
    const origin = new URL(base).origin;
    if (url.protocol === "blob:") return url.origin === origin ? url.href : null;
    if (url.protocol === "data:") {
      return /^data:image\/(?:png|jpeg|gif|webp|avif|bmp)[;,]/i.test(raw) ? raw : null;
    }
    if (url.protocol !== "https:" || url.username || url.password) return null;
    if (url.origin !== origin && !/(^|\.)telegram\.(org|me)$/i.test(url.hostname)) return null;
    if (/^\/(?:[akz]\/?|index\.html)?$/i.test(url.pathname)) return null;
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
};

/**
 * @param {string | null | undefined} header
 * @param {number} offset
 * @param {number | null} total
 */
const parseDownloadRange = (header, offset, total) => {
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(header || "");
  if (!match) throw new Error("Invalid Content-Range");
  const [start, end, size] = match.slice(1).map(Number);
  if (
    ![start, end, size].every(Number.isSafeInteger) ||
    start !== offset ||
    end < start ||
    end >= size ||
    (total !== null && size !== total)
  ) {
    throw new Error("Inconsistent Content-Range");
  }
  return { size, length: end - start + 1 };
};

/** @param {TelErrorLike | unknown} error */
const shouldRetryDownloadError = (error) => {
  if (!error || typeof error !== "object") return false;
  const err = /** @type {TelErrorLike} */ (error);
  const name = String(err.name || "");
  const message = String(err.message || "").toLowerCase();

  if (name === "AbortError") return false;

  if (name === "TypeError") {
    return (
      message.includes("failed to fetch") ||
      message.includes("load failed") ||
      message.includes("network") ||
      // Firefox: the connection dropped while the body was being read.
      message.includes("input stream")
    );
  }

  if (name === "TimeoutError" || name === "NetworkError") return true;

  if (message.includes("unexpected response: 429")) return true;
  if (/unexpected response: 5\d\d/.test(message)) return true;

  return false;
};

/**
 * @param {number} attempt
 * @param {number} [baseDelay]
 * @param {number} [maxDelay]
 */
const getRetryDelayMs = (attempt, baseDelay = 1000, maxDelay = 30000) => {
  const normalizedAttempt = Number.isFinite(attempt) ? Math.max(1, Math.floor(attempt)) : 1;
  const normalizedBase = Number.isFinite(baseDelay) ? Math.max(0, baseDelay) : 1000;
  const normalizedMax = Number.isFinite(maxDelay) ? Math.max(0, maxDelay) : 30000;
  const delay = normalizedBase * 2 ** (normalizedAttempt - 1);
  return Math.min(delay, normalizedMax);
};

/**
 * Clock for the remaining transfer time, or an empty string when unknown.
 * @param {number | null} total
 * @param {number} loaded
 * @param {number} bytesPerSecond
 */
const formatRemaining = (total, loaded, bytesPerSecond) => {
  if (!total || !(bytesPerSecond > 0) || loaded >= total) return "";
  const seconds = Math.min(359999, Math.round((total - loaded) / bytesPerSecond));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = String(seconds % 60).padStart(2, "0");
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, "0")}:${rest}`;
  return `${minutes}:${rest}`;
};

/** @param {{ retryCount?: number, error?: any, maxRetries?: number, baseDelay?: number, maxDelay?: number }} [params] */
const getRetryPlan = ({
  retryCount,
  error,
  maxRetries = 3,
  baseDelay = 1000,
  maxDelay = 30000,
} = {}) => {
  const nextRetryCount =
    (typeof retryCount === "number" && Number.isFinite(retryCount) ? retryCount : 0) + 1;
  const normalizedMaxRetries = Number.isFinite(maxRetries) ? Math.max(0, maxRetries) : 3;

  const retryable = shouldRetryDownloadError(error);
  if (!retryable || nextRetryCount > normalizedMaxRetries) {
    return {
      action: "fail",
      retryCount: nextRetryCount,
      delay: 0,
    };
  }

  return {
    action: "retry",
    retryCount: nextRetryCount,
    delay: Math.max(
      getRetryDelayMs(nextRetryCount, baseDelay, maxDelay),
      Math.min(120000, Number(error?.retryAfterMs) || 0),
    ),
  };
};

/**
 * @param {{ inPendingQueue?: boolean, hasAbortController?: boolean }} [params]
 */
const getCancelPlan = ({ inPendingQueue = false, hasAbortController = false } = {}) => {
  if (inPendingQueue) return "remove-pending";
  if (hasAbortController) return "abort-active";
  return "noop";
};

/** @param {string} status */
const canManualRetry = (status) => !["queued", "active", "retrying"].includes(status);

/**
 * @param {number} activeCount
 * @param {number} [maxActive]
 */
const getQueueSlots = (activeCount, maxActive = 2) => {
  const current = Number.isFinite(activeCount) ? Math.max(0, activeCount) : 0;
  const limit = Number.isFinite(maxActive) ? Math.max(0, maxActive) : 0;
  return Math.max(0, limit - current);
};

/**
 * @param {string[] | null | undefined} pendingStatuses
 * @param {number} slots
 * @returns {number[]}
 */
const planPendingSelection = (pendingStatuses, slots) => {
  /** @type {number[]} */
  const selectedIndexes = [];
  const maxToTake = Number.isFinite(slots) ? Math.max(0, Math.floor(slots)) : 0;
  if (!Array.isArray(pendingStatuses) || maxToTake === 0) return selectedIndexes;

  for (let index = 0; index < pendingStatuses.length; index += 1) {
    if (selectedIndexes.length >= maxToTake) break;
    if (pendingStatuses[index] === "queued") selectedIndexes.push(index);
  }

  return selectedIndexes;
};

/** @param {{ pendingStatuses?: string[], activeCount?: number, maxActive?: number }} [params] */
const getQueueActivationIndexes = ({ pendingStatuses, activeCount = 0, maxActive = 2 } = {}) => {
  const slots = getQueueSlots(activeCount, maxActive);
  if (slots === 0) return [];
  return planPendingSelection(pendingStatuses, slots);
};

const DELIVERY_DISK = "disk";
const DELIVERY_BROWSER = "browser";

// The picker writes bytes through a FileSystemWritableFileStream, so the file is
// already on disk. Every other strategy returns control to the browser or the
// userscript manager and cannot confirm a completed write.
/** @param {string | null | undefined} saveResult */
const getDeliveryKind = (saveResult) =>
  saveResult === "picker" ? DELIVERY_DISK : DELIVERY_BROWSER;

/**
 * @param {Array<{ status?: string, delivery?: string }>} [entries]
 * @returns {TelBatchSummary}
 */
const summarizeBatch = (entries = []) => {
  /** @type {TelBatchSummary} */
  const summary = {
    total: 0,
    queued: 0,
    active: 0,
    retrying: 0,
    savedToDisk: 0,
    handedToBrowser: 0,
    failed: 0,
    aborted: 0,
    finished: 0,
    outstanding: 0,
    done: 0,
  };
  if (!Array.isArray(entries)) return summary;

  for (const entry of entries) {
    summary.total += 1;
    const status = String(entry?.status || "queued");
    switch (status) {
      case "completed":
        if (entry?.delivery === DELIVERY_DISK) summary.savedToDisk += 1;
        else summary.handedToBrowser += 1;
        break;
      case "queued":
        summary.queued += 1;
        break;
      case "active":
        summary.active += 1;
        break;
      case "retrying":
        summary.retrying += 1;
        break;
      case "failed":
        summary.failed += 1;
        break;
      case "aborted":
        summary.aborted += 1;
        break;
      default:
        summary.queued += 1;
        break;
    }
  }

  summary.finished = summary.savedToDisk + summary.handedToBrowser;
  summary.outstanding = summary.queued + summary.active + summary.retrying;
  summary.done = summary.finished + summary.aborted + summary.failed;
  return summary;
};

/** @param {{ browserLocale?: string, dictionary?: Record<string, any>, aliasMap?: Record<string, string>, fallbackLocale?: string }} [params] */
const detectBrowserLocaleCode = ({
  browserLocale,
  dictionary,
  aliasMap = DEFAULT_LOCALE_ALIAS_MAP,
  fallbackLocale = "en",
} = {}) => {
  const raw = String(browserLocale || "").toLowerCase();
  const exact = aliasMap[raw];
  if (exact) return exact;
  const base = raw.split(/[-_]/)[0];
  return aliasMap[base] || (dictionary?.[base] ? base : fallbackLocale);
};

/** @param {{ requestedLocale?: string, browserLocale?: string, dictionary?: Record<string, any>, aliasMap?: Record<string, string>, fallbackLocale?: string }} [params] */
const normalizeLocaleCode = ({
  requestedLocale,
  browserLocale,
  dictionary,
  aliasMap = DEFAULT_LOCALE_ALIAS_MAP,
  fallbackLocale = "en",
} = {}) => {
  const requested = String(requestedLocale || "").toLowerCase();
  if (!requested || requested === "auto") {
    return detectBrowserLocaleCode({
      browserLocale,
      dictionary,
      aliasMap,
      fallbackLocale,
    });
  }

  const mapped = aliasMap[requested] || requested;
  if (dictionary?.[mapped]) return mapped;
  const base = mapped.split(/[-_]/)[0];
  return dictionary?.[base] ? base : fallbackLocale;
};

/** @param {{ dictionary?: Record<string, any>, locale?: string, key?: string, fallback?: string, fallbackLocale?: string }} [params] */
const translateDictionaryKey = ({
  dictionary,
  locale = "",
  key,
  fallback = "",
  fallbackLocale = "en",
} = {}) => {
  if (!key) return fallback;
  return dictionary?.[locale]?.[key] ?? dictionary?.[fallbackLocale]?.[key] ?? fallback;
};

/** @param {string} metaText */
const parseUserscriptVersion = (metaText) => {
  const match = String(metaText || "").match(/^\/\/\s*@version\s+([^\s]+)\s*$/m);
  return match ? match[1].trim() : null;
};

/** @param {string} rawVersion */
const parseSemverParts = (rawVersion) => {
  const match = String(rawVersion || "")
    .trim()
    .match(/^v?(\d+(?:\.\d+)*)(?:-([0-9A-Za-z.-]+))?$/);
  if (!match) return null;
  return {
    core: match[1].split(".").map(Number),
    prerelease: match[2] || "",
  };
};

/**
 * Compares two version strings (`-1` if current < remote, `0` if equal, `1` if current > remote, or `null` if invalid).
 * @param {string} current
 * @param {string} remote
 */
const compareSemver = (current, remote) => {
  const a = parseSemverParts(current);
  const b = parseSemverParts(remote);
  if (!a || !b) return null;
  const len = Math.max(a.core.length, b.core.length);
  for (let i = 0; i < len; i += 1) {
    const left = a.core[i] || 0;
    const right = b.core[i] || 0;
    if (left < right) return -1;
    if (left > right) return 1;
  }
  if (!a.prerelease && b.prerelease) return 1;
  if (a.prerelease && !b.prerelease) return -1;
  if (a.prerelease < b.prerelease) return -1;
  if (a.prerelease > b.prerelease) return 1;
  return 0;
};

export {
  ALLOWED_DOWNLOAD_LOCATIONS,
  ALLOWED_UI_LANGUAGES,
  ALLOWED_UI_STYLES,
  ALLOWED_UI_THEMES,
  applyFileNameTemplate,
  canManualRetry,
  compareSemver,
  DEFAULT_LOCALE_ALIAS_MAP,
  DEFAULT_SETTINGS,
  DELIVERY_BROWSER,
  DELIVERY_DISK,
  detectBrowserLocaleCode,
  extractFileName,
  formatBytes,
  formatRemaining,
  getCancelPlan,
  getDeliveryKind,
  getExtensionFromMime,
  getQueueActivationIndexes,
  getQueueSlots,
  getRetryDelayMs,
  getRetryPlan,
  hashCode,
  isFilteredMessage,
  isPlainObject,
  isSafePattern,
  isValidMimeType,
  makeUniqueFileName,
  mediaIdentity,
  normalizeLocaleCode,
  normalizeMediaUrl,
  normalizeSettings,
  parseDownloadRange,
  parseFilterRules,
  parseUserscriptVersion,
  planPendingSelection,
  resumeRecordKey,
  SUPPORTED_MIMES,
  safeJsonParse,
  sanitizeFileName,
  shouldRetryDownloadError,
  strongTag,
  summarizeBatch,
  translateDictionaryKey,
  validResumeRecord,
};
