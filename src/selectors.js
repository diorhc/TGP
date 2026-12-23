// Semantic selector registry for Telegram WebK and WebZ with ordered fallback chains.
// Avoids brittle hashed CSS-module class names.

export const TELEGRAM_SELECTORS = Object.freeze({
  webKMediaViewer: ".media-viewer-whole",
  webZMediaViewerRoot: "#MediaViewer",
  webZActiveSlide: ".MediaViewerSlide--active",
  webZActions: "#MediaViewer .MediaViewerActions",
  webZMessageMeta: "#MediaViewer .MessageMeta",
  webZProfileInfo: "#MediaViewer .ProfileInfo",
  storiesViewer: "#stories-viewer",
  storyViewer: "#StoryViewer",
});

// Comma-separated selectors always follow DOM order, not selector priority.
/** @param {Element | null | undefined} node */
export const visibleMediaNode = (node) => {
  for (let el = node; el; el = el.parentElement) {
    const htmlEl = /** @type {HTMLElement} */ (el);
    if (
      htmlEl.hidden ||
      el.getAttribute("aria-hidden") === "true" ||
      htmlEl.style?.display === "none" ||
      htmlEl.style?.visibility === "hidden"
    )
      return false;
  }
  return Boolean(node);
};

/**
 * @param {Element | Document | null | undefined} root
 * @param {string} selector
 */
export const singleVisible = (root, selector) => {
  const nodes = Array.from(root?.querySelectorAll(selector) || []).filter(visibleMediaNode);
  return nodes.length === 1 ? nodes[0] : null;
};

export const getWebAActiveSlide = () => {
  const viewer = document.querySelector(TELEGRAM_SELECTORS.webZMediaViewerRoot);
  const active = TELEGRAM_SELECTORS.webZActiveSlide;
  return singleVisible(viewer, viewer?.querySelector(active) ? active : ".MediaViewerSlide");
};

/** @type {Record<string, readonly string[]>} */
export const SELECTOR_GROUPS = Object.freeze({
  chatRoot: ["#MiddleColumn", ".MiddleColumn", "#column-center", "main"],
  webKPinnedAudio: [".pinned-audio", "[class*='pinned-audio']"],
  webKViewerButtons: [
    ".media-viewer-whole .media-viewer-topbar .media-viewer-buttons",
    ".media-viewer-whole .media-viewer-buttons",
  ],
  webKCkinControls: [
    ".default__controls.ckin__controls .bottom-controls .right-controls",
    ".ckin__controls .right-controls",
  ],
  webZVideoControls: [".VideoPlayerControls .buttons", "[class*='VideoPlayerControls'] .buttons"],
  webZActions: ["#MediaViewer .MediaViewerActions", "#MediaViewer [class*='Actions']"],
  storyAudioOrVideo: ["#stories-viewer video", "#StoryViewer video"],
  storyContainer: [
    "#stories-viewer",
    "#StoryViewer",
    "[class*='StoryViewer']",
    "[class*='ViewerStory']",
  ],
});

/**
 * @param {string | readonly string[]} groupOrSelectors
 * @param {Document | Element | null} [root]
 */
export const queryFirst = (groupOrSelectors, root = document) => {
  const list = Array.isArray(groupOrSelectors)
    ? groupOrSelectors
    : SELECTOR_GROUPS[/** @type {string} */ (groupOrSelectors)] || [
        /** @type {string} */ (groupOrSelectors),
      ];
  for (const selector of list) {
    if (!selector) continue;
    const found = root?.querySelector?.(selector);
    if (found) return found;
  }
  return null;
};

/**
 * @param {string | readonly string[]} groupOrSelectors
 * @param {Document | Element | null} [root]
 */
export const queryAll = (groupOrSelectors, root = document) => {
  const list = Array.isArray(groupOrSelectors)
    ? groupOrSelectors
    : SELECTOR_GROUPS[/** @type {string} */ (groupOrSelectors)] || [
        /** @type {string} */ (groupOrSelectors),
      ];
  for (const selector of list) {
    if (!selector) continue;
    const nodes = root?.querySelectorAll?.(selector);
    if (nodes && nodes.length > 0) return Array.from(nodes);
  }
  return [];
};

export const getSelectorHealth = () => {
  /** @type {Record<string, { matched: boolean, selector: string | null }>} */
  const health = {};
  for (const [name, selectors] of Object.entries(SELECTOR_GROUPS)) {
    const matched = selectors.find((sel) => Boolean(document.querySelector(sel))) || null;
    health[name] = {
      matched: Boolean(matched),
      selector: matched,
    };
  }
  return health;
};
