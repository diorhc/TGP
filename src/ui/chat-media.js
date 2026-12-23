// Media manager: collect every downloadable file of the open chat, then either show it
// in the review grid (queue or ZIP) or write it into a folder. Web K lists the history
// through the page bridge; where that is not possible the chat is scrolled back.
import { createElement, revokeBlobUrl } from "../dom.js";
import {
  allowFolder,
  chatFolderName,
  enqueueFolder,
  folderStore,
  folderSupported,
  isExporting,
  pickFolder,
} from "../download/folder.js";
import { downloadsModule } from "../download/index.js";
import { i18n } from "../i18n.js";
import { confirmNotch, showNotification } from "../notifications.js";
import { pageBridge, suggestedName } from "../page-bridge.js";
import { extractFileName, formatBytes, hashCode, mediaIdentity } from "../pure.js";
import { queryFirst } from "../selectors.js";
import { appendToShell } from "../shadow-host.js";
import { shellTheme } from "../theme.js";
import { batchReview } from "./batch-review.js";
import { selectionModule } from "./selection.js";

/**
 * @typedef {{
 *   depth: string,
 *   kinds: string[],
 *   maxBytes: number,
 *   since: string,
 *   until: string,
 * }} TelScanOptions
 *
 * @typedef {{
 *   handler: TelMediaHandler, node: Element, order: number, name?: string,
 *   media?: import("../page-bridge.js").TelResolvedMedia,
 *   message?: import("../page-bridge.js").TelHistoryMessage,
 * }} TelFound
 */

const KINDS = /** @type {const} */ ([
  ["photo", "selection.filter.photo", "Photos"],
  ["video", "selection.filter.video", "Videos"],
  ["audio", "selection.filter.audio", "Audio"],
  ["file", "selection.filter.file", "Files"],
  ["sticker", "manager.kind.sticker", "Stickers and GIF"],
]);
const SIZE_LIMITS = [0, 10, 50, 200, 1024];

/** @param {TelMediaHandler} handler @param {string} [type] */
const kindOf = (handler, type = "") => {
  if (type === "sticker" || type === "gif") return "sticker";
  if (handler === "downloadImage") return "photo";
  if (handler === "downloadAudio") return "audio";
  return handler === "downloadDocument" ? "file" : "video";
};

/** Messages per depth choice when the history is listed instead of scrolled. */
const HISTORY_LIMITS = /** @type {Record<string, number>} */ ({
  10: 200,
  50: 1000,
  400: Number.POSITIVE_INFINITY,
});
/** Scroll steps per depth choice; each step asks Telegram for older messages. */
const DEPTHS = /** @type {const} */ ([
  ["0", "manager.depth.loaded", "Loaded messages"],
  ["10", "manager.depth.some", "About 200 messages"],
  ["50", "manager.depth.many", "About 1,000 messages"],
  ["400", "manager.depth.all", "Whole chat"],
]);
const MAX_FILES = 1000;
const MAX_FOLDER_FILES = 50000;
// Blob photos must be copied while their message is mounted; cap that memory.
const MAX_COPIED_BYTES = 256 * 1024 * 1024;

const wait = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));

const scroller = () => {
  const root = queryFirst("chatRoot");
  // Web K keeps an empty ".bubbles-remover .bubbles-inner" outside the scroller,
  // ahead of the real list in the DOM: look for the scroller itself first.
  return /** @type {HTMLElement | null} */ (
    root?.querySelector(".bubbles .scrollable.scrollable-y") ||
      root?.querySelector(".bubbles-inner:not(.bubbles-remover)")?.closest(".scrollable") ||
      root?.querySelector(".MessageList") ||
      null
  );
};

/** @param {Element} root */
const loadedMessages = (root) =>
  Array.from(root.querySelectorAll(".bubble[data-mid],.Message[data-message-id]")).filter(
    (node) => !node.closest(".bubble[data-mid] .bubble,.Message .Message"),
  );

/**
 * Telegram re-creates message nodes when they scroll back into view, so a node
 * is not an identity: the peer and message id are.
 * @param {Element} message
 */
const messageKey = (message) =>
  `${message.getAttribute("data-peer-id") || ""}:${message.getAttribute("data-mid") || message.getAttribute("data-message-id") || ""}`;

/** @param {Element} message */
const messageOrder = (message) =>
  Number(message.getAttribute("data-mid") || message.getAttribute("data-message-id")) || 0;

