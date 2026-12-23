const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { webcrypto } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { verifyArchive } = require("../scripts/verify-archive.js");
const { JSDOM, VirtualConsole } = require("jsdom");
const {
  extractFileName,
  normalizeMediaUrl,
  parseDownloadRange,
  normalizeSettings,
  mediaIdentity,
} = require("../src/pure");
const telegramFixtures = {
  webAAlbum: () => `<div id="MiddleColumn">
    <div class="Message is-selected">
      <div class="album-item is-selected"><video src="/media/a1.mp4"></video><img class="media-photo" src="/media/a1-poster.jpg"></div>
      <div class="album-item"><video src="/media/a2.mp4"></video></div>
      <div class="album-item is-selected"><img class="media-photo" src="/media/a3.jpg"></div>
    </div>
  </div>`,
  webKAlbum: () => `<div id="column-center">
    <div class="bubble is-selected">
      <div class="album-item is-selected"><video src="/media/k1.mp4"></video></div>
      <div class="album-item is-selected"><img class="media-photo" src="/media/k2-thumb.jpg" data-full-src="/media/k2.jpg"></div>
      <div class="album-item"><img class="media-photo" src="/media/k3.jpg"></div>
    </div>
  </div>`,
  webAAlbumWrapperOnly: () => `<div id="MiddleColumn">
    <div class="Message is-selected">
      <div class="album-item"><video src="/media/w1.mp4"></video></div>
      <div class="album-item"><video src="/media/w2.mp4"></video></div>
    </div>
  </div>`,
  webKVideoAlbum: () => `<div id="column-center">
    <div class="bubble is-album is-selected">
      <div class="album-item"><video src="/media/kv1.mp4"></video><img class="media-photo" src="/media/kv1-poster.jpg"></div>
      <div class="album-item"><video src="/media/kv2.mp4"></video></div>
      <div class="album-item"><img class="media-photo" src="/media/kp1.jpg"></div>
    </div>
  </div>`,
  webKAttachmentAlbum: () => `<div id="column-center">
    <div class="bubble is-album is-selected">
      <div class="bubble-content">
        <div class="attachment media-container"><video src="/media/av1.mp4"></video><img class="media-photo" src="/media/av1-poster.jpg"></div>
        <div class="attachment media-container"><img class="media-photo" src="/media/ap1.jpg"></div>
      </div>
    </div>
  </div>`,
  negatives:
    () => `<div id="LeftColumn"><div class="Message is-selected"><video src="/media/foreign.mp4"></video></div></div>
  <div id="MiddleColumn">
    <div class="Message is-selected">
      <img class="Avatar media-photo" src="/media/avatar.jpg">
      <img class="thumbnail media-photo" src="/media/thumb.jpg">
      <video src="/media/hidden.mp4" style="display:none"></video>
      <video src="/media/real.mp4"></video>
    </div>
  </div>`,
};
const bundle = require("../scripts/build").build({ test: true });
const releaseBundle = fs.readFileSync(path.resolve(__dirname, "../telegram.user.js"), "utf8");
const base = "https://web.telegram.org/a/#private-chat";
const viewer = `<div id="MediaViewer"><div class="MediaViewerActions"></div>
  <div class="MediaViewerSlide--active"><div class="MediaViewerContent"><div>
  <img src="/photo.jpg"></div></div></div></div>`;
const part = (data, range, headers = {}) =>
  new Response(data, {
    status: range ? 206 : 200,
    headers: {
      "content-type": "video/mp4",
      ...(range ? { "content-range": range } : {}),
      ...headers,
    },
  });
const archiveHtml = `<div id="column-center">
  <div class="bubble is-selected"><div class="attachment media-container"><img class="media-photo" src="/zip1.jpg"></div></div>
  <div class="bubble is-selected"><div class="attachment media-container"><img class="media-photo" src="/zip2.jpg"></div></div>
</div>`;
const jpegResponse = () =>
  new Response(new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: "image/jpeg" }), {
    headers: { "content-type": "image/jpeg" },
  });
const eventually = async (predicate) => {
  // Generous on purpose: shared CI machines are several times slower than a desktop.
  const deadline = Date.now() + 20000;
  do {
    const value = predicate();
    if (value) return value;
    await delay(10);
  } while (Date.now() < deadline);
  assert.fail("Expected condition was not reached");
};
/** jsdom lacks Web Crypto and TextEncoder; the ZIP path needs both. */
/** @param {any} win */
const enableZipSupport = (win) => {
  if (!win.TextEncoder) win.TextEncoder = TextEncoder;
  if (!win.crypto.subtle)
    Object.defineProperty(win.crypto, "subtle", { configurable: true, value: webcrypto.subtle });
};
const boot = async (t, html = "", settings = {}, setup = () => {}, source = bundle) => {
  const errors = [],
    calls = [],
    files = [],
    clicks = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (e) => errors.push(e.message));
  const dom = new JSDOM(html, {
    url: base,
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole,
  });
  const win = dom.window;
  const doc = win.document;
  t.after(() => {
    win.close();
    assert.deepEqual(errors, []);
  });
  win.localStorage.setItem(
    "tel_downloader_settings",
    JSON.stringify({
      _schemaVersion: 2,
      uiLanguage: "ru",
      hasSeenOnboarding: true,
      ...settings,
    }),
  );
  Object.assign(win, {
    Blob,
    Response,
    AbortController,
    fetch: async (url, opts) => {
      calls.push({ url, opts });
      return part("example", null, {
        "content-type": url.endsWith(".jpg") ? "image/jpeg" : "video/mp4",
      });
    },
  });
  win.URL.createObjectURL = (blob) => {
    files.push(blob);
    return "blob:https://web.telegram.org/out";
  };
  win.URL.revokeObjectURL = () => {};
  win.HTMLAnchorElement.prototype.click = function () {
    clicks.push({ download: this.download, href: this.href });
  };
  let api;
  win.__TEL_TEST_HOOK__ = (exposed) => {
    api = exposed;
  };
  // Only the test realm gets references to the closed-over modules.
  setup(win);
  win.eval(source);
  const shadow = () => doc.getElementById("tel-plus-root")?.shadowRoot;
  const shellOne = (s) => shadow()?.querySelector(s) || null;
  const shellAll = (s) => Array.from(shadow()?.querySelectorAll(s) || []);
  await eventually(() => shellOne("#tel-settings-launcher"));
  return {
    win,
    doc,
    api,
    calls,
    files,
    clicks,
    idle: () => eventually(() => api.queueManager.isIdle()),
    one: (s) => doc.querySelector(s),
    shellOne,
    shellAll,
    acceptConfirm: async () => {
      const btn = await eventually(() => shellOne('[data-role="confirm-accept"]'));
      btn.click();
    },
    cancelConfirm: async () => {
      const btn = await eventually(() => shellOne('[data-role="confirm-cancel"]'));
      btn.click();
    },
  };
};

