import { createElement } from "../dom.js";
import { i18n } from "../i18n.js";
import { normalizeMediaUrl } from "../pure.js";
import { getWebAActiveSlide, singleVisible, visibleMediaNode } from "../selectors.js";
import { appendToShell } from "../shadow-host.js";
import { shellTheme } from "../theme.js";
import { getCandidateMediaUrl } from "./media-helpers.js";

const viewerSelector = "#MediaViewer,.media-viewer-whole";
const findViewer = () => singleVisible(document, viewerSelector);
const anyViewer = () =>
  Array.from(document.querySelectorAll(viewerSelector)).some(visibleMediaNode);
const sendEscape = () =>
  document.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Escape",
      code: "Escape",
      bubbles: true,
      cancelable: true,
    }),
  );
/** @param {number} ms */
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** @param {Element} node */
function documentId(node) {
  const el = node.closest("[data-document-id],[data-file-id]");
  return el?.getAttribute("data-document-id") || el?.getAttribute("data-file-id") || "";
}

const fullSizeImageSelector =
  "img.media-photo,img.full-media,img.full-resolution,img[data-full-src]";

/**
 * Web K paints the stripped preview into `img.thumbnail` and swaps in the loaded
 * photo later, so its viewer image keeps that class. Web A's blurred stand-in is
 * also a bare `.thumbnail`, so only an image inside Web K's aspecter may ignore
 * the marker requirement.
 * @param {Element} current
 */
function viewerPhoto(current) {
  const scope = current.querySelector(".MediaViewerContent") || current;
  const photos = Array.from(scope.querySelectorAll("img")).filter(
    (image) =>
      visibleMediaNode(image) &&
      !image.closest(".avatar,.emoji,.preview,.poster") &&
      image.complete &&
      image.naturalWidth >= 320 &&
      (image.closest(".media-viewer-aspecter") ||
        image.matches(fullSizeImageSelector) ||
        (Boolean(image.closest(".MediaViewerContent")) && !image.matches("img.thumbnail"))),
  );
  photos.sort((a, b) => b.naturalWidth - a.naturalWidth);
  return photos[0] || null;
}

/** @param {Element} node */
export function tileIdentity(node) {
  const owner = node.closest("[data-message-id],[data-mid]");
  return JSON.stringify([
    owner?.getAttribute("data-message-id"),
    owner?.getAttribute("data-mid"),
    node.closest("[data-peer-id]")?.getAttribute("data-peer-id"),
    node.getAttribute("srcset"),
    documentId(node),
    node.getAttribute("src"),
    node.getAttribute("data-full-src"),
    node.querySelector("source")?.getAttribute("src"),
    node.getAttribute("poster"),
  ]);
}

function resources() {
  try {
    return performance.getEntriesByType("resource").map((entry) => entry.name);
  } catch {
    return [];
  }
}

