const { describe, test } = require("node:test");
const assert = require("node:assert/strict");

const {
  hashCode,
  safeJsonParse,
  isPlainObject,
  strongTag,
  resumeRecordKey,
  validResumeRecord,
  normalizeSettings,
  DEFAULT_SETTINGS,
  extractFileName,
  getExtensionFromMime,
  isValidMimeType,
  shouldRetryDownloadError,
  getRetryDelayMs,
  getRetryPlan,
  formatRemaining,
  applyFileNameTemplate,
  makeUniqueFileName,
  sanitizeFileName,
  getCancelPlan,
  canManualRetry,
  getQueueSlots,
  planPendingSelection,
  getQueueActivationIndexes,
  DELIVERY_DISK,
  DELIVERY_BROWSER,
  getDeliveryKind,
  summarizeBatch,
  DEFAULT_LOCALE_ALIAS_MAP,
  detectBrowserLocaleCode,
  normalizeLocaleCode,
  translateDictionaryKey,
  parseUserscriptVersion,
  compareSemver,
} = require("../src/pure.js");

describe("safeJsonParse", () => {
  test("returns fallback for invalid JSON", () => {
    assert.deepEqual(safeJsonParse("{bad-json", { ok: true }), { ok: true });
  });

  test("strips dangerous prototype keys during parse", () => {
    const value = safeJsonParse('{"ok":1,"__proto__":{"polluted":true}}', null);
    assert.deepEqual(value, { ok: 1 });
    assert.strictEqual({}.polluted, undefined);
  });
});

describe("isPlainObject", () => {
  test("accepts plain objects and null-prototype objects", () => {
    assert.strictEqual(isPlainObject({ a: 1 }), true);
    assert.strictEqual(isPlainObject(Object.create(null)), true);
  });

  test("rejects arrays, primitives and class instances", () => {
    class Sample {}
    assert.strictEqual(isPlainObject([1, 2]), false);
    assert.strictEqual(isPlainObject("x"), false);
    assert.strictEqual(isPlainObject(new Sample()), false);
  });
});

describe("hashCode", () => {
  test("returns the same value for the same input", () => {
    assert.strictEqual(hashCode("foo"), hashCode("foo"));
  });
  test("returns different values for different inputs", () => {
    assert.notStrictEqual(hashCode("foo"), hashCode("bar"));
  });
  test("returns an unsigned 32-bit integer", () => {
    const value = hashCode("https://example.com/path?q=1");
    assert.strictEqual(Number.isInteger(value), true);
    assert.ok(value >= 0);
    assert.ok(value <= 0xffffffff);
  });
});