test("URL policy rejects page roots, active formats and unrelated origins", () => {
  for (const input of [
    "/",
    "/a/#123",
    "/k",
    "/z/",
    "javascript:alert(1)",
    "data:text/html,test",
    "data:image/svg+xml,bad",
    "https://telegram.org.invalid/a.mp4",
    "blob:https://other.test/uuid",
    "https://user@web.telegram.org/x",
  ]) {
    assert.equal(normalizeMediaUrl(input, base), null, input);
  }
  assert.equal(normalizeMediaUrl("/file/a", base), "https://web.telegram.org/file/a");
});
test("safe names for Windows, JSON metadata and invalid suffixes", () => {
  assert.equal(
    extractFileName(
      "https://web.telegram.org/a/" +
        encodeURIComponent(JSON.stringify({ fileName: "../../CON.exe" })),
    ),
    "_CON.mp4",
  );
  assert.equal(
    extractFileName(`https://web.telegram.org/a/${encodeURIComponent("файл\u202e.mp4")}`),
    "файл_.mp4",
  );
  assert.ok(extractFileName(`https://web.telegram.org/a/${"a".repeat(500)}.mp4`).length <= 124);
});
test("invalid settings do not enable capture or preserve foreign keys", () => {
  const settings = normalizeSettings({
    enableAdBlocking: "false",
    enableExperimentalStreamCapture: {},
    unknown: "sensitive",
  });
  assert.equal(settings.enableAdBlocking, false);
  assert.equal(settings.enableExperimentalStreamCapture, false);
  assert.equal("unknown" in settings, false);
});
test("byte range boundaries must advance and match the resource size", () => {
  for (const range of [
    "bytes 3-2/5",
    "bytes 2-5/5",
    "bytes 0-1/5",
    "bytes 2-3/6",
    "bytes 2-3/9007199254740999",
    null,
  ]) {
    assert.throws(() => parseDownloadRange(range, 2, 5));
  }
  assert.deepEqual(parseDownloadRange("bytes 2-4/5", 2, 5), { size: 5, length: 3 });
});
test("first render is localized offline and reinjection has no side effects", async (t) => {
  const { win, calls, shellOne, shellAll } = await boot(t);
  win.eval(bundle);
  assert.equal(shellAll("#tel-settings-launcher").length, 1);
  assert.equal(shellOne("#tel-settings-launcher").title, "Настройки");
  assert.equal(win.__TEL_SELFTEST__(), true);
  assert.equal(calls.length, 0);
});
test("switches save at once and preserve schema on reload, explicit ads only", async (t) => {
  const { win, one, shellOne } = await boot(
    t,
    '<div id="MiddleColumn"><div data-sponsored="true">s</div><div class="message">ad learn more</div></div>',
  );
  const show = () => shellOne("#tel-settings-launcher").click();
  const change = () => shellOne(".tel-settings-list").querySelectorAll("[role=switch]")[2].click();
  show();
  change();
  assert.equal(shellOne(".tel-settings-save-btn"), null);
  assert.ok(shellOne(".tel-settings-shell"), "the panel stays open");
  const saved = JSON.parse(win.localStorage.getItem("tel_downloader_settings"));
  assert.equal(saved.enableAdBlocking, true);
  assert.equal(saved._schemaVersion, 2);
  assert.ok(one("#tel-ad-filter"));
  assert.equal(one(".message").style.display, "");
  shellOne("#tel-settings-overlay").click();
  show();
  change();
  assert.equal(one("#tel-ad-filter"), null);
});
test("language change refreshes launcher, queue and settings", async (t) => {
  const { shellOne } = await boot(t);
  shellOne("#tel-settings-launcher").click();
  shellOne("[data-view=advanced]").click();
  const language = shellOne("#tel-setting-language");
  language.value = "en";
  language.dispatchEvent(new language.ownerDocument.defaultView.Event("change"));
  assert.equal(shellOne(".tel-settings-shell").getAttribute("aria-label"), "Settings");
  assert.equal(shellOne("#tel-setting-language").value, "en", "the open tab is kept");
  assert.equal(shellOne("#tel-settings-launcher").title, "Settings");
  assert.equal(shellOne("[data-role=progress-title]").textContent, "Downloads");
});
test("report draft persists while navigating, GitHub excludes address, debug and selectorHealth included", async (t) => {
  const { shellOne, api, clicks } = await boot(t);
  shellOne("#tel-settings-launcher").click();
  shellOne("[data-view=report]").click();
  shellOne("textarea").value = "private draft";
  shellOne("input[type=email]").value = "private@example.test";
  shellOne("[data-view=about]").click();
  shellOne("[data-view=report]").click();
  assert.equal(shellOne("textarea").value, "private draft");
  assert.equal(shellOne("#tel-report-debug-toggle").checked, false);
  shellOne(".tel-settings-report-actions button").click();
  assert.doesNotMatch(decodeURIComponent(clicks[0].href), /private-chat|private@example/);
  const diag = api.reportModule.buildDiagnosticsText();
  assert.doesNotMatch(diag, /private-chat/);
  assert.match(diag, /selectorHealth/);
});
test("Web A slide switch fires only the current image", async (t) => {
  const { one, calls, api, idle, clicks } = await boot(t, viewer);
  one(".MediaViewerContent img").src = "/next.jpg";
  api.uiModule.refresh();
  one(".tel-download-webz-media").click();
  await idle();
  assert.deepEqual(
    calls.map((x) => x.url),
    ["https://web.telegram.org/next.jpg"],
  );
  assert.equal(clicks[0].download, "next.jpg");
});
test("Web K replaced aspecter is read at click time, native controls stay intact", async (t) => {
  const { one, calls, idle, doc } = await boot(
    t,
    '<div class="media-viewer-whole"><div class="media-viewer-topbar"><div class="media-viewer-buttons"><button class="btn-icon">&#xe979;</button></div></div><div class="media-viewer-movers"><div class="media-viewer-aspecter"><img src="/old.jpg"></div></div></div>',
  );
  const next = doc.createElement("div");
  next.className = "media-viewer-aspecter";
  next.innerHTML = '<img src="/new.jpg">';
  one(".media-viewer-aspecter").replaceWith(next);
  one(".tel-download-media").click();
  await idle();
  assert.match(calls[0].url, /new.jpg$/);
  assert.equal(one(".btn-icon:not(.tel-download)").style.display, "");
});
test("new viewer injected on the same route becomes actionable", async (t) => {
  const { doc, one } = await boot(t);
  doc.body.insertAdjacentHTML("beforeend", viewer);
  await eventually(() => one(".tel-download-webz-media"));
});
test("selected album of 10 files never includes neighbors, duplicates or thumbnails", async (t) => {
  const items = Array.from(
    { length: 10 },
    (_, i) =>
      `<div class="album-item is-selected"><video src="/v${i}.mp4"></video><img class="media-photo" src="/poster.jpg"></div>`,
  ).join("");
  const { shellOne, calls, idle, clicks, acceptConfirm } = await boot(
    t,
    `<div id="MiddleColumn"><div class="Message is-selected">${items}<div class="album-item"><video src="/wrong.mp4"></video></div></div>
    <div class="Message is-selected"><video src="/v0.mp4"></video><img class="thumbnail media-photo" src="/thumb.jpg"></div></div>`,
  );
  assert.match(shellOne("#tel-download-selected").textContent, /10$/);
  shellOne("#tel-download-selected").click();
  await acceptConfirm();
  await eventually(() => clicks.length === 10);
  await idle();
  assert.equal(calls.length, 10);
  assert.equal(new Set(clicks.map((c) => c.download)).size, 10);
  assert.ok(calls.every((c) => /\/v\d.mp4$/.test(c.url)));
});
test("Web A album fixture selects only explicitly marked attachments", async (t) => {
  const { api } = await boot(t, telegramFixtures.webAAlbum());
  const files = api.selectionModule.collect();
  assert.deepEqual([...files.keys()].sort(), [
    "https://web.telegram.org/media/a1.mp4",
    "https://web.telegram.org/media/a3.jpg",
  ]);
  assert.equal(files.get("https://web.telegram.org/media/a1.mp4"), "downloadVideo");
  assert.equal(files.get("https://web.telegram.org/media/a3.jpg"), "downloadImage");
});
test("Web K album fixture prefers data-full-src and skips unselected items", async (t) => {
  const { api } = await boot(t, telegramFixtures.webKAlbum());
  const files = api.selectionModule.collect();
  assert.deepEqual([...files.keys()].sort(), [
    "https://web.telegram.org/media/k1.mp4",
    "https://web.telegram.org/media/k2.jpg",
  ]);
  assert.equal(files.get("https://web.telegram.org/media/k1.mp4"), "downloadVideo");
  assert.equal(files.get("https://web.telegram.org/media/k2.jpg"), "downloadImage");
});
test("a selected album message collects its attachments when no item marks exist", async (t) => {
  const { api } = await boot(t, telegramFixtures.webAAlbumWrapperOnly());
  assert.deepEqual([...api.selectionModule.collect().keys()].sort(), [
    "https://web.telegram.org/media/w1.mp4",
    "https://web.telegram.org/media/w2.mp4",
  ]);
});
test("Web K bubble selection collects videos mounted inside album items", async (t) => {
  const { api } = await boot(t, telegramFixtures.webKVideoAlbum());
  const files = api.selectionModule.collect();
  assert.deepEqual([...files.keys()].sort(), [
    "https://web.telegram.org/media/kp1.jpg",
    "https://web.telegram.org/media/kv1.mp4",
    "https://web.telegram.org/media/kv2.mp4",
  ]);
  assert.equal(files.get("https://web.telegram.org/media/kv1.mp4"), "downloadVideo");
  assert.equal(files.get("https://web.telegram.org/media/kp1.jpg"), "downloadImage");
});
test("Web K attachment wrappers keep photos next to videos and skip posters", async (t) => {
  const { api } = await boot(t, telegramFixtures.webKAttachmentAlbum());
  const files = api.selectionModule.collect();
  assert.deepEqual([...files.keys()].sort(), [
    "https://web.telegram.org/media/ap1.jpg",
    "https://web.telegram.org/media/av1.mp4",
  ]);
  assert.equal(files.get("https://web.telegram.org/media/av1.mp4"), "downloadVideo");
  assert.equal(files.get("https://web.telegram.org/media/ap1.jpg"), "downloadImage");
});
test("preparation opens unresolved attachments and downloads viewer sources", async (t) => {
  const html = `<div id="column-center">
    <div class="bubble is-album is-selected">
      <div class="bubble-content">
        <div class="attachment media-container">
          <span class="video-time">0:17</span>
          <img class="media-photo" src="/poster-a.jpg" id="tile-a">
          <img class="media-photo" src="/poster-b.jpg" id="tile-b">
        </div>
      </div>
    </div>
  </div>`;
  const { doc, shellOne, calls, clicks, idle, acceptConfirm } = await boot(t, html);
  const openViewer = (content) => {
    const viewer = doc.createElement("div");
    viewer.id = "MediaViewer";
    viewer.innerHTML = `<div class="MediaViewerSlide MediaViewerSlide--active">${content}</div>`;
    doc.body.append(viewer);
    const image = viewer.querySelector("img");
    if (image) {
      Object.defineProperty(image, "complete", { value: true });
      Object.defineProperty(image, "naturalWidth", { value: 1200 });
    }
  };
  doc.getElementById("tile-a").addEventListener("click", () => {
    openViewer('<video src="/captured-video.mp4"></video>');
  });
  doc.getElementById("tile-b").addEventListener("click", () => {
    openViewer('<img class="full-media" src="/captured-photo.jpg">');
  });
  doc.addEventListener("keydown", (event) => {
    if (event.key === "Escape") doc.getElementById("MediaViewer")?.remove();
  });

  assert.match(shellOne("#tel-download-selected").textContent, /2$/);
  shellOne("#tel-download-selected").click();
  await acceptConfirm();
  await acceptConfirm();
  await eventually(() => clicks.length === 2);
  await idle();
  assert.deepEqual(calls.map((call) => new URL(call.url).pathname).sort(), [
    "/captured-photo.jpg",
    "/captured-video.mp4",
  ]);
  assert.equal(clicks.length, 2);
});
test("preparation uses the Web K stream URL when the viewer plays a blob", async (t) => {
  const html = `<div id="column-center">
    <div class="bubble is-album is-selected">
      <div class="bubble-content">
        <div class="attachment media-container"><span class="video-time">0:17</span><img class="media-photo" src="/poster.jpg" id="tile"></div>
      </div>
    </div>
  </div>`;
  const { win, doc, shellOne, calls, clicks, idle, acceptConfirm } = await boot(t, html);
  const entries = [];
  Object.defineProperty(win.performance, "getEntriesByType", {
    configurable: true,
    value: () => entries,
  });
  doc.getElementById("tile").addEventListener("click", () => {
    const viewer = doc.createElement("div");
    viewer.id = "MediaViewer";
    viewer.innerHTML =
      '<div class="MediaViewerSlide MediaViewerSlide--active"><video data-document-id="97" src="blob:https://web.telegram.org/streamed"></video></div>';
    doc.body.append(viewer);
    entries.push({ name: "https://web.telegram.org/k/stream/%7B%22id%22%3A97%7D" });
  });
  doc.addEventListener("keydown", (event) => {
    if (event.key === "Escape") doc.getElementById("MediaViewer")?.remove();
  });

  shellOne("#tel-download-selected").click();
  await acceptConfirm();
  await acceptConfirm();
  await eventually(() => clicks.length === 1);
  await idle();
  assert.equal(new URL(calls[0].url).pathname, "/k/stream/%7B%22id%22%3A97%7D");
});
test("chat blob photos download directly without opening the viewer", async (t) => {
  const html = `<div id="column-center">
    <div class="bubble is-selected">
      <div class="attachment media-container"><img class="media-photo" src="blob:https://web.telegram.org/chat-photo"></div>
    </div>
  </div>`;
  const { win, shellOne, clicks, files, idle, acceptConfirm } = await boot(t, html);
  const bootFetch = win.fetch;
  win.fetch = async (url, options) => {
    if (String(url).startsWith("blob:") || String(url).startsWith("data:image/"))
      return new Response(
        new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: "image/jpeg" }),
        {
          headers: { "content-type": "image/jpeg" },
        },
      );
    return bootFetch(url, options);
  };

  shellOne("#tel-download-selected").click();
  await acceptConfirm();
  await eventually(() => clicks.length === 1);
  await idle();
  assert.equal(files[0].type, "image/jpeg");
});
test("blob photos are queued through an owned copy that is released afterwards", async (t) => {
  const html = `<div id="column-center"><div class="bubble is-selected">
    <div class="attachment media-container"><img class="media-photo" src="blob:https://web.telegram.org/chat-photo"></div>
  </div></div>`;
  const created = [];
  const revoked = [];
  const blobFetches = [];
  const { win, shellOne, clicks, acceptConfirm } = await boot(t, html, {}, (win) => {
    let sequence = 0;
    win.URL.createObjectURL = (blob) => {
      sequence += 1;
      const url = `blob:https://web.telegram.org/owned-${sequence}`;
      created.push({ url, type: blob.type });
      return url;
    };
    win.URL.revokeObjectURL = (url) => revoked.push(String(url));
  });
  const bootFetch = win.fetch;
  win.fetch = async (url, options) => {
    const target = String(url);
    if (target.startsWith("blob:")) {
      blobFetches.push(target);
      return jpegResponse();
    }
    return bootFetch(url, options);
  };

  shellOne("#tel-download-selected").click();
  await acceptConfirm();
  await eventually(() => clicks.length === 1);
  assert.deepEqual(
    created.map((entry) => entry.url),
    ["blob:https://web.telegram.org/owned-1", "blob:https://web.telegram.org/owned-2"],
  );
  assert.equal(created[0].type, "image/jpeg");
  assert.deepEqual(blobFetches, [
    "blob:https://web.telegram.org/chat-photo",
    "blob:https://web.telegram.org/owned-1",
  ]);
  await eventually(() => revoked.includes("blob:https://web.telegram.org/owned-1"));
});
test("unlabelled blob photos get their type from the magic bytes", async (t) => {
  const html = `<div id="column-center"><div class="bubble is-selected">
    <div class="attachment media-container"><img class="media-photo" src="blob:https://web.telegram.org/untyped-photo"></div>
  </div></div>`;
  const created = [];
  const { win, shellOne, acceptConfirm } = await boot(t, html, {}, (win) => {
    win.URL.createObjectURL = (blob) => {
      const url = `blob:https://web.telegram.org/owned-${created.length + 1}`;
      created.push({ url, type: blob.type });
      return url;
    };
  });
  const bootFetch = win.fetch;
  win.fetch = async (url, options) => {
    const target = String(url);
    // Telegram sometimes hands the page a blob without a MIME type.
    if (target.endsWith("/untyped-photo"))
      return new Response(new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])]));
    if (target.startsWith("blob:")) return jpegResponse();
    return bootFetch(url, options);
  };

  shellOne("#tel-download-selected").click();
  await acceptConfirm();
  await eventually(() => created.length >= 2);
  assert.equal(created[0].type, "image/jpeg");
});
test("a blob that cannot be copied stays queued by its original URL", async (t) => {
  const html = `<div id="column-center"><div class="bubble is-selected">
    <div class="attachment media-container"><img class="media-photo" src="blob:https://web.telegram.org/revoked-photo"></div>
  </div></div>`;
  const created = [];
  const { win, shellOne, clicks, acceptConfirm } = await boot(t, html, {}, (win) => {
    win.URL.createObjectURL = (blob) => {
      const url = `blob:https://web.telegram.org/owned-${created.length + 1}`;
      created.push({ url, type: blob.type });
      return url;
    };
  });
  const bootFetch = win.fetch;
  let copyAttempts = 0;
  win.fetch = async (url, options) => {
    const target = String(url);
    if (target.endsWith("/revoked-photo")) {
      copyAttempts += 1;
      if (copyAttempts === 1) return new Response("gone", { status: 404 });
    }
    if (target.startsWith("blob:")) return jpegResponse();
    return bootFetch(url, options);
  };

  shellOne("#tel-download-selected").click();
  await acceptConfirm();
  await eventually(() => clicks.length === 1);
  assert.equal(created.length, 1);
  assert.equal(clicks[0].href, "blob:https://web.telegram.org/owned-1");
});
test("Web A keeps the full-size photo and skips its blurred stand-in", async (t) => {
  const html = `<div id="MiddleColumn"><div class="Message is-selected">
    <img class="thumbnail" src="/media/blurred-preview.jpg">
    <img class="media-photo" src="/media/full.jpg">
  </div></div>`;
  const { api } = await boot(t, html);
  const files = api.selectionModule.collect();
  assert.deepEqual([...files.keys()], ["https://web.telegram.org/media/full.jpg"]);
});
test("Web K chat photos are collected from the loaded thumbnail element", async (t) => {
  const html = `<div id="column-center"><div class="bubble is-selected">
    <div class="attachment media-container"><img class="thumbnail media-photo" src="blob:https://web.telegram.org/chat-photo"></div>
  </div></div>`;
  const { api } = await boot(t, html);
  const files = api.selectionModule.collect();
  assert.deepEqual([...files.keys()], ["blob:https://web.telegram.org/chat-photo"]);
  assert.equal(files.get("blob:https://web.telegram.org/chat-photo"), "downloadImage");
});
test("stripped previews are deferred to the viewer instead of saved as photos", async (t) => {
  const html = `<div id="column-center"><div class="bubble is-selected">
    <div class="attachment media-container"><img class="thumbnail media-photo" src="data:image/jpeg;base64,/9j/4AAQSkZJRg=="></div>
  </div></div>`;
  const { api, shellOne } = await boot(t, html);
  assert.equal(api.selectionModule.collect().size, 0);
  await eventually(() => shellOne("#tel-download-selected"));
  assert.match(shellOne("#tel-download-selected").textContent, /1$/);
});
test("Web K viewer photo keeps the thumbnail class and is captured after loading", async (t) => {
  const html = `<div id="column-center"><div class="bubble is-selected">
    <div class="attachment media-container"><img class="media-photo" src="data:image/jpeg;base64,/9j/4AAQSkZJRg==" id="tile"></div>
  </div></div>`;
  const { doc, shellOne, calls, acceptConfirm } = await boot(t, html);
  const one = (selector) => doc.querySelector(selector);
  one("#tile").addEventListener("click", () => {
    const viewer = doc.createElement("div");
    viewer.className = "media-viewer-whole";
    viewer.innerHTML =
      '<div class="media-viewer-movers"><div class="media-viewer-aspecter"><img class="thumbnail" src="/k/viewer-photo.jpg"></div></div>';
    doc.body.append(viewer);
    const image = viewer.querySelector("img");
    Object.defineProperty(image, "complete", { value: true });
    Object.defineProperty(image, "naturalWidth", { value: 1280 });
  });
  doc.addEventListener("keydown", (event) => {
    if (event.key === "Escape") one(".media-viewer-whole")?.remove();
  });
  shellOne("#tel-download-selected").click();
  await acceptConfirm();
  await acceptConfirm();
  await eventually(() => calls.length === 1);
  assert.equal(new URL(calls[0].url).pathname, "/k/viewer-photo.jpg");
});
test("a stand-in inside the Web K aspecter is not taken for the photo", async (t) => {
  const html = `<div id="column-center"><div class="bubble is-selected">
    <div class="attachment media-container"><img class="media-photo" src="data:image/jpeg;base64,/9j/4AAQSkZJRg==" id="tile"></div>
  </div></div>`;
  const { doc, one, shellOne, calls, acceptConfirm } = await boot(t, html);
  one("#tile").addEventListener("click", () => {
    const viewer = doc.createElement("div");
    viewer.className = "media-viewer-whole";
    viewer.innerHTML =
      '<div class="media-viewer-movers"><div class="media-viewer-aspecter"><img class="thumbnail" src="data:image/jpeg;base64,/9j/4AAQSkZJRg=="></div></div>';
    doc.body.append(viewer);
    const image = viewer.querySelector("img");
    Object.defineProperty(image, "complete", { value: true });
    Object.defineProperty(image, "naturalWidth", { value: 96 });
  });
  shellOne("#tel-download-selected").click();
  await acceptConfirm();
  await acceptConfirm();
  await delay(400);
  assert.equal(calls.length, 0);
  one(".media-viewer-whole")?.remove();
  await eventually(() => !shellOne(".tel-prepare"));
  assert.equal(calls.length, 0);
});
test("negative fixture ignores avatars, posters, hidden and foreign chats", async (t) => {
  const { api } = await boot(t, telegramFixtures.negatives());
  const files = api.selectionModule.collect();
  assert.deepEqual([...files.keys()], ["https://web.telegram.org/media/real.mp4"]);
  assert.equal(files.get("https://web.telegram.org/media/real.mp4"), "downloadVideo");
});
test("selection requires notch confirmation and includes messages of no-forwards chats", async (t) => {
  const { shellOne, calls, cancelConfirm } = await boot(
    t,
    '<div id="column-center"><div class="bubble is-selected"><audio src="/a.ogg"></audio></div><div class="bubble is-selected no-forwards"><video src="/v.mp4"></video></div></div>',
  );
  assert.match(shellOne("#tel-download-selected").textContent, /2$/);
  shellOne("#tel-download-selected").click();
  await cancelConfirm();
  assert.equal(calls.length, 0);
});
test("confirmation shows type breakdown and why selected messages were skipped", async (t) => {
  const html = `<div id="MiddleColumn">
    <div class="Message is-selected"><img class="media-photo" src="/p1.jpg"></div>
    <div class="Message is-selected"><img class="media-photo" src="/p2.jpg"></div>
    <div class="Message is-selected"><video src="/v1.mp4"></video></div>
    <div class="Message is-selected"><video src="/hidden.mp4" style="display:none"></video></div>
    <div class="Message is-selected"><span>text only</span></div>
  </div>`;
  const { shellOne, calls, cancelConfirm } = await boot(t, html);
  assert.match(shellOne("#tel-download-selected").textContent, /3$/);
  shellOne("#tel-download-selected").click();
  const details = await eventually(() => shellOne(".tel-notch-confirm-details"));
  const lines = Array.from(details.querySelectorAll("li")).map((li) => li.textContent);
  assert.deepEqual(lines, [
    "Выбрано сообщений: 5 · файлов: 3",
    "Фото: 2 · видео: 1 · аудио: 0",
    "Не удалось взять: 2 (скрытые: 1, без вложения: 1)",
  ]);
  assert.equal(
    shellOne('[data-role="notch-confirm"]').getAttribute("aria-label"),
    "Скачать выбранные файлы (3)?",
  );
  await cancelConfirm();
  assert.equal(calls.length, 0);
});
test("video posters are reported as not loaded instead of being downloaded as photos", async (t) => {
  const html = `<div id="MiddleColumn">
    <div class="Message is-selected"><img class="media-photo" src="/photo.jpg"></div>
    <div class="Message is-selected"><div class="video-time">0:44</div><img class="media-photo" src="/video-poster.jpg"></div>
  </div>`;
  const { api, shellOne, cancelConfirm } = await boot(t, html);
  assert.deepEqual(
    [...api.selectionModule.collect().keys()],
    ["https://web.telegram.org/photo.jpg"],
  );
  assert.match(shellOne("#tel-download-selected").textContent, /2$/);
  shellOne("#tel-download-selected").click();
  const details = await eventually(() => shellOne(".tel-notch-confirm-details"));
  const lines = Array.from(details.querySelectorAll("li")).map((li) => li.textContent);
  assert.deepEqual(lines, [
    "Выбрано сообщений: 2 · файлов: 1",
    "Фото: 1 · видео: 0 · аудио: 0",
    "Откроется в просмотрщике: 1",
  ]);
  await cancelConfirm();
});
test("batch retries only failed items and separates delivery statuses", async (t) => {
  const items = Array.from(
    { length: 30 },
    (_, i) => `<div class="album-item is-selected"><video src="/b${i}.mp4"></video></div>`,
  ).join("");
  const { win, shellOne, shellAll, calls, acceptConfirm } = await boot(
    t,
    `<div id="MiddleColumn"><div class="Message is-selected">${items}</div></div>`,
  );
  const failing = new Set(["/b3.mp4", "/b11.mp4", "/b27.mp4"]);
  win.fetch = async (url) => {
    calls.push({ url });
    return failing.has(new URL(url).pathname) ? new Response("", { status: 404 }) : part("ok");
  };

  shellOne("#tel-download-selected").click();
  await acceptConfirm();
  await eventually(() => calls.length === 30 && shellAll("[data-state=failed]").length === 3);

  const bar = () => shellOne('[data-role="progress-batch"]');
  assert.match(
    bar().querySelector('[data-role="batch-status"]').textContent,
    /30 из 30 · ошибок: 3/,
  );
  assert.match(bar().querySelector('[data-role="batch-delivery"]').textContent, /В браузер: 27/);
  const completed = shellAll("[data-state=completed]");
  assert.equal(completed.length, 27);
  assert.ok(
    completed.every(
      (card) => card.querySelector(".task-message").textContent === "Передано браузеру",
    ),
  );
  assert.equal(bar().dataset.outcome, "failed");
  const retry = bar().querySelector('[data-role="batch-retry"]');
  assert.equal(retry.style.display, "inline-flex");

  failing.clear();
  retry.click();
  await eventually(() => calls.length === 33);
  await eventually(() =>
    bar().querySelector('[data-role="batch-status"]').textContent.includes("ошибок: 0"),
  );

  const retried = calls
    .slice(30)
    .map((call) => new URL(call.url).pathname)
    .sort();
  assert.deepEqual(retried, ["/b11.mp4", "/b27.mp4", "/b3.mp4"].sort());
  assert.match(bar().querySelector('[data-role="batch-status"]').textContent, /30 из 30/);
  assert.equal(bar().dataset.outcome, "success");
  assert.equal(bar().querySelector('[data-role="batch-retry"]').style.display, "none");
  assert.equal(bar().querySelector('[data-role="batch-cancel"]').style.display, "none");
});
test("the queue honours the configured number of simultaneous downloads", async (t) => {
  const { api } = await boot(t, "", { maxActiveDownloads: 1 });
  const started = [];
  /** @type {Record<string, () => void>} */
  const finish = {};
  const make = (/** @type {string} */ id) => ({
    id,
    url: `https://web.telegram.org/${id}.mp4`,
    fileName: `${id}.mp4`,
    handle: null,
    strategy: "browser",
    mediaKind: "video",
    defaultExtension: "mp4",
    resumeKey: id,
    status: "queued",
    retryCount: 0,
    execute: () =>
      new Promise((resolve) => {
        started.push(id);
        finish[id] = resolve;
      }),
  });
  api.queueManager.enqueue(make("a"));
  api.queueManager.enqueue(make("b"));
  await eventually(() => started.length === 1);
  await delay(30);
  assert.deepEqual(started, ["a"]);
  assert.equal(api.queueManager.getDiagnosticsSnapshot().activeCount, 1);

  api.state.settings.maxActiveDownloads = 2;
  api.queueManager.refreshConcurrency();
  await eventually(() => started.length === 2);
  assert.deepEqual(started, ["a", "b"]);
  finish.a();
  finish.b();
  await eventually(() => api.queueManager.isIdle());
});
test("pausing keeps received bytes and resumes with a range request", async (t) => {
  const { api, win, files, clicks, shellOne, idle } = await boot(t);
  const ranges = [];
  let firstStream;
  win.fetch = async (_url, options) => {
    ranges.push(options.headers.Range);
    if (ranges.length === 1) {
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("abc"));
            firstStream = controller;
            // A real fetch aborts the body with the request signal; emulate it here.
            options.signal?.addEventListener("abort", () => {
              controller.error(new DOMException("Paused", "AbortError"));
            });
          },
        }),
        { headers: { "content-type": "video/webm", "content-length": "6", etag: '"v1"' } },
      );
    }
    return part("def", "bytes 3-5/6", { "content-type": "video/webm", etag: '"v1"' });
  };

  const taskId = await api.downloadsModule.downloadVideo("/slow.mp4");
  await eventually(() => firstStream);
  api.queueManager.pause(taskId);
  const card = () => shellOne(`[id="tel-downloader-progress-${taskId}"]`);
  await eventually(() => card()?.dataset.state === "paused");
  assert.equal(card().querySelector(".progress-label")?.textContent, "Пауза");
  api.queueManager.resume(taskId);
  await idle();
  assert.deepEqual(ranges, ["bytes=0-", "bytes=3-"]);
  assert.equal(await files[0].text(), "abcdef");
  assert.equal(clicks[0].download, "slow.webm");
});
/** Answers the first request with "abc" and holds it open until the request is aborted. */
const pausableFetch = (win, ranges, headers, onStream) => {
  win.fetch = async (_url, options) => {
    ranges.push(options.headers.Range);
    if (ranges.length === 1) {
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("abc"));
            onStream(controller);
            options.signal?.addEventListener("abort", () => {
              controller.error(new DOMException("Paused", "AbortError"));
            });
          },
        }),
        { headers: { "content-type": "video/webm", "content-length": "6", ...headers } },
      );
    }
    return part("def", "bytes 3-5/6", { "content-type": "video/webm", ...headers });
  };
};
test("pausing without an ETag still continues from the received bytes", async (t) => {
  const { api, win, files, idle } = await boot(t);
  const ranges = [];
  let stream;
  pausableFetch(win, ranges, {}, (controller) => {
    stream = controller;
  });
  const taskId = await api.downloadsModule.downloadVideo("/no-etag.mp4");
  await eventually(() => stream);
  api.queueManager.pause(taskId);
  await eventually(() => api.queueManager.getDiagnosticsSnapshot().statusCounts.paused === 1);
  api.queueManager.resume(taskId);
  await idle();
  assert.deepEqual(ranges, ["bytes=0-", "bytes=3-"]);
  assert.equal(await files[0].text(), "abcdef");
});
test("pausing an OPFS-staged download keeps the staged part and appends to it", async (t) => {
  const opfsFiles = new Map();
  let writables = 0;
  const { win, api, files, idle } = await boot(t, "", {}, (w) => {
    const dirHandle = {
      async getFileHandle(name) {
        let chunks = [];
        let content = new Blob([]);
        opfsFiles.set(name, content);
        return {
          async createWritable() {
            writables++;
            chunks = [];
            return {
              async write(data) {
                chunks.push(data);
              },
              async close() {
                content = new Blob(chunks);
                opfsFiles.set(name, content);
              },
              async abort() {},
            };
          },
          async getFile() {
            return content;
          },
        };
      },
      async removeEntry(name) {
        opfsFiles.delete(name);
      },
    };
    Object.defineProperty(w.navigator, "storage", {
      configurable: true,
      value: { getDirectory: async () => ({ getDirectoryHandle: async () => dirHandle }) },
    });
  });
  const ranges = [];
  let stream;
  pausableFetch(win, ranges, {}, (controller) => {
    stream = controller;
  });
  const taskId = await api.downloadsModule.downloadVideo("/opfs-pause.mp4");
  await eventually(() => stream);
  await delay(20);
  api.queueManager.pause(taskId);
  await eventually(() => api.queueManager.getDiagnosticsSnapshot().statusCounts.paused === 1);
  assert.equal(opfsFiles.size, 1);
  api.queueManager.resume(taskId);
  await idle();
  assert.deepEqual(ranges, ["bytes=0-", "bytes=3-"]);
  assert.equal(writables, 1);
  assert.equal(await files[0].text(), "abcdef");
});
test("requesting a paused file again resumes it instead of queueing a copy", async (t) => {
  const { api, win, files, idle } = await boot(t);
  const ranges = [];
  let stream;
  pausableFetch(win, ranges, {}, (controller) => {
    stream = controller;
  });
  const taskId = await api.downloadsModule.downloadVideo("/again.mp4");
  await eventually(() => stream);
  api.queueManager.pause(taskId);
  await eventually(() => api.queueManager.getDiagnosticsSnapshot().statusCounts.paused === 1);
  assert.equal(await api.downloadsModule.downloadVideo("/again.mp4"), taskId);
  await idle();
  assert.equal(files.length, 1);
  assert.equal(await files[0].text(), "abcdef");
});
test("paused tasks can be resumed, cancelled or left in place", async (t) => {
  const { api } = await boot(t);
  const started = [];
  let finish;
  const task = {
    id: "paused-1",
    url: "https://web.telegram.org/a.mp4",
    fileName: "a.mp4",
    handle: null,
    strategy: "browser",
    mediaKind: "video",
    defaultExtension: "mp4",
    resumeKey: "k",
    status: "queued",
    retryCount: 0,
    execute: (self) =>
      new Promise((resolve, reject) => {
        started.push(self.id);
        finish = resolve;
        self.abortController.signal.addEventListener("abort", () => {
          reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
        });
      }),
  };
  api.queueManager.enqueue(task);
  await eventually(() => started.length === 1);
  api.queueManager.pause(task.id);
  await eventually(() => api.queueManager.getDiagnosticsSnapshot().statusCounts.paused === 1);
  assert.equal(api.queueManager.isIdle(), true);
  api.queueManager.resume(task.id);
  await eventually(() => started.length === 2);
  finish();
  await eventually(() => api.queueManager.isIdle());
});
test("cancelling a paused task releases its copy", async (t) => {
  const { api } = await boot(t);
  let released = 0;
  const task = {
    id: "paused-2",
    url: "https://web.telegram.org/b.mp4",
    fileName: "b.mp4",
    handle: null,
    strategy: "browser",
    mediaKind: "video",
    defaultExtension: "mp4",
    resumeKey: "k2",
    status: "queued",
    retryCount: 0,
    release: () => {
      released += 1;
    },
    execute: (self) =>
      new Promise((_resolve, reject) => {
        self.abortController.signal.addEventListener("abort", () => {
          reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
        });
      }),
  };
  api.queueManager.enqueue(task);
  api.queueManager.pause(task.id);
  await eventually(() => api.queueManager.getDiagnosticsSnapshot().statusCounts.paused === 1);
  assert.equal(released, 0);
  api.queueManager.cancel(task.id);
  await eventually(() => released === 1);
  assert.equal(api.queueManager.isIdle(), true);
});
test("cancel all aborts active and queued batch items", async (t) => {
  const items = Array.from(
    { length: 5 },
    (_, i) => `<div class="album-item is-selected"><video src="/c${i}.mp4"></video></div>`,
  ).join("");
  const { win, shellOne, shellAll, calls, idle, acceptConfirm } = await boot(
    t,
    `<div id="MiddleColumn"><div class="Message is-selected">${items}</div></div>`,
  );
  win.fetch = (url, opts) => {
    calls.push({ url });
    return new Promise((_resolve, reject) => {
      opts.signal?.addEventListener(
        "abort",
        () => reject(new win.DOMException("Aborted", "AbortError")),
        { once: true },
      );
    });
  };

  shellOne("#tel-download-selected").click();
  await acceptConfirm();
  await eventually(() => calls.length === 2);

  const bar = shellOne('[data-role="progress-batch"]');
  assert.equal(bar.querySelector('[data-role="batch-cancel"]').style.display, "inline-flex");
  bar.querySelector('[data-role="batch-cancel"]').click();
  await idle();
  assert.equal(calls.length, 2);
  await eventually(() => shellAll("[data-state=aborted]").length === 5);
  assert.match(bar.querySelector('[data-role="batch-status"]').textContent, /5 из 5/);
  assert.equal(bar.dataset.outcome, "cancelled");
  assert.equal(bar.querySelector('[data-role="batch-cancel"]').style.display, "none");
});
test("fixed actions use logical insets and the panel + tab indicator are RTL for Arabic", async (t) => {
  const { api, shellOne } = await boot(t, telegramFixtures.webAAlbum(), { uiLanguage: "ar" });
  const selected = shellOne("#tel-download-selected");
  assert.equal(selected.style.getPropertyValue("inset-inline-end"), "0px");

  shellOne("#tel-settings-launcher").click();
  assert.equal(shellOne(".tel-settings-shell").getAttribute("dir"), "rtl");
  assert.equal(shellOne(".tel-settings-shell").getAttribute("aria-modal"), "true");
  shellOne('[data-style="island"]').click();
  assert.equal(selected.style.getPropertyValue("inset-inline-end"), "14px");
  shellOne("[data-view=advanced]").click();
  assert.equal(shellOne(".tel-tab-indicator").style.transform, "translateX(-100%)");
  assert.equal(shellOne(".tel-settings-close-btn"), null);
  assert.ok(shellOne("#tel-setting-resume-cache"));
  api.uiModule.refresh();
});
test("profile probe counts refresh work and releases closed video bindings", async (t) => {
  const { win, doc, one } = await boot(
    t,
    viewer.replace('<img src="/photo.jpg">', '<video src="/v.mp4"></video>'),
  );
  const probe = win.__TEL_PROFILE__;
  const initial = probe.snapshot();
  assert.equal(initial.activeBinding, true);
  assert.equal(initial.videoBindings, 1);

  const before = probe.snapshot().refreshes;
  doc.body.insertAdjacentHTML(
    "beforeend",
    '<div id="MiddleColumn"><div class="Message">text</div></div>',
  );
  await eventually(() => probe.snapshot().refreshes > before);
  assert.ok(probe.snapshot().observerBatches >= 1);
  assert.ok(probe.snapshot().scheduledRefreshes >= 1);

  one("#MediaViewer").remove();
  await eventually(() => probe.snapshot().activeBinding === false);
  assert.equal(probe.snapshot().videoCleanups, 1);
  assert.equal(probe.snapshot().videoBindings, 1);
});
test("keyboard ignores fields, modifiers and settings, Space toggles video", async (t) => {
  const { win, doc, one, shellOne } = await boot(
    t,
    viewer.replace('<img src="/photo.jpg">', '<video src="/v.mp4"></video><input>'),
  );
  let plays = 0;
  one("video").play = async () => {
    plays++;
  };
  const send = (node, code, extra) =>
    node.dispatchEvent(
      new win.KeyboardEvent("keydown", { bubbles: true, cancelable: true, code, ...extra }),
    );
  send(one("input"), "KeyM");
  send(doc.body, "KeyM", { ctrlKey: true });
  assert.equal(one("video").muted, false);
  send(doc.body, "KeyM");
  assert.equal(one("video").muted, true);
  send(doc.body, "Space");
  assert.equal(plays, 1);
  shellOne("#tel-settings-launcher").click();
  send(doc.body, "KeyM");
  assert.equal(one("video").muted, true);
  send(doc.body, "Escape", { key: "Escape" });
  assert.equal(shellOne("#tel-settings-overlay"), null);
});
test("multi-part transfer preserves MIME, bytes, extension and range order", async (t) => {
  const { api, win, files, clicks, idle } = await boot(t);
  const headers = [];
  win.fetch = async (_url, opts) => {
    headers.push(opts.headers.Range);
    return part(
      headers.length === 1 ? "abc" : "def",
      headers.length === 1 ? "bytes 0-2/6" : "bytes 3-5/6",
      { "content-type": "video/webm" },
    );
  };
  await api.downloadsModule.downloadVideo("/movie.mp4");
  await idle();
  assert.deepEqual(headers, ["bytes=0-", "bytes=3-"]);
  assert.equal(await files[0].text(), "abcdef");
  assert.equal(files[0].type, "video/webm");
  assert.equal(clicks[0].download, "movie.webm");
  assert.doesNotMatch(api.reportModule.buildDiagnosticsText(), /movie\./);
});
test("200 after 206 resets native output rather than appending", async (t) => {
  const { win, api, idle, files, shellOne } = await boot(t, "", { downloadLocation: "picker" });
  let bytes = "",
    count = 0,
    closed = 0;
  win.showSaveFilePicker = async () => ({
    createWritable: async () => ({
      write: async (data) => {
        bytes += Buffer.from(data).toString();
      },
      truncate: async () => {
        bytes = "";
      },
      seek: async (n) => assert.equal(n, 0),
      close: async () => {
        closed++;
      },
    }),
  });
  win.fetch = async () => (count++ === 0 ? part("abc", "bytes 0-2/6") : part("abcdef"));
  await api.downloadsModule.downloadVideo("/v.mp4");
  await idle();
  assert.equal(bytes, "abcdef");
  assert.equal(closed, 1);
  assert.equal(files.length, 0);
  const card = shellOne("[data-state=completed]");
  assert.equal(card?.dataset.delivery, "disk");
  assert.equal(card.querySelector(".task-message").textContent, "Записано на диск");
});
for (const [name, response] of Object.entries({
  short: () => part("a", "bytes 0-1/4"),
  oversize: () => part("abc", "bytes 0-1/4"),
  empty: () => part(""),
  missingRange: () =>
    new Response("abc", { status: 206, headers: { "content-type": "video/mp4" } }),
  html: () => part("abc", null, { "content-type": "text/html" }),
  length: () => part("abc", null, { "content-length": "5" }),
})) {
  test(`no save and no false success for ${name}`, async (t) => {
    const { api, win, clicks, idle, shellOne } = await boot(t);
    win.fetch = async () => response();
    const id = await api.downloadsModule.downloadVideo("/v.mp4");
    await idle();
    assert.equal(clicks.length, 0);
    assert.ok(shellOne("[data-state=failed]"));
    api.queueManager.cancel(id);
    assert.equal(api.queueManager.getDiagnosticsSnapshot().totalTasks, 0);
  });
}
test("retry timer cancellation removes the task and frees the slot", async (t) => {
  const { api, win, shellOne } = await boot(t);
  win.fetch = async () => new Response("", { status: 429, headers: { "Retry-After": "8" } });
  const id = await api.downloadsModule.downloadVideo("/retry.mp4");
  await eventually(() => shellOne("[data-state=retrying]"));
  assert.equal(shellOne("[data-state=retrying]").dataset.retryDelaySec, "8");
  api.queueManager.cancel(id);
  assert.equal(api.queueManager.isIdle(), true);
  assert.equal(api.queueManager.getDiagnosticsSnapshot().totalTasks, 0);
});
test("two slots, duplicate suppression and abort while reading", async (t) => {
  const { api, win, idle, clicks } = await boot(t);
  const release = [];
  win.fetch = () => new Promise((resolve) => release.push(() => resolve(part("abc"))));
  const add = (i) => api.downloadsModule.downloadVideo(`/movie${i}.mp4`);
  const ids = await Promise.all([add(0), add(1), add(2), add(0)]);
  assert.equal(ids[0], ids[3]);
  await eventually(() => release.length === 2);
  assert.equal(api.queueManager.getDiagnosticsSnapshot().pendingCount, 1);
  api.queueManager.cancel(ids[0]);
  api.queueManager.cancel(ids[2]);
  release.forEach((fn) => {
    fn();
  });
  await idle();
  assert.equal(clicks.length, 1);
  assert.equal(clicks[0].download, "movie1.mp4");
});
test("real blob video is downloaded instead of opening an unrelated source link", async (t) => {
  const { one, clicks, idle } = await boot(
    t,
    viewer.replace(
      '<img src="/photo.jpg">',
      '<video src="blob:https://web.telegram.org/uuid"></video>',
    ),
  );
  one(".tel-download-webz-media").click();
  await eventually(() => clicks.length);
  await idle();
  assert.match(clicks[0].download, /\.mp4$/);
});

