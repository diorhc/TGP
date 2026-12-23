import { createConcaveWing, createElement, revokeBlobUrl } from "../dom.js";
import { enqueueArchive, MAX_ARCHIVE_FILES } from "../download/archive.js";
import { downloadsModule } from "../download/index.js";
import { i18n } from "../i18n.js";
import { confirmNotch, showNotification } from "../notifications.js";
import { pageBridge, suggestedName } from "../page-bridge.js";
import { normalizeMediaUrl } from "../pure.js";
import { queryFirst, visibleMediaNode } from "../selectors.js";
import { appendToShell, queryShell } from "../shadow-host.js";
import { shellTheme } from "../theme.js";
import { batchReview } from "./batch-review.js";
import { getCandidateMediaUrl } from "./media-helpers.js";
import { preparePending, tileIdentity } from "./prepare.js";

export const selectionModule = (() => {
  const itemSelector = ".album-item,.AlbumItem,.media-item,.grouped-item,[data-album-item]";
  const messageSelector = ".Message,.message-list-item,.bubble,[data-message-id],[data-mid]";
  const selected =
    ".is-selected,.selected,[aria-selected=true],[aria-checked=true],input[type=checkbox]:checked";
  const structuralExcluded =
    "#LeftColumn,#RightColumn,#column-left,#column-right,.Avatar,.avatar,.reply,.ReplyMessage,.quoted-text,.message-reply,.webpage,.LinkPreview,.emoji,.custom-emoji,.reaction,.reactions,.blurred,.spoiler,[aria-hidden=true],[hidden]";
  // Low-resolution stand-ins only apply to images; a real <video> inside a
  // preview wrapper is still the attachment.
  const previewExcluded = ".thumbnail,.preview,.poster";
  const excluded = `${structuralExcluded},${previewExcluded}`;
  // Web K voice notes, music and round videos have no file URL in the DOM until
  // played; the page bridge resolves them from the message instead.
  const bridgeRowSelector = ".row.audio[data-mid],.document-container[data-mid]";
  const mediaSelector =
    "video,audio,img.full-media,img.media-photo,img.full-resolution,img[data-full-src],img.thumbnail";
  // Web K wraps each attachment in .attachment.media-container directly inside
  // .bubble-content, so poster checks must be scoped to that wrapper.
  const mediaScopeSelector = `${itemSelector},.attachment,.media-container`;
  // Web K keeps .thumbnail on the real chat photo, Web A keeps a bare .thumbnail
  // next to the full-size image. Only a stand-in without its own full-size marker
  // is a preview.
  const fullSizeImageSelector =
    "img.media-photo,img.full-media,img.full-resolution,img[data-full-src]";
  /** @param {Element} node */
  const hasFullSizeMarker = (node) => node.matches(fullSizeImageSelector);
  /** @param {Element} node */
  const isStandInImage = (node) => {
    if (!(node instanceof HTMLImageElement) || hasFullSizeMarker(node)) return false;
    if (node.closest(".preview,.poster")) return true;
    if (!node.matches("img.thumbnail")) return false;
    const scope =
      node.closest(mediaScopeSelector) || node.closest(messageSelector) || node.parentElement;
    return Array.from(scope?.querySelectorAll("img") || []).some(
      (image) => image !== node && hasFullSizeMarker(image) && visibleMediaNode(image),
    );
  };
  // Telegram may render a video as a poster plus a duration/play badge until the
  // player mounts. Such an item has no downloadable source yet.
  const videoMarkerSelector = [
    "video",
    ".video",
    ".Video",
    ".video-wrapper",
    ".media-video",
    ".VideoPlayer",
    "[data-video]",
    "[class*='video-time']",
    "[class*='video-duration']",
    "[class*='play-icon']",
    ".tgico-play",
  ].join(",");
  /**
   * @param {Element} node
   * @param {Element} owner
   */
  const belongsTo = (node, owner) =>
    node.closest(itemSelector) === owner || node.closest(messageSelector) === owner;
  /**
   * @param {Element} node
   * @param {Element} scope
   */
  const belongsToScope = (node, scope) => {
    // An attachment/item wrapper owns everything inside it; a message scope must
    // not borrow media from nested messages.
    if (!scope.matches(messageSelector) && !scope.matches(itemSelector)) return true;
    return node.closest(messageSelector) === scope || node.closest(itemSelector) === scope;
  };
  /** @param {Element} scope */
  const scopeHasVideo = (scope) =>
    Array.from(scope.querySelectorAll("video")).some(
      (node) =>
        belongsToScope(node, scope) && visibleMediaNode(node) && !node.closest(structuralExcluded),
    );
  /** @param {Element} scope */
  const hasVideoMarkers = (scope) =>
    Array.from(scope.querySelectorAll(videoMarkerSelector)).some((node) =>
      belongsToScope(node, scope),
    );
  /** @param {Element} owner */
  const isVideoLike = (owner) =>
    Array.from(owner.querySelectorAll(videoMarkerSelector)).some(
      (node) => belongsTo(node, owner) && !node.closest(structuralExcluded),
    );
  /**
   * Telegram does not always label the blob it hands to the page. Read the magic
   * bytes so the queue can accept the photo instead of rejecting an empty type.
   * @param {Blob} blob
   */
  const sniffImageMime = async (blob) => {
    const head = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
    const at = (/** @type {number} */ offset, /** @type {string} */ text) =>
      text.split("").every((char, index) => head[offset + index] === char.charCodeAt(0));
    if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "image/jpeg";
    if (head[0] === 0x89 && at(1, "PNG")) return "image/png";
    if (at(0, "GIF8")) return "image/gif";
    if (at(0, "RIFF") && at(8, "WEBP")) return "image/webp";
    if (at(4, "ftyp") && at(8, "avif")) return "image/avif";
    if (at(0, "BM")) return "image/bmp";
    return "";
  };

  /**
   * Telegram revokes a media blob URL as soon as the message re-renders, and the
   * queue may still hold the task then. Keep an owned copy after confirmation.
   * The copy keeps the "#photo=<id>" tag, so the file is still recognised later.
   * @param {string} url
   * @param {Set<string>} temporary owned copies, tag included
   * @returns {Promise<{ url: string, size: number } | null>}
   */
  const copyBlob = async (url, temporary) => {
    try {
      const response = await fetch(url);
      if (!response.ok) return null;
      const blob = await response.blob();
      if (!blob.size) return null;
      const type = /^(?:image|audio|video)\//i.test(blob.type)
        ? blob.type
        : await sniffImageMime(blob);
      if (!type) return null;
      const copy =
        URL.createObjectURL(type === blob.type ? blob : new Blob([blob], { type })) +
        new URL(url).hash;
      temporary.add(copy);
      return { url: copy, size: blob.size };
    } catch {
      return null;
    }
  };

  /**
   * The chat paints a photo at bubble size. Web K's own download manager has the
   * largest one, so ask for it; the painted copy stays the fallback.
   * @param {[string, Element][]} painted blob photos by URL
   * @returns {Promise<Map<string, import("../page-bridge.js").TelResolvedMedia>>}
   */
  const fullSizePhotos = async (painted) => {
    const full = new Map();
    if (!painted.length || !pageBridge.supported()) return full;
    const resolved = await pageBridge.resolve(painted.map(([, node]) => node));
    for (const [index, [url]] of painted.entries()) {
      const media = resolved[index];
      if (media?.handler === "downloadImage") full.set(url, media);
    }
    return full;
  };

  /** @type {HTMLButtonElement | null} */
  let button = null;

  /** @param {Element} node */
  const classifySkip = (node) => {
    const media = Array.from(node.querySelectorAll(mediaSelector));
    if (!media.length) return isVideoLike(node) ? "unloaded" : "noMedia";
    // A visible attachment that still produced no file is ambiguous, unless it
    // is a video that Telegram has not mounted yet.
    const visible = media.some(
      (child) =>
        visibleMediaNode(child) && !child.closest(structuralExcluded) && !isStandInImage(child),
    );
    if (!visible) return "hidden";
    if (isVideoLike(node)) return "unloaded";
    return "ambiguous";
  };

  /**
   * @param {Element[] | null} [explicit] Messages to collect from instead of the
   *   user's selection (the media manager passes every loaded message).
   */
  const collectDetails = (explicit = null) => {
    const root = queryFirst("chatRoot");
    /** @type {Map<string, TelMediaHandler>} */
    const files = new Map();
    const stats = {
      messages: 0,
      photos: 0,
      videos: 0,
      audio: 0,
      skipped: { hidden: 0, noMedia: 0, ambiguous: 0, unloaded: 0 },
    };
    /** @type {Element[]} */
    const pendingTiles = [];
    /** @type {Map<Element,string>} */
    const identities = new Map();
    /** @type {Map<string|Element,Element>} */
    const order = new Map();
    if (!root) return { files, stats, pending: pendingTiles, identities, order };
    const messages = new Set();
    /** @type {Set<Element>} */
    const items = new Set();
    /** @type {Set<Element>} */
    const messageLevel = new Set();
    // Even an ineligible checked tile disambiguates a partial album.
    const partial = new Set();
    /** @type {Set<Element>} */
    const usedItems = new Set();
    if (explicit) {
      for (const message of explicit) {
        if (!root.contains(message) || !visibleMediaNode(message)) continue;
        if (message.closest(excluded)) continue;
        messages.add(message);
        // Web K gives every album item its own data-mid, so the message cannot own
        // the item's media directly: take the items one by one.
        const albumItems = Array.from(message.querySelectorAll(itemSelector)).filter(
          (item) => item.parentElement?.closest(".bubble,.Message") === message,
        );
        if (albumItems.length) for (const item of albumItems) items.add(item);
        else messageLevel.add(message);
      }
    } else
      for (const marker of root.querySelectorAll(selected)) {
        const item = marker.closest(itemSelector);
        const message = marker.closest(messageSelector);
        if (
          marker.matches("input[type=checkbox]") &&
          !marker.closest(
            ".Checkbox,.bubble-select-checkbox,.message-select-control,.select-checkbox",
          )
        ) {
          continue;
        }
        if (!message || !root.contains(message)) continue;
        if (
          marker.closest(
            "#LeftColumn,#RightColumn,#column-left,#column-right,.reply,.ReplyMessage,.quoted-text,.message-reply,.reaction,.reactions",
          )
        )
          continue;
        if (
          !item &&
          marker !== message &&
          !marker.matches(
            ".message-select-control,.message-select-control-inner,.bubble-select-checkbox,.Checkbox,[role=checkbox],.message-content-wrapper,input[type=checkbox]",
          )
        )
          continue;
        messages.add(message);
        if (item) partial.add(message);
        if (!visibleMediaNode(message) || marker.closest(excluded)) {
          continue;
        }
        if (
          item &&
          marker !== item &&
          !marker.matches(
            ".Checkbox,[role=checkbox],.message-select-control,.bubble-select-checkbox,input[type=checkbox]",
          )
        ) {
          continue;
        }
        if (item) items.add(item);
        else messageLevel.add(message);
      }
    // Web K marks a whole album by the message checkbox; item-level marks mean a
    // partial album selection and take precedence when they exist.

    for (const message of messageLevel) {
      if (partial.has(message)) continue;
      items.add(message);
    }
    const pendingItems = new Set();
    const defer = (/** @type {Element} */ node, /** @type {Element} */ item) => {
      pendingItems.add(item);
      if (order.has(node)) return;
      order.set(node, node);
      pendingTiles.push(node);
    };
    for (const item of items) {
      const media = item.querySelectorAll(mediaSelector);
      /** @param {Element} node */
      const belongsHere = (node) => belongsTo(node, item);
      for (const node of media) {
        const image = node instanceof HTMLImageElement;
        if (
          !visibleMediaNode(node) ||
          !belongsHere(node) ||
          node.closest(structuralExcluded) ||
          isStandInImage(node)
        ) {
          continue;
        }
        // Do not hand a video poster to the user as a photo. The check is scoped
        // to the attachment wrapper so a mixed album keeps its real photos.
        identities.set(node, tileIdentity(node));
        const scope = node.closest(mediaScopeSelector) || item;
        if (image && (scopeHasVideo(scope) || hasVideoMarkers(scope))) {
          // A mounted video already provides the file for this tile. Only poster
          // tiles without any <video> need the viewer.
          if (!scopeHasVideo(scope)) defer(node, item);
          continue;
        }
        const url = image
          ? normalizeMediaUrl(
              node.dataset.fullSrc || node.currentSrc || node.getAttribute("src"),
              location.href,
            )
          : getCandidateMediaUrl(node);
        if (image) {
          // Telegram paints a few-kilobyte stripped preview first. That is not the
          // photo, so ask for the item in the viewer instead of saving a thumbnail.
          if (!url || /^data:/i.test(url)) {
            defer(node, item);
            continue;
          }
          // Keep the original, validated URL. Fetch only after the user confirms.
          if (!order.has(url)) order.set(url, node);
          files.set(url, "downloadImage");
          usedItems.add(item);
          continue;
        }
        if (!url) {
          defer(node, item);
          continue;
        }
        // Web K streams video through blob/MSE; only the viewer exposes the file.
        if (/^blob:/i.test(url) && !(node instanceof HTMLAudioElement)) {
          defer(node, item);
          continue;
        }
        if (!order.has(url)) order.set(url, node);
        files.set(url, node instanceof HTMLAudioElement ? "downloadAudio" : "downloadVideo");
        usedItems.add(item);
      }
      if (!usedItems.has(item) && !pendingItems.has(item) && pageBridge.supported()) {
        const row = Array.from(item.querySelectorAll(bridgeRowSelector)).find(
          (node) =>
            (node.closest(messageSelector) === item ||
              node.closest(itemSelector) === item ||
              item.contains(node)) &&
            !node.closest(".reply,.ReplyMessage,.quoted-text,.message-reply,.webpage"),
        );
        if (row) defer(row, item);
        // A Web K photo or video tile that has not painted its <img> yet still
        // names its message: the bridge resolves the file from it.
        else if (
          item.matches(".album-item,.grouped-item,.bubble.photo,.bubble.video") &&
          item.hasAttribute("data-mid") &&
          !item.querySelector(mediaSelector)
        )
          defer(item, item);
      }
    }
    stats.messages = messages.size;
    for (const handler of files.values()) {
      if (handler === "downloadImage") stats.photos += 1;
      else if (handler === "downloadAudio") stats.audio += 1;
      else stats.videos += 1;
    }
    const coveredMessages = new Set();
    for (const item of items) {
      coveredMessages.add(item.closest(messageSelector) || item);
      if (!usedItems.has(item) && !pendingItems.has(item)) stats.skipped[classifySkip(item)] += 1;
    }
    for (const message of messages) {
      if (coveredMessages.has(message)) continue;
      if (message instanceof Element) stats.skipped[classifySkip(message)] += 1;
    }
    return { files, stats, pending: pendingTiles, identities, order };
  };

  const collect = () => collectDetails().files;

  /**
   * @param {{
   *   messages: number,
   *   photos: number,
   *   videos: number,
   *   audio: number,
   *   skipped: { hidden: number, noMedia: number, ambiguous: number, unloaded: number },
   * }} stats
   * @param {number} [pendingCount]
   */
  const selectionDetails = (stats, pendingCount = 0) => {
    const fileCount = stats.photos + stats.videos + stats.audio;
    const lines = [
      i18n
        .t("selection.summary", "Selected messages: {messages} · files: {files}")
        .replace("{messages}", String(stats.messages))
        .replace("{files}", String(fileCount)),
      i18n
        .t("selection.types", "{photos} photos · {videos} videos · {audio} audio")
        .replace("{photos}", String(stats.photos))
        .replace("{videos}", String(stats.videos))
        .replace("{audio}", String(stats.audio)),
    ];
    if (pendingCount > 0) {
      lines.push(
        i18n
          .t("selection.pending", "To open in the viewer: {count}")
          .replace("{count}", String(pendingCount)),
      );
    }
    const skipped = stats.skipped;
    const total = skipped.hidden + skipped.noMedia + skipped.ambiguous + skipped.unloaded;
    if (total > 0) {
      /** @type {string[]} */
      const reasons = [];
      /**
       * @param {string} key
       * @param {string} fallback
       * @param {number} count
       */
      const addReason = (key, fallback, count) => {
        if (count > 0) reasons.push(i18n.t(key, fallback).replace("{count}", String(count)));
      };
      addReason("selection.skip.hidden", "hidden: {count}", skipped.hidden);
      addReason("selection.skip.noMedia", "no media: {count}", skipped.noMedia);
      addReason("selection.skip.unloaded", "not loaded: {count}", skipped.unloaded);
      addReason("selection.skip.ambiguous", "unrecognised: {count}", skipped.ambiguous);
      lines.push(
        i18n
          .t("selection.skipped", "Not collected: {count} ({reasons})")
          .replace("{count}", String(total))
          .replace("{reasons}", reasons.join(", ")),
      );
    }
    return lines;
  };

  /**
   * Queue confirmed files one by one or as one ZIP. Blob photos are copied first
   * because Telegram revokes its own URLs when a message re-renders.
   * @param {Map<string,TelMediaHandler>} selectedFiles
   * @param {Map<string,string>} names
   * @param {boolean} asZip
   * @param {Set<string>} temporary owned blob URLs; the queue releases what it takes
   */
  const deliver = async (selectedFiles, names, asZip, temporary) => {
    /** @type {Map<string,TelMediaHandler>} */
    const filesToSave = new Map();
    for (const [url, handler] of selectedFiles) {
      const copy =
        handler === "downloadImage" && /^blob:/i.test(url) && !temporary.has(url)
          ? await copyBlob(url, temporary)
          : null;
      const owned = copy?.url || url;
      const name = names.get(url);
      if (name && owned !== url) names.set(owned, name);
      filesToSave.set(owned, handler);
    }
    if (asZip) {
      // One archive holds at most MAX_ARCHIVE_FILES entries; a bigger choice
      // becomes several numbered archives instead of an error after confirming.
      const entries = [...filesToSave];
      const sources = [...selectedFiles.keys()];
      const parts = Math.ceil(entries.length / MAX_ARCHIVE_FILES);
      for (let start = 0; start < entries.length; start += MAX_ARCHIVE_FILES) {
        const chunk = entries.slice(start, start + MAX_ARCHIVE_FILES);
        const chunkSources = sources.slice(start, start + MAX_ARCHIVE_FILES);
        const owned = chunk.map(([url]) => url).filter((url) => temporary.has(url));
        enqueueArchive(
          new Map(chunk),
          () => {
            for (const url of owned) revokeBlobUrl(url);
          },
          () => {
            for (const url of chunkSources) downloadsModule.markDownloaded(url);
          },
          parts > 1 ? `${start / MAX_ARCHIVE_FILES + 1}of${parts}` : "",
          names,
        );
        for (const url of owned) temporary.delete(url);
      }
      // Anything still owned here was not handed to an archive.
      for (const url of temporary) revokeBlobUrl(url);
      temporary.clear();
      return;
    }
    const batchId = downloadsModule.createDownloadBatch(filesToSave.size);
    for (const [url, handler] of filesToSave) {
      const release = temporary.has(url) ? () => revokeBlobUrl(url) : undefined;
      await downloadsModule[handler](url, {
        strategy: "browser",
        batchId,
        release,
        name: names.get(url),
      });
      temporary.delete(url);
    }
  };

  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    const action = button;
    /** @type {Set<string>} */
    const temporary = new Set();
    try {
      const root = queryFirst("chatRoot");
      const page = location.href;
      const original = collectDetails();
      const { files, stats, pending, identities, order } = original;
      // Item checkboxes and whole-message selections can occur in the same batch.
      const ordered = [...order].sort(([, a], [, b]) =>
        a === b ? 0 : a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
      );
      if (!files.size && !pending.length) return;
      const sameChat = () => root === queryFirst("chatRoot") && page === location.href;
      const unchanged = () => {
        if (!sameChat()) return false;
        const now = collectDetails();
        return (
          now.files.size === files.size &&
          now.pending.length === pending.length &&
          now.identities.size === identities.size &&
          [...identities].every(([node, key]) => now.identities.get(node) === key) &&
          [...files].every(([url, handler]) => now.files.get(url) === handler) &&
          pending.every((node, i) => node === now.pending[i])
        );
      };
      const changed = () =>
        showNotification(i18n.t("selection.changed", "Selection changed."), "warning");
      const review = batchReview(files, pending, ordered, (chosen, count) => {
        const types = { ...stats, photos: 0, videos: 0, audio: 0 };
        for (const handler of chosen.values()) {
          if (handler === "downloadImage") types.photos++;
          else if (handler === "downloadAudio") types.audio++;
          else types.videos++;
        }
        return selectionDetails(types, count);
      });
      const accepted = await confirmNotch({
        message: i18n
          .t("selection.confirm", "Download the selected files ({count})?")
          .replace("{count}", String(files.size + pending.length)),
        details: selectionDetails(stats, pending.length),
        customize: review.customize,
      });
      if (!accepted) return;
      if (!unchanged()) return changed();
      if (action) action.disabled = true;
      /** @type {Map<string,TelMediaHandler>} */
      const selectedFiles = new Map();
      /** @type {Map<string,string>} Names Telegram gave the files, by URL. */
      const names = new Map();
      /** @type {[string, Element][]} */
      const painted = [];
      for (const [key, node] of ordered)
        if (
          typeof key === "string" &&
          /^blob:/i.test(key) &&
          review.chosen.get(key) === "downloadImage"
        )
          painted.push([key, node]);
      const fullSize = await fullSizePhotos(painted);
      if (!sameChat()) return changed();
      const tiles = ordered.map(([, node]) => node).filter((node) => review.included.has(node));
      /** @param {Map<Element,[string,TelMediaHandler]>} prepared */
      const combine = (prepared) => {
        for (const [key] of ordered) {
          if (typeof key === "string") {
            const handler = review.chosen.get(key);
            if (!handler) continue;
            const full = fullSize.get(key);
            const url = full?.url || key;
            const name = full ? suggestedName(full) : "";
            if (name) names.set(url, name);
            selectedFiles.set(url, handler);
          } else {
            const result = prepared.get(key);
            if (result) selectedFiles.set(...result);
          }
        }
      };
      if (tiles.length) {
        // Resolve what the page already knows first; only the rest needs the viewer.
        /** @type {Map<Element,[string,TelMediaHandler]>} */
        const prepared = new Map();
        const bridged = await pageBridge.resolve(tiles);
        if (!unchanged()) return changed();
        for (const [index, tile] of tiles.entries()) {
          const media = bridged[index];
          if (!media) continue;
          prepared.set(tile, [media.url, media.handler]);
          const name = suggestedName(media);
          if (name) names.set(media.url, name);
        }
        const viewerTiles = tiles.filter(
          (tile) => !prepared.has(tile) && !tile.matches(bridgeRowSelector),
        );
        if (viewerTiles.length) {
          const prepare = await confirmNotch({
            message: i18n
              .t(
                "selection.prepare",
                "Open {count} attachments in the viewer one by one? The selection will be cleared.",
              )
              .replace("{count}", String(viewerTiles.length)),
          });
          if (!prepare) return;
          if (!unchanged()) return changed();
          const viewed = await preparePending(viewerTiles, sameChat, temporary);
          for (const [tile, result] of viewed) prepared.set(tile, result);
        }
        if (!sameChat()) return changed();
        combine(prepared);
        if (!selectedFiles.size) {
          showNotification(
            i18n.t("selection.prepareFailed", "Could not resolve any attachment"),
            "warning",
          );
          return;
        }
        if (prepared.size < tiles.length) {
          const proceed = await confirmNotch({
            message: i18n
              .t("selection.partial", "{count} unavailable. Continue with {ready}?")
              .replace("{count}", String(tiles.length - prepared.size))
              .replace("{ready}", String(selectedFiles.size)),
          });
          if (!proceed) return;
          if (!sameChat()) return changed();
        }
      } else combine(new Map());
      if (!selectedFiles.size) return;
      await deliver(selectedFiles, names, review.zip.checked, temporary);
    } catch (error) {
      if (error && typeof error === "object" && "name" in error && error.name === "AbortError")
        return;
      showNotification(error instanceof Error ? error.message : String(error), "error");
    } finally {
      for (const url of temporary) revokeBlobUrl(url);
      running = false;
      if (action) action.disabled = false;
      refresh();
    }
  };

  const refresh = () => {
    const details = collectDetails();
    const count = details.files.size + details.pending.length;
    if (!count) {
      button?.remove();
      button = null;
      return;
    }
    if (!button?.isConnected || !queryShell("#tel-download-selected")) {
      shellTheme.ensureBaseStyles();
      button = /** @type {HTMLButtonElement} */ (
        createElement("button", {
          type: "button",
          attributes: { id: "tel-download-selected" },
        })
      );
      button.append(
        createConcaveWing("tel-selected-wing-top"),
        createConcaveWing("tel-selected-wing-left"),
        createElement("span", { className: "tel-selected-pill" }),
      );
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        void run();
      });
      appendToShell(button);
    }
    shellTheme.applyTo(button);
    const label = `↓  ${i18n.t("ui.download", "Download")} · ${count}`;
    const pill = button.querySelector(".tel-selected-pill");
    if (pill && pill.textContent !== label) pill.textContent = label;
    button.title = i18n
      .t("selection.confirm", "Download the selected files ({count})?")
      .replace("{count}", String(count));
  };
  return {
    refresh,
    collect,
    collectFrom: collectDetails,
    copyBlob,
    fullSizePhotos,
    deliver,
    messageSelector,
  };
})();
