import { createConcaveWing, createElement, onPageExit } from "../dom.js";
import { i18n } from "../i18n.js";
import { showNotificationIfEnabled } from "../notifications.js";
import { normalizeSettings } from "../pure.js";
import { settingsModule } from "../settings/panel.js";
import { appendToShell, queryShell } from "../shadow-host.js";
import { saveSettings, state } from "../state.js";
import { shellTheme } from "../theme.js";
import { chatMedia } from "./chat-media.js";

export const uiLauncher = (() => {
  const settingsLabel = () => i18n.t("settings.title", "Settings");
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let hoverOpenTimer;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let hoverCloseTimer;
  let pointerDown = false;
  /** @type {HTMLSpanElement | null} */
  let quickHeaderLabel = null;
  /** @type {(() => void) | null} */
  let onAdBlockChange = null;
  let onboardingShownThisSession = false;

  /** @type {Array<{ key: keyof TelSettings, titleKey: string, fallback: string, paths: Array<{ d: string, fill: string }> }>} */
  const QUICK_TOGGLES = [
    {
      key: "enableNotifications",
      titleKey: "settings.notifications.title",
      fallback: "Notifications",
      paths: [
        { d: "M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9", fill: "none" },
        { d: "M13.73 21a2 2 0 0 1-3.46 0", fill: "none" },
      ],
    },
    {
      key: "enableKeyboardShortcuts",
      titleKey: "settings.keyboard.title",
      fallback: "Keyboard shortcuts",
      paths: [
        {
          d: "M4 6h16a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z",
          fill: "none",
        },
        { d: "M6 10h.01M10 10h.01M14 10h.01M18 10h.01M8 14h8", fill: "none" },
      ],
    },
    {
      key: "enableAdBlocking",
      titleKey: "settings.adblock.title",
      fallback: "Ad blocking",
      paths: [{ d: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z", fill: "none" }],
    },
    {
      key: "enableExperimentalStreamCapture",
      titleKey: "settings.streamCapture.title",
      fallback: "Stream capture",
      paths: [
        { d: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", fill: "none" },
        { d: "M10 8l6 4-6 4V8z", fill: "none" },
      ],
    },
  ];

  /** @param {Array<{ d: string, fill?: string }>} paths */
  const makeSvgIcon = (paths) => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    paths.forEach((def) => {
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", def.d);
      path.setAttribute("fill", def.fill || "none");
      path.setAttribute("stroke", "currentColor");
      path.setAttribute("stroke-width", "2");
      path.setAttribute("stroke-linecap", "round");
      path.setAttribute("stroke-linejoin", "round");
      svg.appendChild(path);
    });
    return svg;
  };

  const markOnboardingSeen = () => {
    if (state.settings.hasSeenOnboarding) return;
    state.settings = normalizeSettings({
      ...state.settings,
      hasSeenOnboarding: true,
    });
    saveSettings(state.settings);
    queryShell("#tel-settings-launcher")?.classList.remove("is-onboarding-pulse");
  };

  const syncQuickDrawerState = () => {
    const drawer = queryShell("#tel-edge-quick-drawer");
    if (!drawer) return;
    shellTheme.applyTo(drawer);
    drawer.querySelectorAll("[data-quick-key]").forEach((btn) => {
      const key = /** @type {keyof TelSettings | null} */ (btn.getAttribute("data-quick-key"));
      const def = QUICK_TOGGLES.find((item) => item.key === key);
      const active = key ? Boolean(state.settings[key]) : false;
      btn.setAttribute("aria-checked", String(active));
      if (def) {
        const label = i18n.t(def.titleKey, def.fallback);
        btn.setAttribute("aria-label", label);
        btn.setAttribute("title", label);
        const textNode = btn.querySelector(".tel-island-label");
        if (textNode) textNode.textContent = label;
      }
    });
    if (quickHeaderLabel) {
      quickHeaderLabel.textContent = i18n.t("settings.quick.title", "Quick controls");
    }
    const mediaBtn = drawer.querySelector('[data-role="open-media-manager"]');
    if (mediaBtn) mediaBtn.textContent = i18n.t("manager.open", "Media of this chat");
    const expandBtn = drawer.querySelector(".tel-quick-expand-btn:not([data-role])");
    if (expandBtn) {
      expandBtn.textContent = i18n.t("settings.quick.expand", "All settings");
    }
  };

  const ensureQuickDrawer = () => {
    let drawer = queryShell("#tel-edge-quick-drawer");
    if (drawer) {
      syncQuickDrawerState();
      return drawer;
    }

    drawer = createElement("div", {
      attributes: {
        id: "tel-edge-quick-drawer",
        "data-open": "false",
      },
    });
    const body = createElement("div", { className: "tel-quick-body" });
    body.append(createConcaveWing("tel-wing-top"), createConcaveWing("tel-wing-bottom"));

    const header = createElement("div", { className: "tel-quick-header" });
    quickHeaderLabel = createElement("span", {
      text: i18n.t("settings.quick.title", "Quick controls"),
    });
    header.append(quickHeaderLabel, createElement("span", { className: "tel-quick-dot" }));

    const convexRow = createElement("div", { className: "tel-quick-convex" });
    const islandCol = createElement("div", { className: "tel-quick-island" });

    /** @param {(typeof QUICK_TOGGLES)[number]} item */
    const toggleQuickSetting = (item) => {
      markOnboardingSeen();
      const next = normalizeSettings({
        ...state.settings,
        [item.key]: !state.settings[item.key],
      });
      state.settings = next;
      saveSettings(state.settings);
      onAdBlockChange?.();
      syncQuickDrawerState();
      if (quickHeaderLabel) {
        const label = i18n.t(item.titleKey, item.fallback);
        const stateLabel = state.settings[item.key]
          ? i18n.t("settings.state.on", "ON")
          : i18n.t("settings.state.off", "OFF");
        quickHeaderLabel.textContent = `${label}: ${stateLabel}`;
      }
    };

    QUICK_TOGGLES.forEach((item) => {
      const label = i18n.t(item.titleKey, item.fallback);
      const vpill = createElement("button", {
        type: "button",
        className: "tel-vpill",
        role: "switch",
        ariaLabel: label,
        title: label,
        attributes: {
          "data-quick-key": item.key,
          "aria-checked": String(Boolean(state.settings[item.key])),
        },
      });
      const fill = createElement("span", { className: "tel-vpill-fill" });
      fill.append(makeSvgIcon(item.paths));
      vpill.append(fill);
      vpill.addEventListener("mouseenter", () => {
        if (quickHeaderLabel) {
          quickHeaderLabel.textContent = i18n.t(item.titleKey, item.fallback);
        }
      });
      vpill.addEventListener("click", () => toggleQuickSetting(item));
      convexRow.append(vpill);

      const chip = createElement("button", {
        type: "button",
        className: "tel-island-chip",
        role: "switch",
        ariaLabel: label,
        attributes: {
          "data-quick-key": item.key,
          "aria-checked": String(Boolean(state.settings[item.key])),
        },
      });
      const iconWrap = createElement("span", {
        className: "tel-island-icon",
        attributes: { "aria-hidden": "true" },
      });
      iconWrap.append(makeSvgIcon(item.paths));
      chip.append(
        iconWrap,
        createElement("span", { className: "tel-island-label", text: label }),
        createElement("span", {
          className: "tel-island-dot",
          attributes: { "aria-hidden": "true" },
        }),
      );
      chip.addEventListener("click", () => toggleQuickSetting(item));
      islandCol.append(chip);
    });

    const expandBtn = createElement("button", {
      type: "button",
      className: "tel-quick-expand-btn",
      text: i18n.t("settings.quick.expand", "All settings"),
    });
    expandBtn.addEventListener("click", () => {
      hideQuickDrawer();
      settingsModule.show();
    });

    const mediaBtn = createElement("button", {
      type: "button",
      className: "tel-quick-expand-btn",
      text: i18n.t("manager.open", "Media of this chat"),
      attributes: { "data-role": "open-media-manager" },
    });
    mediaBtn.addEventListener("click", () => {
      hideQuickDrawer();
      void chatMedia.run();
    });

    body.append(header, convexRow, islandCol, mediaBtn, expandBtn);
    drawer.append(body);

    drawer.addEventListener("mouseenter", () => clearTimeout(hoverCloseTimer));
    drawer.addEventListener("mouseleave", scheduleHideQuickDrawer);

    shellTheme.applyTo(drawer);
    appendToShell(drawer);
    return drawer;
  };

  const openQuickDrawer = () => {
    if (queryShell("#tel-settings-overlay")) return;
    markOnboardingSeen();
    const drawer = ensureQuickDrawer();
    drawer.setAttribute("data-open", "true");
    const launcher = queryShell("#tel-settings-launcher");
    launcher?.classList.add("is-hidden");
    launcher?.setAttribute("aria-expanded", "true");
  };

  const hideQuickDrawer = () => {
    clearTimeout(hoverOpenTimer);
    clearTimeout(hoverCloseTimer);
    const drawer = queryShell("#tel-edge-quick-drawer");
    if (drawer) drawer.setAttribute("data-open", "false");
    const launcher = queryShell("#tel-settings-launcher");
    launcher?.classList.remove("is-hidden");
    launcher?.setAttribute("aria-expanded", "false");
  };

  const toggleQuickDrawer = () => {
    const drawer = queryShell("#tel-edge-quick-drawer");
    if (drawer?.getAttribute("data-open") === "true") {
      hideQuickDrawer();
    } else {
      openQuickDrawer();
    }
  };

  const scheduleOpenQuickDrawer = () => {
    if (pointerDown || queryShell("#tel-settings-overlay")) return;
    clearTimeout(hoverCloseTimer);
    clearTimeout(hoverOpenTimer);
    hoverOpenTimer = setTimeout(() => {
      if (!pointerDown) openQuickDrawer();
    }, 140);
  };

  const scheduleHideQuickDrawer = () => {
    clearTimeout(hoverOpenTimer);
    clearTimeout(hoverCloseTimer);
    hoverCloseTimer = setTimeout(hideQuickDrawer, 350);
  };

  const onMouseDown = () => {
    pointerDown = true;
    clearTimeout(hoverOpenTimer);
  };
  const onMouseUp = () => {
    pointerDown = false;
  };
  window.addEventListener("mousedown", onMouseDown);
  window.addEventListener("mouseup", onMouseUp);
  window.addEventListener("blur", onMouseUp);
  onPageExit(() => {
    clearTimeout(hoverOpenTimer);
    clearTimeout(hoverCloseTimer);
    window.removeEventListener("blur", onMouseUp);
    window.removeEventListener("mousedown", onMouseDown);
    window.removeEventListener("mouseup", onMouseUp);
  });

  const ensureSettingsLauncher = () => {
    shellTheme.ensureBaseStyles();
    const existing = queryShell("#tel-settings-launcher");
    /** @type {HTMLButtonElement} */
    let launcher;
    if (existing instanceof HTMLButtonElement) {
      launcher = existing;
    } else {
      launcher = createElement("button", {
        type: "button",
        attributes: {
          id: "tel-settings-launcher",
          "aria-expanded": "false",
        },
        ariaLabel: settingsLabel(),
        title: settingsLabel(),
      });
      launcher.append(
        createElement("span", {
          className: "tel-edge-spine",
          attributes: { "aria-hidden": "true" },
        }),
      );
      launcher.addEventListener("mouseenter", scheduleOpenQuickDrawer);
      launcher.addEventListener("mouseleave", scheduleHideQuickDrawer);
      launcher.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        markOnboardingSeen();
        hideQuickDrawer();
        settingsModule.show();
      });
      appendToShell(launcher);

      if (!state.settings.hasSeenOnboarding && !onboardingShownThisSession) {
        onboardingShownThisSession = true;
        launcher.classList.add("is-onboarding-pulse");
        showNotificationIfEnabled(
          i18n.t("onboarding.hint", "Hover the right edge for quick controls"),
          "info",
          3600,
        );
      }
    }

    shellTheme.applyTo(launcher);
    shellTheme.syncBezel();
    launcher.setAttribute("aria-label", settingsLabel());
    launcher.title = settingsLabel();
    if (queryShell("#tel-edge-quick-drawer")) {
      syncQuickDrawerState();
    }
  };

  return {
    /** @param {{ onAdBlockChange?: () => void }} [options] */
    configure({ onAdBlockChange: handler } = {}) {
      onAdBlockChange = handler || onAdBlockChange;
    },
    refresh() {
      ensureSettingsLauncher();
    },
    openQuickDrawer,
    hideQuickDrawer,
    toggleQuickDrawer,
  };
})();