test("cancelled native picker never starts a request", async (t) => {
  const { api, win, calls } = await boot(t, "", { downloadLocation: "picker" });
  win.showSaveFilePicker = async () => {
    throw new DOMException("cancel", "AbortError");
  };
  assert.equal(await api.downloadsModule.downloadVideo("/a.mp4"), null);
  assert.equal(api.queueManager.getDiagnosticsSnapshot().totalTasks, 0);
  assert.equal(calls.length, 0);
});
test("manager cancellation aborts once and never triggers a second download", async (t) => {
  const { api, win, idle, clicks, shellOne } = await boot(t, "", { downloadLocation: "picker" });
  let aborted = 0,
    options;
  win.GM_download = (opts) => {
    options = opts;
    return {
      abort() {
        aborted++;
        opts.onabort();
      },
    };
  };
  const id = await api.downloadsModule.downloadVideo("/a.mp4");
  await eventually(() => options);
  assert.equal(options.saveAs, true);
  api.queueManager.cancel(id);
  await idle();
  options.onload();
  assert.ok(shellOne("[data-state=aborted]"));
  assert.equal(aborted, 1);
  assert.equal(clicks.length, 0);
});
test("changed strong ETag prevents mixed content and sends If-Range", async (t) => {
  const { win, api, shellOne, idle, clicks } = await boot(t);
  let count = 0,
    validator;
  win.fetch = async (_url, opts) => {
    if (!count++) return part("abc", "bytes 0-2/6", { ETag: '"one"' });
    validator = opts.headers["If-Range"];
    return part("xyz", "bytes 3-5/6", { ETag: '"two"' });
  };
  await api.downloadsModule.downloadVideo("/movie.mp4");
  await idle();
  assert.equal(validator, '"one"');
  assert.equal(clicks.length, 0);
  assert.ok(shellOne("[data-state=failed]"));
});
test("200 replacement clears old buffered bytes", async (t) => {
  const { win, api, files, idle } = await boot(t);
  let count = 0;
  win.fetch = async () => (count++ === 0 ? part("old", "bytes 0-2/6") : part("newbody"));
  await api.downloadsModule.downloadVideo("/movie.mp4");
  await idle();
  assert.equal(await files[0].text(), "newbody");
});
test("video unmount detaches progress handlers, replay saves again", async (t) => {
  const { doc, win, api, one } = await boot(
    t,
    viewer.replace('<img src="/photo.jpg">', '<video src="/v.mp4"></video>'),
  );
  const video = one("video");
  const pause = (time) => {
    video.currentTime = time;
    video.dispatchEvent(new win.Event("pause"));
  };
  pause(7);
  assert.deepEqual(Object.values(api.storageCache.getProgress()), [7]);
  video.dispatchEvent(new win.Event("ended"));
  assert.deepEqual(Object.values(api.storageCache.getProgress()), []);
  pause(4);
  assert.deepEqual(Object.values(api.storageCache.getProgress()), [4]);
  doc.getElementById("MediaViewer").remove();
  await delay(200);
  pause(14);
  assert.deepEqual(Object.values(api.storageCache.getProgress()), [4]);
});
test("transient network retry resumes a verified fragment exactly once", async (t) => {
  const { win, api, files, idle } = await boot(t);
  const offsets = [];
  win.fetch = async (_url, opts) => {
    offsets.push(opts.headers.Range);
    if (offsets.length === 1) return part("abc", "bytes 0-2/6", { ETag: '"fixed"' });
    if (offsets.length === 2) throw new TypeError("Failed to fetch");
    return part("def", "bytes 3-5/6", { ETag: '"fixed"' });
  };
  await api.downloadsModule.downloadVideo("/movie.mp4");
  await idle();
  assert.deepEqual(offsets, ["bytes=0-", "bytes=3-", "bytes=3-"]);
  assert.equal(await files[0].text(), "abcdef");
  assert.equal(files.length, 1);
});

// Async transaction double for the split index/chunk stores, including a commit
// after the request result.
const attachResumeDb = (win, records) => {
  const chunks = new Map();
  const reads = { chunks: 0 };
  for (const [key, record] of records) {
    if (Array.isArray(record?.chunks) && record.chunks.length > 0) {
      chunks.set(key, structuredClone(record.chunks));
    }
  }

  const stripChunks = (record) => {
    const meta = structuredClone(record);
    delete meta.chunks;
    return meta;
  };

  const db = {
    transaction() {
      const tx = {
        objectStore(name) {
          const request = (fn) => {
            const result = {};
            queueMicrotask(() => {
              result.result = fn();
              result.onsuccess?.();
              queueMicrotask(() => tx.oncomplete?.());
            });
            return result;
          };
          if (name === "resumeChunks") {
            return {
              get: (key) =>
                request(() => {
                  reads.chunks += 1;
                  return chunks.has(key)
                    ? { key, chunks: structuredClone(chunks.get(key)) }
                    : undefined;
                }),
              getAll: () =>
                request(() => {
                  reads.chunks += 1;
                  return [...chunks.entries()].map(([key, value]) => ({
                    key,
                    chunks: structuredClone(value),
                  }));
                }),
              put: (value) =>
                request(() => {
                  chunks.set(value.key, structuredClone(value.chunks));
                  return value.key;
                }),
              delete: (key) =>
                request(() => {
                  chunks.delete(key);
                  return undefined;
                }),
              clear: () =>
                request(() => {
                  chunks.clear();
                  return undefined;
                }),
            };
          }
          return {
            getAll: () => request(() => [...records.values()].map((record) => stripChunks(record))),
            get: (key) =>
              request(() => {
                const record = records.get(key);
                return record ? stripChunks(record) : undefined;
              }),
            put: (value) =>
              request(() => {
                records.set(value.key, structuredClone(value));
                return value.key;
              }),
            delete: (key) =>
              request(() => {
                records.delete(key);
                return undefined;
              }),
            clear: () =>
              request(() => {
                records.clear();
                return undefined;
              }),
          };
        },
      };
      return tx;
    },
  };
  win.indexedDB = {
    open(name) {
      if (name === "tel_plus_folders") {
        const none = {};
        queueMicrotask(() => none.onerror?.());
        return none;
      }
      const req = { result: db };
      queueMicrotask(() => req.onsuccess());
      return req;
    },
  };
  return { records, chunks, reads };
};
const resumeRecord = () => {
  const url = "https://web.telegram.org/file.mp4";
  return {
    url,
    mediaKind: "video",
    key: `video:${require("../src/pure").hashCode(url).toString(36)}`,
    mime: "video/mp4",
    etag: '"one"',
    updatedAt: Date.now(),
    totalSize: 6,
    nextOffset: 3,
    chunks: [new Blob(["abc"])],
  };
};
test("resume validates storage, prompts once, checks ETag and clears the committed record", async (t) => {
  const record = resumeRecord(),
    records = new Map([[record.key, record]]);
  let headers;
  const { files, idle, shellOne, acceptConfirm } = await boot(t, "", {}, (win) => {
    attachResumeDb(win, records);
    win.fetch = async (_url, opts) => {
      headers = opts.headers;
      return part("def", "bytes 3-5/6", { ETag: record.etag });
    };
  });
  await eventually(() => shellOne('[data-role="notch-confirm"]'));
  await acceptConfirm();
  await eventually(() => files.length === 1);
  await idle();
  assert.equal(shellOne('[data-role="notch-confirm"]'), null);
  assert.equal(headers.Range, "bytes=3-");
  assert.equal(headers["If-Range"], record.etag);
  assert.equal(await files[0].text(), "abcdef");
  assert.equal(records.size, 0);
});
test("unverified, expired and inconsistent records never trigger a download", async (t) => {
  const records = new Map();
  for (const [idx, update] of [
    { etag: null },
    { etag: 'W/"bad"' },
    { updatedAt: 1 },
    { totalSize: 3 },
    { nextOffset: 129 * 1024 * 1024, totalSize: 130 * 1024 * 1024 },
  ].entries()) {
    const item = resumeRecord();
    item.url += `/${idx}`;
    item.key = `video:${require("../src/pure").hashCode(item.url).toString(36)}`;
    Object.assign(item, update);
    records.set(item.key, item);
  }
  const { calls, shellOne } = await boot(t, "", {}, (win) => {
    attachResumeDb(win, records);
  });
  await eventually(() => records.size === 0);
  await delay(20);
  assert.equal(shellOne('[data-role="notch-confirm"]'), null);
  assert.equal(calls.length, 0);
});
test("refusing a valid restore leaves it untouched and makes no requests", async (t) => {
  const record = resumeRecord(),
    records = new Map([[record.key, record]]);
  let db;
  const { calls, cancelConfirm } = await boot(t, "", {}, (win) => {
    db = attachResumeDb(win, records);
  });
  await cancelConfirm();
  await delay(20);
  assert.equal(records.size, 1);
  assert.equal(calls.length, 0);
  assert.equal(db.reads.chunks, 0);
});
test("corrupt checkpoint chunks restart from zero and are discarded", async (t) => {
  const record = resumeRecord();
  record.nextOffset = 4;
  const records = new Map([[record.key, record]]);
  let db;
  const headers = [];
  const { idle, acceptConfirm } = await boot(t, "", {}, (w) => {
    db = attachResumeDb(w, records);
    w.fetch = async (_url, opts) => {
      headers.push(opts.headers.Range);
      return part("abcdef");
    };
  });
  await acceptConfirm();
  await eventually(() => headers.length > 0);
  await idle();
  assert.deepEqual(headers, ["bytes=0-"]);
  assert.equal(records.size, 0);
  assert.equal(db.chunks.size, 0);
});
test("resume cache can be disabled without restoring or writing", async (t) => {
  const record = resumeRecord(),
    records = new Map([[record.key, record]]);
  let db;
  const { win, api, calls, idle, shellOne } = await boot(
    t,
    "",
    { enableResumeCache: false },
    (w) => {
      db = attachResumeDb(w, records);
    },
  );
  await delay(30);
  assert.equal(shellOne('[data-role="notch-confirm"]'), null);
  assert.equal(calls.length, 0);
  assert.equal(records.size, 1);

  win.fetch = async (_url, opts) =>
    opts.headers.Range === "bytes=0-"
      ? part("abc", "bytes 0-2/6", { ETag: '"x"' })
      : part("def", "bytes 3-5/6", { ETag: '"x"' });
  await api.downloadsModule.downloadVideo("/new.mp4");
  await idle();
  assert.equal(records.size, 1);
  assert.equal(db.chunks.size, 1);
});
test("resume cache stats and clear cover both stores", async (t) => {
  const record = resumeRecord(),
    records = new Map([[record.key, record]]);
  let db;
  const { api, cancelConfirm } = await boot(t, "", {}, (win) => {
    db = attachResumeDb(win, records);
  });
  await cancelConfirm();
  const stats = await api.downloadsModule.getResumeCacheStats();
  assert.deepEqual(
    {
      supported: stats.supported,
      enabled: stats.enabled,
      records: stats.records,
      bytes: stats.bytes,
    },
    { supported: true, enabled: true, records: 1, bytes: 3 },
  );
  assert.equal(await api.downloadsModule.clearResumeCache(), true);
  assert.equal(records.size, 0);
  assert.equal(db.chunks.size, 0);
  assert.equal((await api.downloadsModule.getResumeCacheStats()).records, 0);
});
test("resume cache toggle clears stored checkpoints when saved off", async (t) => {
  const record = resumeRecord(),
    records = new Map([[record.key, record]]);
  let db;
  const { shellOne, cancelConfirm, win } = await boot(t, "", {}, (w) => {
    db = attachResumeDb(w, records);
  });
  await cancelConfirm();
  shellOne("#tel-settings-launcher").click();
  shellOne("[data-view=advanced]").click();
  const toggle = shellOne("#tel-setting-resume-cache");
  assert.equal(toggle.checked, true);
  toggle.closest("[role=switch]").click();
  await eventually(() => records.size === 0);
  assert.equal(db.chunks.size, 0);
  const saved = JSON.parse(win.localStorage.getItem("tel_downloader_settings"));
  assert.equal(saved.enableResumeCache, false);
});
test("storage failures do not block an ordinary download", async (t) => {
  const { api, clicks, idle } = await boot(t, "", {}, (w) => {
    w.indexedDB = {
      open() {
        const request = {};
        queueMicrotask(() => {
          request.error = new Error("QuotaExceededError");
          request.onerror?.();
        });
        return request;
      },
    };
  });
  await api.downloadsModule.downloadVideo("/still-works.mp4");
  await idle();
  assert.equal(clicks.length, 1);
  assert.equal(clicks[0].download, "still-works.mp4");
  assert.equal((await api.downloadsModule.getResumeCacheStats()).supported, false);
});
test("total cache budget evicts the oldest checkpoints first", async (t) => {
  const records = new Map();
  const now = Date.now();
  for (let idx = 0; idx < 3; idx += 1) {
    const item = resumeRecord();
    item.url = `https://web.telegram.org/large-${idx}.mp4`;
    item.key = `video:${require("../src/pure").hashCode(item.url).toString(36)}`;
    item.nextOffset = 128 * 1024 * 1024;
    item.totalSize = item.nextOffset + 1;
    item.chunks = [];
    item.updatedAt = now - idx;
    records.set(item.key, item);
  }
  const oldest = `video:${require("../src/pure").hashCode("https://web.telegram.org/large-2.mp4").toString(36)}`;
  const { cancelConfirm } = await boot(t, "", {}, (win) => {
    attachResumeDb(win, records);
  });
  await cancelConfirm();
  assert.equal(records.size, 2);
  assert.equal(records.has(oldest), false);
});

