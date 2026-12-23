const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync, copyFileSync } = require("node:fs");
const { createHash } = require("node:crypto");
const { crc32 } = require("node:zlib");
const { chromium, firefox } = require("playwright-core");
const gecko = process.argv.includes("--firefox");
let browser;
before(async () => {
  browser = gecko
    ? await firefox.launch()
    : await chromium.launch({
        executablePath: process.env.CHROMIUM_PATH || undefined,
        args: ["--disable-gpu", "--disable-dev-shm-usage"],
      });
});
after(async () => await browser?.close());

async function setup(t, { style = "convex", lang = "ru", width = 900, count = 10, bad = "" } = {}) {
  const page = await browser.newPage({ viewport: { width, height: 520 }, acceptDownloads: true });
  const errors = [],
    requests = [],
    downloads = [];
  const urls = Array.from({ length: count }, (_, i) => `/sample${i}.png`);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("download", (d) => downloads.push(d));
  page.setDefaultTimeout(process.env.CI ? 20000 : 4000);
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  const body = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  const a = style === "island";
  await page.route("**/*", (route) => {
    const req = route.request(),
      path = new URL(req.url()).pathname;
    if (req.isNavigationRequest())
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html dir="${lang === "ar" ? "rtl" : "ltr"}"><meta charset="utf-8"><body style="background:#171824;color:white;font-family:Arial">
     <div id="${a ? "MiddleColumn" : "column-center"}"><div class="${a ? "Message" : "bubble"} is-selected" data-mid="8">${urls.map((src) => `<div class="album-item" style="display:inline-block;margin:6px"><img class="media-photo" width="54" height="48" src="${src}"></div>`).join("")}</div></div></body></html>`,
      });
    if (!urls.includes(path)) return route.abort();
    if (req.resourceType() === "fetch") {
      requests.push(path);
      if (bad && path === urls[1]) {
        if (bad === "stall") return;
        if (bad === "limit")
          return route.fulfill({
            status: 206,
            headers: { "content-range": `bytes 0-${body.length - 1}/4294967296` },
            contentType: "image/png",
            body,
          });
        return route.fulfill({ contentType: "text/html", body: "not a photo" });
      }
    }
    return route.fulfill({ contentType: "image/png", body });
  });
  t.diagnostic(browser.version());
  await page.goto(`https://web.telegram.org/${a ? "a" : "k"}/#fixture`);
  await page.evaluate(
    (settings) => localStorage.setItem("tel_downloader_settings", JSON.stringify(settings)),
    {
      _schemaVersion: 2,
      uiLanguage: lang,
      uiStyle: style,
      uiTheme: "dark",
      hasSeenOnboarding: true,
    },
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addScriptTag({ content: readFileSync("telegram.user.js", "utf8") });
  await page.locator("#tel-download-selected").click();
  const dialog = page.locator(".tel-notch-confirm");
  await dialog.waitFor();
  assert.equal(await dialog.evaluate((el) => getComputedStyle(el).animationName), "none");
  assert.equal(
    await page.locator("#tel-notification-container").getAttribute("data-tel-style"),
    style,
  );
  const accept = page.locator('[data-role="confirm-accept"]');
  const zip = page.locator('[data-role="archive-mode"]');
  return { page, requests, downloads, body, dialog, accept, zip };
}

test("Web K · ten media, one ZIP, CRC32 and SHA-256, no private paths", async (t) => {
  const { page, requests, body, accept, zip } = await setup(t);
  await page.locator("summary").click();
  await page.locator('[data-role="review-file"]').first().waitFor();
  assert.equal(await page.locator('[data-role="review-file"]').count(), 10);
  await zip.check();
  if (process.env.PREVIEW) await page.screenshot({ path: process.env.PREVIEW });
  assert.deepEqual(requests, []);
  const [download] = await Promise.all([page.waitForEvent("download"), accept.click()]);
  const path = await download.path();
  if (process.env.SAVE_ARCHIVE_PATH) copyFileSync(path, process.env.SAVE_ARCHIVE_PATH);
  const data = readFileSync(path);
  const { verifyArchive } = require("../../scripts/verify-archive.js");
  assert.equal(verifyArchive(data), 10);
  const corrupted = Buffer.from(data);
  corrupted[45] ^= 1;
  assert.throws(() => verifyArchive(corrupted), /CRC mismatch/);
  corrupted.writeUInt32LE(crc32(corrupted.subarray(37, 37 + body.length)), 14);
  corrupted.writeUInt32LE(
    corrupted.readUInt32LE(14),
    corrupted.readUInt32LE(corrupted.length - 6) + 16,
  );
  assert.throws(() => verifyArchive(corrupted), /SHA-256/);
  assert.match(download.suggestedFilename(), /\.zip$/);
  assert.equal(data.readUInt32LE(data.length - 22), 0x06054b50);
  assert.equal(data.readUInt16LE(data.length - 12), 11);
  let p = 0;
  const entries = [];
  for (let i = 0; i < 11; i++) {
    assert.equal(data.readUInt32LE(p), 0x04034b50);
    const start = p + 30 + data.readUInt16LE(p + 26);
    const name = data.toString("utf8", p + 30, start);
    const item = data.subarray(start, start + data.readUInt32LE(p + 18));
    assert.equal(crc32(item), data.readUInt32LE(p + 14));
    if (i === 10) {
      assert.equal(name, "manifest.json");
      assert.deepEqual(JSON.parse(item.toString()), { version: 1, files: entries });
    } else {
      assert.equal(name, `${String(i + 1).padStart(3, "0")}.png`);
      assert.deepEqual(item, body);
      entries.push({
        name,
        bytes: body.length,
        mime: "image/png",
        sha256: createHash("sha256").update(item).digest("hex"),
      });
    }
    p = start + item.length;
  }
  assert.equal(p, data.readUInt32LE(data.length - 6));
  assert.equal(requests.length, 10);
});
test("Web A · 320px RTL, change selection and save a single PNG", async (t) => {
  const { page, dialog, requests, body, accept } = await setup(t, {
    style: "island",
    lang: "ar",
    width: 320,
    count: 2,
  });
  await page.locator("summary").click();
  const checks = page.locator('[data-role="review-file"]');
  await checks.first().uncheck();
  await checks.last().uncheck();
  assert.ok(await accept.isDisabled());
  await checks.last().check();
  assert.match(await accept.textContent(), /1$/);
  const bounds = await dialog.boundingBox();
  assert.ok(
    bounds.x >= 0 && bounds.x + bounds.width <= 320 && bounds.y + bounds.height <= 520,
    JSON.stringify(bounds),
  );
  assert.equal(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth), true);
  if (process.env.RTL_PREVIEW) await page.screenshot({ path: process.env.RTL_PREVIEW });
  const [download] = await Promise.all([page.waitForEvent("download"), accept.click()]);
  assert.deepEqual(requests, ["/sample1.png"]);
  assert.deepEqual(readFileSync(await download.path()), body);
  assert.match(download.suggestedFilename(), /\.png$/);
});
for (const bad of ["limit"])
  test(`No partial ZIP on ${bad}`, async (t) => {
    const { page, accept, zip, downloads, requests } = await setup(t, { count: 3, bad });
    await zip.check();
    await accept.click();
    await page
      .locator(
        '[data-tel-notification-type="error"],[data-status="failed"],.tel-progress-item.is-error',
      )
      .first()
      .waitFor();
    assert.deepEqual(requests, ["/sample0.png", "/sample1.png"]);
    assert.equal(downloads.length, 0);
  });
test("A file that is not a photo is left out of the ZIP and named in the manifest", async (t) => {
  const { page, accept, zip, downloads } = await setup(t, { count: 3, bad: "mime" });
  await zip.check();
  await Promise.all([page.waitForEvent("download"), accept.click()]);
  const data = readFileSync(await downloads[0].path());
  assert.equal(require("../../scripts/verify-archive.js").verifyArchive(data), 2);
  assert.match(data.toString("latin1"), /"skipped": \[\s+\{\s+"position": 2/);
});
test("Cancel active ZIP during second response", async (t) => {
  const { page, accept, zip, downloads, requests } = await setup(t, { count: 3, bad: "stall" });
  await zip.check();
  await Promise.all([
    page.waitForRequest((r) => r.resourceType() === "fetch" && r.url().endsWith("/sample1.png")),
    accept.click(),
  ]);
  await page.locator(".tel-progress-card .tel-progress-cancel").click();
  await page.locator('.tel-progress-card[data-state="aborted"]').waitFor();
  assert.deepEqual(requests, ["/sample0.png", "/sample1.png"]);
  assert.equal(downloads.length, 0);
});
test("Escape and stale chat never initiate a transfer", async (t) => {
  const { page, accept, requests, downloads, dialog } = await setup(t);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  await page.locator("#tel-download-selected").click();
  await page.evaluate(() => {
    location.hash = "another";
  });
  await accept.click();
  await page.locator('[data-tel-notification-type="warning"]').first().waitFor();
  assert.deepEqual(requests, []);
  assert.equal(downloads.length, 0);
});
test("Web K · ten selected videos in album order, two ranges per video", async (t) => {
  const page = await browser.newPage({ acceptDownloads: true });
  page.setDefaultTimeout(7000);
  t.after(() => page.close());
  const clips = Array.from({ length: 10 }, (_, i) => readFileSync(`test/browser/media/${i}.webm`));
  const requested = [];
  await page.route("**/*", (route) => {
    const request = route.request();
    if (request.isNavigationRequest())
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html><body><main>
   <div class="bubble is-selected" data-mid="121">
   ${clips.map((_, i) => `<div class="album-item is-selected" style="display:inline-block"><video width="64" height="36" preload="none" src="/${i}.webm"></video></div>`).join("")}
   <div class="album-item"><video preload="none" src="/other.webm"></video></div></div>
   <div class="bubble"><video preload="none" src="/neighbor.webm"></video></div></main></body></html>`,
      });
    if (request.resourceType() !== "fetch") return route.abort();
    const id = Number(new URL(request.url()).pathname.slice(1, -5));
    requested.push(id);
    if (!clips[id]) return route.abort();
    const offset = Number(request.headers().range?.match(/^bytes=(\d+)-$/)?.[1]);
    if (!Number.isSafeInteger(offset)) return route.fulfill({ status: 400 });
    const end = offset ? clips[id].length : 256;
    return route.fulfill({
      status: 206,
      contentType: "video/webm",
      headers: {
        "content-range": `bytes ${offset}-${end - 1}/${clips[id].length}`,
        etag: `"clip${id}"`,
      },
      body: clips[id].subarray(offset, end),
    });
  });
  await page.goto("https://web.telegram.org/k/#videos");
  await page.evaluate(() =>
    localStorage.setItem(
      "tel_downloader_settings",
      JSON.stringify({ _schemaVersion: 2, uiLanguage: "ru", hasSeenOnboarding: true }),
    ),
  );
  await page.addScriptTag({ content: readFileSync("telegram.user.js", "utf8") });
  await page.locator("#tel-download-selected").click();
  assert.match(await page.locator(".tel-notch-confirm-details").textContent(), /видео: 10/);
  await page.locator('[data-role="archive-mode"]').check();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.locator('[data-role="confirm-accept"]').click(),
  ]);
  assert.deepEqual(
    requested,
    clips.flatMap((_, i) => [i, i]),
  );
  const data = readFileSync(await download.path());
  const { verifyArchive } = require("../../scripts/verify-archive.js");
  assert.equal(verifyArchive(data), 10);
  let cursor = 0;
  for (const clip of clips) {
    const start = cursor + 30 + data.readUInt16LE(cursor + 26);
    assert.deepEqual(data.subarray(start, start + clip.length), clip);
    cursor = start + clip.length;
  }
  if (process.env.SAVE_VIDEO_PATH) copyFileSync(await download.path(), process.env.SAVE_VIDEO_PATH);
});