describe("normalizeSettings", () => {
  test("fills in defaults from an empty object", () => {
    assert.deepEqual(normalizeSettings({}), DEFAULT_SETTINGS);
  });
  test("coerces non-boolean truthy values to booleans", () => {
    const result = normalizeSettings({ enableNotifications: 0 });
    assert.strictEqual(result.enableNotifications, false);
  });
  test("normalizes experimental stream capture flag", () => {
    assert.strictEqual(
      normalizeSettings({ enableExperimentalStreamCapture: 1 }).enableExperimentalStreamCapture,
      true,
    );
    assert.strictEqual(
      normalizeSettings({ enableExperimentalStreamCapture: 0 }).enableExperimentalStreamCapture,
      false,
    );
  });
  test("accepts valid downloadLocation values", () => {
    for (const location of ["browser", "picker", "tab", "auto"]) {
      assert.strictEqual(
        normalizeSettings({ downloadLocation: location }).downloadLocation,
        location,
      );
    }
  });
  test("rejects unknown downloadLocation values", () => {
    assert.strictEqual(normalizeSettings({ downloadLocation: "ftp" }).downloadLocation, "browser");
  });
  test("clamps the simultaneous download limit between one and four", () => {
    assert.strictEqual(normalizeSettings({ maxActiveDownloads: 3 }).maxActiveDownloads, 3);
    assert.strictEqual(normalizeSettings({ maxActiveDownloads: 0 }).maxActiveDownloads, 1);
    assert.strictEqual(normalizeSettings({ maxActiveDownloads: 9 }).maxActiveDownloads, 4);
    assert.strictEqual(normalizeSettings({ maxActiveDownloads: 2.6 }).maxActiveDownloads, 3);
    assert.strictEqual(normalizeSettings({ maxActiveDownloads: "x" }).maxActiveDownloads, 2);
    assert.strictEqual(normalizeSettings({}).maxActiveDownloads, 2);
  });
  test("accepts valid uiLanguage values", () => {
    assert.strictEqual(normalizeSettings({ uiLanguage: "ru" }).uiLanguage, "ru");
    assert.strictEqual(normalizeSettings({ uiLanguage: "AUTO" }).uiLanguage, "auto");
  });
  test("rejects unknown uiLanguage values", () => {
    assert.strictEqual(normalizeSettings({ uiLanguage: "xx" }).uiLanguage, "auto");
  });
  test("normalizes uiStyle, uiTheme, legacy style aliases and hasSeenOnboarding values", () => {
    assert.strictEqual(normalizeSettings({}).uiStyle, "convex");
    assert.strictEqual(normalizeSettings({ uiStyle: "ISLAND" }).uiStyle, "island");
    assert.strictEqual(normalizeSettings({ uiStyle: "CAELESTIA" }).uiStyle, "convex");
    assert.strictEqual(normalizeSettings({ uiStyle: "MINFLAIR" }).uiStyle, "island");
    assert.strictEqual(normalizeSettings({ uiStyle: "unknown" }).uiStyle, "convex");
    assert.strictEqual(normalizeSettings({ uiTheme: "LIGHT" }).uiTheme, "light");
    assert.strictEqual(normalizeSettings({ uiTheme: "dark" }).uiTheme, "dark");
    assert.strictEqual(normalizeSettings({ uiTheme: "sepia" }).uiTheme, "auto");
    assert.strictEqual(normalizeSettings({ hasSeenOnboarding: 1 }).hasSeenOnboarding, true);
    assert.strictEqual(normalizeSettings({}).hasSeenOnboarding, false);
    assert.strictEqual(normalizeSettings({}).uiSurface, "native");
    assert.strictEqual(normalizeSettings({ uiSurface: "ACRYLIC" }).uiSurface, "acrylic");
    assert.strictEqual(normalizeSettings({ uiSurface: "GLASS" }).uiSurface, "acrylic");
    assert.strictEqual(normalizeSettings({ uiSurface: "glassmorphism" }).uiSurface, "acrylic");
    assert.strictEqual(normalizeSettings({ uiSurface: "SOLID" }).uiSurface, "native");
    assert.strictEqual(normalizeSettings({ uiSurface: "neon" }).uiSurface, "native");
  });
});

describe("getExtensionFromMime", () => {
  test("maps known mimes", () => {
    assert.strictEqual(getExtensionFromMime("video/mp4"), "mp4");
    assert.strictEqual(getExtensionFromMime("audio/mpeg"), "mp3");
    assert.strictEqual(getExtensionFromMime("image/jpeg"), "jpg");
  });
  test("ignores parameters after `;`", () => {
    assert.strictEqual(getExtensionFromMime("video/mp4; codecs=avc1.42E01E"), "mp4");
  });
  test("falls back to defaultExt", () => {
    assert.strictEqual(getExtensionFromMime("", "bin"), "bin");
    assert.strictEqual(getExtensionFromMime(null, "dat"), "dat");
  });
});

describe("isValidMimeType", () => {
  test("accepts known mime in known category", () => {
    assert.strictEqual(isValidMimeType("video/mp4", "video"), true);
  });
  test("accepts category prefix even for unknown mime", () => {
    assert.strictEqual(isValidMimeType("video/exotic-codec", "video"), true);
  });
  test("rejects mismatched categories", () => {
    assert.strictEqual(isValidMimeType("audio/mpeg", "video"), false);
  });
});