test("right-edge shell supports quick drawer toggles, convex bezel, and appearance that applies and saves at once", async (t) => {
  const { win, one, shellOne, api } = await boot(t, "", { uiStyle: "convex", uiTheme: "dark" });
  api.uiLauncher.openQuickDrawer();
  const quickDrawer = shellOne("#tel-edge-quick-drawer");
  assert.equal(quickDrawer.getAttribute("data-open"), "true");
  assert.equal(quickDrawer.getAttribute("data-tel-style"), "convex");
  assert.ok(shellOne("#tel-convex-bezel"));

  // Stage 1 quick toggle persists immediately and updates adblock filter.
  quickDrawer.querySelector('.tel-vpill[data-quick-key="enableAdBlocking"]').click();
  assert.equal(api.state.settings.enableAdBlocking, true);
  assert.ok(one("#tel-ad-filter"));
  const savedQuick = JSON.parse(win.localStorage.getItem("tel_downloader_settings"));
  assert.equal(savedQuick.enableAdBlocking, true);

  // Opening Stage 2 hides Stage 1 and allows live preview of Island + Light theme (including --tel-accent).
  shellOne("#tel-settings-launcher").click();
  assert.equal(quickDrawer.getAttribute("data-open"), "false");
  const darkAccent = shellOne("#tel-settings-overlay").style.getPropertyValue("--tel-accent");
  shellOne('[data-style="island"]').click();
  shellOne('[data-theme="light"]').click();
  assert.equal(shellOne("#tel-convex-bezel"), null);
  assert.equal(shellOne("#tel-settings-overlay").getAttribute("data-tel-style"), "island");
  assert.equal(shellOne("#tel-settings-overlay").getAttribute("data-tel-theme"), "light");
  const lightAccent = shellOne("#tel-settings-overlay").style.getPropertyValue("--tel-accent");
  assert.notEqual(lightAccent, darkAccent);

  // Closing keeps what was chosen.
  shellOne("#tel-settings-overlay").click();
  assert.equal(shellOne("#tel-convex-bezel"), null);
  assert.equal(shellOne("#tel-settings-launcher").getAttribute("data-tel-style"), "island");
  assert.equal(shellOne("#tel-settings-launcher").getAttribute("data-tel-theme"), "light");
  const saved = JSON.parse(win.localStorage.getItem("tel_downloader_settings"));
  assert.equal(saved.uiStyle, "island");
  assert.equal(saved.uiTheme, "light");
});

test("Stage 1 quick drawer renders localized ON/OFF state across convex and island", async (t) => {
  const { shellOne, api } = await boot(t, "", { uiStyle: "convex", enableAdBlocking: false });
  api.uiLauncher.openQuickDrawer();
  const drawer = shellOne("#tel-edge-quick-drawer");
  const convexPill = drawer.querySelector('.tel-vpill[data-quick-key="enableAdBlocking"]');
  assert.equal(convexPill.getAttribute("aria-checked"), "false");
  convexPill.click();
  assert.equal(convexPill.getAttribute("aria-checked"), "true");
  assert.match(drawer.querySelector(".tel-quick-header").textContent, /ВКЛ|ON/);
  convexPill.click();
  assert.equal(convexPill.getAttribute("aria-checked"), "false");
  assert.match(drawer.querySelector(".tel-quick-header").textContent, /ВЫКЛ|OFF/);

  api.state.settings.uiStyle = "island";
  api.uiLauncher.refresh();
  const islandChip = drawer.querySelector('.tel-island-chip[data-quick-key="enableAdBlocking"]');
  assert.ok(islandChip);
  islandChip.click();
  assert.equal(islandChip.getAttribute("aria-checked"), "true");
  assert.match(drawer.querySelector(".tel-quick-header").textContent, /ВКЛ|ON/);
});

test("Alt+, keyboard shortcut toggles Stage 1 quick drawer", async (t) => {
  const { win, doc, shellOne } = await boot(t);
  assert.equal(shellOne("#tel-settings-launcher").getAttribute("aria-expanded"), "false");
  doc.body.dispatchEvent(
    new win.KeyboardEvent("keydown", {
      key: ",",
      code: "Comma",
      altKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
  const drawer = shellOne("#tel-edge-quick-drawer");
  assert.ok(drawer);
  assert.equal(drawer.getAttribute("data-open"), "true");
  assert.equal(shellOne("#tel-settings-launcher").getAttribute("aria-expanded"), "true");
  doc.body.dispatchEvent(
    new win.KeyboardEvent("keydown", {
      key: ",",
      code: "Comma",
      altKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
  assert.equal(drawer.getAttribute("data-open"), "false");
  assert.equal(shellOne("#tel-settings-launcher").getAttribute("aria-expanded"), "false");
});

test("first-run onboarding pulses launcher and clears after interaction", async (t) => {
  const { win, shellOne } = await boot(t, "", { hasSeenOnboarding: false });
  const launcher = await eventually(() => shellOne("#tel-settings-launcher.is-onboarding-pulse"));
  assert.ok(launcher);
  await eventually(() => shellOne(".tel-notch-toast"));
  launcher.click();
  assert.equal(launcher.classList.contains("is-onboarding-pulse"), false);
  const saved = JSON.parse(win.localStorage.getItem("tel_downloader_settings"));
  assert.equal(saved.hasSeenOnboarding, true);
});

test("compact right-edge progress capsule toggles progress dock visibility", async (t) => {
  const { api, win, shellOne, idle } = await boot(t);
  let release;
  win.fetch = () => new Promise((resolve) => (release = () => resolve(part("abc"))));
  await api.downloadsModule.downloadVideo("/capsule.mp4");
  const capsule = await eventually(() => shellOne('[data-role="progress-capsule"]'));
  const dock = shellOne('[data-role="progress-dock"]');
  assert.equal(dock.style.display, "flex");
  capsule.click();
  assert.equal(dock.style.display, "none");
  assert.equal(capsule.getAttribute("aria-expanded"), "false");
  capsule.click();
  assert.equal(dock.style.display, "flex");
  assert.equal(capsule.getAttribute("aria-expanded"), "true");
  await eventually(() => release);
  release();
  await idle();
});

test("OPFS staging streams browser-mode multi-part downloads and finalizes file", async (t) => {
  const opfsFiles = new Map();
  let writeCount = 0;
  let closeCount = 0;
  const { win, api, clicks, files, idle } = await boot(t, "", {}, (w) => {
    const dirHandle = {
      async getFileHandle(name) {
        let chunks = [];
        let content = new Blob([]);
        opfsFiles.set(name, content);
        return {
          async createWritable() {
            chunks = [];
            return {
              async write(data) {
                writeCount++;
                chunks.push(data);
              },
              async close() {
                closeCount++;
                content = new Blob(chunks);
                opfsFiles.set(name, content);
              },
            };
          },
          async getFile() {
            return content;
          },
        };
      },
      async removeEntry(name) {
        opfsFiles.delete(name);
      },
    };
    Object.defineProperty(w.navigator, "storage", {
      configurable: true,
      value: {
        getDirectory: async () => ({
          getDirectoryHandle: async () => dirHandle,
        }),
      },
    });
  });
  let count = 0;
  win.fetch = async () => (count++ === 0 ? part("abc", "bytes 0-2/6") : part("def", "bytes 3-5/6"));
  await api.downloadsModule.downloadVideo("/opfs-video.mp4");
  await idle();
  assert.equal(writeCount, 2);
  assert.equal(closeCount, 1);
  assert.equal(clicks.length, 1);
  assert.equal(clicks[0].download, "opfs-video.mp4");
  assert.equal(files[0].type, "video/mp4");
  assert.equal(await files[0].text(), "abcdef");
});
test("file name patterns expand date, index and extension", async (t) => {
  const { api, clicks, idle } = await boot(t, "", {
    fileNameTemplate: "{date}-{index}-{name}.{ext}",
  });
  await api.downloadsModule.downloadImage("/a/pic.jpg");
  await api.downloadsModule.downloadImage("/b/clip.jpg");
  await idle();
  assert.match(clicks[0].download, /^\d{4}-\d{2}-\d{2}-001-pic\.jpg$/);
  assert.match(clicks[1].download, /^\d{4}-\d{2}-\d{2}-002-clip\.jpg$/);
});
test("duplicate names receive a numeric suffix instead of overwriting", async (t) => {
  const { api, clicks, idle } = await boot(t);
  await api.downloadsModule.downloadImage("/a/photo.jpg");
  await api.downloadsModule.downloadImage("/b/photo.jpg");
  await idle();
  assert.deepEqual(
    clicks.map((click) => click.download),
    ["photo.jpg", "photo (2).jpg"],
  );
});
test("file name history is kept only on request and can be cleared", async (t) => {
  const { api, win, idle } = await boot(t, "", { rememberFileNames: true });
  await api.downloadsModule.downloadImage("/a/Photo.jpg");
  await idle();
  assert.deepEqual(JSON.parse(win.localStorage.getItem("tel_file_names")), ["photo.jpg"]);
  api.downloadsModule.clearFileNameHistory();
  assert.equal(win.localStorage.getItem("tel_file_names"), null);
});
test("file name history is not written when the option is off", async (t) => {
  const { api, win, idle } = await boot(t);
  await api.downloadsModule.downloadImage("/a/photo.jpg");
  await idle();
  assert.equal(win.localStorage.getItem("tel_file_names"), null);
});
/** A FileSystemWritableFileStream stand-in with a write position, like OPFS. */
const seekableWritable = (onWrite, onClose) => {
  let bytes = new Uint8Array(0);
  let position = 0;
  return {
    async write(data) {
      onWrite();
      const chunk =
        data instanceof Uint8Array
          ? data
          : new Uint8Array(
              data instanceof ArrayBuffer ? data : await new Blob([data]).arrayBuffer(),
            );
      const end = position + chunk.byteLength;
      if (end > bytes.length) {
        const grown = new Uint8Array(end);
        grown.set(bytes);
        bytes = grown;
      }
      bytes.set(chunk, position);
      position = end;
    },
    async seek(at) {
      position = at;
    },
    async truncate(size) {
      bytes = bytes.slice(0, size);
      position = Math.min(position, size);
    },
    async close() {
      onClose(bytes);
    },
    async abort() {},
  };
};
test("a ZIP is streamed into OPFS staging and verifies", async (t) => {
  const opfsFiles = new Map();
  let writes = 0;
  let closes = 0;
  const { shellOne, clicks, files, acceptConfirm, idle } = await boot(t, archiveHtml, {}, (win) => {
    enableZipSupport(win);
    const dirHandle = {
      async getFileHandle(name) {
        let chunks = [];
        let content = new Blob([]);
        opfsFiles.set(name, content);
        return {
          async createWritable() {
            chunks = [];
            return seekableWritable(
              () => {
                writes += 1;
              },
              (bytes) => {
                closes += 1;
                content = new Blob([bytes]);
                opfsFiles.set(name, content);
              },
            );
          },
          async getFile() {
            return content;
          },
        };
      },
      async removeEntry(name) {
        opfsFiles.delete(name);
      },
    };
    Object.defineProperty(win.navigator, "storage", {
      configurable: true,
      value: { getDirectory: async () => ({ getDirectoryHandle: async () => dirHandle }) },
    });
  });

  shellOne("#tel-download-selected").click();
  await eventually(() => shellOne('[data-role="archive-mode"]'));
  shellOne('[data-role="archive-mode"]').click();
  await acceptConfirm();
  await eventually(() => clicks.length === 1);
  await idle();
  assert.ok(writes >= 6, `expected chunked writes, got ${writes}`);
  assert.equal(closes, 1);
  assert.equal(clicks.length, 1);
  assert.match(clicks[0].download, /\.zip$/);
  const data = Buffer.from(await files[0].arrayBuffer());
  assert.equal(verifyArchive(data), 2);
});
test("cancelling a streamed ZIP removes the staged file and saves nothing", async (t) => {
  const opfsFiles = new Map();
  let closes = 0;
  const { win, shellOne, clicks, acceptConfirm } = await boot(t, archiveHtml, {}, (win) => {
    enableZipSupport(win);
    const dirHandle = {
      async getFileHandle(name) {
        let content = new Blob([]);
        opfsFiles.set(name, content);
        return {
          async createWritable() {
            return seekableWritable(
              () => {},
              () => {
                closes += 1;
                content = new Blob([]);
                opfsFiles.set(name, content);
              },
            );
          },
          async getFile() {
            return content;
          },
        };
      },
      async removeEntry(name) {
        opfsFiles.delete(name);
      },
    };
    Object.defineProperty(win.navigator, "storage", {
      configurable: true,
      value: { getDirectory: async () => ({ getDirectoryHandle: async () => dirHandle }) },
    });
  });
  let calls = 0;
  win.fetch = async (_url, options) => {
    calls += 1;
    if (calls === 1) return part("first", null, { "content-type": "image/jpeg" });
    return new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("st"));
          options.signal?.addEventListener("abort", () => {
            controller.error(new DOMException("Aborted", "AbortError"));
          });
        },
      }),
      { headers: { "content-type": "image/jpeg" } },
    );
  };

  shellOne("#tel-download-selected").click();
  await eventually(() => shellOne('[data-role="archive-mode"]'));
  shellOne('[data-role="archive-mode"]').click();
  await acceptConfirm();
  await eventually(() => shellOne('.tel-progress-card[data-state="active"]'));
  shellOne('.tel-progress-card[data-state="active"] .tel-progress-cancel').click();
  await eventually(() => !shellOne('.tel-progress-card[data-state="active"]'));
  await delay(20);
  assert.equal(clicks.length, 0);
  assert.equal(closes, 0);
  assert.equal(opfsFiles.size, 0);
});
test("a ZIP falls back to memory when staging is unavailable", async (t) => {
  const { shellOne, clicks, files, acceptConfirm, idle } = await boot(t, archiveHtml, {}, (win) => {
    enableZipSupport(win);
    Object.defineProperty(win.navigator, "storage", {
      configurable: true,
      value: {
        getDirectory: async () => {
          throw new Error("OPFS unavailable");
        },
      },
    });
  });

  shellOne("#tel-download-selected").click();
  await eventually(() => shellOne('[data-role="archive-mode"]'));
  shellOne('[data-role="archive-mode"]').click();
  await acceptConfirm();
  await eventually(() => clicks.length === 1);
  await idle();
  assert.equal(clicks.length, 1);
  const data = Buffer.from(await files[0].arrayBuffer());
  assert.equal(verifyArchive(data), 2);
});

test("stale OPFS staging parts are swept once, keeping fresh and foreign files", async (t) => {
  const now = Date.now();
  const stalePart = `tel-part-${now - 48 * 3600 * 1000}-abc123-old.part`;
  const freshPart = `tel-part-${now - 60 * 1000}-def456-other.part`;
  const names = new Set([stalePart, freshPart, "notes.txt", "tel-part-broken-x.part"]);
  const removed = [];
  const staged = [];
  const { win, api, idle } = await boot(t, "", {}, (w) => {
    const dir = {
      keys() {
        return (async function* () {
          for (const name of names) yield name;
        })();
      },
      async getFileHandle(name) {
        staged.push(name);
        return {
          async createWritable() {
            return { async write() {}, async close() {} };
          },
          async getFile() {
            return new Blob(["abc"]);
          },
        };
      },
      async removeEntry(name) {
        removed.push(name);
        names.delete(name);
      },
    };
    Object.defineProperty(w.navigator, "storage", {
      configurable: true,
      value: { getDirectory: async () => ({ getDirectoryHandle: async () => dir }) },
    });
  });
  win.fetch = async () => part("abc", "bytes 0-2/3");
  await api.downloadsModule.downloadVideo("/sweep-a.mp4");
  await idle();
  await api.downloadsModule.downloadVideo("/sweep-b.mp4");
  await idle();
  assert.deepEqual(removed, [stalePart]);
  assert.equal(staged.length, 2);
  assert.equal(names.has(freshPart), true);
  assert.equal(names.has("notes.txt"), true);
  for (const name of staged) assert.match(name, /^tel-part-\d{13}-[a-z0-9]+-[a-z0-9_]+\.part$/);
});

test("OPFS staging still streams when the staging directory cannot be listed", async (t) => {
  const { win, api, files, idle } = await boot(t, "", {}, (w) => {
    const dir = {
      keys() {
        throw new Error("Listing unsupported");
      },
      async getFileHandle() {
        return {
          async createWritable() {
            return { async write() {}, async close() {} };
          },
          async getFile() {
            return new Blob(["abc"]);
          },
        };
      },
      async removeEntry() {
        throw new Error("Unexpected removal");
      },
    };
    Object.defineProperty(w.navigator, "storage", {
      configurable: true,
      value: { getDirectory: async () => ({ getDirectoryHandle: async () => dir }) },
    });
  });
  win.fetch = async () => part("abc", "bytes 0-2/3");
  await api.downloadsModule.downloadVideo("/unlisted.mp4");
  await idle();
  assert.equal(files.length, 1);
  assert.equal(await files[0].text(), "abc");
});

const slides = (contents) =>
  '<div id="MediaViewer"><div class="MediaViewerActions"></div>' +
  contents
    .map(
      (html, i) =>
        '<div class="MediaViewerSlide' +
        (i === 1 ? " MediaViewerSlide--active" : "") +
        '">' +
        html +
        "</div>",
    )
    .join("") +
  "</div>";
const keyM = (win) =>
  win.document.dispatchEvent(
    new win.KeyboardEvent("keydown", { code: "KeyM", key: "m", bubbles: true, cancelable: true }),
  );

test("regression: explicit Web A slide wins over preloaded media", async (t) => {
  const { one, calls, idle } = await boot(
    t,
    slides(['<img src="/neighbor.jpg">', '<img data-full-src="/full.jpg" src="/small.jpg">']),
  );
  one(".tel-download-webz-media").click();
  await delay(10);
  await idle();
  assert.deepEqual(
    calls.map((x) => x.url),
    ["https://web.telegram.org/full.jpg"],
  );
});
test("regression: an image slide does not control a nearby video", async (t) => {
  const { win, one } = await boot(
    t,
    slides(['<video src="/neighbor.mp4"></video>', '<img src="/active.jpg">']),
  );
  assert.equal(keyM(win), true);
  assert.equal(one("video").muted, false);
});
test("regression: ambiguous Web A carousel has no guessed download", async (t) => {
  const { one } = await boot(
    t,
    slides(['<img src="/a.jpg">', '<img src="/b.jpg">']).replace(" MediaViewerSlide--active", ""),
  );
  assert.equal(one(".tel-download-webz-media"), null);
});
const selectionHtml =
  '<div id="MiddleColumn"><div class="Message is-selected"><video src="/first.mp4"></video></div></div>';
for (const change of ["url", "chat", "root"]) {
  test(`regression: confirmation invalidated by ${change}`, async (t) => {
    const { win, one, calls, shellOne, acceptConfirm } = await boot(t, selectionHtml);
    shellOne("#tel-download-selected").click();
    if (change === "url") one("video").src = "/recycled.mp4";
    if (change === "chat") win.location.hash = "#other";
    if (change === "root") one("#MiddleColumn").outerHTML = selectionHtml;
    await acceptConfirm();
    await delay(30);
    assert.equal(calls.length, 0);
  });
}
test("regression: back-forward cache preserves bindings until real exit", async (t) => {
  const { win, one } = await boot(t, slides(['<video src="/a.mp4"></video>']));
  for (const type of ["pagehide", "pageshow"])
    win.dispatchEvent(new win.PageTransitionEvent(type, { persisted: true }));
  keyM(win);
  assert.equal(one("video").muted, true);
  win.dispatchEvent(new win.PageTransitionEvent("pagehide", { persisted: false }));
  keyM(win);
  assert.equal(one("video").muted, true);
});

test("release mounts without calling a page-supplied test hook", async (t) => {
  assert.doesNotMatch(releaseBundle, /__TEL_TEST_(HOOK|BUILD)__/);
  const { api, one, calls } = await boot(t, viewer, {}, undefined, releaseBundle);
  assert.equal(api, undefined);
  one(".tel-download-webz-media").click();
  await eventually(() => calls.length === 1);
  assert.ok(calls[0].url.endsWith("/photo.jpg"));
});

test("Esc closes only the top confirmation and restores shadow focus", async (t) => {
  const { win, doc, shellOne, calls } = await boot(t, selectionHtml);
  const button = shellOne("#tel-download-selected");
  button.focus();
  button.click();
  const root = doc.getElementById("tel-plus-root").shadowRoot;
  assert.equal(root.activeElement, shellOne('[data-role="confirm-cancel"]'));
  root.activeElement.dispatchEvent(
    new win.KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      composed: true,
      cancelable: true,
    }),
  );
  assert.equal(shellOne('[data-role="notch-confirm"]'), null);
  assert.equal(root.activeElement, button);
  assert.equal(calls.length, 0);
});

