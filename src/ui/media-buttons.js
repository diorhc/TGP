import { createDownloadIcon, createElement, onPageExit, openInNewTab } from "../dom.js";
import { downloadsModule } from "../download/index.js";
import { i18n } from "../i18n.js";
import { showNotificationIfEnabled } from "../notifications.js";
import { pageBridge, suggestedName } from "../page-bridge.js";
import { isValidMimeType } from "../pure.js";
import { getWebAActiveSlide, queryFirst, singleVisible, visibleMediaNode } from "../selectors.js";
import { logger, state } from "../state.js";
import { getCandidateMediaUrl, isBlobMediaUrl, isMseLikeVideo } from "./media-helpers.js";

export const uiMediaButtons = (() => {
  const downloadLabel = () => i18n.t("ui.download", "Download");
  /** @type {Record<string, string>} */
  const WEBK_BUTTON_VARIANTS = Object.freeze({
    pinned: "btn-icon tgico-download tel-download-pinned",
    row: "btn-icon tgico-download tel-download tel-download-row",
    story: "btn-icon rp tel-download tel-download-story",
    ckin: "btn-icon default__button tgico-download tel-download tel-download-ckin",
    media: "btn-icon tgico-download tel-download tel-download-media",
  });
  /** @type {Record<string, string>} */
  const WEBZ_BUTTON_VARIANTS = Object.freeze({
    story: "Button tiny translucent-white round tel-download tel-download-webz-story",
    media: "Button smaller translucent-white round tel-download tel-download-webz-media",
    video: "Button smaller translucent-white round tel-download tel-download-webz-video",
  });

  /**
   * @param {Element | null | undefined} element
   * @param {string | null | undefined} url
   */
  const resolveMediaButtonTitle = (element, url) =>
    isMseLikeVideo(element, url || "")
      ? i18n.t("ui.stream", "Download · Shift + click to capture up to 12 s")
      : downloadLabel();

  /** @param {Element | null | undefined} root */
  const openSourceMessage = (root) => {
    const selector = ".media-viewer-date a[href],.MessageMeta a[href],a[data-message-link]";
    for (const anchor of root?.querySelectorAll(selector) || []) {
      try {
        const target = new URL(/** @type {HTMLAnchorElement} */ (anchor).href, location.href);
        if (
          target.protocol === "https:" &&
          !target.username &&
          !target.password &&
          (target.origin === location.origin || ["t.me", "telegram.me"].includes(target.hostname))
        ) {
          return openInNewTab(target.href);
        }
      } catch {}
    }
    showNotificationIfEnabled(
      i18n.t("notification.streamBlobUnsupported", "No complete media file available."),
      "error",
    );
    return false;
  };

  /** @param {string} url */
  const hasVideoFile = async (url) => {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout?.(5000) });
      const valid = response.ok && isValidMimeType(response.headers.get("content-type"), "video");
      await response.body?.cancel();
      return valid;
    } catch {
      return false;
    }
  };

  /**
   * @param {{
   *   videoElement: Element,
   *   contextRoot: Element | null,
   *   clickEvent?: MouseEvent,
   *   isCurrent?: () => boolean,
   * }} params
   * @returns {Promise<unknown>}
   */
  const handleVideoAction = async ({
    videoElement,
    contextRoot,
    clickEvent,
    isCurrent = () => true,
  }) => {
    const videoUrl = getCandidateMediaUrl(videoElement);
    if (!videoUrl) return openSourceMessage(contextRoot);

    if (isMseLikeVideo(videoElement, videoUrl)) {
      const available =
        !clickEvent?.shiftKey && isBlobMediaUrl(videoUrl) && (await hasVideoFile(videoUrl));
      const current = () =>
        videoElement.isConnected && getCandidateMediaUrl(videoElement) === videoUrl && isCurrent();
      if (!current()) return undefined;
      if (available) {
        return downloadsModule.downloadVideo(videoUrl);
      }

      const captureEnabled = Boolean(state?.settings?.enableExperimentalStreamCapture);
      const shouldCapture = Boolean(clickEvent?.shiftKey) || captureEnabled;
      if (shouldCapture) {
        const captured = await downloadsModule.captureStreamedVideo(
          /** @type {HTMLVideoElement} */ (videoElement),
          {
            maxDurationMs: 12000,
            isCurrent: current,
          },
        );
        if (captured) {
          showNotificationIfEnabled(
            i18n.t(
              "notification.streamCaptureSaved",
              "Stream fragment was captured and saved (experimental).",
            ),
            "success",
          );
          return undefined;
        }
      }

      if (current()) openSourceMessage(contextRoot);
      return undefined;
    }

    return downloadsModule.downloadVideo(videoUrl);
  };

  /** @param {string} url */
  const downloadVisualByUrl = (url) => downloadsModule.downloadImage(url);

  /**
   * @param {string} label
   * @param {() => unknown} handler
   */
  const safeInvokeButtonAction = (label, handler) => {
    /** @param {unknown} error */
    const handleError = (error) => {
      const errMsg =
        error && typeof error === "object" && "message" in error
          ? String(error.message)
          : String(error);
      logger.error(`${label}: ${errMsg}`);
      const message = i18n.t("notification.downloadFailed", "Download failed");
      showNotificationIfEnabled(`${message}${errMsg ? `: ${errMsg}` : ""}`, "error");
    };

    try {
      const maybePromise = /** @type {Promise<unknown> | null | undefined} */ (handler());
      if (maybePromise && typeof maybePromise.then === "function") {
        maybePromise.catch(handleError);
      }
    } catch (error) {
      handleError(error);
    }
  };

  /**
   * @param {{ variant: string, title: string, onClick: (event: MouseEvent) => unknown }} params
   */
  const createWebZActionButton = ({ variant, title, onClick }) => {
    const button = createElement("button", {
      className: WEBZ_BUTTON_VARIANTS[variant] || WEBZ_BUTTON_VARIANTS.media,
      type: "button",
      title,
      ariaLabel: title,
    });
    button.appendChild(createElement("i", { className: "icon icon-download" }));
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      safeInvokeButtonAction(title, () => onClick(event));
    });
    return button;
  };

  /**
   * @param {{ variant: string, title: string, onClick: (event: MouseEvent) => unknown, extras?: Node[] }} params
   */
  const createWebKActionButton = ({ variant, title, onClick, extras = [] }) => {
    const button = createElement("button", {
      className: WEBK_BUTTON_VARIANTS[variant] || WEBK_BUTTON_VARIANTS.media,
      type: "button",
      title,
      ariaLabel: title,
    });
    button.replaceChildren(createDownloadIcon());
    for (const node of extras) if (node instanceof HTMLElement) button.appendChild(node);
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      safeInvokeButtonAction(title, () => onClick(event));
    });
    return button;
  };

  /**
   * Resolve the file of the message that owns `node` through the page bridge and
   * queue it under Telegram's own name, or a kind-and-time name when it has none.
   * @param {Element} node
   */
  const downloadMessageFile = async (node) => {
    const [media] = await pageBridge.resolve([node]);
    if (!media)
      throw new Error(i18n.t("selection.prepareFailed", "Could not resolve any attachment"));
    const name = suggestedName(media) || undefined;
    return downloadsModule[media.handler](media.url, { name });
  };

  // Web K renders voice notes and music as .row.audio without a file URL; give
  // each one a small download button next to its duration.
  const injectWebKAudioRowButtons = () => {
    if (!pageBridge.supported()) return;
    const rows = document.querySelectorAll(
      "#column-center .bubble .row.audio[data-mid][data-peer-id]",
    );
    for (const row of rows) {
      if (row.closest(".reply,.quoted-text")) continue;
      const host = row.querySelector(".audio-subtitle") || row;
      if (host.querySelector(":scope > .tel-download-row")) continue;
      const button = createWebKActionButton({
        variant: "row",
        title: downloadLabel(),
        onClick: () => downloadMessageFile(row),
      });
      Object.assign(button.style, {
        width: "24px",
        height: "24px",
        padding: "0",
        marginInlineStart: "6px",
        fontSize: "18px",
        verticalAlign: "middle",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
      });
      host.append(button);
    }
  };

  const injectPinnedAudioButton = () => {
    const pinnedAudio = queryFirst("webKPinnedAudio");
    const utils = pinnedAudio?.querySelector(".pinned-container-wrapper-utils");
    const dataMid = pinnedAudio?.getAttribute("data-mid");
    if (!utils || !dataMid) {
      utils?.querySelector(".tel-download-pinned")?.remove();
      return;
    }
    // Current Web K no longer renders <audio-element>; the bridge reads the
    // playing message directly.
    if (pageBridge.supported() && pinnedAudio?.hasAttribute("data-peer-id")) {
      if (!utils.querySelector(".tel-download-pinned"))
        utils.appendChild(
          createWebKActionButton({
            variant: "pinned",
            title: downloadLabel(),
            onClick: () => downloadMessageFile(pinnedAudio),
          }),
        );
      return;
    }

    const currentMedia = () => {
      const peer = pinnedAudio.getAttribute("data-peer-id");
      const mid = pinnedAudio.getAttribute("data-mid");
      if (!mid) return null;
      const matches = Array.from(document.querySelectorAll("audio-element")).filter(
        (item) =>
          item.getAttribute("data-mid") === mid &&
          (!peer || item.getAttribute("data-peer-id") === peer),
      );
      return matches.length === 1
        ? /** @type {Element & {audio?: HTMLMediaElement}} */ (matches[0]).audio
        : null;
    };
    const existing = utils.querySelector(".tel-download-pinned");
    if (!getCandidateMediaUrl(currentMedia())) {
      existing?.remove();
      return;
    }
    if (existing instanceof HTMLElement) {
      existing.title = downloadLabel();
      existing.setAttribute("aria-label", existing.title);
      return;
    }
    utils.appendChild(
      createWebKActionButton({
        variant: "pinned",
        title: downloadLabel(),
        onClick: () => {
          const media = currentMedia();
          const link = getCandidateMediaUrl(media);
          if (!link) throw new Error("No audio source");
          return media instanceof HTMLAudioElement
            ? downloadsModule.downloadAudio(link)
            : downloadsModule.downloadVideo(link);
        },
      }),
    );
  };

  const injectWebKStoriesButton = () => {
    const stories = document.getElementById("stories-viewer");
    const header =
      stories?.querySelector("[class*='StoryHeaderRight']") || stories?.querySelector("header");
    if (!header) return;
    const existing = header.querySelector(".tel-download-story");

    const ripple = createElement("div", { className: "c-ripple" });
    const storyVideo = singleVisible(stories, "video.media-video");
    const storyVideoUrl = getCandidateMediaUrl(storyVideo);
    const title = resolveMediaButtonTitle(storyVideo, storyVideoUrl);
    if (existing) {
      /** @type {HTMLElement} */ (existing).title = title;
      existing.setAttribute("aria-label", title);
      return;
    }
    const button = createWebKActionButton({
      variant: "story",
      title,
      extras: [ripple],
      onClick: (event) => {
        const video = singleVisible(stories, "video.media-video");
        if (video) {
          return handleVideoAction({
            videoElement: video,
            contextRoot: stories,
            clickEvent: event,
          });
        }
        const imageUrl = /** @type {HTMLImageElement | null} */ (
          singleVisible(stories, "img.media-photo:not(.thumbnail)")
        )?.src;
        if (imageUrl) return downloadVisualByUrl(imageUrl);
        return undefined;
      },
    });
    header.prepend(button);
  };

  const injectWebZStoriesButton = () => {
    const stories = document.getElementById("StoryViewer");
    const header =
      stories?.querySelector(".DropdownMenu")?.parentElement ||
      stories?.querySelector("header, [class*='Header']");
    if (!header) return;
    const existing = header.querySelector(".tel-download-webz-story");

    const storyVideo = singleVisible(stories, "video");
    const storyVideoUrl = getCandidateMediaUrl(storyVideo);
    const title = resolveMediaButtonTitle(storyVideo, storyVideoUrl);
    if (existing) {
      /** @type {HTMLElement} */ (existing).title = title;
      existing.setAttribute("aria-label", title);
      return;
    }

    const button = createWebZActionButton({
      variant: "story",
      title,
      onClick: (event) => {
        const video = singleVisible(stories, "video");
        if (video) {
          return handleVideoAction({
            videoElement: video,
            contextRoot: stories,
            clickEvent: event,
          });
        }
        const images = Array.from(
          stories?.querySelectorAll("img:not(.avatar):not(.thumbnail)") || [],
        ).filter((img) => visibleMediaNode(img) && !img.closest(".Avatar,header"));
        const imageUrl = /** @type {HTMLImageElement | undefined} */ (
          images.length === 1 ? images[0] : undefined
        )?.src;
        if (imageUrl) return downloadVisualByUrl(imageUrl);
        return undefined;
      },
    });
    header.prepend(button);
  };

  const currentK = () =>
    singleVisible(document, ".media-viewer-whole .media-viewer-movers .media-viewer-aspecter");
  const currentA = getWebAActiveSlide;
  /** @param {Element | null | undefined} root */
  const viewerImage = (root) => {
    const content = root?.querySelector(".MediaViewerContent") || root;
    const selector = "img:not(.thumbnail,.avatar,.emoji,.preview,.poster,.blurred,.spoiler)";
    return /** @type {HTMLImageElement | null} */ (singleVisible(content, selector));
  };

  /**
   * @param {() => Element | null} getRoot
   * @returns {(event: MouseEvent) => unknown}
   */
  const actionFor = (getRoot) => (event) => {
    const root = getRoot();
    if (!root) throw new Error(i18n.t("notification.downloadFailed", "Download failed"));
    const video = singleVisible(root, "video");
    if (video) {
      return handleVideoAction({
        videoElement: video,
        contextRoot: root.closest("#MediaViewer,.media-viewer-whole") || root,
        isCurrent: () => getRoot() === root,
        clickEvent: event,
      });
    }
    const image = viewerImage(root);
    if (image) return downloadVisualByUrl(image.dataset.fullSrc || image.currentSrc || image.src);
    throw new Error(i18n.t("notification.downloadFailed", "Download failed"));
  };

  /**
   * @param {Element | null | undefined} host
   * @param {string} selector
   * @param {(params: { variant: string, title: string, onClick: (event: MouseEvent) => unknown }) => HTMLElement} create
   * @param {string} variant
   * @param {() => Element | null} rootFn
   */
  const upsert = (host, selector, create, variant, rootFn) => {
    if (!host) return;
    const root = rootFn();
    const existing = host.querySelector(selector);
    const video = singleVisible(root, "video");
    if (!root || (!video && !viewerImage(root))) {
      existing?.remove();
      return;
    }
    const title = resolveMediaButtonTitle(video, getCandidateMediaUrl(video));
    if (existing) {
      if (/** @type {HTMLElement} */ (existing).title !== title) {
        /** @type {HTMLElement} */ (existing).title = title;
        existing.setAttribute("aria-label", title);
      }
      return;
    }
    const button = create({ variant, title, onClick: actionFor(rootFn) });
    const spacer = host.querySelector(".spacer");
    if (spacer) spacer.after(button);
    else host.prepend(button);
  };

  const injectWebKMediaViewerButton = () => {
    const buttons = queryFirst("webKViewerButtons");
    const controls = queryFirst("webKCkinControls", currentK());
    const native = buttons?.querySelector(
      "button.tgico-download:not(.tel-download),button[data-action='download']",
    );
    if (native || controls) buttons?.querySelector(".tel-download-media")?.remove();
    else upsert(buttons, ".tel-download-media", createWebKActionButton, "media", currentK);
    upsert(controls, ".tel-download-ckin", createWebKActionButton, "ckin", currentK);
  };

  const injectWebZMediaViewerButton = () => {
    const actions = queryFirst("webZActions");
    const native = Array.from(actions?.querySelectorAll("button:not(.tel-download)") || []).some(
      (btn) =>
        btn.querySelector(".icon-download") ||
        ["Download", downloadLabel()].includes(/** @type {HTMLElement} */ (btn).title),
    );
    if (native) actions?.querySelector(".tel-download-webz-media")?.remove();
    else upsert(actions, ".tel-download-webz-media", createWebZActionButton, "media", currentA);
    const controls = queryFirst("webZVideoControls", currentA());
    upsert(controls, ".tel-download-webz-video", createWebZActionButton, "video", currentA);
  };

  const NATIVE_DOWNLOAD_GLYPH = "\ue973";
  const menuMedia =
    ".attachment,.media-container,.media-photo,.media-video,.document,.row.audio,.media-round";

  /**
   * Telegram leaves "Download" out of the message menu for photos and videos of
   * chats with forbidden saving. Add it back in the menu's own look.
   * @param {HTMLElement} menu
   * @param {Element} target
   */
  const addMenuDownload = (menu, target) => {
    if (menu.querySelector(".tel-menu-download")) return;
    const items = Array.from(menu.querySelectorAll(".btn-menu-item"));
    const label = downloadLabel();
    const native = items.some(
      (item) =>
        item.querySelector(".btn-menu-item-icon")?.textContent === NATIVE_DOWNLOAD_GLYPH ||
        ["Download", label].includes(
          item.querySelector(".btn-menu-item-text")?.textContent?.trim() || "",
        ),
    );
    if (native || !items[0]) return;
    const icon = createElement("span", { className: "tgico btn-menu-item-icon" });
    icon.textContent = NATIVE_DOWNLOAD_GLYPH;
    const item = createElement("div", { className: "btn-menu-item rp-overflow tel-menu-download" });
    item.append(icon, createElement("span", { className: "btn-menu-item-text", text: label }));
    item.addEventListener("click", (event) => {
      event.stopPropagation();
      // Telegram closes its menu when the layer under it is pressed.
      const overlay = document.querySelector(".btn-menu-overlay");
      for (const type of ["mousedown", "mouseup", "click"])
        overlay?.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
      safeInvokeButtonAction(label, () => downloadMessageFile(target));
    });
    items[0].after(item);
    const overflow = menu.getBoundingClientRect().bottom - (window.innerHeight - 8);
    if (overflow > 0) menu.style.top = `${Math.max(8, menu.offsetTop - overflow)}px`;
  };

  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let menuTimer;
  /** @param {MouseEvent} event */
  const onMessageMenu = (event) => {
    clearTimeout(menuTimer);
    if (!pageBridge.supported() || !(event.target instanceof Element)) return;
    const message = event.target.closest("#column-center .bubble[data-mid]");
    if (!message) return;
    const target = event.target.closest(".grouped-item[data-mid]") || message;
    const hasFile = Array.from(target.querySelectorAll(menuMedia)).some(
      (node) => !node.closest(".reply,.quoted-text,.webpage,.web"),
    );
    if (!hasFile) return;
    // Telegram builds the menu after it has read the message.
    // A menu from the previous click may still be fading out: wait for the new one.
    const previous = document.getElementById("bubble-contextmenu");
    const started = Date.now();
    const look = () => {
      const waited = Date.now() - started;
      const menu = Array.from(document.querySelectorAll("#bubble-contextmenu")).find(
        (node) => node !== previous || (waited > 600 && node.matches(".active")),
      );
      if (menu instanceof HTMLElement && menu.querySelector(".btn-menu-item"))
        addMenuDownload(menu, target);
      else if (waited < 3000) menuTimer = setTimeout(look, 30);
    };
    menuTimer = setTimeout(look, 0);
  };

  return {
    bind() {
      document.addEventListener("contextmenu", onMessageMenu, true);
      onPageExit(() => {
        clearTimeout(menuTimer);
        document.removeEventListener("contextmenu", onMessageMenu, true);
      });
    },
    refresh() {
      injectPinnedAudioButton();
      injectWebKAudioRowButtons();
      injectWebKStoriesButton();
      injectWebZStoriesButton();
      injectWebKMediaViewerButton();
      injectWebZMediaViewerButton();
    },
  };
})();