describe("extractFileName", () => {
  test("returns the last path segment when it has an extension", () => {
    assert.strictEqual(extractFileName("https://example.com/path/file.mp4"), "file.mp4");
  });
  test("appends the default extension when the URL has no filename", () => {
    const name = extractFileName("https://example.com/stream/abc", "mp4");
    assert.match(name, /\.mp4$/);
    assert.strictEqual(name.startsWith("telegram_"), true);
  });
  test("uses JSON metadata when the last segment is encoded", () => {
    const meta = encodeURIComponent(JSON.stringify({ fileName: "video.mov" }));
    assert.strictEqual(extractFileName(`https://example.com/stream/${meta}`), "video.mov");
  });

  test("returns decoded unicode filename from URL path", () => {
    const encoded = "%D1%84%D0%B0%D0%B9%D0%BB.mp4";
    assert.strictEqual(extractFileName(`https://example.com/path/${encoded}`), "файл.mp4");
  });

  test("keeps undecodable filename segment without throwing", () => {
    assert.strictEqual(extractFileName("https://example.com/path/%E0%A4%A.mp4"), "%E0%A4%A.mp4");
  });
});

describe("shouldRetryDownloadError", () => {
  test("retries on transient network TypeError", () => {
    assert.strictEqual(shouldRetryDownloadError(new TypeError("Failed to fetch")), true);
  });

  test("retries on 429 and 5xx response errors", () => {
    assert.strictEqual(shouldRetryDownloadError(new Error("Unexpected response: 429")), true);
    assert.strictEqual(shouldRetryDownloadError(new Error("Unexpected response: 503")), true);
  });

  test("does not retry on abort and data-integrity errors", () => {
    assert.strictEqual(
      shouldRetryDownloadError(Object.assign(new Error("aborted"), { name: "AbortError" })),
      false,
    );
    assert.strictEqual(shouldRetryDownloadError(new Error("Chunk offset mismatch")), false);
    assert.strictEqual(
      shouldRetryDownloadError(new Error("Unexpected MIME type: text/html")),
      false,
    );
  });

  test("retries on explicit NetworkError names", () => {
    assert.strictEqual(
      shouldRetryDownloadError({
        name: "NetworkError",
        message: "connection dropped",
      }),
      true,
    );
  });
});

describe("getRetryDelayMs", () => {
  test("uses exponential backoff from base delay", () => {
    assert.strictEqual(getRetryDelayMs(1, 1000), 1000);
    assert.strictEqual(getRetryDelayMs(2, 1000), 2000);
    assert.strictEqual(getRetryDelayMs(3, 1000), 4000);
  });

  test("caps delay by maxDelay", () => {
    assert.strictEqual(getRetryDelayMs(10, 1000, 5000), 5000);
  });

  test("normalizes invalid inputs", () => {
    assert.strictEqual(getRetryDelayMs(0, 1000), 1000);
    assert.strictEqual(getRetryDelayMs(NaN, 1000), 1000);
    assert.strictEqual(getRetryDelayMs(2, -100), 0);
  });
});

describe("formatRemaining", () => {
  test("formats minutes and seconds", () => {
    assert.strictEqual(formatRemaining(1000, 250, 100), "0:08");
    assert.strictEqual(formatRemaining(7200, 0, 100), "1:12");
  });

  test("adds hours for long transfers", () => {
    assert.strictEqual(formatRemaining(400000, 0, 100), "1:06:40");
    assert.strictEqual(formatRemaining(3600, 0, 1), "1:00:00");
  });

  test("returns an empty string when the estimate is unknown", () => {
    assert.strictEqual(formatRemaining(null, 10, 100), "");
    assert.strictEqual(formatRemaining(100, 10, 0), "");
    assert.strictEqual(formatRemaining(100, 100, 50), "");
    assert.strictEqual(formatRemaining(100, 150, 50), "");
  });
});