export const chatMedia = (() => {
  let running = false;

  /**
   * @param {TelScanOptions} saved
   * @param {string} unfinished folder of an export that was interrupted
   * @returns {Promise<{ options: TelScanOptions, target: string } | null>} null when cancelled
   */
  const askOptions = async (saved, unfinished) => {
    /** @param {string} role @param {string} label @param {Array<[string, string]>} choices @param {string} value */
    const createSelect = (role, label, choices, value) => {
      const select = createElement("select", {
        className: "tel-select",
        attributes: { "data-role": role, "aria-label": label },
      });
      for (const [choice, text] of choices)
        select.append(createElement("option", { text, attributes: { value: choice } }));
      select.value = value;
      const row = createElement("label", { className: "tel-manager-row" });
      row.append(createElement("span", { text: label }), select);
      return { row, select };
    };
    /** @param {string} role @param {string} label @param {string} value */
    const createDate = (role, label, value) => {
      const input = createElement("input", {
        type: "date",
        className: "tel-select",
        attributes: { "data-role": role, "aria-label": label },
      });
      input.value = value;
      const row = createElement("label", { className: "tel-manager-row" });
      row.append(createElement("span", { text: label }), input);
      return { row, input };
    };
    const depth = createSelect(
      "manager-depth",
      i18n.t("manager.depth", "How far back"),
      DEPTHS.map(([value, key, fallback]) => [value, i18n.t(key, fallback)]),
      saved.depth,
    );
    const size = createSelect(
      "manager-size",
      i18n.t("manager.maxSize", "Largest file"),
      SIZE_LIMITS.map((mib) => [
        String(mib),
        mib ? formatBytes(mib * 1024 * 1024) : i18n.t("manager.anySize", "Any size"),
      ]),
      String(saved.maxBytes / 1024 / 1024),
    );
    const since = createDate("manager-since", i18n.t("manager.since", "From"), saved.since);
    const until = createDate("manager-until", i18n.t("manager.until", "To"), saved.until);
    /** @type {Array<[string, string]>} */
    const targets = [["review", i18n.t("manager.target.review", "Choose files")]];
    if (folderSupported()) {
      targets.push(["folder", i18n.t("manager.target.folder", "All into a folder")]);
      if (unfinished)
        targets.unshift([
          "continue",
          i18n.t("manager.target.continue", "Continue: {folder}").replace("{folder}", unfinished),
        ]);
    }
    const target = createSelect(
      "manager-target",
      i18n.t("manager.target", "Save"),
      targets,
      targets[0][0],
    );
    const kinds = createElement("div", {
      className: "tel-review-filters",
      attributes: { role: "group", "aria-label": i18n.t("selection.review", "Review files") },
    });
    const picked = new Set(saved.kinds);
    for (const [kind, key, fallback] of KINDS) {
      const chip = createElement("button", {
        type: "button",
        className: "tel-review-chip",
        text: i18n.t(key, fallback),
        attributes: {
          "data-role": "manager-kind",
          "data-kind": kind,
          "aria-pressed": String(picked.has(kind)),
        },
      });
      kinds.append(chip);
    }
    const accepted = await confirmNotch({
      message: i18n.t("manager.title", "Media of this chat"),
      customize: (box, accept) => {
        const form = createElement("div", { className: "tel-manager-form" });
        form.append(kinds, depth.row, since.row, until.row, size.row);
        if (targets.length > 1) form.append(target.row);
        box.querySelector(".tel-notch-scroll")?.append(form);
        kinds.addEventListener("click", (event) => {
          const chip = event.target instanceof Element ? event.target.closest("button") : null;
          const kind = chip?.dataset.kind;
          if (!chip || !kind) return;
          if (!picked.delete(kind)) picked.add(kind);
          chip.setAttribute("aria-pressed", String(picked.has(kind)));
          accept.disabled = !picked.size;
        });
      },
    });
    if (!accepted) return null;
    return {
      target: target.select.value || "review",
      options: {
        depth: depth.select.value,
        kinds: [...picked],
        maxBytes: Number(size.select.value) * 1024 * 1024,
        since: since.input.value,
        until: until.input.value,
      },
    };
  };

  const run = async () => {
    if (running) return;
    const root = queryFirst("chatRoot");
    if (!root || !loadedMessages(root).length) {
      showNotification(i18n.t("manager.noChat", "Open a chat with messages first"), "warning");
      return;
    }
    running = true;
    /** @type {Set<string>} */
    const temporary = new Set();
    const page = location.href;
    const peer =
      loadedMessages(root)
        .find((node) => node.hasAttribute("data-peer-id"))
        ?.getAttribute("data-peer-id") || location.hash.slice(1).split("?")[0];
    const title = downloadsModule.currentChatTitle();
    const sameChat = () => page === location.href && root === queryFirst("chatRoot");
    const controller = new AbortController();
    const progress = createElement("div", {
      className: "tel-prepare",
      attributes: { "data-role": "manager-scan" },
    });
    try {
      const record = folderSupported() && peer ? await folderStore.load(peer) : null;
      const asked = await askOptions(
        /** @type {TelScanOptions} */ ({
          depth: "10",
          kinds: ["photo", "video", "audio", "file"],
          maxBytes: 0,
          since: "",
          until: "",
          ...record?.options,
        }),
        record?.folder || "",
      );
      if (!asked) return;
      const { options, target } = asked;
      /** @type {{ handle: FileSystemDirectoryHandle, folder: string } | null} */
      let destination = null;
      if (target !== "review") {
        if (isExporting(peer)) {
          showNotification(i18n.t("folder.busy", "This chat is already being saved"), "warning");
          return;
        }
        // The browser opens the picker only right after the click.
        if (target === "continue" && record && (await allowFolder(record.handle)))
          destination = { handle: record.handle, folder: record.folder };
        else {
          const handle = await pickFolder();
          if (!handle) return;
          // Two chats may share a title; the suffix keeps their folders apart.
          const suffix = Math.abs(hashCode(peer)).toString(36).slice(-4);
          destination = { handle, folder: `${chatFolderName(title)} #${suffix}` };
        }
      }
      const limit = destination ? MAX_FOLDER_FILES : MAX_FILES;
      const steps = Number(options.depth) || 0;
      const sinceTime = options.since ? new Date(`${options.since}T00:00:00`).getTime() / 1000 : 0;
      const untilTime = options.until
        ? new Date(`${options.until}T23:59:59`).getTime() / 1000
        : Number.POSITIVE_INFINITY;
      /** @param {TelMediaHandler} handler @param {string} [type] @param {number} [size] @param {number} [date] */
      const wanted = (handler, type = "", size = 0, date = 0) =>
        options.kinds.includes(kindOf(handler, type)) &&
        (!options.maxBytes || size <= options.maxBytes) &&
        (!date || (date >= sinceTime && date <= untilTime));
      const status = createElement("span", { role: "status" });
      const stop = createElement("button", {
        type: "button",
        className: "tel-notch-btn",
        text: i18n.t("manager.stop", "Stop"),
      });
      stop.addEventListener("click", () => controller.abort());
      progress.append(status, stop);
      shellTheme.applyTo(progress);
      appendToShell(progress);

      /** @type {Map<string, TelFound>} */
      const found = new Map();
      /** @type {Set<string>} message keys already collected */
      const seen = new Set();
      /** @type {Set<string>} stable file identities already listed */
      const identities = new Set();
      /** @param {string} url */
      const isNew = (url) => {
        const identity = mediaIdentity(url);
        if (found.has(url) || (identity && identities.has(identity))) return false;
        if (identity) identities.add(identity);
        return true;
      };
      let unavailable = 0;
      let scanned = 0;
      let copied = 0;
      /** @param {string} url @returns {Promise<string>} an owned copy, or "" */
      const keepCopy = async (url) => {
        if (copied > MAX_COPIED_BYTES) return "";
        const copy = await selectionModule.copyBlob(url, temporary);
        copied += copy?.size || 0;
        return copy?.url || "";
      };
      const report = () => {
        status.textContent = i18n
          .t("manager.scanning", "Scanning · {messages} messages · {files} files")
          .replace("{messages}", String(scanned || seen.size))
          .replace("{files}", String(found.size));
      };

      const harvest = async () => {
        const fresh = loadedMessages(root).filter((node) => !seen.has(messageKey(node)));
        for (const node of fresh) seen.add(messageKey(node));
        if (!fresh.length) return;
        const details = selectionModule.collectFrom(fresh);
        /** @type {[string, Element][]} */
        const painted = [];
        for (const [key, node] of details.order)
          if (
            typeof key === "string" &&
            /^blob:/i.test(key) &&
            details.files.get(key) === "downloadImage"
          )
            painted.push([key, node]);
        const fullSize = await selectionModule.fullSizePhotos(painted);
        for (const [key, node] of details.order) {
          if (found.size >= limit) break;
          const message = node.closest(".bubble[data-mid],.Message[data-message-id]") || node;
          const order = messageOrder(message);
          if (typeof key === "string") {
            const handler = details.files.get(key);
            if (
              !handler ||
              !wanted(handler) ||
              found.has(key) ||
              (!/^blob:/i.test(key) && !isNew(key))
            )
              continue;
            let url = key;
            const full = fullSize.get(key);
            if (full) {
              if (!isNew(full.url)) continue;
              url = full.url;
            }
            // Telegram revokes chat blob URLs once the message unmounts while scrolling.
            if (/^blob:/i.test(url))
              url = (await keepCopy(url)) || (full ? await keepCopy(key) : "");
            if (!url) {
              unavailable++;
              continue;
            }
            found.set(url, {
              handler,
              node,
              order,
              name: (full && suggestedName(full)) || undefined,
            });
          }
        }
        const pending = details.pending;
        if (pending.length) {
          const resolved = await pageBridge.resolve(pending);
          for (const [index, node] of pending.entries()) {
            const media = resolved[index];
            if (!media) {
              unavailable++;
              continue;
            }
            if (found.size >= limit || !wanted(media.handler, media.type, media.size, media.date))
              continue;
            if (!isNew(media.url)) continue;
            let url = media.url;
            // A bridged photo is a blob Telegram may revoke; keep a copy, and its tag.
            if (/^blob:/i.test(url)) url = await keepCopy(url);
            if (!url) {
              unavailable++;
              continue;
            }
            const message = node.closest(".bubble[data-mid],.Message[data-message-id]") || node;
            found.set(url, {
              handler: media.handler,
              node,
              order: messageOrder(message),
              name: suggestedName(media) || undefined,
              media,
            });
          }
        }
        report();
      };

      /**
       * List the history through Telegram's own message manager: no scrolling, the
       * reading position stays where it is.
       * @returns {Promise<boolean>} false when this client cannot do it
       */
      const listHistory = async () => {
        const maximum = HISTORY_LIMITS[options.depth];
        if (!maximum || !pageBridge.supported() || !/^-?\d+$/.test(peer)) return false;
        for (let offset = 0; scanned < maximum && found.size < limit; ) {
          if (controller.signal.aborted || !sameChat()) return true;
          let batch = await pageBridge.history({ peer, offset });
          // One lost answer in a long scan must not end it silently.
          if (!batch && offset) {
            await wait(3000);
            batch = await pageBridge.history({ peer, offset });
            if (!batch) throw new Error(i18n.t("manager.interrupted", "Scanning was interrupted"));
          }
          if (!batch) return false;
          let reachedStart = false;
          for (const message of batch.messages) {
            if (scanned >= maximum || found.size >= limit) break;
            scanned++;
            if (message.date && message.date < sinceTime) {
              reachedStart = true;
              break;
            }
            const media = message.media;
            if (!media || !wanted(media.handler, media.type, media.size, message.date)) continue;
            if (!isNew(media.url)) continue;
            found.set(media.url, {
              handler: media.handler,
              node: root.querySelector(`[data-mid="${message.mid}"]`) || createElement("span"),
              order: Number(message.mid),
              name: suggestedName(media) || undefined,
              media,
              message,
            });
          }
          report();
          if (reachedStart || !batch.next) return true;
          offset = batch.next;
          await wait(150);
        }
        return true;
      };

      const scrollBack = async () => {
        const scroll = scroller();
        const restoreTop = scroll ? scroll.scrollHeight - scroll.scrollTop : 0;
        const atBottom = scroll
          ? scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 80
          : false;
        // Telegram may unmount the newest messages while older ones load, so a
        // height offset alone cannot bring the reader back: remember a message.
        const viewTop = scroll?.getBoundingClientRect().top ?? 0;
        const anchor = loadedMessages(root).find(
          (node) => node.getBoundingClientRect().bottom > viewTop,
        );
        const anchorOffset = anchor ? anchor.getBoundingClientRect().top - viewTop : 0;
        await harvest();
        for (let step = 0; step < steps && scroll && found.size < limit; step++) {
          if (controller.signal.aborted || !sameChat()) break;
          const before = seen.size;
          scroll.scrollTop = 0;
          scroll.dispatchEvent(new Event("scroll"));
          let grew = false;
          for (let tick = 0; tick < 25 && !controller.signal.aborted; tick++) {
            await wait(120);
            if (loadedMessages(root).some((node) => !seen.has(messageKey(node)))) {
              grew = true;
              break;
            }
          }
          await harvest();
          if (!grew && seen.size === before) break;
        }
        // Return to where the user was reading.
        if (scroll && sameChat()) {
          if (atBottom) {
            // Telegram unmounts the newest messages while older ones load and
            // brings them back as the list nears the end: keep going down until
            // the height settles.
            let height = -1;
            for (let tick = 0, stable = 0; tick < 40 && stable < 3; tick++) {
              scroll.scrollTop = scroll.scrollHeight;
              scroll.dispatchEvent(new Event("scroll"));
              await wait(150);
              const settled =
                scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 5 &&
                scroll.scrollHeight === height;
              stable = settled ? stable + 1 : 0;
              height = scroll.scrollHeight;
            }
          } else if (anchor?.isConnected) {
            const top = scroll.getBoundingClientRect().top;
            scroll.scrollTop += anchor.getBoundingClientRect().top - top - anchorOffset;
          } else scroll.scrollTop = Math.max(0, scroll.scrollHeight - restoreTop);
          scroll.dispatchEvent(new Event("scroll"));
        }
      };

      report();
      if (!(await listHistory())) await scrollBack();
      progress.remove();
      if (!sameChat()) {
        showNotification(i18n.t("selection.changed", "Selection changed."), "warning");
        return;
      }
      if (!found.size) {
        showNotification(i18n.t("manager.empty", "No downloadable media found"), "info");
        return;
      }

      const entries = [...found].sort(([, a], [, b]) => a.order - b.order);
      /** @type {Map<string, TelMediaHandler>} */
      const files = new Map(entries.map(([url, item]) => [url, item.handler]));
      /** @type {[string, Element][]} */
      const ordered = entries.map(([url, item]) => [url, item.node]);
      /** @type {Map<string,string>} */
      const names = new Map();
      for (const [url, item] of entries) if (item.name) names.set(url, item.name);
      const totalBytes = entries.reduce((sum, [, item]) => sum + (item.media?.size || 0), 0);
      if (destination) {
        const accepted = await confirmNotch({
          message: i18n
            .t("folder.confirm", "Save {count} files to “{folder}”?")
            .replace("{count}", String(entries.length))
            .replace("{folder}", destination.folder),
          details: [
            totalBytes ? `≈ ${formatBytes(totalBytes)}` : "",
            i18n.t(
              "folder.hint",
              "Files already in the folder are skipped. If you close the tab, open this window again to continue.",
            ),
          ],
        });
        if (!accepted) return;
        await folderStore.save({
          peer,
          title,
          folder: destination.folder,
          handle: destination.handle,
          options,
          updatedAt: Date.now(),
        });
        const owned = [...temporary];
        temporary.clear();
        enqueueFolder({
          peer,
          title,
          root: destination.handle,
          folder: destination.folder,
          items: entries.map(([url, item]) => ({
            url,
            handler: item.handler,
            name:
              item.name ||
              extractFileName(
                url,
                item.handler === "downloadImage"
                  ? "jpg"
                  : item.handler === "downloadAudio"
                    ? "ogg"
                    : "mp4",
              ),
            size: item.media?.size || 0,
            mime: item.media?.mime || "",
            mid: String(item.order),
            message: item.message?.id || item.order,
            date: item.message?.date || item.media?.date || 0,
            author: item.message?.author || "",
            caption: item.message?.caption || "",
          })),
          refresh: async (item) => {
            // Copies made while scrolling are already complete files.
            if (item.url.startsWith("blob:") && !item.url.includes("/pending#"))
              return { url: item.url };
            const [media] = await pageBridge.resolveRefs([{ peer, mid: item.mid }], {
              any: true,
              timeout: 60000,
            });
            if (!media) return null;
            return {
              url: media.url,
              release: media.url.startsWith("blob:") ? () => revokeBlobUrl(media.url) : undefined,
            };
          },
          onFile: (url) => downloadsModule.markDownloaded(url),
          release: () => {
            for (const url of owned) revokeBlobUrl(url);
          },
        });
        return;
      }
      const skip = new Set([...files.keys()].filter((url) => downloadsModule.wasDownloaded(url)));
      /** @param {Map<string, TelMediaHandler>} chosen */
      const describe = (chosen) => {
        const counts = { photo: 0, video: 0, audio: 0, file: 0 };
        let bytes = 0;
        for (const url of chosen.keys()) bytes += found.get(url)?.media?.size || 0;
        for (const handler of chosen.values()) {
          if (handler === "downloadImage") counts.photo++;
          else if (handler === "downloadAudio") counts.audio++;
          else if (handler === "downloadDocument") counts.file++;
          else counts.video++;
        }
        const lines = [
          i18n
            .t("selection.types", "{photos} photos · {videos} videos · {audio} audio")
            .replace("{photos}", String(counts.photo))
            .replace("{videos}", String(counts.video))
            .replace("{audio}", String(counts.audio)) +
            (counts.file ? ` · ${i18n.t("selection.filter.file", "Files")}: ${counts.file}` : "") +
            (bytes ? ` · ≈ ${formatBytes(bytes)}` : ""),
        ];
        if (skip.size)
          lines.push(
            i18n
              .t("manager.downloaded", "Already downloaded, unchecked: {count}")
              .replace("{count}", String(skip.size)),
          );
        if (unavailable)
          lines.push(
            i18n
              .t("manager.unavailable", "Not available without opening: {count}")
              .replace("{count}", String(unavailable)),
          );
        return lines;
      };
      /** @type {Set<string>} small pictures shown only in the grid */
      const previews = new Set();
      let reviewed = false;
      const review = batchReview(files, [], ordered, describe, {
        skip,
        open: true,
        names,
        previews: async (keys) => {
          const resolved = await pageBridge.resolveRefs(
            keys.map((url) => ({ peer, mid: String(found.get(url)?.order) })),
            { any: true, preview: true },
          );
          return resolved.map((media) => {
            if (!media) return "";
            if (reviewed) {
              revokeBlobUrl(media.url);
              return "";
            }
            previews.add(media.url);
            return media.url;
          });
        },
      });
      const accepted = await confirmNotch({
        message: i18n
          .t("selection.confirm", "Download the selected files ({count})?")
          .replace("{count}", String(files.size - skip.size)),
        details: describe(review.chosen),
        customize: review.customize,
      });
      reviewed = true;
      for (const url of previews) revokeBlobUrl(url);
      if (!accepted || !review.chosen.size) return;
      /** @type {Map<string, TelMediaHandler>} */
      const chosen = new Map();
      const pendingPhotos = [...review.chosen.keys()].filter((url) => url.includes("/pending#"));
      /** @type {Map<string, string>} */
      const photos = new Map();
      if (pendingPhotos.length) {
        appendToShell(progress);
        for (let start = 0; start < pendingPhotos.length; start += 20) {
          status.textContent = `${i18n.t("progress.downloading", "Downloading")} · ${start}/${pendingPhotos.length}`;
          if (controller.signal.aborted) return;
          const part = pendingPhotos.slice(start, start + 20);
          const resolved = await pageBridge.resolveRefs(
            part.map((url) => ({ peer, mid: String(found.get(url)?.order) })),
            { any: true },
          );
          for (const [index, url] of part.entries()) {
            const media = resolved[index];
            const copy = media ? await keepCopy(media.url) : "";
            if (media) revokeBlobUrl(media.url);
            if (copy) photos.set(url, copy);
          }
        }
        progress.remove();
        const lost = pendingPhotos.length - photos.size;
        if (lost)
          showNotification(
            i18n
              .t("manager.unavailable", "Not available without opening: {count}")
              .replace("{count}", String(lost)),
            "warning",
          );
      }
      for (const [url, handler] of review.chosen) {
        const actual = url.includes("/pending#") ? photos.get(url) : url;
        if (!actual) continue;
        chosen.set(actual, handler);
        const name = names.get(url);
        if (name) names.set(actual, name);
      }
      if (!chosen.size) return;
      // Files the user did not pick keep no copy in memory.
      for (const url of [...temporary]) {
        if (!chosen.has(url)) {
          revokeBlobUrl(url);
          temporary.delete(url);
        }
      }
      await selectionModule.deliver(chosen, names, review.zip.checked, temporary);
    } catch (error) {
      if (!(error && typeof error === "object" && "name" in error && error.name === "AbortError"))
        showNotification(error instanceof Error ? error.message : String(error), "error");
    } finally {
      progress.remove();
      for (const url of temporary) revokeBlobUrl(url);
      running = false;
    }
  };

  return { run };
})();
