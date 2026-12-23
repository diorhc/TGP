const { describe, test, after } = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM, VirtualConsole } = require("jsdom");
const { setTimeout: delay } = require("node:timers/promises");
const { build } = require("../scripts/build");

const dom = new JSDOM("", { url: "https://web.telegram.org/a/" });
const { window } = dom;
globalThis.window = window;
globalThis.document = window.document;
globalThis.location = window.location;
globalThis.HTMLMediaElement = window.HTMLMediaElement;
globalThis.HTMLVideoElement = window.HTMLVideoElement;

const {
  getText,
  getCandidateMediaUrl,
  isBlobMediaUrl,
  isMseLikeVideo,
  getActiveMediaContext,
} = require("../src/ui/media-helpers.js");

after(() => {
  window.close();
  delete globalThis.window;
  delete globalThis.document;
  delete globalThis.location;
  delete globalThis.HTMLMediaElement;
  delete globalThis.HTMLVideoElement;
  delete globalThis.MediaSource;
});

describe("ui-media-helpers", () => {
  test("getCandidateMediaUrl keeps blob URL and supports nested <source>", () => {
    const video = window.document.createElement("video");
    video.setAttribute("src", "blob:https://web.telegram.org/01234567-89ab-cdef-0123-456789abcdef");
    assert.match(getCandidateMediaUrl(video), /^blob:https:\/\/web\.telegram\.org\//);

    const nested = window.document.createElement("video");
    const source = window.document.createElement("source");
    source.setAttribute("src", "https://web.telegram.org/a/video.mp4");
    nested.appendChild(source);
    assert.strictEqual(getCandidateMediaUrl(nested), "https://web.telegram.org/a/video.mp4");

    assert.strictEqual(getCandidateMediaUrl(window.document.createElement("div")), null);
  });

  test("getCandidateMediaUrl rejects page-like root URL", () => {
    const video = window.document.createElement("video");
    video.setAttribute("src", "/k/");
    assert.strictEqual(getCandidateMediaUrl(video), null);
  });

  test("isBlobMediaUrl and isMseLikeVideo detect blob and MediaSource videos", () => {
    assert.strictEqual(isBlobMediaUrl("blob:https://web.telegram.org/stream"), true);
    assert.strictEqual(isBlobMediaUrl("https://cdn.telegram.org/video.mp4"), false);

    const video = window.document.createElement("video");
    assert.strictEqual(isMseLikeVideo(video, "blob:https://web.telegram.org/stream"), true);
    assert.strictEqual(isMseLikeVideo(video, "https://cdn.telegram.org/video.mp4"), false);
    assert.strictEqual(
      isMseLikeVideo(window.document.createElement("audio"), "blob:https://web.telegram.org/1"),
      false,
    );

    class FakeMediaSource {}
    globalThis.MediaSource = FakeMediaSource;
    const msVideo = window.document.createElement("video");
    Object.defineProperty(msVideo, "srcObject", {
      value: new FakeMediaSource(),
      configurable: true,
    });
    assert.strictEqual(isMseLikeVideo(msVideo, ""), true);
  });

  test("getText returns trimmed text from first matching selector", () => {
    window.document.body.innerHTML = `<div class="empty">  </div><div class="title">  Hello World </div>`;
    assert.strictEqual(getText(".missing", ".empty", ".title"), "Hello World");
    assert.strictEqual(getText(".missing"), "");
    window.document.body.innerHTML = "";
  });

  test("getActiveMediaContext resolves WebZ viewer, fallback viewer, and empty state", () => {
    assert.strictEqual(getActiveMediaContext(), null);

    window.document.body.innerHTML = `
      <div id="MediaViewer">
        <div class="MediaViewerSlide--active">
          <div data-message-id="msg-42">
            <video src="https://web.telegram.org/a/clip.mp4"></video>
          </div>
        </div>
        <div class="fullName">Channel Title</div>
        <div class="subtitle">12:00</div>
      </div>
    `;
    const active = getActiveMediaContext();
    assert.notStrictEqual(active, null);
    assert.match(active.key, /^webz-media:/);

    window.document.body.innerHTML = `
      <div id="MediaViewer">
        <video src="https://web.telegram.org/a/fallback.mp4"></video>
      </div>
    `;
    const fallback = getActiveMediaContext();
    assert.notStrictEqual(fallback, null);
    assert.match(fallback.key, /^webz-fallback:/);

    window.document.body.innerHTML = "";
  });
});

describe("about-view", () => {
  const testBundle = build({ test: true });

  const bootAbout = async (t, handler) => {
    const errors = [];
    const opened = [];
    const requests = [];
    const virtualConsole = new VirtualConsole();
    virtualConsole.on("jsdomError", (err) => errors.push(err.message));

    const testDom = new JSDOM("", {
      url: "https://web.telegram.org/a/",
      runScripts: "outside-only",
      pretendToBeVisual: true,
      virtualConsole,
    });
    const win = testDom.window;
    const doc = win.document;

    t.after(() => {
      win.close();
      assert.deepEqual(errors, []);
    });

    win.localStorage.setItem(
      "tel_downloader_settings",
      JSON.stringify({
        _schemaVersion: 2,
        uiLanguage: "en",
        hasSeenOnboarding: true,
        enableNotifications: true,
      }),
    );

    win.HTMLAnchorElement.prototype.click = function () {
      opened.push({ href: this.href, target: this.target });
    };

    win.GM_xmlhttpRequest = (details) => {
      requests.push(details);
      queueMicrotask(() => handler(details));
      return { abort: () => {} };
    };

    win.eval(testBundle);

    const shadow = () => doc.getElementById("tel-plus-root")?.shadowRoot;
    const shellOne = (selector) => shadow()?.querySelector(selector) || null;
    for (let i = 0; i < 100 && !shellOne("#tel-settings-launcher"); i++) {
      await delay(10);
    }
    shellOne("#tel-settings-launcher").click();
    shellOne('[data-view="about"]').click();

    return { shellOne, opened, requests };
  };

  test("removes style chip, hero version badge, license text, and centers by icon", async (t) => {
    const { shellOne } = await bootAbout(t, (details) =>
      details.onload?.({ status: 200, responseText: "// @version 2.1.0" }),
    );

    assert.strictEqual(shellOne(".tel-settings-style-chip"), null);
    assert.strictEqual(shellOne(".tel-settings-about-version-badge"), null);
    assert.strictEqual(shellOne(".tel-settings-about-footer").textContent, "Made with ❤️ by diorhc");

    const icon = shellOne(".tel-settings-about-kicker .app-icon");
    assert.strictEqual(icon.getAttribute("viewBox"), "9.5 3 28 41");
    assert.strictEqual(icon.querySelector("path").getAttribute("fill"), "none");
    assert.strictEqual(icon.querySelector("path").getAttribute("stroke"), "currentColor");
  });

  test("checks updates in background when up to date without opening GreasyFork", async (t) => {
    const { shellOne, opened, requests } = await bootAbout(t, (details) =>
      details.onload?.({ status: 200, responseText: "// ==UserScript==\n// @version 2.1.0\n" }),
    );

    const checkBtn = shellOne(".tel-settings-update-btn");
    const status = shellOne(".tel-settings-about-status");
    checkBtn.click();

    for (let i = 0; i < 50 && status.dataset.state !== "ok"; i++) {
      await delay(10);
    }

    assert.strictEqual(requests.length, 1);
    assert.match(requests[0].url, /Telegram%20%2B\.meta\.js$/);
    assert.strictEqual(status.dataset.state, "ok");
    assert.strictEqual(status.textContent, "Up to date");
    assert.deepEqual(opened, []);
  });

  test("offers direct .user.js install when remote version is newer", async (t) => {
    const future = `${Number(require("../package.json").version.split(".")[0]) + 1}.0.0`;
    const { shellOne, opened } = await bootAbout(t, (details) =>
      details.onload?.({ status: 200, responseText: `// ==UserScript==\n// @version ${future}\n` }),
    );

    const checkBtn = shellOne(".tel-settings-update-btn");
    const status = shellOne(".tel-settings-about-status");
    checkBtn.click();

    for (let i = 0; i < 50 && status.dataset.state !== "update"; i++) {
      await delay(10);
    }

    assert.strictEqual(status.dataset.state, "update");
    assert.strictEqual(status.textContent, `Update available: v${future}`);
    assert.ok(checkBtn.textContent.includes(`Install v${future}`));
    assert.deepEqual(opened, []);

    checkBtn.click();
    assert.strictEqual(opened.length, 1);
    assert.strictEqual(
      opened[0].href,
      "https://update.greasyfork.org/scripts/537433/Telegram%20%2B.user.js",
    );
  });

  test("handles update check errors inline without opening tabs", async (t) => {
    const { shellOne, opened } = await bootAbout(t, (details) =>
      details.onerror?.(new Error("net")),
    );

    const checkBtn = shellOne(".tel-settings-update-btn");
    const status = shellOne(".tel-settings-about-status");
    checkBtn.click();

    for (let i = 0; i < 50 && status.dataset.state !== "error"; i++) {
      await delay(10);
    }

    assert.strictEqual(status.dataset.state, "error");
    assert.strictEqual(status.textContent, "Update check failed");
    assert.deepEqual(opened, []);
  });
});
