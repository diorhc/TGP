// Small opt-in conveniences: a cleaner interface, blurred names while screen sharing,
// a question before a sticker, GIF or voice note goes out, and message details.
import { createElement } from "../dom.js";
import { i18n } from "../i18n.js";
import { confirmNotch, showNotification } from "../notifications.js";
import { pageBridge } from "../page-bridge.js";
import { formatBytes } from "../pure.js";
import { getWebAActiveSlide, TELEGRAM_SELECTORS, visibleMediaNode } from "../selectors.js";
import { state } from "../state.js";

const STYLE_ID = "tel-extras";
const SEND_TARGETS = [
  ".emoji-dropdown .super-sticker",
  ".emoji-dropdown .gif",
  ".is-recording .btn-send",
  ".SymbolMenu .StickerButton.interactive:not(.custom-emoji)",
  ".SymbolMenu .GifButton",
  ".main-button.recording",
].join(",");
const PRIVATE = [
  ".peer-title",
  ".fullName",
  ".sender-title",
  ".Avatar",
  "avatar-element",
  ".avatar",
  ".dialog-subtitle",
  ".last-message",
  "#LeftColumn .ListItem .subtitle",
].join(",");

/** @param {number} n */
const pad = (n) => String(n).padStart(2, "0");

/** @param {number} seconds */
const exactTime = (seconds) => {
  const d = new Date(seconds * 1000);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};

export const extrasModule = (() => {
  /** @type {Element | null} the click the user has just confirmed */
  let allowed = null;
  let bound = false;

  const refreshStyles = () => {
    const { hideStories, hideReactions, streamerMode } = state.settings;
    const css = [
      hideStories
        ? '#StoryRibbon,.StoryToggler,#column-left .stories-list [class*="ListContainer"]{display:none!important}'
        : "",
      hideReactions
        ? ".bubble .reactions,.bubble reactions-element,.Message .Reactions{display:none!important}"
        : "",
      streamerMode
        ? `:is(${PRIVATE}){filter:blur(6px)!important;transition:filter .15s}:is(${PRIVATE}):hover{filter:none!important}`
        : "",
    ].join("");
    const existing = document.getElementById(STYLE_ID);
    if (!css) {
      existing?.remove();
      return;
    }
    if (existing) {
      if (existing.textContent !== css) existing.textContent = css;
      return;
    }
    document.head.append(createElement("style", { attributes: { id: STYLE_ID }, text: css }));
  };

  /** @param {MouseEvent} event */
  const guardSend = (event) => {
    if (!state.settings.confirmSend || !(event.target instanceof Element)) return;
    const target = event.target.closest(SEND_TARGETS);
    if (!target) return;
    if (allowed === target) {
      allowed = null;
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    void confirmNotch({ message: i18n.t("confirmSend.message", "Send this to the chat?") }).then(
      (accepted) => {
        if (!accepted || !target.isConnected) return;
        allowed = target;
        /** @type {HTMLElement} */ (target).click();
        allowed = null;
      },
    );
  };

  /** @param {Element} message */
  const showDetails = async (message) => {
    const mid = Number(
      message.getAttribute("data-mid") || message.getAttribute("data-message-id") || 0,
    );
    // Web K numbers channel messages from a per-channel offset of 2^32.
    const lines = [`ID ${mid % 4294967296}`];
    const stamp = Number(message.getAttribute("data-timestamp"));
    const shown = message.querySelector(".message-time,.time")?.getAttribute("title") || "";
    if (stamp > 0) lines.push(exactTime(stamp));
    else if (shown) lines.push(shown);
    const [media] = await pageBridge.resolveRefs([pageBridge.messageRef(message)]);
    if (media) {
      if (media.name) lines.push(media.name);
      const dimensions = media.width && media.height ? `${media.width}×${media.height}` : "";
      lines.push([formatBytes(media.size), media.mime, dimensions].filter(Boolean).join(" · "));
    }
    const text = lines.join("\n");
    const copy = await confirmNotch({
      message: i18n.t("details.title", "Message details"),
      details: lines,
      acceptLabel: i18n.t("details.copy", "Copy"),
    });
    if (copy)
      await navigator.clipboard?.writeText(text).catch(() => {
        showNotification(i18n.t("report.copyError", "Copy failed"), "error");
      });
  };

  /** @param {MouseEvent} event */
  const detailsClick = (event) => {
    if (!state.settings.messageDetails || !event.altKey || !(event.target instanceof Element))
      return;
    const message = event.target.closest(
      ".grouped-item[data-mid],.bubble[data-mid],.Message[data-message-id]",
    );
    if (!message) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    void showDetails(message);
  };

  /** The photo open in the viewer, or null. */
  const viewerPhoto = () => {
    const root = document.querySelector(TELEGRAM_SELECTORS.webKMediaViewer) || getWebAActiveSlide();
    if (!root) return null;
    if (Array.from(root.querySelectorAll("video")).some(visibleMediaNode)) return null;
    const photos = Array.from(root.querySelectorAll("img")).filter(
      (image) =>
        visibleMediaNode(image) &&
        image.naturalWidth > 100 &&
        !image.closest(".Avatar,.avatar,header"),
    );
    return photos.sort((a, b) => b.naturalWidth - a.naturalWidth)[0] || null;
  };

  /** @param {KeyboardEvent} event */
  const copyPhoto = (event) => {
    if (event.code !== "KeyC" || !(event.ctrlKey || event.metaKey) || event.shiftKey) return;
    if (!state.settings.enableKeyboardShortcuts || String(getSelection() || "")) return;
    if (typeof ClipboardItem !== "function") return;
    const photo = viewerPhoto();
    if (!photo) return;
    event.preventDefault();
    /** @returns {Promise<Blob>} the clipboard accepts PNG only */
    const png = async () => {
      const canvas = createElement("canvas");
      canvas.width = photo.naturalWidth;
      canvas.height = photo.naturalHeight;
      canvas.getContext("2d")?.drawImage(photo, 0, 0);
      return new Promise((resolve, reject) =>
        canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("Copy failed")))),
      );
    };
    navigator.clipboard.write([new ClipboardItem({ "image/png": png() })]).then(
      () => showNotification(i18n.t("ui.photoCopied", "Photo copied"), "success"),
      () => showNotification(i18n.t("report.copyError", "Copy failed"), "error"),
    );
  };

  const bind = () => {
    if (bound) return;
    bound = true;
    window.addEventListener("click", guardSend, true);
    window.addEventListener("click", detailsClick, true);
    document.addEventListener("keydown", copyPhoto, true);
  };

  return { bind, refreshStyles };
})();