// Resource timing is page-wide. Never use the last request as proof of identity.
/** @param {Set<string>} before @param {string} expected */
function matchingStream(before, expected) {
  if (!expected) return null;
  const matches = new Set();
  for (const entry of resources()) {
    if (before.has(entry)) continue;
    try {
      const url = new URL(entry);
      if (url.origin !== location.origin || !/^\/(?:k|a)\/stream\//.test(url.pathname)) continue;
      const meta = JSON.parse(decodeURIComponent(url.pathname.split("/").pop() || ""));
      const id = meta?.location?.id ?? meta?.id;
      if (typeof id !== "string" && !Number.isSafeInteger(id)) continue;
      if (String(id) !== expected) continue;
      const normalized = normalizeMediaUrl(entry, location.href);
      if (normalized) matches.add(normalized);
    } catch {}
  }
  return matches.size === 1 ? [...matches][0] : null;
}

/** @param {Element} viewer */
function contentOf(viewer) {
  if (
    viewer.id === "MediaViewer" &&
    viewer.querySelector(".MediaViewerSlide,.MediaViewerSlide--active")
  )
    return getWebAActiveSlide();
  if (viewer.querySelector(".media-viewer-aspecter"))
    return singleVisible(viewer, ".media-viewer-aspecter");
  return viewer;
}

/** @param {Element} viewer */
function closeOwned(viewer) {
  if (!viewer.isConnected || findViewer() !== viewer) return;
  const close = singleVisible(
    viewer,
    "button[data-action=close],button.media-viewer-close,button[aria-label=Close],button.tgico-close",
  );
  if (close instanceof HTMLElement) close.click();
  else sendEscape();
}

/**
 * @param {Element[]} tiles
 * @param {()=>boolean} sameChat
 * @param {Set<string>} temporary
 */
export async function preparePending(tiles, sameChat, temporary) {
  /** @type {Map<Element,[string,TelMediaHandler]>} */
  const resolved = new Map();
  const fingerprints = tiles.map(tileIdentity);
  const signalController = new AbortController();
  const { signal } = signalController;
  const abort = () => signalController.abort();
  const progress = createElement("div", {
    className: "tel-prepare",
    attributes: { "data-role": "preparing" },
  });
  const status = createElement("span", { role: "status" });
  const cancel = createElement("button", {
    type: "button",
    className: "tel-notch-btn",
    text: i18n.t("confirm.cancel", "Cancel"),
  });
  progress.append(status, cancel);
  shellTheme.applyTo(progress);
  appendToShell(progress);
  cancel.addEventListener("click", abort);
  window.addEventListener("pagehide", abort);
  window.addEventListener("hashchange", abort);
  window.addEventListener("popstate", abort);
  /** @param {KeyboardEvent} e */
  const onKey = (e) => {
    if (e.isTrusted && e.key === "Escape") abort();
  };
  // User navigation takes ownership of the viewer. Never close their new slide.
  let interrupted = false;
  /** @param {Event} event */
  const onInteraction = (event) => {
    if (!event.isTrusted || event.composedPath().includes(progress)) return;
    interrupted = true;
    abort();
  };
  document.addEventListener("pointerdown", onInteraction, true);
  document.addEventListener("keydown", onKey, true);
  const check = () => {
    signal.throwIfAborted();
    if (!sameChat()) throw new Error(i18n.t("selection.changed", "Selection changed."));
  };
  const changed = () => new Error(i18n.t("selection.changed", "Selection changed."));
  try {
    check();
    if (anyViewer() || document.querySelector('[role="dialog"][aria-modal="true"]'))
      throw changed();
    sendEscape();
    await wait(220);
    for (const [index, tile] of tiles.entries()) {
      check();
      if (
        anyViewer() ||
        !tile.isConnected ||
        tileIdentity(tile) !== fingerprints[index] ||
        !visibleMediaNode(tile)
      )
        throw changed();
      if (!(tile instanceof HTMLElement) || tile.closest("a[href]")) continue;
      status.textContent = `${i18n.t("ui.download", "Download")} · ${index + 1}/${tiles.length}`;
      const before = new Set(resources());
      const expected = documentId(tile);
      // The viewer mounts quickly; the photo or stream it shows can take longer.
      const viewerDeadline = Date.now() + 6000;
      const mediaDeadline = Date.now() + 15000;
      tile.click();
      /** @type {Element|null} */
      let owned = null;
      /** @type {Element|null} */
      let slide = null;
      try {
        while (Date.now() < (owned ? mediaDeadline : viewerDeadline)) {
          check();
          const viewer = findViewer();
          if (!viewer) {
            if (owned) throw changed();
            await wait(80);
            continue;
          }
          if (owned && owned !== viewer) throw changed();
          owned = viewer;
          const current = contentOf(viewer);
          if (slide && current !== slide) {
            owned = null;
            throw changed();
          }
          if (!current) {
            await wait(80);
            continue;
          }
          slide = current;
          const media = singleVisible(current, "video,audio");
          if (media instanceof HTMLMediaElement) {
            if (expected && documentId(media) && expected !== documentId(media)) {
              owned = null;
              throw changed();
            }
            const url = getCandidateMediaUrl(media);
            const source = url?.startsWith("https:")
              ? url
              : matchingStream(before, documentId(media) || expected);
            if (source) {
              resolved.set(tile, [
                source,
                media instanceof HTMLAudioElement ? "downloadAudio" : "downloadVideo",
              ]);
              break;
            }
            if (url?.startsWith("blob:") && !expected && !documentId(media)) break;
          } else if (!current.querySelector("video,audio")) {
            const image = viewerPhoto(current);
            if (image && (!expected || !documentId(image) || expected === documentId(image))) {
              const url = normalizeMediaUrl(
                image.dataset.fullSrc || image.currentSrc || image.getAttribute("src"),
                location.href,
              );
              if (url?.startsWith("https:")) {
                resolved.set(tile, [url, "downloadImage"]);
                break;
              }
              if (url?.startsWith("blob:")) {
                // The viewer may revoke its own URL immediately on close.
                const timer = setTimeout(abort, 7000);
                try {
                  const response = await fetch(url, { signal, redirect: "error" });
                  if (
                    !response.ok ||
                    !/^image\/(?:png|jpeg|gif|webp|avif|bmp)(?:;|$)/i.test(
                      response.headers.get("content-type") || "",
                    )
                  )
                    break;
                  const blob = await response.blob();
                  check();
                  if (
                    !image.isConnected ||
                    contentOf(viewer) !== current ||
                    normalizeMediaUrl(
                      image.dataset.fullSrc || image.currentSrc || image.getAttribute("src"),
                      location.href,
                    ) !== url
                  )
                    throw changed();
                  const copy = URL.createObjectURL(blob);
                  temporary.add(copy);
                  resolved.set(tile, [copy, "downloadImage"]);
                } finally {
                  clearTimeout(timer);
                }
                break;
              }
            }
          }
          await wait(80);
        }
      } finally {
        if (!interrupted && owned && sameChat() && (!slide || contentOf(owned) === slide))
          closeOwned(owned);
      }
      for (let tries = 0; anyViewer() && tries < 24; tries++) {
        check();
        await wait(80);
      }
      if (anyViewer()) throw changed();
    }
    check();
    return resolved;
  } finally {
    window.removeEventListener("pagehide", abort);
    window.removeEventListener("hashchange", abort);
    window.removeEventListener("popstate", abort);
    document.removeEventListener("pointerdown", onInteraction, true);
    document.removeEventListener("keydown", onKey, true);
    progress.remove();
  }
}