test("Auto theme survives message refresh, follows body and stays after closing", async (t) => {
  const { doc, api, shellOne } = await boot(t, "", { uiStyle: "island", uiTheme: "dark" });
  const launcher = shellOne("#tel-settings-launcher");
  assert.equal(shellOne("#tel-convex-bezel"), null);
  launcher.focus();
  launcher.click();
  shellOne('[data-style="convex"]').click();
  shellOne('[data-theme="auto"]').click();
  api.uiModule.refresh();
  assert.equal(launcher.dataset.telTheme, "light");
  assert.ok(shellOne("#tel-convex-bezel"));
  doc.body.classList.add("night");
  await eventually(() => launcher.dataset.telTheme === "dark");
  doc.body.classList.remove("night");
  await eventually(() => launcher.dataset.telTheme === "light");
  shellOne("#tel-settings-overlay").click();
  assert.equal(launcher.dataset.telTheme, "light");
  assert.ok(shellOne("#tel-convex-bezel"));
  assert.equal(launcher.getRootNode().activeElement, launcher);
});

test("IndexedDB resume checkpoints remain active for <=128 MiB files even when OPFS is available", async (t) => {
  const records = new Map();
  let opfsWrites = 0;
  const { win, api, files, idle } = await boot(t, "", { enableResumeCache: true }, (w) => {
    attachResumeDb(w, records);
    const dir = {
      async getFileHandle() {
        return {
          async createWritable() {
            return {
              async write() {
                opfsWrites++;
              },
              async close() {},
            };
          },
          async getFile() {
            return new Blob(["abc"]);
          },
        };
      },
      async removeEntry() {},
    };
    Object.defineProperty(w.navigator, "storage", {
      configurable: true,
      value: { getDirectory: async () => ({ getDirectoryHandle: async () => dir }) },
    });
  });
  let checkpointSavedMidTransfer = false;
  win.fetch = async (_url, opts) => {
    if (opts.headers.Range === "bytes=0-") {
      return part("abc", "bytes 0-2/6", { ETag: '"keep"' });
    }
    checkpointSavedMidTransfer = records.size === 1;
    return part("def", "bytes 3-5/6", { ETag: '"keep"' });
  };
  await api.downloadsModule.downloadVideo("/small-resumable.mp4");
  await idle();
  assert.equal(checkpointSavedMidTransfer, true);
  assert.equal(records.size, 0);
  assert.equal(opfsWrites, 0);
  assert.equal(await files[0].text(), "abcdef");
});

test("a batch cannot cancel an independent job using the same URL", async (t) => {
  const { win, api, idle, clicks } = await boot(t);
  let finish, signal;
  win.fetch = (_, init) =>
    new Promise((resolve) => {
      signal = init.signal;
      finish = () => resolve(part("abc"));
    });
  const add = (batchId) => api.downloadsModule.downloadVideo("/shared.mp4", { batchId });
  const task = await add();
  await eventually(() => finish);
  const batchId = api.queueManager.createBatch(1);
  assert.equal(await add(batchId), task);
  api.queueManager.cancelBatch(batchId);
  assert.equal(signal.aborted, false);
  finish();
  await idle();
  assert.equal(clicks.length, 1);
});

test("replacing batch summaries releases old state and keeps shared jobs", async (t) => {
  const { win, api, idle, clicks } = await boot(t);
  let finish;
  win.fetch = () =>
    new Promise((resolve) => {
      finish = () => resolve(part("abc"));
    });
  const queue = api.queueManager;
  const add = () =>
    api.downloadsModule.downloadVideo("/shared.mp4", { batchId: queue.createBatch(1) });
  const task = await add();
  for (let i = 0; i < 10; i++) assert.equal(await add(), task);
  await eventually(() => finish);
  assert.equal(queue.getDiagnosticsSnapshot().batchCount, 1);
  queue.cancelBatch();
  queue.dismissBatch();
  finish();
  await idle();
  assert.equal(queue.getDiagnosticsSnapshot().batchCount, 0);
  assert.equal(clicks.length, 1);
});
test("cache cleared during confirmation cannot start a fresh transfer", async (t) => {
  const record = resumeRecord();
  const { api, shellOne, acceptConfirm, calls } = await boot(t, "", {}, (w) =>
    attachResumeDb(w, new Map([[record.key, record]])),
  );
  await eventually(() => shellOne('[data-role="notch-confirm"]'));
  await api.downloadsModule.clearResumeCache();
  await acceptConfirm();
  await delay(30);
  assert.equal(calls.length, 0);
});
test("a temporary database failure does not disable the cache for the entire session", async (t) => {
  let opens = 0;
  const { api } = await boot(t, "", {}, (win) => {
    attachResumeDb(win, new Map());
    const open = win.indexedDB.open;
    win.indexedDB.open = (name) => {
      if (name === "tel_plus_folders") return open(name);
      if (opens++ === 0) throw new Error("Transient database error");
      return open(name);
    };
  });
  const stats = await api.downloadsModule.getResumeCacheStats();
  assert.equal(stats.supported, true);
  assert.equal(opens, 2);
});
test("restore listing rejects temporary blob sources and image records", async (t) => {
  const records = new Map();
  for (const [kind, url, mime] of [
    ["video", "blob:https://web.telegram.org/temp", "video/mp4"],
    ["image", "https://web.telegram.org/a.jpg", "image/jpeg"],
  ]) {
    const key = require("../src/pure").resumeRecordKey(kind, url);
    records.set(key, { ...resumeRecord(), key, mediaKind: kind, url, mime });
  }
  const { shellOne, calls } = await boot(t, "", {}, (w) => attachResumeDb(w, records));
  await eventually(() => records.size === 0);
  assert.equal(shellOne('[data-role="notch-confirm"]'), null);
  assert.equal(calls.length, 0);
});
test("manager Promise API resolves exactly once without an anchor fallback", async (t) => {
  let attempts = 0;
  const { api, clicks, idle, files } = await boot(t, "", { downloadLocation: "picker" }, (w) => {
    w.GM_download = async (opts) => {
      attempts++;
      opts.onload();
    };
  });
  await api.downloadsModule.downloadVideo("/manager.mp4");
  await idle();
  assert.equal(attempts, 1);
  assert.equal(clicks.length, 0);
  assert.equal(files.length, 1);
});

for (const failure of ["open", "write", "close", "getFile", "size", "oversize"]) {
  test(`OPFS cleanup and bounded retry on ${failure}`, async (t) => {
    let removed = 0,
      requests = 0;
    const { win, api, files, clicks, idle } = await boot(t, "", {}, (w) => {
      const fail = () => {
        throw new w.DOMException("No space", "QuotaExceededError");
      };
      const dir = {
        async getFileHandle() {
          return {
            async createWritable() {
              if (failure === "open") fail();
              return {
                async write() {
                  if (["write", "oversize"].includes(failure)) fail();
                },
                async close() {
                  if (failure === "close") fail();
                },
                async abort() {},
              };
            },
            async getFile() {
              if (failure === "getFile") throw new Error("Unreadable file");
              return new Blob(["x"]);
            },
          };
        },
        async removeEntry() {
          removed++;
        },
      };
      Object.defineProperty(w.navigator, "storage", {
        value: { getDirectory: async () => ({ getDirectoryHandle: async () => dir }) },
      });
    });
    win.fetch = async (_, opts) => {
      requests++;
      assert.equal(opts.headers.Range, "bytes=0-");
      return part("abc", failure === "oversize" ? "bytes 0-2/200000000" : "bytes 0-2/3");
    };
    await api.downloadsModule.downloadVideo("/failure.mp4");
    await idle();
    assert.equal(removed, 1);
    const retry = ["write", "close"].includes(failure);
    assert.equal(requests, retry ? 2 : 1);
    assert.equal(clicks.length, retry || failure === "open" ? 1 : 0);
    if (files.length) assert.equal(await files[0].text(), "abc");
  });
}

test("fast response updates visible file extension using the actual MIME", async (t) => {
  const { api, win, shellOne, idle } = await boot(t);
  win.fetch = async () => part("data", null, { "content-type": "video/webm" });
  await api.downloadsModule.downloadVideo("/wrong.mp4");
  await idle();
  assert.equal(shellOne(".filename").textContent, "wrong.webm");
});

test("nested messages and side columns cannot add unrelated files to a selection", async (t) => {
  const { api } = await boot(
    t,
    '<main><div class="Message selected"><img class="media-photo" src="/real.jpg"><div class="Message"><video src="/other.mp4"></video></div></div><div id="RightColumn"><div class="Message selected"><video src="/aside.mp4"></video></div></div></main>',
  );
  assert.deepEqual(
    [...api.selectionModule.collect().keys()],
    ["https://web.telegram.org/real.jpg"],
  );
});
test("replacing the active slide while probing a blob cancels stale delivery", async (t) => {
  const { win, one, clicks } = await boot(
    t,
    slides(['<img src="/a.jpg">', '<video src="blob:https://web.telegram.org/b"></video>']),
  );
  let finish;
  win.AbortSignal = AbortSignal;
  win.fetch = () =>
    new Promise((resolve) => {
      finish = () => resolve(part("x"));
    });
  one(".tel-download-webz-media").click();
  await eventually(() => finish);
  one(".MediaViewerSlide--active").classList.remove("MediaViewerSlide--active");
  one(".MediaViewerSlide").classList.add("MediaViewerSlide--active");
  finish();
  await delay(20);
  assert.equal(clicks.length, 0);
});
for (const mode of ["success", "emptied", "changed", "error", "throw", "pagehide"]) {
  test(`recorder releases all tracks once on ${mode}`, async (t) => {
    const { win, one, api, files } = await boot(t, '<video src="/movie.mp4"></video>');
    const video = one("video");
    let recorder,
      stopped = 0;
    video.captureStream = () => ({
      getTracks: () => [
        {
          stop() {
            throw new Error("closed");
          },
        },
        {
          stop() {
            stopped++;
          },
        },
      ],
    });
    win.MediaRecorder = class {
      constructor() {
        recorder = this;
        this.state = "inactive";
        this.mimeType = "video/webm";
      }
      start() {
        if (mode === "throw") throw new Error("unsupported");
        this.state = "recording";
      }
      stop() {
        this.state = "inactive";
        this.onstop?.();
      }
    };
    const pending = api.downloadsModule.captureStreamedVideo(video);
    recorder.ondataavailable?.({ data: new Blob(["xyz"]) });
    if (mode === "changed") video.src = "/another.mp4";
    if (mode === "emptied") video.dispatchEvent(new win.Event("emptied"));
    if (mode === "pagehide") win.dispatchEvent(new win.Event("pagehide"));
    if (mode === "error") recorder.onerror();
    recorder.stop();
    assert.equal(await pending, mode === "success");
    assert.equal(stopped, 1);
    assert.equal(files.length, mode === "success" ? 1 : 0);
  });
}

test("pinned audio requires an unambiguous message and peer match", async (t) => {
  const html =
    '<div class="pinned-audio" data-mid="42"><div class="pinned-container-wrapper-utils"></div></div><audio-element data-peer-id="1" data-mid="42"></audio-element><audio-element data-peer-id="2" data-mid="42"></audio-element>';
  const { one, api, doc, calls } = await boot(t, html);
  for (const el of doc.querySelectorAll("audio-element")) {
    el.audio = doc.createElement("audio");
    el.audio.src = `/peer${el.dataset.peerId}.ogg`;
  }
  api.uiModule.refresh();
  assert.equal(one(".tel-download-pinned"), null);
  one(".pinned-audio").dataset.peerId = "2";
  await eventually(() => one(".tel-download-pinned"));
  one(".tel-download-pinned").click();
  await eventually(() => calls.length === 1);
  assert.ok(calls[0].url.endsWith("/peer2.ogg"));
});
test("a single visible unmarked slide is a safe fallback", async (t) => {
  const html = slides(['<img src="/hidden.jpg">', '<img src="/active.jpg">'])
    .replace(" MediaViewerSlide--active", "")
    .replace('class="MediaViewerSlide"', 'class="MediaViewerSlide" aria-hidden="true"');
  const { one, calls } = await boot(t, html);
  one(".tel-download-webz-media").click();
  await eventually(() => calls.length === 1);
  assert.ok(calls[0].url.endsWith("/active.jpg"));
});
test("a lone preview is never a full photo download", async (t) => {
  const { one } = await boot(t, viewer.replace("<img src", '<img class="thumbnail" src'));
  assert.equal(one(".tel-download-webz-media"), null);
});

const selectedBlob =
  '<div id="column-center"><div class="bubble is-selected"><img class="media-photo" src="blob:https://web.telegram.org/private"></div></div>';
test("safety: cancel does not read selected blob contents", async (t) => {
  const { calls, shellOne, cancelConfirm } = await boot(t, selectedBlob);
  shellOne("#tel-download-selected").click();
  await cancelConfirm();
  await delay(20);
  assert.equal(calls.length, 0);
});
test("safety: replacing a blob while reviewing a batch invalidates it", async (t) => {
  const { calls, one, shellOne, acceptConfirm } = await boot(t, selectedBlob);
  shellOne("#tel-download-selected").click();
  await eventually(() => shellOne('[data-role="confirm-accept"]'));
  one("img").src = "blob:https://web.telegram.org/changed";
  await acceptConfirm();
  await delay(25);
  assert.equal(calls.length, 0);
});
const pendingHtml =
  '<div id="column-center"><div class="bubble is-selected" data-mid="70"><div class="attachment"><span class="video-time">1:00</span><img id="tile" class="media-photo" src="/pending.jpg"></div><div class="attachment"><img class="media-photo" src="/valid.jpg"></div></div></div>';
