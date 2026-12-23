import { createConcaveWing, createElement, onPageExit } from "../dom.js";
import { i18n } from "../i18n.js";
import { settingsModule } from "../settings/panel.js";
import { ensureFullscreenOsdHost, queryShell } from "../shadow-host.js";
import { logger, state } from "../state.js";
import { shellTheme } from "../theme.js";
import { uiLauncher } from "./launcher.js";
import { getActiveMediaContext } from "./media-helpers.js";

export const keyboardModule = (() => {
  /** @type {HTMLElement | null} */
  let feedbackNode = null;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let fadeTimer;
  const confirming = () => Boolean(queryShell('[data-role="notch-confirm"]'));
  /** @param {Event} event */
  const isEditableTarget = (event) => {
    const path = typeof event.composedPath === "function" ? event.composedPath() : [event.target];
    for (const node of path) {
      if (!(node instanceof HTMLElement)) continue;
      if (["INPUT", "TEXTAREA", "SELECT"].includes(node.tagName) || node.isContentEditable) {
        return true;
      }
    }
    return false;
  };

  /** @param {Event} event */
  const isInteractiveTarget = (event) => {
    return (event.composedPath?.() || [event.target]).some(
      (node) =>
        node instanceof Element &&
        node.matches(
          "button, a, [role=button], [role=slider], [role=switch], [contenteditable=true]",
        ),
    );
  };

  /** @param {KeyboardEvent} event */
  const isSettingsShortcut = (event) => {
    if (event.altKey) return false;
    if (event.shiftKey && event.code === "Slash") return true;
    if (event.key === "?") return true;
    if (event.ctrlKey && (event.key === "," || event.code === "Comma")) return true;
    if (event.metaKey && event.key === ",") return true;
    return false;
  };

  /** @param {KeyboardEvent} event */
  const isQuickDrawerShortcut = (event) => {
    if (event.ctrlKey || event.metaKey) return false;
    if (event.altKey && !event.shiftKey && (event.key === "," || event.code === "Comma")) {
      return true;
    }
    if (event.altKey && event.shiftKey && event.code === "KeyS") return true;
    return false;
  };

  /** @param {string} kind */
  const makeOsdIcon = (kind) => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    if (kind === "muted") {
      path.setAttribute(
        "d",
        "M16.5 12c0-1.77-1.02-3.29-2.5-4.03v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51A8.796 8.796 0 0 0 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3L3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06a8.99 8.99 0 0 0 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4L9.91 6.09 12 8.18V4z",
      );
    } else if (kind === "seek") {
      path.setAttribute("d", "M4 18l8.5-6L4 6v12zm9-12v12l8.5-6L13 6z");
    } else {
      path.setAttribute(
        "d",
        "M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02z",
      );
    }
    path.setAttribute("fill", "currentColor");
    svg.appendChild(path);
    return svg;
  };

  const ensureNode = () => {
    const host = ensureFullscreenOsdHost();
    if (feedbackNode?.isConnected) {
      if (host && feedbackNode.parentElement !== host) {
        host.appendChild(feedbackNode);
      }
      shellTheme.applyTo(feedbackNode);
      return feedbackNode;
    }

    feedbackNode = createElement("div", {
      className: "tel-video-control-notification",
      style: { opacity: "0", pointerEvents: "none" },
    });
    const body = createElement("div", { className: "tel-osd-body" });
    body.append(createConcaveWing("tel-wing-top"), createConcaveWing("tel-wing-bottom"));

    const track = createElement("div", { className: "tel-osd-track" });
    const fill = createElement("div", { className: "tel-osd-fill" });
    track.append(fill);

    const label = createElement("span", { className: "tel-osd-label" });
    body.append(track, label);
    feedbackNode.append(body);
    shellTheme.applyTo(feedbackNode);
    host?.appendChild(feedbackNode);
    return feedbackNode;
  };

  /**
   * @param {string} message
   * @param {{ percent?: number | null, kind?: string }} [options]
   */
  const showFeedback = (message, options = {}) => {
    shellTheme.ensureBaseStyles();
    const node = ensureNode();
    const track = node.querySelector(".tel-osd-track");
    const fill = node.querySelector(".tel-osd-fill");
    const label = node.querySelector(".tel-osd-label");

    const { percent = null, kind = "volume" } = options;
    if (track instanceof HTMLElement && fill instanceof HTMLElement) {
      if (typeof percent === "number" && Number.isFinite(percent)) {
        const clamped = Math.max(0, Math.min(100, Math.round(percent)));
        track.style.display = "block";
        fill.style.height = `${clamped}%`;
        fill.replaceChildren(makeOsdIcon(kind));
      } else {
        track.style.display = "none";
      }
    }
    if (label instanceof HTMLElement) {
      label.textContent = message;
    } else {
      node.textContent = message;
    }
    node.style.opacity = "1";
    node.classList.add("is-visible");
    clearTimeout(fadeTimer);
    fadeTimer = setTimeout(() => {
      node.style.opacity = "0";
      node.classList.remove("is-visible");
    }, 1500);
  };

  /** @param {HTMLVideoElement | null | undefined} video */
  const togglePictureInPicture = async (video) => {
    if (!(video instanceof HTMLVideoElement)) {
      throw new Error(i18n.t("ui.pip.unsupported", "Picture-in-Picture is not supported"));
    }

    if (document.pictureInPictureElement && document.exitPictureInPicture) {
      await document.exitPictureInPicture();
      return i18n.t("ui.pip.exited", "Exited PiP");
    }

    if (video.disablePictureInPicture) {
      try {
        video.disablePictureInPicture = false;
      } catch {}
    }

    if (typeof video.requestPictureInPicture === "function") {
      try {
        await video.requestPictureInPicture();
        return i18n.t("ui.pip.entered", "Entered PiP");
      } catch (error) {
        if (typeof video.webkitSetPresentationMode !== "function") {
          throw error;
        }
      }
    }

    if (typeof video.webkitSetPresentationMode === "function") {
      const nextMode =
        video.webkitPresentationMode === "picture-in-picture" ? "inline" : "picture-in-picture";
      video.webkitSetPresentationMode(nextMode);
      return nextMode === "inline"
        ? i18n.t("ui.pip.exited", "Exited PiP")
        : i18n.t("ui.pip.entered", "Entered PiP");
    }

    throw new Error(i18n.t("ui.pip.unsupported", "Picture-in-Picture is not supported"));
  };

  return {
    bind() {
      const syncFeedbackHost = () => {
        if (!feedbackNode) return;
        ensureNode();
      };

      /** @param {KeyboardEvent} event */
      const handleSettingsShortcut = (event) => {
        if (confirming() || event.isComposing || event.repeat || event.defaultPrevented) return;
        if (isEditableTarget(event)) return;

        if (isQuickDrawerShortcut(event)) {
          event.preventDefault();
          event.stopPropagation();
          uiLauncher.toggleQuickDrawer();
          return;
        }

        if (!isSettingsShortcut(event)) return;
        event.preventDefault();
        event.stopPropagation();
        settingsModule.show();
      };

      /** @param {KeyboardEvent} event */
      const handleSettingsClose = (event) => {
        if (confirming() || event.key !== "Escape") return;
        const panel = queryShell("#tel-settings-overlay");
        if (panel instanceof HTMLElement && panel.style.display !== "none") {
          event.preventDefault();
          event.stopPropagation();
          settingsModule.hide();
          return;
        }
        const quick = queryShell("#tel-edge-quick-drawer");
        if (quick?.getAttribute("data-open") === "true") {
          event.preventDefault();
          event.stopPropagation();
          uiLauncher.hideQuickDrawer();
        }
      };

      /** @param {KeyboardEvent} event */
      const handleVideoKeydown = (event) => {
        if (
          confirming() ||
          event.defaultPrevented ||
          event.isComposing ||
          event.ctrlKey ||
          event.metaKey ||
          event.altKey ||
          event.shiftKey ||
          queryShell("#tel-settings-overlay") ||
          isInteractiveTarget(event)
        ) {
          return;
        }
        if (
          ![
            "Space",
            "KeyM",
            "KeyP",
            "ArrowRight",
            "ArrowLeft",
            "ArrowDown",
            "ArrowUp",
            "Home",
          ].includes(event.code)
        ) {
          return;
        }
        if (event.repeat && ["Space", "KeyM", "KeyP"].includes(event.code)) return;
        if (!state.settings.enableKeyboardShortcuts) return;
        if (isEditableTarget(event)) return;

        const video = getActiveMediaContext()?.video;
        if (!video) return;

        if (
          ["ArrowRight", "ArrowLeft", "Home"].includes(event.code) &&
          !Number.isFinite(video.duration)
        ) {
          return;
        }
        switch (event.code) {
          case "Space":
            event.preventDefault();
            if (video.paused)
              void video.play().catch((error) => {
                showFeedback(error instanceof Error ? error.message : String(error));
              });
            else video.pause();
            break;
          case "ArrowRight":
            event.preventDefault();
            video.currentTime = Math.min(
              video.duration,
              video.currentTime + state.settings.seekStep,
            );
            showFeedback(`(${Math.floor(video.currentTime)}s)`, {
              percent: video.duration ? (video.currentTime / video.duration) * 100 : null,
              kind: "seek",
            });
            break;
          case "ArrowLeft":
            event.preventDefault();
            video.currentTime = Math.max(0, video.currentTime - state.settings.seekStep);
            showFeedback(`(${Math.floor(video.currentTime)}s)`, {
              percent: video.duration ? (video.currentTime / video.duration) * 100 : null,
              kind: "seek",
            });
            break;
          case "ArrowUp":
            event.preventDefault();
            video.volume = Math.min(1, video.volume + 0.1);
            showFeedback(`${Math.round(video.volume * 100)}%`, {
              percent: video.volume * 100,
              kind: video.muted ? "muted" : "volume",
            });
            break;
          case "ArrowDown":
            event.preventDefault();
            video.volume = Math.max(0, video.volume - 0.1);
            showFeedback(`${Math.round(video.volume * 100)}%`, {
              percent: video.volume * 100,
              kind: video.muted ? "muted" : "volume",
            });
            break;
          case "KeyM":
            event.preventDefault();
            video.muted = !video.muted;
            showFeedback(
              video.muted ? i18n.t("ui.muted", "Muted") : i18n.t("ui.unmuted", "Unmuted"),
              {
                percent: video.muted ? 0 : video.volume * 100,
                kind: video.muted ? "muted" : "volume",
              },
            );
            break;
          case "KeyP":
            event.preventDefault();
            togglePictureInPicture(video)
              .then((msg) => showFeedback(msg))
              .catch((error) => {
                const fallbackMessage = i18n.t(
                  "ui.pip.unsupported",
                  "Picture-in-Picture is not supported",
                );
                const errMsg =
                  error && typeof error === "object" && "message" in error
                    ? String(error.message)
                    : "";
                const message = errMsg || fallbackMessage;
                showFeedback(message);
                logger.error(message);
              });
            break;
          case "Home":
            event.preventDefault();
            video.currentTime = 0;
            showFeedback("(0s)", { percent: 0, kind: "seek" });
            break;
          default:
            return;
        }

        event.stopPropagation();
      };

      document.addEventListener("keydown", handleSettingsShortcut, true);
      document.addEventListener("keydown", handleSettingsClose, true);
      document.addEventListener("fullscreenchange", syncFeedbackHost, true);
      document.addEventListener("webkitfullscreenchange", syncFeedbackHost, true);
      document.addEventListener("keydown", handleVideoKeydown, true);

      onPageExit(() => {
        clearTimeout(fadeTimer);
        document.removeEventListener("keydown", handleSettingsShortcut, true);
        document.removeEventListener("keydown", handleSettingsClose, true);
        document.removeEventListener("fullscreenchange", syncFeedbackHost, true);
        document.removeEventListener("webkitfullscreenchange", syncFeedbackHost, true);
        document.removeEventListener("keydown", handleVideoKeydown, true);
      });
    },
  };
})();
