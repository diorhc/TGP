import { createElement } from "../dom.js";
import { MAX_ARCHIVE_FILES } from "../download/archive.js";
import { i18n } from "../i18n.js";
import { extractFileName } from "../pure.js";

/** @typedef {"photo"|"video"|"audio"|"file"|"pending"} ReviewKind */
/** @type {Record<ReviewKind, string>} */
const GLYPHS = { photo: "▣", video: "▶", audio: "♪", file: "≡", pending: "↗" };

/** Ring around the chat tile a review entry belongs to. */
const spotlight = (() => {
  /** @type {HTMLElement | null} */
  let ring = null;
  const hide = () => {
    if (ring) ring.style.display = "none";
  };
  const ensure = () => {
    if (ring?.isConnected) return ring;
    if (!document.body) return null;
    ring = createElement("div", {
      attributes: { "aria-hidden": "true", "data-role": "review-spot" },
    });
    Object.assign(ring.style, {
      position: "fixed",
      display: "none",
      pointerEvents: "none",
      zIndex: "2147483000",
      borderRadius: "7px",
      boxShadow: "0 0 0 2px #3390ec, 0 0 0 5px rgba(51, 144, 236, 0.3)",
    });
    document.body.append(ring);
    document.addEventListener("pointerdown", hide, true);
    document.addEventListener("keydown", hide, true);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    return ring;
  };
  return {
    /** @param {Element | null | undefined} target */
    show(target) {
      const rect = target?.getBoundingClientRect?.();
      if (!rect?.width || !rect.height) return hide();
      const element = ensure();
      if (!element) return undefined;
      Object.assign(element.style, {
        display: "block",
        left: `${Math.round(rect.left - 3)}px`,
        top: `${Math.round(rect.top - 3)}px`,
        width: `${Math.round(rect.width + 6)}px`,
        height: `${Math.round(rect.height + 6)}px`,
      });
      return undefined;
    },
    hide,
  };
})();

/**
 * Fills tiles that have no picture in the page, only once they come into view.
 * @param {(keys: string[]) => Promise<string[]>} load
 */
const lazyPreviews = (load) => {
  /** @type {Map<Element, string>} */
  const waiting = new Map();
  /** @type {Set<Element>} */
  const visible = new Set();
  let busy = false;
  const next = async () => {
    if (busy) return;
    busy = true;
    try {
      while (visible.size) {
        const batch = [...visible].slice(0, 12);
        for (const thumb of batch) visible.delete(thumb);
        const urls = await load(batch.map((thumb) => waiting.get(thumb) || "")).catch(() => []);
        for (const [index, thumb] of batch.entries()) {
          observer.unobserve(thumb);
          const src = safeSource(urls[index] || "");
          if (!src || !thumb.isConnected) continue;
          thumb.replaceChildren(
            createElement("img", { attributes: { alt: "", src, decoding: "async" } }),
          );
        }
      }
    } finally {
      busy = false;
    }
  };
  const observer = new IntersectionObserver((changes) => {
    for (const { target, isIntersecting } of changes) {
      if (isIntersecting) visible.add(target);
      else visible.delete(target);
    }
    void next();
  });
  return (/** @type {Element} */ thumb, /** @type {string} */ key) => {
    waiting.set(thumb, key);
    observer.observe(thumb);
  };
};

/** @param {string} value */
const safeSource = (value) => {
  if (!value) return "";
  if (/^data:/i.test(value)) return /^data:image\//i.test(value) ? value : "";
  try {
    const url = new URL(value, location.href);
    return url.protocol === "http:" || url.protocol === "https:" || url.protocol === "blob:"
      ? url.href
      : "";
  } catch {
    return "";
  }
};

/** @param {HTMLImageElement} image */
const imageSource = (image) => safeSource(image.currentSrc || image.getAttribute("src") || "");

/** @param {Element} node */
const previewOf = (node) => {
  if (node instanceof HTMLImageElement) return imageSource(node);
  if (node instanceof HTMLVideoElement) return safeSource(node.poster || "");
  const image = node.querySelector("img");
  if (image) return imageSource(image);
  const video = node.querySelector("video");
  if (video instanceof HTMLVideoElement) return safeSource(video.poster || "");
  return "";
};

/** @param {Map<string,TelMediaHandler>} files @param {Element[]} pending
 * @param {[string|Element,Element][]} ordered
 * @param {(chosen: Map<string,TelMediaHandler>, count: number)=>string[]} describe
 * @param {{ skip?: Set<string>, open?: boolean, names?: Map<string,string>,
 *   previews?: (keys: string[]) => Promise<string[]> }} [options] `skip` starts unchecked
 *   (files already downloaded); `open` expands the grid right away;
 *   `previews` finds pictures for files the page has not drawn. */