test("safety: second consent cancelled means zero downloads", async (t) => {
  const { shellOne, acceptConfirm, cancelConfirm, calls } = await boot(t, pendingHtml);
  shellOne("#tel-download-selected").click();
  await acceptConfirm();
  await cancelConfirm();
  await delay(25);
  assert.equal(calls.length, 0);
});
test("safety: changing chat during second consent cancels all actions", async (t) => {
  const { win, one, shellOne, acceptConfirm, calls } = await boot(t, pendingHtml);
  let opened = 0;
  one("#tile").onclick = () => opened++;
  shellOne("#tel-download-selected").click();
  await acceptConfirm();
  await eventually(() => shellOne('[data-role="confirm-accept"]'));
  win.location.hash = "#new-chat";
  await acceptConfirm();
  await delay(380);
  assert.equal(opened, 0);
  assert.equal(calls.length, 0);
});
test("safety: an unrelated network entry cannot replace the viewer file", async (t) => {
  const { win, one, doc, shellOne, acceptConfirm, calls } = await boot(t, pendingHtml);
  const history = [];
  Object.defineProperty(win.performance, "getEntriesByType", { value: () => history });
  let wrong = 0;
  one("#tile").onclick = () => {
    const viewer = doc.createElement("div");
    viewer.id = "MediaViewer";
    viewer.innerHTML =
      '<button class="btn-icon">Forward</button><div class="MediaViewerSlide--active"><video src="/correct.mp4"></video></div>';
    viewer.querySelector("button").onclick = () => wrong++;
    doc.body.append(viewer);
    history.push({ name: "https://web.telegram.org/k/stream/unrelated" });
  };
  doc.addEventListener("keydown", (e) => {
    if (e.key === "Escape") one("#MediaViewer")?.remove();
  });
  shellOne("#tel-download-selected").click();
  await acceptConfirm();
  await acceptConfirm();
  await eventually(() => calls.length === 2);
  assert.equal(wrong, 0);
  assert.deepEqual(calls.map((c) => new URL(c.url).pathname).sort(), [
    "/correct.mp4",
    "/valid.jpg",
  ]);
});
test("safety: duplicate blob aliases and data-full-src use only one original", async (t) => {
  const html = selectedBlob.replace(
    "<img",
    '<img data-full-src="blob:https://web.telegram.org/private" src="/thumb.jpg" class="media-photo"><img',
  );
  const { shellOne } = await boot(t, html);
  assert.match(shellOne("#tel-download-selected").textContent, /1$/);
});
test("A partial selection in a no-forwards chat takes only the selected item", async (t) => {
  const html =
    '<main><div class="bubble is-selected"><div class="album-item is-selected is-protected"><img class="media-photo" src="/blocked.jpg"></div><div class="album-item"><img class="media-photo" src="/other.jpg"></div></div></main>';
  const { api } = await boot(t, html);
  assert.deepEqual(
    [...api.selectionModule.collect().keys()],
    ["https://web.telegram.org/blocked.jpg"],
  );
});
test("Review preserves album order, including pending tiles, and can skip the viewer", async (t) => {
  const { shellOne, one, acceptConfirm, calls } = await boot(t, pendingHtml);
  let opened = 0;
  one("#tile").onclick = () => opened++;
  shellOne("#tel-download-selected").click();
  shellOne(".tel-batch-review summary").click();
  await eventually(() => shellOne('[data-role="review-file"]'));
  const first = shellOne('[data-role="review-file"]');
  assert.match(first.parentElement.textContent, /просмотрщике/);
  first.click();
  await acceptConfirm();
  await eventually(() => calls.length === 1);
  assert.equal(opened, 0);
  assert.ok(calls[0].url.endsWith("/valid.jpg"));
});
test("Review grid shows thumbnails and filters by kind", async (t) => {
  const html = `<div id="column-center">
    <div class="bubble is-selected"><div class="attachment media-container"><img class="media-photo" src="/one.jpg"></div></div>
    <div class="bubble is-selected"><div class="attachment media-container"><video src="/two.mp4"></video></div></div>
    <div class="bubble is-selected"><div class="attachment media-container"><audio src="/three.ogg"></audio></div></div>
  </div>`;
  const { shellOne, shellAll } = await boot(t, html);
  shellOne("#tel-download-selected").click();
  shellOne(".tel-batch-review summary").click();
  await eventually(() => shellOne('[data-role="review-file"]'));
  assert.equal(shellAll('[data-role="review-file"]').length, 3);
  assert.equal(shellAll('.tel-review-tile[data-kind="photo"]').length, 1);
  assert.equal(shellAll('.tel-review-tile[data-kind="video"]').length, 1);
  assert.equal(shellAll('.tel-review-tile[data-kind="audio"]').length, 1);
  assert.equal(shellAll(".tel-review-tile img").length, 1);
  assert.equal(
    shellAll(".tel-review-tile img")[0].getAttribute("src"),
    "https://web.telegram.org/one.jpg",
  );
  const chips = shellAll('[data-role="review-filter"]');
  assert.deepEqual(
    chips.map((chip) => chip.dataset.kind),
    ["all", "photo", "video", "audio"],
  );
  const video = chips.find((chip) => chip.dataset.kind === "video");
  video.click();
  assert.equal(video.getAttribute("aria-pressed"), "true");
  assert.equal(shellAll(".tel-review-tile").filter((tile) => !tile.hidden).length, 1);
  // Filtering may not change what is queued.
  assert.ok(shellAll('[data-role="review-file"]').every((check) => check.checked));
  video.click();
  assert.equal(video.getAttribute("aria-pressed"), "false");
  assert.equal(shellAll(".tel-review-tile").filter((tile) => !tile.hidden).length, 3);
});
test("Shift extends the review selection over a range", async (t) => {
  const html = `<div id="column-center">
    ${[1, 2, 3].map((n) => `<div class="bubble is-selected"><div class="attachment media-container"><img class="media-photo" src="/p${n}.jpg"></div></div>`).join("")}
  </div>`;
  const { win, shellOne, shellAll } = await boot(t, html);
  shellOne("#tel-download-selected").click();
  shellOne(".tel-batch-review summary").click();
  await eventually(() => shellOne('[data-role="review-file"]'));
  const checks = shellAll('[data-role="review-file"]');
  const accept = shellOne('[data-role="confirm-accept"]');
  checks[0].click();
  assert.equal(checks[0].checked, false);
  checks[2].dispatchEvent(new win.MouseEvent("click", { shiftKey: true, bubbles: true }));
  assert.deepEqual(
    checks.map((check) => check.checked),
    [false, false, false],
  );
  assert.equal(accept.disabled, true);
  checks[1].dispatchEvent(
    new win.KeyboardEvent("keydown", { key: " ", shiftKey: true, bubbles: true, cancelable: true }),
  );
  assert.equal(checks[1].checked, true);
  assert.equal(accept.disabled, false);
});
test("Hovering a review tile highlights the chat message it points at", async (t) => {
  const html =
    '<div id="column-center"><div class="bubble is-selected"><div class="attachment media-container"><img class="media-photo" src="/one.jpg"></div></div><div class="bubble is-selected"><div class="attachment media-container"><img class="media-photo" src="/two.jpg"></div></div></div>';
  const { win, doc, shellOne } = await boot(t, html, {}, (win) => {
    win.Element.prototype.getBoundingClientRect = () => ({
      left: 40,
      top: 60,
      width: 120,
      height: 90,
      right: 160,
      bottom: 150,
      x: 40,
      y: 60,
      toJSON: () => ({}),
    });
  });
  shellOne("#tel-download-selected").click();
  shellOne(".tel-batch-review summary").click();
  await eventually(() => shellOne('[data-role="review-file"]'));
  const tile = shellOne(".tel-review-tile");
  tile.dispatchEvent(new win.Event("pointerenter"));
  const ring = await eventually(() => doc.querySelector('[data-role="review-spot"]'));
  assert.equal(ring.style.display, "block");
  assert.match(ring.style.left, /^3[0-9]px$/);
  tile.dispatchEvent(new win.Event("pointerleave"));
  assert.equal(ring.style.display, "none");
});
test("Unmatched stream and a blob without a document ID require partial confirmation", async (t) => {
  const { shellOne, win, doc, one, acceptConfirm, cancelConfirm, calls } = await boot(
    t,
    pendingHtml,
  );
  const history = [];
  Object.defineProperty(win.performance, "getEntriesByType", { value: () => history });
  one("#tile").onclick = () => {
    const viewer = doc.createElement("div");
    viewer.id = "MediaViewer";
    viewer.innerHTML = '<video src="blob:https://web.telegram.org/stream"></video>';
    doc.body.append(viewer);
    history.push({ name: "https://web.telegram.org/k/stream/%7B%22id%22%3A97%7D" });
  };
  doc.addEventListener("keydown", (e) => {
    if (e.key === "Escape") one("#MediaViewer")?.remove();
  });
  shellOne("#tel-download-selected").click();
  await acceptConfirm();
  await acceptConfirm();
  await eventually(() => shellOne(".tel-notch-confirm-msg")?.textContent.includes("Недоступно"));
  await cancelConfirm();
  await delay(20);
  assert.equal(calls.length, 0);
});
test("Stop preparation before opening the first tile", async (t) => {
  const { shellOne, one, acceptConfirm, calls } = await boot(t, pendingHtml);
  let opened = 0;
  one("#tile").onclick = () => opened++;
  shellOne("#tel-download-selected").click();
  await acceptConfirm();
  await acceptConfirm();
  await eventually(() => shellOne(".tel-prepare button"));
  shellOne(".tel-prepare button").click();
  await eventually(() => !shellOne(".tel-prepare"));
  assert.equal(opened, 0);
  assert.equal(calls.length, 0);
});

test("uiSurface previews Acrylic, rolls back cleanly on Cancel, and persists on Save", async (t) => {
  const { api, doc, shellOne } = await boot(t);
  assert.equal(doc.getElementById("tel-page-theme"), null);
  assert.equal(doc.documentElement.getAttribute("data-tel-page-surface"), null);
  assert.equal(api.state.settings.uiSurface, "native");

  api.settingsModule.show();
  assert.equal(shellOne('[data-surface="solid"]'), null);
  const acrylicBtn = await eventually(() => shellOne('[data-surface="acrylic"]'));
  acrylicBtn.click();

  assert.ok(doc.getElementById("tel-page-theme"));
  assert.equal(doc.documentElement.getAttribute("data-tel-page-surface"), "acrylic");
  assert.equal(shellOne("#tel-settings-overlay").getAttribute("data-tel-surface"), "acrylic");

  shellOne("#tel-settings-overlay").click();

  assert.equal(api.state.settings.uiSurface, "acrylic");
  assert.ok(doc.getElementById("tel-page-theme"));
  assert.equal(doc.documentElement.getAttribute("data-tel-page-surface"), "acrylic");
  assert.equal(shellOne("#tel-shell-container").getAttribute("data-tel-surface"), "acrylic");
});
/** Emulates the page-world half of the Web K bridge inside the test realm. */
const fakeBridge = (win, answer) => {
  win.history.replaceState(null, "", "/k/#7");
  win.document.documentElement.setAttribute("data-tel-plus-bridge", "1");
  win.document.addEventListener("tel-plus:resolve", (event) => {
    const req = JSON.parse(event.detail);
    win.document.dispatchEvent(
      new win.CustomEvent("tel-plus:resolved", {
        // No history or probe here: the script must fall back to what the page shows.
        detail: JSON.stringify({ id: req.id, items: req.items?.map(answer) }),
      }),
    );
  });
};
const streamUrl = (id) =>
  `https://web.telegram.org/k/stream/${encodeURIComponent(JSON.stringify({ dcId: 2, location: { id } }))}`;