describe("applyFileNameTemplate", () => {
  const now = new Date(2026, 11, 16, 9, 5, 7);
  test("keeps the original name by default", () => {
    assert.strictEqual(
      applyFileNameTemplate("{name}", { base: "photo", extension: "jpg", now }),
      "photo.jpg",
    );
  });
  test("expands date, time, index, name and extension", () => {
    assert.strictEqual(
      applyFileNameTemplate("{date}_{time}_{index}_{name}.{ext}", {
        base: "clip",
        extension: "mp4",
        index: 7,
        now,
      }),
      "2026-12-16_09-05-07_007_clip.mp4",
    );
  });
  test("drops unknown placeholders and turns unsafe characters into dashes", () => {
    assert.strictEqual(
      applyFileNameTemplate("{name} {unknown}", { base: "a<b>:c", extension: "png", now }),
      "a-b--c.png",
    );
  });
  test("keeps an extension written in the pattern", () => {
    assert.strictEqual(
      applyFileNameTemplate("{name}.webm", { base: "x", extension: "mp4", now }),
      "x.webm",
    );
  });
});

describe("sanitizeFileName", () => {
  test("blocks reserved Windows names and trailing dots", () => {
    assert.strictEqual(sanitizeFileName("CON.txt"), "_CON.txt");
    assert.strictEqual(sanitizeFileName("lpt9.mp4"), "_lpt9.mp4");
    assert.strictEqual(sanitizeFileName("photo. ", "jpg"), "photo.jpg");
  });
  test("strips bidi overrides and keeps an extension", () => {
    assert.strictEqual(sanitizeFileName("a\u202eb.jpg"), "a-b.jpg");
  });
  test("caps long unicode names by code points", () => {
    const name = sanitizeFileName(`${"ы".repeat(300)}.jpg`);
    assert.ok(Array.from(name).length <= 120);
    assert.ok(name.endsWith(".jpg"));
  });
  test("never returns an empty stem", () => {
    assert.strictEqual(sanitizeFileName("   ", "mp4"), "file.mp4");
    assert.strictEqual(sanitizeFileName("", "mp4"), "file.mp4");
  });
});

describe("makeUniqueFileName", () => {
  test("adds a numeric suffix before the extension", () => {
    const used = new Set(["photo.jpg"]);
    assert.strictEqual(makeUniqueFileName("photo.jpg", used), "photo (2).jpg");
    used.add("photo (2).jpg");
    assert.strictEqual(makeUniqueFileName("photo.jpg", used), "photo (3).jpg");
  });
  test("compares names case-insensitively", () => {
    assert.strictEqual(makeUniqueFileName("Photo.JPG", new Set(["photo.jpg"])), "Photo (2).JPG");
  });
  test("returns the original name when free", () => {
    assert.strictEqual(makeUniqueFileName("clip.mp4", new Set()), "clip.mp4");
  });
});

describe("getRetryPlan", () => {
  test("returns retry action with incremented counter and delay", () => {
    const plan = getRetryPlan({
      retryCount: 0,
      error: new TypeError("Failed to fetch"),
      maxRetries: 3,
      baseDelay: 1000,
    });

    assert.deepEqual(plan, { action: "retry", retryCount: 1, delay: 1000 });
  });

  test("returns fail action when max retries exceeded", () => {
    const plan = getRetryPlan({
      retryCount: 3,
      error: new TypeError("Failed to fetch"),
      maxRetries: 3,
      baseDelay: 1000,
    });

    assert.deepEqual(plan, { action: "fail", retryCount: 4, delay: 0 });
  });

  test("returns fail action for non-retryable errors", () => {
    const plan = getRetryPlan({
      retryCount: 1,
      error: new Error("Unexpected MIME type: text/html"),
      maxRetries: 3,
      baseDelay: 1000,
    });

    assert.deepEqual(plan, { action: "fail", retryCount: 2, delay: 0 });
  });

  test("normalizes invalid retryCount and retries from attempt one", () => {
    const plan = getRetryPlan({
      retryCount: Number.NaN,
      error: new TypeError("Network unstable"),
      maxRetries: 2,
      baseDelay: 500,
    });

    assert.deepEqual(plan, { action: "retry", retryCount: 1, delay: 500 });
  });
});