export function batchReview(files, pending, ordered, describe, options = {}) {
  const skip = options.skip || new Set();
  const chosen = new Map([...files].filter(([url]) => !skip.has(url)));
  const included = new Set(pending);
  const zip = createElement("input", {
    type: "checkbox",
    attributes: { "data-role": "archive-mode" },
  });
  /** @param {TelMediaHandler} handler @returns {ReviewKind} */
  const kindOf = (handler) =>
    handler === "downloadAudio"
      ? "audio"
      : handler === "downloadVideo"
        ? "video"
        : handler === "downloadDocument"
          ? "file"
          : "photo";
  /** @type {{key: string|Element, node: Element, handler: TelMediaHandler|undefined, kind: ReviewKind}[]} */
  const source = [];
  /** @type {Record<ReviewKind, number>} */
  const counts = { photo: 0, video: 0, audio: 0, file: 0, pending: 0 };
  for (const [key, node] of ordered) {
    const handler = typeof key === "string" ? files.get(key) : undefined;
    if (typeof key === "string" && !handler) continue;
    const kind = handler ? kindOf(handler) : "pending";
    counts[kind] += 1;
    source.push({ key, node, handler, kind });
  }
  /** @param {string} url @param {TelMediaHandler} handler @param {number} position */
  const fileNameOf = (url, handler, position) => {
    const extension =
      handler === "downloadVideo" ? "mp4" : handler === "downloadAudio" ? "ogg" : "jpg";
    return url.startsWith("https:")
      ? extractFileName(url, extension)
      : `media-${position}.${extension}`;
  };
  /**
   * @param {HTMLElement} box
   * @param {HTMLButtonElement} accept
   */
  function customize(box, accept) {
    const body = box.querySelector(".tel-notch-scroll");
    const details = createElement("details", { className: "tel-batch-review" });
    const summary = createElement("summary");
    const filters = createElement("div", {
      className: "tel-review-filters",
      attributes: { role: "group", "aria-label": i18n.t("selection.review", "Review files") },
    });
    const rows = createElement("div", {
      className: "tel-review-list tel-scroll",
      attributes: { role: "group" },
    });
    const empty = createElement("p", {
      className: "tel-review-empty",
      text: i18n.t("selection.filter.none", "No files of this kind"),
    });
    empty.hidden = true;
    const option = createElement("label", { className: "tel-zip-option" });
    const hint = createElement("span");
    const total = files.size + pending.length;
    /** @type {{tile: HTMLElement, check: HTMLInputElement, activate: (active: boolean)=>void, kind: ReviewKind}[]} */
    const entries = [];
    let anchor = -1;
    let current = "all";
    // Materialize large lists only when the review is expanded.
    details.addEventListener("toggle", () => {
      if (!details.open || rows.childElementCount) return;
      populate();
    });

    function update() {
      const count = chosen.size + included.size;
      const message = i18n
        .t("selection.confirm", "Download the selected files ({count})?")
        .replace("{count}", String(count));
      const title = box.querySelector(".tel-notch-confirm-msg");
      if (title) title.textContent = message;
      box.setAttribute("aria-label", message);
      box
        .querySelector(".tel-notch-confirm-details")
        ?.replaceChildren(
          ...describe(chosen, included.size).map((text) => createElement("li", { text })),
        );
      summary.textContent = `${i18n.t("selection.review", "Review files")} · ${count}/${total}`;
      // More files than one archive holds become several archives.
      const archives = Math.max(1, Math.ceil(count / MAX_ARCHIVE_FILES));
      const zipLabel = archives > 1 ? `ZIP × ${archives}` : "ZIP";
      hint.textContent =
        archives > 1
          ? `${zipLabel} · SHA-256`
          : i18n.t("selection.zip", "Single ZIP · SHA-256 · up to 250 files");
      accept.disabled = count === 0;
      accept.textContent = `${zip.checked ? zipLabel : i18n.t("ui.download", "Download")} · ${count}`;
      spotlight.hide();
    }

    function applyFilter() {
      let visible = 0;
      for (const entry of entries) {
        const hide = current !== "all" && entry.kind !== current;
        entry.tile.hidden = hide;
        if (!hide) visible += 1;
      }
      empty.hidden = visible > 0;
      if (entries[anchor]?.tile.hidden) anchor = -1;
      spotlight.hide();
    }

    /** @param {number} from @param {number} to @param {boolean} active */
    function applyRange(from, to, active) {
      const start = Math.min(from, to);
      const end = Math.max(from, to);
      for (let index = start; index <= end; index += 1) {
        const entry = entries[index];
        if (!entry || entry.tile.hidden) continue;
        entry.check.checked = active;
        entry.activate(active);
      }
      update();
    }

    function populate() {
      const requestPreview =
        options.previews && typeof IntersectionObserver === "function"
          ? lazyPreviews(options.previews)
          : null;
      for (const [position, item] of source.entries()) {
        const index = position + 1;
        const label = item.handler
          ? `${index} · ${options.names?.get(String(item.key)) || fileNameOf(String(item.key), item.handler, index)}`
          : i18n.t("selection.pending", "To open in the viewer: {count}").replace("{count}", "1");
        const activate = (/** @type {boolean} */ active) => {
          if (!item.handler) {
            const node = /** @type {Element} */ (item.key);
            if (active) included.add(node);
            else included.delete(node);
            return;
          }
          const url = String(item.key);
          if (active) chosen.set(url, item.handler);
          else chosen.delete(url);
        };
        const tile = createElement("label", {
          className: "tel-review-tile",
          title: label,
          attributes: { "data-kind": item.kind },
        });
        const thumb = createElement("span", {
          className: "tel-review-thumb",
          attributes: { "aria-hidden": "true" },
        });
        const preview = previewOf(item.node);
        if (preview) {
          thumb.append(
            createElement("img", {
              attributes: {
                alt: "",
                src: preview,
                loading: "lazy",
                decoding: "async",
                referrerpolicy: "no-referrer",
              },
            }),
          );
        } else {
          thumb.append(
            createElement("span", { className: "tel-review-glyph", text: GLYPHS[item.kind] }),
          );
          if (typeof item.key === "string" && item.kind !== "audio")
            requestPreview?.(thumb, item.key);
        }
        const check = createElement("input", {
          type: "checkbox",
          checked: !(typeof item.key === "string" && skip.has(item.key)),
          attributes: { "data-role": "review-file", "aria-label": label },
        });
        tile.append(
          thumb,
          check,
          createElement("bdi", { className: "tel-review-caption", text: `#${index}` }),
          createElement("span", { className: "tel-review-sr", text: label }),
        );
        rows.append(tile);

        const self = entries.length;
        entries.push({ tile, check, activate, kind: item.kind });

        check.addEventListener("change", () => {
          activate(check.checked);
          update();
        });
        check.addEventListener("click", (event) => {
          if (event.shiftKey && anchor >= 0 && anchor !== self)
            applyRange(anchor, self, check.checked);
          anchor = self;
        });
        check.addEventListener("keydown", (event) => {
          if (event.key !== " " || !event.shiftKey) return;
          event.preventDefault();
          check.checked = !check.checked;
          activate(check.checked);
          if (anchor >= 0 && anchor !== self) applyRange(anchor, self, check.checked);
          anchor = self;
          update();
        });
        tile.addEventListener("pointerenter", () => spotlight.show(item.node));
        tile.addEventListener("pointerleave", spotlight.hide);
        tile.addEventListener("focusin", () => spotlight.show(item.node));
        tile.addEventListener("focusout", spotlight.hide);
      }
      applyFilter();
    }

    /** @type {HTMLButtonElement[]} */
    const chips = [];
    /** @type {[string, string, string][]} */
    const labels = [
      ["all", "selection.filter.all", "All"],
      ["photo", "selection.filter.photo", "Photos"],
      ["video", "selection.filter.video", "Videos"],
      ["audio", "selection.filter.audio", "Audio"],
      ["file", "selection.filter.file", "Files"],
      ["pending", "selection.filter.pending", "Needs opening"],
    ];
    for (const [kind, key, fallback] of labels) {
      const count = kind === "all" ? source.length : counts[/** @type {ReviewKind} */ (kind)];
      if (!count) continue;
      const chip = createElement("button", {
        type: "button",
        className: "tel-review-chip",
        text: `${i18n.t(key, fallback)} · ${count}`,
        attributes: {
          "data-role": "review-filter",
          "data-kind": kind,
          "aria-pressed": kind === "all" ? "true" : "false",
        },
      });
      chip.addEventListener("click", () => {
        current = current === kind ? "all" : kind;
        for (const other of chips)
          other.setAttribute("aria-pressed", other.dataset.kind === current ? "true" : "false");
        applyFilter();
      });
      chips.push(chip);
      filters.append(chip);
    }

    zip.addEventListener("change", update);
    details.append(summary, filters, rows, empty);
    option.append(zip, hint);
    if (total > 1) body?.append(details);
    if (total > 1 && globalThis.crypto?.subtle && typeof TextEncoder !== "undefined")
      body?.append(option);
    update();
    if (options.open && total > 1) details.open = true;
  }
  return { customize, zip, chosen, included };
}