test("Web K voice notes in a selection download through the page bridge without playing", async (t) => {
  const html = `<div id="column-center">
    <div class="bubble voice-message is-selected" data-mid="5" data-peer-id="7">
      <div class="document-container" data-mid="5" data-peer-id="7">
        <div class="row audio is-voice" data-mid="5" data-peer-id="7"><div class="audio-subtitle"></div></div>
      </div>
    </div>
  </div>`;
  const { win, shellOne, clicks, files, idle, acceptConfirm, calls } = await boot(
    t,
    html,
    {},
    (w) =>
      fakeBridge(w, (item) =>
        item.mid === "5"
          ? {
              url: streamUrl("v5"),
              mime: "audio/ogg",
              size: 4,
              type: "voice",
              name: "",
              date: 1700000000,
            }
          : null,
      ),
  );
  win.fetch = async (url, opts) => {
    calls.push({ url, opts });
    return part("OggS", "bytes 0-3/4", { "content-type": "audio/ogg" });
  };
  shellOne("#tel-download-selected").click();
  await acceptConfirm();
  await eventually(() => clicks.length === 1);
  await idle();
  assert.ok(String(calls[0].url).startsWith("https://web.telegram.org/k/stream/"));
  assert.match(clicks[0].download, /^voice_\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d\.ogg$/);
  assert.equal(await files[0].text(), "OggS");
  assert.equal(shellOne(".tel-notch-confirm"), null);
});
test("the page bridge rejects answers outside /k/stream/", async (t) => {
  const html = `<div id="column-center">
    <div class="bubble is-selected" data-mid="1" data-peer-id="7">
      <div class="row audio" data-mid="1" data-peer-id="7"></div></div>
    <div class="bubble is-selected" data-mid="2" data-peer-id="7">
      <div class="row audio" data-mid="2" data-peer-id="7"></div></div>
  </div>`;
  const { shellOne, acceptConfirm, calls } = await boot(t, html, {}, (w) =>
    fakeBridge(w, (item) =>
      item.mid === "1"
        ? { url: "https://evil.example/k/stream/x", mime: "audio/ogg", size: 4, type: "voice" }
        : {
            url: "https://web.telegram.org/k/other/doc",
            mime: "audio/ogg",
            size: 4,
            type: "voice",
          },
    ),
  );
  shellOne("#tel-download-selected").click();
  await acceptConfirm();
  await eventually(() =>
    /Could not resolve|Не удалось/.test(shellOne("#tel-notification-container")?.textContent || ""),
  );
  assert.equal(calls.length, 0);
});
/** Serves `data` like Telegram's service worker: 206 only, at most 512 KiB per answer. */
const swLikeFetch = (data, mime, onRequest = () => {}) => {
  let inflight = 0;
  const stats = { peak: 0, requests: 0 };
  const fetch = async (_url, options) => {
    stats.requests++;
    inflight++;
    stats.peak = Math.max(stats.peak, inflight);
    try {
      await onRequest(options);
      await delay(2);
      options.signal?.throwIfAborted();
      const [, s, e] = /bytes=(\d+)-(\d*)/.exec(options.headers.Range);
      const start = Number(s);
      const end = Math.min(e ? Number(e) : data.length - 1, start + 524287, data.length - 1);
      return part(data.slice(start, end + 1), `bytes ${start}-${end}/${data.length}`, {
        "content-type": mime,
      });
    } finally {
      inflight--;
    }
  };
  return { fetch, stats };
};
test("Telegram media endpoints download in parallel 512 KiB ranges and keep byte order", async (t) => {
  const { api, win, files, idle } = await boot(t);
  const data = new Uint8Array(3 * 1024 * 1024 + 12345).map((_, i) => (i * 31) & 255);
  const server = swLikeFetch(data, "video/mp4");
  win.fetch = server.fetch;
  await api.downloadsModule.downloadVideo("/a/progressive/document42");
  await idle();
  assert.ok(server.stats.peak > 1, `peak ${server.stats.peak}`);
  assert.deepEqual(new Uint8Array(await files[0].arrayBuffer()), data);
});
test("pausing a parallel download keeps the in-order prefix and finishes intact", async (t) => {
  const { api, win, files, idle } = await boot(t);
  const data = new Uint8Array(4 * 1024 * 1024).map((_, i) => (i * 7 + 3) & 255);
  let gate = null;
  const server = swLikeFetch(data, "video/mp4", async () => {
    if (server.stats.requests === 4) gate = Promise.withResolvers();
    if (gate && server.stats.requests >= 4) await gate.promise;
  });
  win.fetch = server.fetch;
  const id = await api.downloadsModule.downloadVideo("/a/progressive/document43");
  await eventually(() => gate);
  api.queueManager.pause(id);
  gate.resolve();
  await eventually(() => api.queueManager.getDiagnosticsSnapshot().statusCounts.paused === 1);
  gate = null;
  const before = server.stats.requests;
  api.queueManager.resume(id);
  await idle();
  assert.ok(server.stats.requests > before);
  assert.deepEqual(new Uint8Array(await files[0].arrayBuffer()), data);
});
const managerHtml = `<div id="MiddleColumn"><div class="ChatInfo"><h3>Team / Chat</h3></div><div class="MessageList">
  <div class="Message" data-message-id="10"><div class="media-inner"><img class="full-media" src="/media/m10.jpg"></div></div>
  <div class="Message" data-message-id="11"><div class="media-inner"><video class="full-media" src="/a/progressive/document11"></video></div></div>
  <div class="Message" data-message-id="12"><div class="text-content">just text</div></div>
</div></div>`;
test("the media manager collects every loaded chat file and downloads the choice", async (t) => {
  const { api, shellOne, calls, clicks, idle, acceptConfirm } = await boot(t, managerHtml);
  const done = api.chatMedia.run();
  await acceptConfirm();
  await eventually(() => shellOne('[data-role="review-file"]'));
  assert.equal(
    shellOne(".tel-notch-confirm").querySelectorAll('[data-role="review-file"]').length,
    2,
  );
  await acceptConfirm();
  await done;
  await eventually(() => clicks.length === 2);
  await idle();
  const urls = calls.map((call) => String(call.url));
  assert.ok(urls.some((url) => url.endsWith("/media/m10.jpg")));
  assert.ok(urls.some((url) => url.endsWith("/a/progressive/document11")));
});
test("the media manager leaves already downloaded files unchecked", async (t) => {
  const { api, shellOne, shellAll, calls, clicks, idle, acceptConfirm } = await boot(
    t,
    managerHtml,
  );
  api.downloadsModule.markDownloaded("https://web.telegram.org/a/progressive/document11");
  const done = api.chatMedia.run();
  await acceptConfirm();
  await eventually(() => shellAll('[data-role="review-file"]').length === 2);
  const states = shellAll('[data-role="review-file"]').map((box) => box.checked);
  assert.deepEqual(states, [true, false]);
  assert.match(shellOne(".tel-notch-confirm").textContent, /1/);
  await acceptConfirm();
  await done;
  await eventually(() => clicks.length === 1);
  await idle();
  assert.ok(!calls.some((call) => String(call.url).includes("document11")));
});
test("{chat} in the file name pattern uses the sanitized chat title", async (t) => {
  const { api, clicks, idle } = await boot(t, managerHtml, { fileNameTemplate: "{chat}_{name}" });
  await api.downloadsModule.downloadImage("/media/pic.jpg");
  await idle();
  assert.equal(clicks[0].download, "Team - Chat_pic.jpg");
});
test("the media manager takes Web K album items that carry their own data-mid", async (t) => {
  const html = `<div id="column-center"><div class="bubbles"><div class="scrollable scrollable-y"><div class="bubbles-inner">
    <div class="bubble is-album" data-mid="20" data-peer-id="7">
      <div class="album-item grouped-item" data-mid="21" data-peer-id="7"><div class="album-item-media media-container"><img class="media-photo" src="/media/a21.jpg"></div></div>
      <div class="album-item grouped-item" data-mid="22" data-peer-id="7"><div class="album-item-media media-container"><img class="media-photo" src="/media/a22.jpg"></div></div>
    </div></div></div></div></div>`;
  const { api, shellAll, acceptConfirm, cancelConfirm, calls } = await boot(t, html);
  const done = api.chatMedia.run();
  await acceptConfirm();
  await eventually(() => shellAll('[data-role="review-file"]').length === 2);
  await cancelConfirm();
  await done;
  assert.equal(calls.length, 0);
});
test("the media manager resolves Web K album videos (poster tiles) through the bridge", async (t) => {
  const item = (mid) =>
    `<div class="album-item grouped-item" data-mid="${mid}" data-peer-id="7"><div class="album-item-media media-container no-background"><span class="video-time">0:05</span><button class="btn-circle video-play position-center"><span class="tgico button-icon"></span></button><img class="media-photo" src="blob:https://web.telegram.org/p${mid}"></div></div>`;
  const html = `<div id="column-center"><div class="bubbles"><div class="scrollable scrollable-y"><div class="bubbles-inner">
    <div class="bubble video is-album is-grouped" data-mid="31" data-peer-id="7" data-timestamp="1700000000">${item(30)}${item(31)}</div>
    </div></div></div></div>`;
  const { api, shellAll, acceptConfirm, cancelConfirm, calls } = await boot(t, html, {}, (w) =>
    fakeBridge(w, (ref) => ({
      url: streamUrl(`v${ref.mid}`),
      mime: "video/mp4",
      size: 10,
      type: "video",
      name: "",
      date: 1700000000,
    })),
  );
  const done = api.chatMedia.run();
  await acceptConfirm();
  await eventually(() => shellAll('[data-role="review-file"]').length === 2);
  await cancelConfirm();
  await done;
  assert.equal(calls.length, 0);
});
test("a bridged Web K photo keeps a stable identity across blob URLs", () => {
  assert.equal(mediaIdentity("blob:https://web.telegram.org/aa-1#photo=5012"), "photo:5012");
  assert.equal(
    mediaIdentity("blob:https://web.telegram.org/bb-2#photo=5012"),
    mediaIdentity("blob:https://web.telegram.org/aa-1#photo=5012"),
  );
  assert.equal(mediaIdentity("blob:https://web.telegram.org/aa-1"), "");
  assert.equal(mediaIdentity("blob:https://web.telegram.org/aa-1#photo=x"), "");
});
const photoAlbum = (mids) => {
  const item = (mid) =>
    `<div class="album-item grouped-item" data-mid="${mid}" data-peer-id="7"><div class="album-item-media media-container"><img class="media-photo" src="data:image/jpeg;base64,AA=="></div></div>`;
  return `<div id="column-center"><div class="bubbles"><div class="scrollable scrollable-y"><div class="bubbles-inner">
    <div class="bubble photo is-album" data-mid="${mids.at(-1)}" data-peer-id="7" data-timestamp="1700000000">${mids.map(item).join("")}</div>
    </div></div></div></div>`;
};
test("the media manager collects Web K album photos the page has not loaded yet", async (t) => {
  let made = 0;
  const { api, win, shellAll, acceptConfirm, calls, clicks, idle } = await boot(
    t,
    photoAlbum([40, 41]),
    {},
    (w) =>
      fakeBridge(w, (ref) => ({
        url: `blob:https://web.telegram.org/page${ref.mid}#photo=9${ref.mid}`,
        mime: "image/jpeg",
        size: 4,
        type: "photo",
        name: "",
        date: 1700000000,
      })),
  );
  const created = [];
  win.URL.createObjectURL = (blob) => {
    created.push(blob);
    return `blob:https://web.telegram.org/copy${++made}`;
  };
  win.fetch = async (url, opts) => {
    calls.push({ url: String(url), opts });
    return jpegResponse();
  };
  const done = api.chatMedia.run();
  await acceptConfirm();
  await eventually(() => shellAll('[data-role="review-file"]').length === 2);
  // The page's blobs are copied once, so a revoked Telegram URL cannot break the save.
  assert.deepEqual(
    calls.map((call) => call.url),
    [
      "blob:https://web.telegram.org/page40#photo=940",
      "blob:https://web.telegram.org/page41#photo=941",
    ],
  );
  await acceptConfirm();
  await done;
  await eventually(() => clicks.length === 2);
  await idle();
  assert.deepEqual(
    calls.slice(2, 4).map((call) => call.url),
    [
      "blob:https://web.telegram.org/copy1#photo=940",
      "blob:https://web.telegram.org/copy2#photo=941",
    ],
  );
  assert.ok(
    clicks.every((click) => /^photo_\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d.*\.jpg$/.test(click.download)),
  );
});
test("the media manager resolves Web K album tiles that have not painted an <img> yet", async (t) => {
  const tile = (mid) =>
    `<div class="album-item grouped-item" data-mid="${mid}" data-peer-id="7"><div class="album-item-media media-container"></div></div>`;
  const html = `<div id="column-center"><div class="bubbles"><div class="scrollable scrollable-y"><div class="bubbles-inner">
    <div class="bubble photo is-album" data-mid="61" data-peer-id="7">${tile(60)}${tile(61)}</div>
    <div class="bubble" data-mid="62" data-peer-id="7"><div class="message">just text</div></div>
    </div></div></div></div>`;
  const asked = [];
  const { api, shellAll, shellOne, acceptConfirm, cancelConfirm } = await boot(t, html, {}, (w) =>
    fakeBridge(w, (ref) => {
      asked.push(ref.mid);
      return {
        url: `blob:https://web.telegram.org/page${ref.mid}#photo=8${ref.mid}`,
        mime: "image/jpeg",
        size: 4,
        type: "photo",
        name: "",
        date: 1700000000,
      };
    }),
  );
  const done = api.chatMedia.run();
  await acceptConfirm();
  await eventually(() => shellAll('[data-role="review-file"]').length === 2);
  // Text messages are not sent to the bridge and are not counted as unavailable.
  assert.deepEqual(asked.sort(), ["60", "61"]);
  assert.doesNotMatch(shellOne(".tel-notch-confirm").textContent, /без открытия|without opening/);
  await cancelConfirm();
  await done;
});
test("the page bridge accepts a blob only as a same-origin, tagged JPEG photo", async (t) => {
  const answers = {
    50: { url: "blob:https://evil.example/x#photo=1", mime: "image/jpeg", size: 4, type: "photo" },
    51: { url: "blob:https://web.telegram.org/x", mime: "image/jpeg", size: 4, type: "photo" },
    52: {
      url: "blob:https://web.telegram.org/x#photo=1",
      mime: "image/svg+xml",
      size: 4,
      type: "photo",
    },
    53: {
      url: "blob:https://web.telegram.org/x#photo=1",
      mime: "image/jpeg",
      size: 4,
      type: "video",
    },
  };
  const { api, shellAll, acceptConfirm, calls } = await boot(
    t,
    photoAlbum([50, 51, 52, 53]),
    {},
    (w) => fakeBridge(w, (ref) => answers[ref.mid] || null),
  );
  const done = api.chatMedia.run();
  await acceptConfirm();
  await done;
  // Nothing is listed or fetched: the scan ends as "no downloadable media".
  assert.equal(shellAll('[data-role="review-file"]').length, 0);
  assert.equal(calls.length, 0);
});
test("Web K download buttons draw their own SVG arrow instead of a Telegram font glyph", async (t) => {
  const html = `<div id="column-center"><div class="bubble voice-message" data-mid="5" data-peer-id="7">
    <div class="row audio is-voice" data-mid="5" data-peer-id="7"><div class="audio-subtitle"></div></div></div></div>`;
  const { one } = await boot(t, html, {}, (w) => w.history.replaceState(null, "", "/k/#7"));
  const button = await eventually(() => one(".tel-download-row"));
  assert.ok(button.querySelector("svg path"));
  assert.equal(button.textContent, "");
  assert.ok(!button.querySelector(".tgico"));
});
test("the media manager scrolls the Web K list even with a bubbles-remover ahead of it", async (t) => {
  const bubble = (mid) =>
    `<div class="bubble photo" data-mid="${mid}" data-peer-id="7"><div class="attachment media-container"><img class="media-photo" src="/media/k${mid}.jpg"></div></div>`;
  const html = `<div id="column-center"><div class="bubbles">
    <div class="bubbles-remover-container"><div class="bubbles-remover bubbles-inner is-chat"></div></div>
    <div class="scrollable scrollable-y bubbles-scrollable"><div class="bubbles-inner">${bubble(2)}</div></div>
  </div></div>`;
  const { api, one, shellAll, acceptConfirm, cancelConfirm } = await boot(t, html);
  const list = one(".bubbles-scrollable");
  let loaded = false;
  // Telegram loads older history when the list reaches its top.
  list.addEventListener("scroll", () => {
    if (loaded || list.scrollTop !== 0) return;
    loaded = true;
    list.querySelector(".bubbles-inner").insertAdjacentHTML("afterbegin", bubble(1));
  });
  const done = api.chatMedia.run();
  await acceptConfirm();
  await eventually(() => shellAll('[data-role="review-file"]').length === 2);
  await cancelConfirm();
  await done;
  assert.ok(loaded);
});
test("the media manager does not list a message twice when Telegram re-creates its node", async (t) => {
  const message = (id, src) =>
    `<div class="Message" data-message-id="${id}"><div class="media-inner"><img class="full-media" src="${src}"></div></div>`;
  const html = `<div id="MiddleColumn"><div class="MessageList">${message(10, "blob:https://web.telegram.org/p10")}${message(11, "/media/m11.jpg")}</div></div>`;
  let made = 0;
  const { api, one, shellAll, acceptConfirm, cancelConfirm } = await boot(t, html, {}, (w) => {
    w.URL.createObjectURL = () => `blob:https://web.telegram.org/copy${++made}`;
  });
  const list = one(".MessageList");
  let remounted = false;
  list.addEventListener("scroll", () => {
    if (remounted) return;
    remounted = true;
    // Telegram unmounts and re-creates the same messages with fresh blob URLs.
    list.innerHTML =
      message(9, "/media/m9.jpg") +
      message(10, "blob:https://web.telegram.org/p10-again") +
      message(11, "/media/m11.jpg");
  });
  const done = api.chatMedia.run();
  await acceptConfirm();
  await eventually(() => shellAll('[data-role="review-file"]').length > 0);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(shellAll('[data-role="review-file"]').length, 3);
  await cancelConfirm();
  await done;
});
test("a ZIP choice above the archive limit becomes several archives", async (t) => {
  const { api, clicks, idle } = await boot(t, "", {}, enableZipSupport);
  const files = new Map(
    Array.from({ length: 251 }, (_, i) => [
      `https://web.telegram.org/media/z${i}.jpg`,
      "downloadImage",
    ]),
  );
  await api.selectionModule.deliver(files, new Map(), true, new Set());
  await idle();
  const archives = clicks.filter((click) => /\.zip$/.test(click.download));
  assert.equal(archives.length, 2);
});
test("braces inside a file's own name survive the name pattern", async (t) => {
  const { api, clicks, idle } = await boot(t, "", { fileNameTemplate: "{name}" });
  await api.downloadsModule.downloadVideo("/x.mp4", { name: "clip {date} {final}.mp4" });
  await idle();
  assert.equal(clicks[0].download, "clip {date} {final}.mp4");
});
/** Object URLs that really stop working once revoked. */
const liveBlobs = (win, seed = {}) => {
  const store = new Map(Object.entries(seed));
  let made = 0;
  win.URL.createObjectURL = (blob) => {
    const url = `blob:https://web.telegram.org/live${++made}`;
    store.set(url, blob);
    return url;
  };
  win.URL.revokeObjectURL = (url) => store.delete(url);
  win.fetch = async (url) => {
    const blob = store.get(String(url).split("#")[0]);
    if (!blob) throw new TypeError("Failed to fetch");
    return new Response(blob, { headers: { "content-type": blob.type } });
  };
  return store;
};
const jpegBlob = (text) => new Blob([text], { type: "image/jpeg" });
test("bridged photos stay alive until they are saved, then are freed and remembered", async (t) => {
  const { api, win, shellAll, acceptConfirm, cancelConfirm, clicks, idle } = await boot(
    t,
    photoAlbum([40, 41]),
    {},
    (w) =>
      fakeBridge(w, (ref) => ({
        url: `blob:https://web.telegram.org/page${ref.mid}#photo=9${ref.mid}`,
        mime: "image/jpeg",
        size: 4,
        type: "photo",
        name: "",
        date: 1700000000,
      })),
  );
  const store = liveBlobs(win, {
    "blob:https://web.telegram.org/page40": jpegBlob("p40"),
    "blob:https://web.telegram.org/page41": jpegBlob("p41"),
  });
  const done = api.chatMedia.run();
  await acceptConfirm();
  await eventually(() => shellAll('[data-role="review-file"]').length === 2);
  await acceptConfirm();
  await done;
  await idle();
  assert.equal(clicks.length, 2);
  // Scan copies are live1 and live2; only the page's own blobs and the two saved outputs remain.
  assert.ok(!store.has("blob:https://web.telegram.org/live1"));
  assert.ok(!store.has("blob:https://web.telegram.org/live2"));
  const again = api.chatMedia.run();
  await acceptConfirm();
  await eventually(() => shellAll('[data-role="review-file"]').length === 2);
  assert.ok(shellAll('[data-role="review-file"]').every((box) => !box.checked));
  await cancelConfirm();
  await again;
});
test("a painted Web K photo is saved at full size, or as painted when that is unavailable", async (t) => {
  const bubble = (mid) =>
    `<div class="bubble photo is-selected" data-mid="${mid}" data-peer-id="7"><div class="attachment media-container"><img class="media-photo" src="blob:https://web.telegram.org/small${mid}"></div></div>`;
  const { win, shellOne, files, acceptConfirm, idle, clicks } = await boot(
    t,
    `<div id="column-center">${bubble(1)}${bubble(2)}</div>`,
    {},
    (w) =>
      fakeBridge(w, (ref) =>
        ref.mid === "1"
          ? {
              url: "blob:https://web.telegram.org/big1#photo=11",
              mime: "image/jpeg",
              size: 4,
              type: "photo",
              name: "",
              date: 1700000000,
            }
          : null,
      ),
  );
  liveBlobs(win, {
    "blob:https://web.telegram.org/small1": jpegBlob("small1"),
    "blob:https://web.telegram.org/small2": jpegBlob("small2"),
    "blob:https://web.telegram.org/big1": jpegBlob("BIG1"),
  });
  const create = win.URL.createObjectURL;
  win.URL.createObjectURL = (blob) => {
    files.push(blob);
    return create(blob);
  };
  (await eventually(() => shellOne("#tel-download-selected"))).click();
  await acceptConfirm();
  await eventually(() => clicks.length === 2);
  await idle();
  const saved = await Promise.all(files.map((file) => file.text()));
  assert.ok(saved.includes("BIG1"));
  assert.ok(saved.includes("small2"));
  assert.ok(!saved.includes("small1"));
});
test("cancelling right after a pause cancels instead of leaving the task paused", async (t) => {
  const { api, win, shellOne } = await boot(t);
  win.fetch = (_url, opts) =>
    new Promise((_resolve, reject) => {
      opts.signal.addEventListener("abort", () => reject(opts.signal.reason));
    });
  const id = await api.downloadsModule.downloadVideo("/movie.mp4");
  await eventually(() => shellOne('[data-state="active"]'));
  api.queueManager.pause(id);
  api.queueManager.cancel(id);
  await eventually(() => shellOne('[data-state="aborted"]'));
  assert.equal(api.queueManager.getDiagnosticsSnapshot().totalTasks, 0);
});
test("a dropped connection continues from the received bytes without an ETag", async (t) => {
  const { win, api, files, idle } = await boot(t);
  const offsets = [];
  win.fetch = async (_url, opts) => {
    offsets.push(opts.headers.Range);
    if (offsets.length === 1) return part("abc", "bytes 0-2/6");
    if (offsets.length === 2) throw new TypeError("Failed to fetch");
    return part("def", "bytes 3-5/6");
  };
  await api.downloadsModule.downloadVideo("/movie.mp4");
  await idle();
  assert.deepEqual(offsets, ["bytes=0-", "bytes=3-", "bytes=3-"]);
  assert.equal(await files[0].text(), "abcdef");
});
test("a dropped connection repeats one ZIP entry, not the whole archive", async (t) => {
  const { win, api, files, idle } = await boot(t, "", {}, enableZipSupport);
  const calls = [];
  win.fetch = async (url) => {
    calls.push(url.at(-5));
    if (calls.length === 2) throw new TypeError("Failed to fetch");
    return jpegResponse();
  };
  const urls = ["1", "2"].map((n) => [`https://web.telegram.org/media/${n}.jpg`, "downloadImage"]);
  await api.selectionModule.deliver(new Map(urls), new Map(), true, new Set());
  await idle();
  assert.deepEqual(calls, ["1", "2", "2"]);
  assert.equal(files.length, 1);
});
test("a repeated ZIP entry overwrites its partial bytes in the staged archive", async (t) => {
  let saved = null;
  const { win, api, files, idle } = await boot(t, "", {}, (w) => {
    enableZipSupport(w);
    const dir = {
      async getFileHandle() {
        return {
          createWritable: async () =>
            seekableWritable(
              () => {},
              (bytes) => {
                saved = new Blob([bytes]);
              },
            ),
          getFile: async () => saved,
        };
      },
      async removeEntry() {},
    };
    Object.defineProperty(w.navigator, "storage", {
      configurable: true,
      value: { getDirectory: async () => ({ getDirectoryHandle: async () => dir }) },
    });
  });
  let calls = 0;
  win.fetch = async (url) => {
    calls += 1;
    if (url.endsWith("1.mp4")) return part("first");
    if (calls === 2) return part("a long partial prefix", "bytes 0-20/40");
    if (calls === 3) throw new TypeError("Failed to fetch");
    return part("second");
  };
  const urls = ["1", "2"].map((n) => [`https://web.telegram.org/media/${n}.mp4`, "downloadVideo"]);
  await api.selectionModule.deliver(new Map(urls), new Map(), true, new Set());
  await idle();
  assert.equal(calls, 4);
  assert.equal(verifyArchive(Buffer.from(await files[0].arrayBuffer())), 2);
});
test("the review offers ZIP above the archive limit and says how many archives", async (t) => {
  const items = Array.from(
    { length: 251 },
    (_, i) =>
      `<div class="bubble is-selected"><img class="media-photo" src="/media/m${i}.jpg"></div>`,
  ).join("");
  const { shellOne, cancelConfirm } = await boot(
    t,
    `<div id="column-center">${items}</div>`,
    {},
    enableZipSupport,
  );
  (await eventually(() => shellOne("#tel-download-selected"))).click();
  const zip = await eventually(() => shellOne('[data-role="archive-mode"]'));
  assert.equal(zip.disabled, false);
  zip.click();
  assert.equal(shellOne('[data-role="confirm-accept"]').textContent, "ZIP × 2 · 251");
  await cancelConfirm();
});
test("the viewer keeps its download button in a no-forwards chat", async (t) => {
  const open = await boot(t, viewer);
  assert.ok(open.one(".tel-download"));
  const closed = await boot(
    t,
    viewer.replace('id="MediaViewer"', 'id="MediaViewer" class="no-forwards"'),
  );
  assert.ok(closed.one(".tel-download"));
  closed.one(".tel-download").click();
  await eventually(() => closed.calls.length === 1);
});

/** An in-memory folder with the parts of the File System Access API the export uses. */
const memoryFolder = (name = "root") => {
  const files = new Map();
  const folders = new Map();
  const missing = () => new DOMException("Not found", "NotFoundError");
  return {
    name,
    files,
    folders,
    queryPermission: async () => "granted",
    async getDirectoryHandle(child, { create } = {}) {
      if (!folders.has(child)) {
        if (!create) throw missing();
        folders.set(child, memoryFolder(child));
      }
      return folders.get(child);
    },
    async getFileHandle(child, { create } = {}) {
      if (!files.has(child)) {
        if (!create) throw missing();
        files.set(child, Buffer.alloc(0));
      }
      return {
        getFile: async () => new Blob([files.get(child)]),
        async createWritable() {
          let data = Buffer.alloc(0);
          return {
            async write(chunk) {
              const bytes =
                typeof chunk === "string"
                  ? Buffer.from(chunk)
                  : chunk instanceof Blob
                    ? Buffer.from(await chunk.arrayBuffer())
                    : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
              data = Buffer.concat([data, Buffer.from(bytes)]);
            },
            async truncate(size) {
              data = data.subarray(0, size);
            },
            async seek() {},
            async close() {
              files.set(child, data);
            },
            async abort() {},
          };
        },
      };
    },
    async removeEntry(child) {
      files.delete(child);
    },
  };
};
/** Runs the real page half of the bridge against a small stand-in for Web K. */
const fakeWebK = (win, messages, options = {}) => {
  win.history.replaceState(null, "", "/k/#7");
  const append = win.Element.prototype.append;
  win.Element.prototype.append = function (...nodes) {
    append.apply(this, nodes);
    for (const node of nodes) if (node?.tagName === "SCRIPT") win.eval(node.textContent);
  };
  const calls = [];
  const byId = new Map(messages.map((message) => [message.mid, message]));
  const managers = {
    appMessagesManager: {
      async getHistory(query) {
        calls.push(query);
        const older = messages
          .map((message) => message.mid)
          .filter((mid) => !query.offsetId || mid < query.offsetId)
          .sort((a, b) => b - a);
        return { count: messages.length, history: older.slice(0, options.page || 2) };
      },
      getMessageByPeer: async (_peer, mid) => byId.get(mid),
    },
    appPeersManager: {
      noForwards: async () => Boolean(options.protected),
      getPeer: async () => ({ first_name: "Ann", last_name: "Lee" }),
    },
  };
  win.appImManager = { chat: { peerId: 7, managers, getMessage: () => undefined } };
  win.appDownloadManager = {
    downloadMediaURL: async () => "blob:https://web.telegram.org/unused",
    downloadMedia: async () => new win.Blob(["JPEG"]),
    forgetDownload: () => {
      calls.forgot = (calls.forgot || 0) + 1;
    },
  };
  return calls;
};
const kDoc = (id, extra = {}) => ({
  _: "document",
  id: String(id),
  access_hash: "1",
  file_reference: [1],
  dc_id: 2,
  size: 4,
  mime_type: "application/pdf",
  file_name: `report ${id}.pdf`,
  ...extra,
});
const kMessage = (mid, media, extra = {}) => ({
  _: "message",
  mid,
  id: mid,
  date: 1700000000 + mid,
  fromId: 9,
  message: `caption ${mid}`,
  pFlags: {},
  media,
  ...extra,
});
const kHtml = `<div id="column-center"><div class="chat-info"><span class="peer-title">Work / Team</span></div>
  <div class="bubble" data-mid="6" data-peer-id="7"><div class="message">hello</div></div></div>`;