describe("getCancelPlan", () => {
  test("removes task from pending queue when present", () => {
    assert.strictEqual(
      getCancelPlan({ inPendingQueue: true, hasAbortController: true }),
      "remove-pending",
    );
  });

  test("aborts active task when not pending and abort controller exists", () => {
    assert.strictEqual(
      getCancelPlan({ inPendingQueue: false, hasAbortController: true }),
      "abort-active",
    );
  });

  test("returns noop when neither pending nor active", () => {
    assert.strictEqual(getCancelPlan({ inPendingQueue: false, hasAbortController: false }), "noop");
  });
});

describe("canManualRetry", () => {
  test("blocks retry for queued, active and retrying statuses", () => {
    assert.strictEqual(canManualRetry("queued"), false);
    assert.strictEqual(canManualRetry("active"), false);
    assert.strictEqual(canManualRetry("retrying"), false);
  });

  test("allows retry for terminal statuses", () => {
    assert.strictEqual(canManualRetry("failed"), true);
    assert.strictEqual(canManualRetry("aborted"), true);
    assert.strictEqual(canManualRetry("completed"), true);
  });
});

describe("getQueueSlots", () => {
  test("returns remaining slots based on active and max", () => {
    assert.strictEqual(getQueueSlots(0, 2), 2);
    assert.strictEqual(getQueueSlots(1, 2), 1);
    assert.strictEqual(getQueueSlots(2, 2), 0);
  });

  test("normalizes invalid values", () => {
    assert.strictEqual(getQueueSlots(-1, 2), 2);
    assert.strictEqual(getQueueSlots(1, -2), 0);
    assert.strictEqual(getQueueSlots(NaN, NaN), 0);
  });

  test("never returns negative slots when active exceeds max", () => {
    assert.strictEqual(getQueueSlots(5, 2), 0);
  });
});

describe("planPendingSelection", () => {
  test("selects first queued indexes up to available slots", () => {
    const indexes = planPendingSelection(["queued", "retrying", "queued", "queued"], 2);
    assert.deepEqual(indexes, [0, 2]);
  });

  test("returns empty for zero slots or invalid input", () => {
    assert.deepEqual(planPendingSelection(["queued"], 0), []);
    assert.deepEqual(planPendingSelection(null, 2), []);
  });

  test("skips non-queued statuses and preserves order", () => {
    const indexes = planPendingSelection(["active", "queued", "aborted", "queued"], 5);
    assert.deepEqual(indexes, [1, 3]);
  });

  test("takes up to floored slot count", () => {
    const indexes = planPendingSelection(["queued", "queued", "queued"], 1.9);
    assert.deepEqual(indexes, [0]);
  });
});

describe("getQueueActivationIndexes", () => {
  test("derives slots from active count and max limit", () => {
    const indexes = getQueueActivationIndexes({
      pendingStatuses: ["queued", "queued", "active"],
      activeCount: 1,
      maxActive: 2,
    });
    assert.deepEqual(indexes, [0]);
  });

  test("returns empty when there are no free slots", () => {
    const indexes = getQueueActivationIndexes({
      pendingStatuses: ["queued", "queued"],
      activeCount: 2,
      maxActive: 2,
    });
    assert.deepEqual(indexes, []);
  });

  test("handles invalid input object safely", () => {
    assert.deepEqual(getQueueActivationIndexes(), []);
    assert.deepEqual(
      getQueueActivationIndexes({ pendingStatuses: "queued", activeCount: 0, maxActive: 2 }),
      [],
    );
  });
});

