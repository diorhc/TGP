import { hashCode, normalizeMediaUrl } from "../pure.js";
import { getWebAActiveSlide, singleVisible, TELEGRAM_SELECTORS } from "../selectors.js";

/** @param {string[]} selectors */
export const getText = (...selectors) => {
  for (const selector of selectors) {
    const value = document.querySelector(selector)?.textContent?.trim();
    if (value) return value;
  }
  return "";
};

/** @param {Element | null | undefined} mediaElement */
export const getCandidateMediaUrl = (mediaElement) => {
  if (!(mediaElement instanceof HTMLMediaElement)) return null;

  const candidates = [
    mediaElement.currentSrc,
    mediaElement.getAttribute("src"),
    mediaElement.querySelector("source")?.getAttribute("src"),
  ];

  for (const candidate of candidates) {
    const raw = String(candidate || "").trim();
    if (!raw) continue;

    const normalized = normalizeMediaUrl(raw, location.href);
    if (normalized) return normalized;
  }

  return null;
};

/** @param {string | null | undefined} url */
export const isBlobMediaUrl = (url) => /^blob:/i.test(String(url || "").trim());

/**
 * @param {Element | null | undefined} mediaElement
 * @param {string} [resolvedUrl]
 */
export const isMseLikeVideo = (mediaElement, resolvedUrl = "") => {
  if (!(mediaElement instanceof HTMLVideoElement)) return false;
  if (isBlobMediaUrl(resolvedUrl)) return true;

  try {
    if (
      typeof MediaSource !== "undefined" &&
      mediaElement.srcObject &&
      mediaElement.srcObject instanceof MediaSource
    ) {
      return true;
    }
  } catch {}

  return false;
};

export const getActiveMediaContext = () => {
  const candidates = [
    {
      root: document.querySelector(TELEGRAM_SELECTORS.webKMediaViewer),
      videoSelector: "video",
      titleSelectors: [".media-viewer-name .peer-title"],
      metaSelectors: [".media-viewer-date"],
      prefix: "webk-media",
    },
    {
      root: getWebAActiveSlide(),
      videoSelector: "video",
      titleSelectors: [
        `${TELEGRAM_SELECTORS.webZProfileInfo} .fullName`,
        `${TELEGRAM_SELECTORS.webZMediaViewerRoot} .fullName`,
        `${TELEGRAM_SELECTORS.webZMediaViewerRoot} .Title`,
      ],
      metaSelectors: [
        TELEGRAM_SELECTORS.webZMessageMeta,
        `${TELEGRAM_SELECTORS.webZMediaViewerRoot} .subtitle`,
      ],
      prefix: "webz-media",
    },
    {
      root: document.querySelector(TELEGRAM_SELECTORS.storiesViewer),
      videoSelector: "video.media-video",
      titleSelectors: [`${TELEGRAM_SELECTORS.storiesViewer} [class*='ViewerStoryTitle']`],
      metaSelectors: [],
      prefix: "webk-story",
    },
    {
      root: document.querySelector(TELEGRAM_SELECTORS.storyViewer),
      videoSelector: "video",
      titleSelectors: [
        `${TELEGRAM_SELECTORS.storyViewer} .fullName`,
        `${TELEGRAM_SELECTORS.storyViewer} .Title`,
      ],
      metaSelectors: [],
      prefix: "webz-story",
    },
  ];

  for (const candidate of candidates) {
    const video = /** @type {HTMLVideoElement | null | undefined} */ (
      singleVisible(candidate.root, candidate.videoSelector)
    );
    if (!video) continue;
    const sourceUrl = getCandidateMediaUrl(video) || video.currentSrc || video.src;
    if (!sourceUrl) continue;
    const title = getText(...candidate.titleSelectors);
    const meta = getText(...candidate.metaSelectors);
    const stableId =
      video.closest("[data-message-id],[data-mid]")?.getAttribute("data-message-id") ||
      video.closest("[data-mid]")?.getAttribute("data-mid");
    const storageSource = [
      candidate.prefix,
      title,
      meta,
      location.hash,
      stableId || sourceUrl,
    ].join("|");
    return {
      video,
      key: `${candidate.prefix}:${hashCode(storageSource).toString(36)}`,
    };
  }

  const fallbackVideos = [
    {
      selector: `${TELEGRAM_SELECTORS.webKMediaViewer} video`,
      prefix: "webk-fallback",
    },
    {
      selector: `${TELEGRAM_SELECTORS.webZMediaViewerRoot} video`,
      prefix: "webz-fallback",
    },
    {
      selector: `${TELEGRAM_SELECTORS.storiesViewer} video`,
      prefix: "story-fallback",
    },
    {
      selector: `${TELEGRAM_SELECTORS.storyViewer} video`,
      prefix: "story-fallback-z",
    },
  ];

  for (const fallback of fallbackVideos) {
    if (
      fallback.prefix === "webz-fallback" &&
      document.querySelector(
        "#MediaViewer .MediaViewerSlide, #MediaViewer .MediaViewerSlide--active",
      )
    )
      continue;
    const video = singleVisible(document, fallback.selector);
    if (!(video instanceof HTMLVideoElement)) continue;
    const sourceUrl = video.currentSrc || video.src;
    if (!sourceUrl) continue;
    const keySource = `${fallback.prefix}:${location.pathname}:${sourceUrl}`;
    return {
      video,
      key: `${fallback.prefix}:${hashCode(keySource).toString(36)}`,
    };
  }

  return null;
};
