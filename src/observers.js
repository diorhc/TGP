import { createElement, debounce, onPageExit } from "./dom.js";
import { progressFactory } from "./download/progress-ui.js";
import { notificationFactory } from "./notifications.js";
import { isPlainObject, safeJsonParse } from "./pure.js";
import {
  detectTelegramDark,
  logger,
  REFRESH_DELAY,
  state,
  storageAdapter,
  storageCache,
} from "./state.js";
import { shellTheme } from "./theme.js";
import { uiModule } from "./ui/index.js";
import { uiLauncher } from "./ui/launcher.js";
import { getActiveMediaContext } from "./ui/media-helpers.js";

export const observersModule = (() => {
  const adStylesId = "tel-ad-filter";
  const PLAYBACK_KEY = "tel_playback";
  const refreshAdBlocking = () => {
    const existing = document.getElementById(adStylesId);
    if (!state.settings.enableAdBlocking) {
      existing?.remove();
      return;
    }
    if (existing) return;
    document.head.append(
      createElement("style", {
        attributes: { id: adStylesId },
        text: `
      :is(#MiddleColumn,#column-center,#LeftColumn,#column-left) :is(
        [data-testid="sponsored-message"],[data-testid="ad-banner"],
        [data-sponsored="true"],.SponsoredMessage,.sponsored-message,.bubble.is-sponsored
      ) {display:none!important}
    `,
      }),
    );
  };

  /** @type {{ video: HTMLVideoElement, key: string, cleanup: () => void } | null} */
  let binding = null;

  const profile = {
    observerBatches: 0,
    scheduledRefreshes: 0,
    refreshes: 0,
    videoBindings: 0,
    videoCleanups: 0,
    lastRefreshAt: 0,
  };
  const nowMs = () =>
    typeof performance !== "undefined" && typeof performance.now === "function"
      ? performance.now()
      : Date.now();

  const profileApi = {
    snapshot: () => ({
      ...profile,
      activeBinding: Boolean(binding),
    }),
    reset: () => {
      profile.observerBatches = 0;
      profile.scheduledRefreshes = 0;
      profile.refreshes = 0;
      profile.videoBindings = 0;
      profile.videoCleanups = 0;
      profile.lastRefreshAt = 0;
    },
  };

  const syncVideoProgress = () => {
    const current = getActiveMediaContext();
    if (current?.key === binding?.key && current?.video === binding?.video) return;
    if (binding) {
      binding.cleanup();
      profile.videoCleanups += 1;
    }
    binding = null;
    if (!current) return;
    const video = /** @type {HTMLVideoElement} */ (current.video);
    const { key } = current;
    const store = storageCache.getProgress();
    const restore = () => {
      const time = store[key];
      if (Number.isFinite(time) && time > 0 && time < video.duration - 1 && video.currentTime < 1) {
        try {
          video.currentTime = time;
        } catch {}
      }
    };
    let last = -1;
    const persist = () => {
      if (video.ended || !Number.isFinite(video.currentTime) || video.currentTime <= 0) return;
      const second = Math.floor(video.currentTime);
      if (second === last || (!video.paused && second % 2)) return;
      last = second;
      delete store[key];
      store[key] = video.currentTime;
      const keys = Object.keys(store);
      for (let i = 0; i < keys.length - 300; i++) delete store[keys[i]];
      storageCache.setProgress(store);
    };
    const ended = () => {
      last = -1;
      delete store[key];
      storageCache.setProgress(store);
    };
    const applyPlayback = () => {
      if (!state.settings.rememberPlayback) return;
      const saved = safeJsonParse(storageAdapter.getItem(PLAYBACK_KEY) || "", null);
      if (!isPlainObject(saved)) return;
      const { volume, rate } = saved;
      if (typeof volume === "number" && volume >= 0 && volume <= 1) video.volume = volume;
      if (typeof rate === "number" && rate >= 0.25 && rate <= 4) video.playbackRate = rate;
    };
    const savePlayback = () => {
      if (!state.settings.rememberPlayback) return;
      storageAdapter.setItem(
        PLAYBACK_KEY,
        JSON.stringify({ volume: video.volume, rate: video.playbackRate }),
      );
    };
    applyPlayback();
    video.addEventListener("volumechange", savePlayback);
    video.addEventListener("ratechange", savePlayback);
    if (video.readyState >= 1) restore();
    else video.addEventListener("loadedmetadata", restore, { once: true });
    video.addEventListener("timeupdate", persist);
    video.addEventListener("pause", persist);
    video.addEventListener("ended", ended);
    binding = {
      video,
      key,
      cleanup() {
        video.removeEventListener("loadedmetadata", restore);
        video.removeEventListener("timeupdate", persist);
        video.removeEventListener("pause", persist);
        video.removeEventListener("ended", ended);
        video.removeEventListener("volumechange", savePlayback);
        video.removeEventListener("ratechange", savePlayback);
      },
    };
    profile.videoBindings += 1;
  };

  const bind = () => {
    /** @type {ReturnType<typeof setTimeout> | null} */
    let timer = null;
    let disposed = false;

    const refresh = () => {
      timer = null;
      if (disposed || typeof document === "undefined" || !document.body || document.hidden) return;
      profile.refreshes += 1;
      profile.lastRefreshAt = Math.round(nowMs());

      uiModule.refresh();
      syncVideoProgress();
    };
    const schedule = () => {
      if (disposed || typeof document === "undefined" || document.hidden) return;
      if (timer === null) {
        profile.scheduledRefreshes += 1;
        timer = setTimeout(refresh, REFRESH_DELAY);
      }
    };

    const ownHost = "#tel-plus-root,#tel-plus-fs-root";
    const relevant =
      ".media-viewer-whole,#MediaViewer,#stories-viewer,#StoryViewer,.pinned-audio,#MiddleColumn,#column-center,.Message,.message-list-item,.bubble,.album-item,.grouped-item,.AlbumItem,.media-item,[data-message-id],[data-mid],[data-album-item],.is-selected,.selected,video,audio,img,source,audio-element,.tel-download";
    const observer = new MutationObserver((records) => {
      if (disposed) return;
      profile.observerBatches += 1;
      if (timer !== null) return;
      for (const mutation of records) {
        const target = /** @type {Element | null} */ (mutation.target);
        if (target?.closest?.(ownHost)) continue;
        if (mutation.type === "attributes") {
          if (
            target?.matches?.(relevant) ||
            target?.closest?.(
              "#MediaViewer,.media-viewer-whole,#StoryViewer,#stories-viewer,.pinned-audio,.Message,.bubble,.message-list-item,[data-message-id],[data-mid]",
            )
          ) {
            schedule();
            return;
          }
        } else if (
          target?.closest?.(
            ".media-viewer-whole,#MediaViewer,#stories-viewer,#StoryViewer,.pinned-audio",
          ) ||
          // An edited message changes in place; only the filters care about its text.
          (state.settings.messageFilters && target?.closest?.(".bubble,.Message")) ||
          [...mutation.addedNodes, ...mutation.removedNodes].some(
            (n) =>
              n instanceof Element &&
              n.id !== "tel-plus-root" &&
              n.id !== "tel-plus-fs-root" &&
              Boolean(n.matches(relevant) || n.querySelector(relevant)),
          )
        ) {
          schedule();
          return;
        }
      }
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        "class",
        "src",
        "data-mid",
        "aria-checked",
        "aria-selected",
        "data-full-src",
        "data-file-id",
        "data-document-id",
        "data-album-item",
        "aria-hidden",
        "hidden",
        "data-message-id",
        "checked",
        "data-peer-id",
      ],
    });

    let lastAccent = shellTheme.detectAccent();
    const handleThemeChange = debounce(() => {
      if (disposed || typeof document === "undefined") return;
      const nextTheme = detectTelegramDark();
      const nextAccent = shellTheme.computeAccent();
      if (nextTheme === state.themeIsDark && nextAccent === lastAccent) return;

      state.themeIsDark = nextTheme;
      lastAccent = nextAccent;
      shellTheme.invalidateAccent();
      shellTheme.sync();
      uiLauncher.refresh();
      notificationFactory.refreshTheme();
      progressFactory.refreshTheme();
      logger.info(`Theme/accent updated: ${state.themeIsDark ? "dark" : "light"} (${nextAccent})`);
    }, 150);

    const themeObserver = new MutationObserver(handleThemeChange);
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style"],
    });

    themeObserver.observe(document.body, { attributes: true, attributeFilter: ["class", "style"] });
    handleThemeChange();
    const events = ["popstate", "hashchange", "pageshow"];
    for (const type of events) window.addEventListener(type, schedule);
    document.addEventListener("visibilitychange", schedule);
    document.addEventListener("loadedmetadata", schedule, true);
    document.addEventListener("change", schedule, true);

    onPageExit(() => {
      disposed = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      observer.disconnect();
      themeObserver.disconnect();
      binding?.cleanup();
      binding = null;
      for (const type of events) window.removeEventListener(type, schedule);
      document.removeEventListener("visibilitychange", schedule);
      document.removeEventListener("loadedmetadata", schedule, true);
      document.removeEventListener("change", schedule, true);
    });

    refreshAdBlocking();
    syncVideoProgress();
    if (typeof window !== "undefined") window.__TEL_PROFILE__ = profileApi;
  };

  return { bind, refreshAdBlocking };
})();