describe("i18n pure helpers", () => {
  const dictionary = {
    en: { hello: "Hello", common: "Common" },
    ru: { hello: "Privet" },
    kr: { hello: "Annyeong" },
    du: { hello: "Hallo" },
    tw: { hello: "Nihao TW" },
  };

  test("detectBrowserLocaleCode maps aliases and falls back", () => {
    assert.strictEqual(
      detectBrowserLocaleCode({
        browserLocale: "ko-KR",
        dictionary,
        aliasMap: DEFAULT_LOCALE_ALIAS_MAP,
        fallbackLocale: "en",
      }),
      "kr",
    );

    assert.strictEqual(
      detectBrowserLocaleCode({
        browserLocale: "xx-YY",
        dictionary,
        aliasMap: DEFAULT_LOCALE_ALIAS_MAP,
        fallbackLocale: "en",
      }),
      "en",
    );
  });

  test("normalizeLocaleCode supports auto, aliases and unknown values", () => {
    assert.strictEqual(
      normalizeLocaleCode({
        requestedLocale: "auto",
        browserLocale: "zh-HK",
        dictionary,
        aliasMap: DEFAULT_LOCALE_ALIAS_MAP,
        fallbackLocale: "en",
      }),
      "tw",
    );

    assert.strictEqual(
      normalizeLocaleCode({
        requestedLocale: "nl",
        browserLocale: "en-US",
        dictionary,
        aliasMap: DEFAULT_LOCALE_ALIAS_MAP,
        fallbackLocale: "en",
      }),
      "du",
    );

    assert.strictEqual(
      normalizeLocaleCode({
        requestedLocale: "xx",
        browserLocale: "en-US",
        dictionary,
        aliasMap: DEFAULT_LOCALE_ALIAS_MAP,
        fallbackLocale: "en",
      }),
      "en",
    );

    assert.strictEqual(
      normalizeLocaleCode({
        requestedLocale: "ko",
        browserLocale: "en-US",
        dictionary,
        aliasMap: DEFAULT_LOCALE_ALIAS_MAP,
        fallbackLocale: "en",
      }),
      "kr",
    );
  });

  test("translateDictionaryKey falls back to english and explicit fallback", () => {
    assert.strictEqual(
      translateDictionaryKey({
        dictionary,
        locale: "ru",
        key: "hello",
        fallback: "-",
        fallbackLocale: "en",
      }),
      "Privet",
    );

    assert.strictEqual(
      translateDictionaryKey({
        dictionary,
        locale: "ru",
        key: "common",
        fallback: "-",
        fallbackLocale: "en",
      }),
      "Common",
    );

    assert.strictEqual(
      translateDictionaryKey({
        dictionary,
        locale: "ru",
        key: "missing",
        fallback: "Fallback",
        fallbackLocale: "en",
      }),
      "Fallback",
    );
  });

  test("returns explicit fallback for empty keys", () => {
    assert.strictEqual(
      translateDictionaryKey({
        dictionary,
        locale: "en",
        key: "",
        fallback: "N/A",
        fallbackLocale: "en",
      }),
      "N/A",
    );
  });
});

describe("resume record helpers", () => {
  const base = "https://web.telegram.org/a/";
  const makeRecord = (overrides = {}) => {
    const url = "https://web.telegram.org/file.mp4";
    return {
      key: resumeRecordKey("video", url),
      url,
      mediaKind: "video",
      mime: "video/mp4",
      etag: '"one"',
      totalSize: 6,
      nextOffset: 3,
      chunks: [new Blob(["abc"])],
      updatedAt: Date.now(),
      ...overrides,
    };
  };

  test("strongTag accepts only strong opaque validators", () => {
    assert.strictEqual(strongTag('"abc"'), true);
    assert.strictEqual(strongTag('W/"abc"'), false);
    assert.strictEqual(strongTag("abc"), false);
    assert.strictEqual(strongTag(null), false);
  });

  test("validResumeRecord accepts a consistent checkpoint", () => {
    assert.strictEqual(validResumeRecord(makeRecord(), base), true);
  });

  test("validResumeRecord rejects changed identity, ranges and bytes", () => {
    assert.strictEqual(validResumeRecord(makeRecord({ etag: null }), base), false);
    assert.strictEqual(validResumeRecord(makeRecord({ nextOffset: 4 }), base), false);
    assert.strictEqual(validResumeRecord(makeRecord({ totalSize: 3 }), base), false);
    assert.strictEqual(
      validResumeRecord(makeRecord({ url: "https://other.test/file.mp4" }), base),
      false,
    );
  });
});