const kMessages = () => [
  kMessage(1, { document: kDoc(101) }),
  kMessage(2, {
    photo: {
      _: "photo",
      id: "202",
      sizes: [
        { _: "photoSize", type: "m", w: 320, h: 200, size: 2 },
        { _: "photoSizeProgressive", type: "y", w: 1280, h: 800, sizes: [2, 4] },
      ],
    },
  }),
  kMessage(4, { photo: { _: "photo", id: "404", sizes: [] }, ttl_seconds: 5 }),
  kMessage(5, {
    document: kDoc(505, { mime_type: "audio/ogg", type: "voice", file_name: undefined }),
  }),
  { _: "messageService", mid: 6, id: 6, date: 1700000006 },
];
const chooseFolder = async (shellOne, acceptConfirm) => {
  const target = await eventually(() => shellOne('[data-role="manager-target"]'));
  target.value = "folder";
  await acceptConfirm();
  await eventually(() => /Work - Team #/.test(shellOne(".tel-notch-confirm-msg")?.textContent));
  await acceptConfirm();
};
test("Web K: a whole chat goes into a folder without scrolling, and a second run fetches nothing", async (t) => {
  const root = memoryFolder();
  let history;
  const { api, win, shellOne, acceptConfirm, calls, idle } = await boot(t, kHtml, {}, (w) => {
    history = fakeWebK(w, kMessages());
    w.showDirectoryPicker = async () => root;
  });
  win.fetch = async (url, opts) => {
    calls.push(url);
    if (String(url).startsWith("blob:"))
      return new Response(new Blob(["JPEG"], { type: "image/jpeg" }));
    const meta = JSON.parse(decodeURIComponent(String(url).split("/stream/")[1]));
    return part("data", "bytes 0-3/4", {
      "content-type":
        meta.mimeType === "application/pdf" ? "application/octet-stream" : meta.mimeType,
    });
  };
  const done = api.chatMedia.run();
  await chooseFolder(shellOne, acceptConfirm);
  await done;
  await idle();
  assert.ok(history.length >= 3, "history is read page by page");
  assert.equal(history.forgot, 1, "Telegram does not keep the photo in memory");
  const [folder] = root.folders.values();
  const names = [...folder.files.keys()].sort();
  assert.equal(names.length, 4, names.join());
  assert.match(names[0], /^\d{4}-\d\d-\d\d_\d\d-\d\d_1_report 101\.pdf$/);
  assert.match(names[1], /_2_photo_.*\.jpg$/);
  assert.match(names[2], /_5_voice_.*\.ogg$/);
  const index = JSON.parse(folder.files.get("index.json").toString());
  assert.deepEqual(
    index.files.map((file) => file.message),
    [1, 2, 5],
  );
  assert.equal(index.files[0].author, "Ann Lee");
  assert.equal(index.files[0].caption, "caption 1");
  assert.equal(
    index.files[0].sha256,
    require("node:crypto").createHash("sha256").update("data").digest("hex"),
  );
  assert.deepEqual(index.missing, []);

  // The user edited one file and lost another: the first is kept, the second returns.
  folder.files.set(names[0], Buffer.from("edited by hand"));
  folder.files.delete(names[2]);
  calls.length = 0;
  const again = api.chatMedia.run();
  await chooseFolder(shellOne, acceptConfirm);
  await again;
  await idle();
  assert.equal(calls.length, 1);
  assert.equal(folder.files.get(names[0]).toString(), "edited by hand");
  assert.equal(folder.files.get(names[2]).toString(), "data");

  // The tab closed before the index was written: nothing is fetched, every file is hashed.
  folder.files.delete("index.json");
  calls.length = 0;
  const third = api.chatMedia.run();
  await chooseFolder(shellOne, acceptConfirm);
  await third;
  await idle();
  assert.equal(calls.length, 0);
  const rebuilt = JSON.parse(folder.files.get("index.json").toString()).files;
  assert.equal(rebuilt.length, 3);
  for (const file of rebuilt)
    assert.equal(
      file.sha256,
      require("node:crypto").createHash("sha256").update(folder.files.get(file.name)).digest("hex"),
      file.name,
    );
});
test("folder export: a missing file is listed, the rest is saved, and retry fetches it", async (t) => {
  const root = memoryFolder();
  let gone = true;
  const { api, win, shellOne, acceptConfirm, idle } = await boot(t, kHtml, {}, (w) => {
    fakeWebK(w, [kMessage(1, { document: kDoc(101) }), kMessage(2, { document: kDoc(102) })]);
    w.showDirectoryPicker = async () => root;
  });
  win.fetch = async (url) =>
    gone && String(url).includes("101")
      ? new Response("", { status: 500 })
      : part("data", "bytes 0-3/4", { "content-type": "application/octet-stream" });
  const timeout = win.setTimeout;
  win.setTimeout = (fn, ms, ...rest) => timeout(fn, ms >= 1000 && ms <= 4000 ? 5 : ms, ...rest);
  const done = api.chatMedia.run();
  await chooseFolder(shellOne, acceptConfirm);
  await done;
  const card = await eventually(() => shellOne('.tel-progress-card[data-state="failed"]'));
  const [folder] = root.folders.values();
  let index = JSON.parse(folder.files.get("index.json").toString());
  assert.equal(index.files.length, 1);
  assert.equal(index.missing[0].message, 1);
  assert.equal(folder.files.size, 2, "no empty file is left behind");
  gone = false;
  api.queueManager.retry(card.id.replace("tel-downloader-progress-", ""));
  await idle();
  index = JSON.parse(folder.files.get("index.json").toString());
  assert.equal(index.files.length, 2);
  assert.deepEqual(index.missing, []);
});
test("folder export keeps the received bytes across a pause", async (t) => {
  const root = memoryFolder();
  const data = new Uint8Array(3 * 1024 * 1024).map((_, i) => (i * 13) & 255);
  const { api, win, shellOne, acceptConfirm, idle } = await boot(t, kHtml, {}, (w) => {
    fakeWebK(w, [
      kMessage(1, {
        document: kDoc(1, {
          size: data.length,
          mime_type: "video/mp4",
          type: "video",
          file_name: "clip.mp4",
        }),
      }),
    ]);
    w.showDirectoryPicker = async () => root;
  });
  let gate = null;
  const server = swLikeFetch(data, "video/mp4", async () => {
    if (server.stats.requests === 4) gate = Promise.withResolvers();
    if (gate) await gate.promise;
  });
  win.fetch = server.fetch;
  const done = api.chatMedia.run();
  await chooseFolder(shellOne, acceptConfirm);
  await done;
  await eventually(() => gate);
  const id = shellOne(".tel-progress-card").id.replace("tel-downloader-progress-", "");
  api.queueManager.pause(id);
  gate.resolve();
  await eventually(() => api.queueManager.getDiagnosticsSnapshot().statusCounts.paused === 1);
  gate = null;
  const before = server.stats.requests;
  api.queueManager.resume(id);
  await idle();
  const [folder] = root.folders.values();
  const name = [...folder.files.keys()].find((key) => key.endsWith(".mp4"));
  const saved = folder.files.get(name);
  assert.equal(saved.length, data.length);
  assert.ok(saved.equals(Buffer.from(data)), "bytes are in order");
  assert.ok(server.stats.requests - before < 7, "the kept part is not fetched again");
  const index = JSON.parse(folder.files.get("index.json").toString());
  assert.equal(
    index.files[0].sha256,
    require("node:crypto").createHash("sha256").update(data).digest("hex"),
  );
});
test("a Web K chat with forbidden forwarding is listed like any other", async (t) => {
  let history;
  const { api, acceptConfirm, cancelConfirm, shellAll, calls } = await boot(t, kHtml, {}, (w) => {
    history = fakeWebK(
      w,
      [...kMessages(), kMessage(9, { document: kDoc(909) }, { pFlags: { noforwards: true } })],
      { protected: true },
    );
  });
  const done = api.chatMedia.run();
  await acceptConfirm();
  const plain = kMessages().filter(
    ({ media }) => media && !media.ttl_seconds && (media.document || media.photo),
  ).length;
  await eventually(() => shellAll('[data-role="review-file"]').length === plain + 1);
  assert.ok(history.length > 0);
  await cancelConfirm();
  await done;
  assert.equal(calls.length, 0);
});
test("the scan honours the chosen kinds and dates", async (t) => {
  const { api, shellOne, shellAll, acceptConfirm, cancelConfirm } = await boot(
    t,
    kHtml,
    {},
    (w) => {
      fakeWebK(w, [
        ...kMessages(),
        kMessage(7, { document: kDoc(700) }, { date: 1600000000 }),
        kMessage(8, { document: kDoc(800) }),
      ]);
    },
  );
  const done = api.chatMedia.run();
  const since = await eventually(() => shellOne('[data-role="manager-since"]'));
  since.value = "2023-01-01";
  for (const kind of ["photo", "video", "audio"])
    shellOne(`[data-role="manager-kind"][data-kind="${kind}"]`).click();
  await acceptConfirm();
  await eventually(() => /\(1\)/.test(shellOne(".tel-notch-confirm-msg")?.textContent || ""));
  await cancelConfirm();
  await done;
  assert.equal(shellAll('[data-role="review-file"]').length, 0);
});
test("message filters collapse matching messages until clicked and stay out of reports", async (t) => {
  const html = `<div id="MiddleColumn"><div class="ChatInfo"><h3>News</h3></div>
    <div class="Message" data-message-id="1"><div class="text-content">Big CASINO win</div></div>
    <div class="Message" data-message-id="2"><div class="text-content">promo 50</div></div>
    <div class="Message" data-message-id="3"><div class="text-content">other text</div></div></div>`;
  const { api, one } = await boot(t, html, {
    messageFilters: "casino\n[News]\n/promo \\d+/\n[Elsewhere]\nother",
  });
  const message = (id) => one(`[data-message-id="${id}"]`);
  await eventually(() => message(1).hasAttribute("data-tel-filtered"));
  assert.ok(message(2).hasAttribute("data-tel-filtered"));
  assert.ok(!message(3).hasAttribute("data-tel-filtered"));
  message(1).click();
  api.uiModule.refresh();
  assert.ok(!message(1).hasAttribute("data-tel-filtered"));
  assert.ok(!api.reportModule.buildDiagnosticsText().includes("casino"));
});
test("message filters ignore the time and notice an edit in place", async (t) => {
  const html = `<div id="column-center"><div class="bubble" data-mid="1" data-peer-id="7">
    <div class="message">hello<span class="time">15:46</span></div></div></div>`;
  const { one, win } = await boot(t, html, { messageFilters: "15:46\n/sale$/" });
  await eventually(() => one("#tel-message-filter"));
  assert.ok(!one(".bubble").hasAttribute("data-tel-filtered"));
  one(".message").prepend(win.document.createTextNode("big sale"));
  one(".message").childNodes[1].remove();
  await eventually(() => one(".bubble").hasAttribute("data-tel-filtered"));
});
test("a sticker is sent only after the question is accepted", async (t) => {
  const html = `<div id="column-center"></div><div class="emoji-dropdown"><div class="super-sticker"></div></div>`;
  const { one, acceptConfirm, cancelConfirm } = await boot(t, html, { confirmSend: true });
  let sent = 0;
  one(".super-sticker").addEventListener("click", () => sent++);
  one(".super-sticker").click();
  await cancelConfirm();
  assert.equal(sent, 0);
  one(".super-sticker").click();
  await acceptConfirm();
  await eventually(() => sent === 1);
});
test("interface switches add and remove their styles", async (t) => {
  const { api, one } = await boot(t, "", { streamerMode: true, hideStories: true });
  assert.match(one("#tel-extras").textContent, /blur.*|StoryRibbon/);
  api.state.settings.streamerMode = false;
  api.state.settings.hideStories = false;
  api.uiModule.refresh();
  assert.equal(one("#tel-extras"), null);
});
test("cards that draw curves outside themselves never scroll or clip", async (t) => {
  const css = ["hud", "shell"]
    .map((name) => fs.readFileSync(path.join(__dirname, `../src/styles/${name}.css`), "utf8"))
    .join("\n");
  const cards = [
    "tel-notch-toast",
    "tel-notch-confirm",
    "tel-progress-dock",
    "tel-settings-main",
    "tel-quick-body",
    "tel-osd-body",
  ];
  for (const card of cards) {
    const rules = [...css.matchAll(new RegExp(`\\.${card}\\s*\\{([^}]*)\\}`, "g"))];
    assert.ok(rules.length, card);
    for (const [, body] of rules)
      assert.doesNotMatch(body, /overflow(-[xy])?:\s*(auto|scroll|hidden)/);
  }
  const { api, shellOne, cancelConfirm } = await boot(t, kHtml);
  const done = api.chatMedia.run();
  const form = await eventually(() => shellOne(".tel-notch-scroll .tel-manager-form"));
  assert.ok(!form.closest(".tel-notch-confirm-actions"));
  assert.equal(shellOne(".tel-notch-scroll .tel-notch-confirm-actions"), null);
  await cancelConfirm();
  await done;
});

test("typed settings are saved after a pause, or at once when the panel closes", async (t) => {
  const { win, shellOne, api } = await boot(t);
  const saved = () => JSON.parse(win.localStorage.getItem("tel_downloader_settings") || "{}");
  shellOne("#tel-settings-launcher").click();
  const name = shellOne("#tel-setting-file-name");
  name.value = "{chat}-{name}";
  name.dispatchEvent(new win.Event("input"));
  assert.notEqual(saved().fileNameTemplate, "{chat}-{name}");
  await eventually(() => saved().fileNameTemplate === "{chat}-{name}");
  shellOne("[data-view=advanced]").click();
  const filters = shellOne("#tel-setting-filters");
  filters.value = "casino";
  filters.dispatchEvent(new win.Event("input"));
  shellOne("#tel-settings-overlay").click();
  assert.equal(saved().messageFilters, "casino");
  assert.equal(api.state.settings.messageFilters, "casino");
});

test("the settings panel closes itself when the pointer leaves, but never while it is in use", async (t) => {
  const { win, shellOne, doc } = await boot(t);
  doc.hasFocus = () => true;
  let x = 0;
  const over = (clientX = ++x) =>
    shellOne("#tel-settings-overlay").dispatchEvent(
      new win.MouseEvent("mousemove", { bubbles: true, clientX }),
    );
  shellOne("#tel-settings-launcher").click();
  // Opened from the keyboard with the pointer elsewhere: it stays.
  over();
  await delay(650);
  assert.ok(shellOne("#tel-settings-overlay"));
  const panel = shellOne(".tel-settings-shell");
  panel.dispatchEvent(new win.MouseEvent("mousemove", { bubbles: true, clientX: x }));
  // The panel got shorter under a resting pointer.
  over(x);
  await delay(650);
  assert.ok(shellOne("#tel-settings-overlay"), "a resting pointer keeps it open");
  shellOne("#tel-setting-file-name").focus();
  over();
  await delay(650);
  assert.ok(shellOne("#tel-settings-overlay"), "typing keeps it open");
  shellOne("#tel-setting-file-name").blur();
  await eventually(() => !shellOne("#tel-settings-overlay"));
  // Coming back in time cancels the closing.
  shellOne("#tel-settings-launcher").click();
  shellOne(".tel-settings-shell").dispatchEvent(
    new win.MouseEvent("mousemove", { bubbles: true, clientX: x }),
  );
  over();
  shellOne(".tel-settings-shell").dispatchEvent(
    new win.MouseEvent("mousemove", { bubbles: true, clientX: x }),
  );
  await delay(650);
  assert.ok(shellOne("#tel-settings-overlay"));
  // A shorter tab leaves the pointer beside the panel: it stays until visited again.
  shellOne("[data-view=about]").click();
  over();
  await delay(650);
  assert.ok(shellOne("#tel-settings-overlay"), "switching tabs keeps it open");
  shellOne(".tel-settings-shell").dispatchEvent(
    new win.MouseEvent("mousemove", { bubbles: true, clientX: x }),
  );
  over();
  await eventually(() => !shellOne("#tel-settings-overlay"));
});

test("Web K: files the page has not drawn get small previews, only while the grid is open", async (t) => {
  const asked = [];
  const revoked = [];
  const { api, shellOne, shellAll, acceptConfirm } = await boot(t, kHtml, {}, (w) => {
    const messages = kMessages();
    messages[0].media.document.thumbs = [{ _: "photoSize", type: "m", w: 226, h: 320, size: 9 }];
    fakeWebK(w, messages);
    w.appDownloadManager.downloadMedia = async ({ media, thumb }) => {
      asked.push([media.id, thumb.w]);
      return new w.Blob(["JPEG"]);
    };
    w.IntersectionObserver = class {
      constructor(callback) {
        this.callback = callback;
      }
      observe(target) {
        this.callback([{ target, isIntersecting: true }]);
      }
      unobserve() {}
    };
    const revoke = w.URL.revokeObjectURL;
    w.URL.revokeObjectURL = (url) => {
      revoked.push(url);
      return revoke?.call(w.URL, url);
    };
  });
  const done = api.chatMedia.run();
  await eventually(() => shellOne('[data-role="manager-depth"]'));
  await acceptConfirm();
  await eventually(() => shellAll(".tel-review-thumb img").length === 2);
  // The document's own thumbnail and the small photo, never the full 1280 px one.
  assert.deepEqual(asked.sort(), [
    ["101", 226],
    ["202", 320],
  ]);
  assert.equal(shellAll(".tel-review-glyph").length, 1, "a voice note has no picture");
  const sources = shellAll(".tel-review-thumb img").map((image) => image.src.split("#")[0]);
  shellOne('[data-role="confirm-cancel"]').click();
  await done;
  for (const source of sources) assert.ok(revoked.includes(source), "previews are released");
});

const kMenu = (win, native = false) => {
  const menu = win.document.createElement("div");
  menu.id = "bubble-contextmenu";
  menu.className = "btn-menu contextmenu active";
  const item = (glyph, text) =>
    `<div class="btn-menu-item"><span class="tgico btn-menu-item-icon">${glyph}</span><span class="i18n btn-menu-item-text">${text}</span></div>`;
  menu.innerHTML = `<div class="btn-menu-items">${item("r", "Reply")}${native ? item("\ue973", "Herunterladen") : ""}${item("s", "Select")}</div>`;
  win.document.body.append(menu);
  return menu;
};
const kProtectedVideo = `<div id="column-center"><div class="bubbles"><div class="bubble no-forwards video" data-mid="41" data-peer-id="7"><div class="attachment media-container"><span class="video-time">0:31</span></div></div>
  <div class="bubble no-forwards" data-mid="42" data-peer-id="7"><div class="message">text</div></div></div></div>`;
const openMenu = (win, node) =>
  node.dispatchEvent(new win.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
test("the message menu offers Download where Telegram leaves it out", async (t) => {
  const { win, one, calls } = await boot(t, kProtectedVideo, {}, (w) =>
    fakeBridge(w, (ref) => ({
      url: streamUrl(`v${ref.mid}`),
      mime: "video/mp4",
      size: 3,
      type: "video",
      name: "clip.mp4",
      date: 1700000000,
    })),
  );
  const fading = kMenu(win, true);
  fading.classList.remove("active");
  openMenu(win, one(".video-time"));
  await delay(60);
  const overlay = win.document.createElement("div");
  overlay.className = "btn-menu-overlay";
  let closed = 0;
  overlay.addEventListener("mousedown", () => closed++);
  win.document.body.append(overlay);
  const menu = kMenu(win);
  const item = await eventually(() => menu.querySelector(".tel-menu-download"));
  assert.equal(item.querySelector(".btn-menu-item-text").textContent, "Скачать");
  item.click();
  assert.equal(closed, 1);
  await eventually(() => calls.length > 0);
  assert.match(decodeURIComponent(String(calls[0].url)), /v41/);
});
test("the message menu is left alone when it has Download or the message has no file", async (t) => {
  const { win, one, doc } = await boot(t, kProtectedVideo, {}, (w) => fakeBridge(w, () => null));
  openMenu(win, one(".video-time"));
  const withNative = kMenu(win, true);
  await delay(80);
  assert.equal(withNative.querySelector(".tel-menu-download"), null);
  withNative.remove();
  openMenu(win, doc.querySelector('[data-mid="42"] .message'));
  const textMenu = kMenu(win);
  await delay(80);
  assert.equal(textMenu.querySelector(".tel-menu-download"), null);
});
test("choosing a theme switches Telegram too, and its surface follows Telegram", async (t) => {
  const switched = [];
  const { api, doc, shellOne } = await boot(t, kHtml, { uiSurface: "acrylic" }, (w) => {
    w.document.documentElement.classList.add("night");
    fakeWebK(w, []);
    w.themeController = {
      isNight: () => w.document.documentElement.classList.contains("night"),
      switchTheme: async (name) => {
        switched.push(name);
        w.document.documentElement.classList.toggle("night", name === "night");
      },
    };
  });
  const surface = () => doc.documentElement.getAttribute("data-tel-page-theme");
  assert.equal(surface(), "dark");
  api.settingsModule.show();
  shellOne('[data-theme="dark"]').click();
  await delay(30);
  assert.deepEqual(switched, [], "already dark");
  shellOne('[data-theme="light"]').click();
  assert.equal(surface(), "dark", "until Telegram has switched");
  await eventually(() => surface() === "light");
  shellOne('[data-theme="auto"]').click();
  await eventually(() => switched.length === 2);
  assert.deepEqual(switched, ["day", "system"]);
});
test("Escape closes the settings panel and leaves the Telegram chat open", async (t) => {
  const handlers = [];
  let closedChats = 0;
  const { win, doc, api, shellOne } = await boot(t, kHtml, {}, (w) => {
    fakeWebK(w, []);
    w.appNavigationController = { registerEscapeHandler: (fn) => handlers.push(fn) };
    // Telegram listens on the window before the script does.
    w.addEventListener(
      "keydown",
      (event) => {
        if (event.key === "Escape" && handlers.every((fn) => fn())) closedChats++;
      },
      true,
    );
  });
  await eventually(() => handlers.length === 1);
  const press = () =>
    doc.body.dispatchEvent(
      new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  api.settingsModule.show();
  press();
  assert.equal(closedChats, 0);
  await eventually(() => !shellOne("#tel-settings-overlay"));
  press();
  assert.equal(closedChats, 1, "the next Escape is Telegram's again");
});