describe("getDeliveryKind", () => {
  test("treats only the native picker result as a disk write", () => {
    assert.strictEqual(getDeliveryKind("picker"), DELIVERY_DISK);
    assert.strictEqual(getDeliveryKind("gm-picker"), DELIVERY_BROWSER);
    assert.strictEqual(getDeliveryKind("browser"), DELIVERY_BROWSER);
    assert.strictEqual(getDeliveryKind("tab"), DELIVERY_BROWSER);
    assert.strictEqual(getDeliveryKind(undefined), DELIVERY_BROWSER);
  });
});

describe("summarizeBatch", () => {
  test("counts statuses and delivery kinds", () => {
    const summary = summarizeBatch([
      { status: "queued" },
      { status: "active" },
      { status: "retrying" },
      { status: "completed", delivery: "disk" },
      { status: "completed", delivery: "browser" },
      { status: "completed" },
      { status: "failed" },
      { status: "aborted" },
    ]);

    assert.deepEqual(summary, {
      total: 8,
      queued: 1,
      active: 1,
      retrying: 1,
      savedToDisk: 1,
      handedToBrowser: 2,
      failed: 1,
      aborted: 1,
      finished: 3,
      outstanding: 3,
      done: 5,
    });
  });

  test("handles empty and malformed input", () => {
    assert.deepEqual(summarizeBatch(), {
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
    });
    assert.strictEqual(summarizeBatch("nope").total, 0);
    const partial = summarizeBatch([{}, { status: "unknown" }]);
    assert.strictEqual(partial.total, 2);
    assert.strictEqual(partial.queued, 2);
  });
});

describe("version helpers", () => {
  test("parseUserscriptVersion extracts @version header cleanly", () => {
    assert.strictEqual(
      parseUserscriptVersion("// ==UserScript==\n// @version   2.3.1 \n// ==/UserScript=="),
      "2.3.1",
    );
    assert.strictEqual(parseUserscriptVersion("// @version\t2.1.0-beta.1"), "2.1.0-beta.1");
    assert.strictEqual(parseUserscriptVersion("// no version here"), null);
    assert.strictEqual(parseUserscriptVersion(""), null);
  });

  test("compareSemver orders major, minor, patch, and prerelease versions", () => {
    assert.strictEqual(compareSemver("2.1.0", "2.1.0"), 0);
    assert.strictEqual(compareSemver("v2.1.0", "2.3.0"), -1);
    assert.strictEqual(compareSemver("2.1.0", "2.10.0"), -1);
    assert.strictEqual(compareSemver("2.3.0", "2.2.9"), 1);
    assert.strictEqual(compareSemver("2.1", "2.1.0"), 0);
    assert.strictEqual(compareSemver("2.1.0-beta", "2.1.0"), -1);
    assert.strictEqual(compareSemver("2.1.0", "2.1.0-rc1"), 1);
    assert.strictEqual(compareSemver("2.1.0-alpha", "2.1.0-beta"), -1);
    assert.strictEqual(compareSemver("bad", "2.1.0"), null);
    assert.strictEqual(compareSemver("2.1.0", ""), null);
  });
});

test("filter rules refuse patterns that could freeze the tab", () => {
  const {
    isFilteredMessage,
    isSafePattern,
    parseFilterRules,
    formatBytes,
  } = require("../src/pure");
  for (const bad of ["(a+)+$", "((a+))+", "(a|a)*b", "(.*x){5,}", "a*b*c*d*", ""])
    assert.equal(isSafePattern(bad), false, bad);
  for (const good of ["promo\\s+\\d+", "(?:sale|free) now", "[(+*]+x", "\\(a+\\)+"])
    assert.equal(isSafePattern(good), true, good);
  const { rules, errors } = parseFilterRules(
    "# note\nspam\n/(a+)+/\n/[/\n[Chat]\n/x\\d/i\n[*]\nend",
  );
  assert.equal(rules.length, 3);
  assert.equal(errors.length, 2);
  assert.ok(isFilteredMessage(rules, "any", "some SPAM"));
  assert.ok(isFilteredMessage(rules, "chat", "X1"));
  assert.ok(!isFilteredMessage(rules, "other", "X1"));
  assert.equal(formatBytes(1536), "1.5 KiB");
});
