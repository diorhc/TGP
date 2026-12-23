import { createConcaveWing, createElement, onPageExit } from "../dom.js";
import { downloadCompatibility } from "../download/compat.js";
import { downloadsModule } from "../download/index.js";
import { progressFactory } from "../download/progress-ui.js";
import { queueManager } from "../download/queue.js";
import { i18n } from "../i18n.js";
import { notificationFactory, showNotification } from "../notifications.js";
import { pageBridge } from "../page-bridge.js";
import { normalizeSettings } from "../pure.js";
import { appendToShell, getShadowRoot, queryShell } from "../shadow-host.js";
import { saveSettings, state } from "../state.js";
import { shellTheme } from "../theme.js";
import { settingsBuilder } from "./controls.js";
import { updateModule } from "./views/about.js";
import { createAdvancedView } from "./views/advanced.js";
import { createHomeView } from "./views/home.js";
import { reportModule } from "./views/report.js";

export const settingsModule = (() => {
  /** @type {HTMLElement | null} */
  let settingsPanel = null;
  /** @type {HTMLElement | null} */
  let lastFocusedElement = null;
  /** @type {(() => void) | null} */
  let onBeforeShow = null;
  /** @type {(() => void) | null} */
  let onAfterApply = null;

  /** @type {(() => void) | null} saves edits that are still waiting for a pause in typing */
  let flushPending = null;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let leaveTimer;

  /** The panel returns into the edge it came from. @param {HTMLElement} overlay */
  const slideOut = (overlay) => {
    const shell = overlay.querySelector(".tel-settings-shell");
    if (
      !shell ||
      typeof shell.animate !== "function" ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches
    ) {
      overlay.remove();
      return;
    }
    overlay.style.pointerEvents = "none";
    overlay.animate({ opacity: [1, 0] }, { duration: 200, easing: "ease-in", fill: "forwards" });
    const side = shell.getAttribute("dir") === "rtl" ? "-100%" : "100%";
    shell.animate(
      { transform: ["translate3d(0, -50%, 0)", `translate3d(${side}, -50%, 0)`] },
      { duration: 200, easing: "ease-in", fill: "forwards" },
    );
    setTimeout(() => overlay.remove(), 200);
  };

  /**
   * Closes the panel soon after the pointer moves off it, like the quick drawer. A panel
   * opened from the keyboard waits until the pointer has been on it once.
   * @param {HTMLElement} overlay
   * @param {HTMLElement} panel
   */
  const autoHide = (overlay, panel) => {
    let entered = false;
    let pressed = false;
    let resizingUntil = 0;
    let lastPoint = "";
    /** The timer is already running; more movement must not push it back. */
    let waiting = false;
    /** @param {MouseEvent} event */
    const pointOf = (event) => `${event.clientX},${event.clientY}`;
    /** Typing, an open list, a drag or another window: closing now would get in the way. */
    const busy = () => {
      if (pressed || !document.hasFocus()) return true;
      const active = getShadowRoot()?.activeElement;
      if (!active || !panel.contains(active)) return false;
      if (active.matches('textarea, input:not([type="checkbox"], [type="file"])')) return true;
      if (!active.matches("select")) return false;
      try {
        return active.matches(":open");
      } catch {
        return true;
      }
    };
    const schedule = () => {
      clearTimeout(leaveTimer);
      waiting = true;
      leaveTimer = setTimeout(() => {
        waiting = false;
        if (overlay !== settingsPanel || panel.matches(":hover")) return;
        if (busy()) schedule();
        else hide();
      }, 450);
    };
    const stay = () => {
      waiting = false;
      clearTimeout(leaveTimer);
    };
    panel.addEventListener("mouseenter", stay);
    panel.addEventListener("mousemove", () => {
      if (Date.now() < resizingUntil) return;
      entered = true;
      stay();
    });
    // Only the area beside the panel counts: slipping past the window's edge does not close it.
    // Neither does a panel that got shorter under a resting pointer.
    overlay.addEventListener("mousemove", (event) => {
      const moved = pointOf(event) !== lastPoint;
      lastPoint = pointOf(event);
      if (!moved || !entered || event.target !== overlay || waiting) return;
      schedule();
    });
    panel.addEventListener("pointerdown", () => {
      pressed = true;
      const release = () => {
        pressed = false;
        window.removeEventListener("pointerup", release, true);
        window.removeEventListener("pointercancel", release, true);
      };
      window.addEventListener("pointerup", release, true);
      window.addEventListener("pointercancel", release, true);
    });
    /**
     * Another tab may be shorter, which leaves the pointer beside the panel although nobody
     * moved it away. The panel then stays until the pointer has been on it again.
     */
    return () => {
      entered = false;
      resizingUntil = Date.now() + 320;
      stay();
    };
  };

  const hide = () => {
    flushPending?.();
    flushPending = null;
    clearTimeout(leaveTimer);
    const overlay = settingsPanel || queryShell("#tel-settings-overlay");
    if (overlay) slideOut(/** @type {HTMLElement} */ (overlay));
    settingsPanel = null;
    shellTheme.setPreview(null);
    if (lastFocusedElement && typeof lastFocusedElement.focus === "function") {
      try {
        lastFocusedElement.focus({ preventScroll: true });
      } catch {
        lastFocusedElement.focus();
      }
    }
    lastFocusedElement = null;
  };

  const createPanel = () => {
    const t = i18n.t;
    shellTheme.ensureBaseStyles();
    let draftUiStyle = state.settings.uiStyle || "convex";
    let draftUiTheme = state.settings.uiTheme || "auto";
    let draftUiSurface = state.settings.uiSurface || "native";

    const overlay = createElement("div", {
      attributes: { id: "tel-settings-overlay" },
    });
    shellTheme.applyTo(overlay, {
      uiStyle: draftUiStyle,
      uiTheme: draftUiTheme,
      uiSurface: draftUiSurface,
    });

    const panel = createElement("div", {
      className: "tel-settings-shell",
      role: "dialog",
      ariaLabel: t("settings.title", "Settings"),
      tabIndex: -1,
      attributes: { "aria-modal": "true", dir: i18n.getLocale() === "ar" ? "rtl" : "ltr" },
    });
    const main = createElement("div", { className: "tel-settings-main" });
    main.append(createConcaveWing("tel-wing-top"), createConcaveWing("tel-wing-bottom"));

    const content = createElement("div", { className: "tel-settings-content" });

    const contentRow = createElement("div", { className: "tel-settings-content-row" });
    const sidebar = createElement("div", { className: "tel-settings-sidebar" });
    const tabIndicator = createElement("div", {
      className: "tel-tab-indicator",
      attributes: { "aria-hidden": "true" },
    });
    sidebar.append(tabIndicator);

    const viewHost = createElement("div", { className: "tel-settings-view-host tel-scroll" });

    /** @type {ReturnType<typeof setTimeout> | null} */
    let saveTimer = null;
    const commit = () => {
      if (saveTimer !== null) clearTimeout(saveTimer);
      saveTimer = null;
      autosave();
    };
    /** Every change is saved at once; text waits until typing pauses. @param {Event} [event] */
    const markDirty = (event) => {
      if (event?.type !== "input") {
        commit();
        return;
      }
      if (saveTimer !== null) clearTimeout(saveTimer);
      saveTimer = setTimeout(commit, 500);
    };
    flushPending = () => {
      if (saveTimer !== null) commit();
    };

    const syncAppearancePreview = () => {
      homeBundle.syncAppearanceButtons();
      shellTheme.setPreview({
        uiStyle: draftUiStyle,
        uiTheme: draftUiTheme,
        uiSurface: draftUiSurface,
      });
    };

    const homeBundle = createHomeView({
      t,
      markDirty,
      getDraftAppearance: () => ({
        uiStyle: draftUiStyle,
        uiTheme: draftUiTheme,
        uiSurface: draftUiSurface,
      }),
      setDraftAppearance: (next) => {
        if (next.uiStyle) draftUiStyle = next.uiStyle;
        if (next.uiTheme) {
          draftUiTheme = next.uiTheme;
          void pageBridge.setTheme(next.uiTheme);
        }
        if (next.uiSurface) draftUiSurface = next.uiSurface;
      },
      onPreviewSync: syncAppearancePreview,
    });

    const advancedBundle = createAdvancedView({
      t,
      markDirty,
      onImport: (settings) =>
        applyAndRefreshSettings(settings, {
          successMessage: t("settings.saved", "Settings saved"),
          closePanel: true,
        }),
    });

    /**
     * @param {Record<string, unknown>} nextSettings
     * @param {{ successMessage?: string, closePanel?: boolean }} [options]
     */
    const applyAndRefreshSettings = (nextSettings, options = {}) => {
      const { successMessage = "", closePanel = true } = options;
      const previousResumeCache = state.settings.enableResumeCache;
      const previousRememberNames = state.settings.rememberFileNames;
      state.settings = normalizeSettings(nextSettings);
      saveSettings(state.settings);
      i18n.setLocale(state.settings.uiLanguage);

      if (previousRememberNames && !state.settings.rememberFileNames) {
        downloadsModule.clearFileNameHistory();
      }

      if (previousResumeCache && !state.settings.enableResumeCache) {
        void downloadsModule.clearResumeCache().then((cleared) => {
          if (!cleared)
            showNotification(
              i18n.t("settings.resumeCache.unavailable", "Browser storage is unavailable"),
              "error",
            );
        });
      }

      shellTheme.setPreview(null);
      onAfterApply?.();
      queueManager.refreshConcurrency();
      progressFactory.refreshTexts();
      progressFactory.refreshTheme();
      notificationFactory.refreshTheme();

      if (state.settings.enableNotifications && successMessage) {
        showNotification(successMessage, "success");
      }

      if (closePanel) hide();
    };

    const collectAllSettings = () => ({
      ...state.settings,
      enableNotifications: /** @type {HTMLInputElement} */ (homeBundle.notifications.input).checked,
      enableKeyboardShortcuts: /** @type {HTMLInputElement} */ (homeBundle.keyboard.input).checked,
      enableAdBlocking: /** @type {HTMLInputElement} */ (homeBundle.adblock.input).checked,
      enableExperimentalStreamCapture: /** @type {HTMLInputElement} */ (
        homeBundle.streamCapture.input
      ).checked,
      enableResumeCache: /** @type {HTMLInputElement} */ (advancedBundle.resumeCache.input).checked,
      downloadLocation: /** @type {HTMLSelectElement} */ (homeBundle.downloadMode.select).value,
      maxActiveDownloads: Number(
        /** @type {HTMLSelectElement} */ (homeBundle.concurrency.select).value,
      ),
      fileNameTemplate: /** @type {HTMLInputElement} */ (homeBundle.fileNameTemplate.input).value,
      rememberFileNames: /** @type {HTMLInputElement} */ (homeBundle.rememberFileNames.input)
        .checked,
      ...advancedBundle.values(),
      uiLanguage: /** @type {HTMLSelectElement} */ (advancedBundle.language.select).value,
      uiStyle: draftUiStyle,
      uiTheme: draftUiTheme,
      uiSurface: draftUiSurface,
    });

    /** @type {HTMLElement | null} */
    let reportView = null;
    /** @param {string} viewName */
    const setView = (viewName) => {
      const prevHeight = viewHost.getBoundingClientRect?.().height || 0;
      viewHost.replaceChildren();
      const buttons = Array.from(sidebar.querySelectorAll(".tel-settings-sidebar-btn"));
      const activeIndex = Math.max(
        0,
        buttons.findIndex((node) => /** @type {HTMLElement} */ (node).dataset.view === viewName),
      );
      const isRtl = panel.getAttribute("dir") === "rtl";
      tabIndicator.style.transform = `translateX(${(isRtl ? -1 : 1) * activeIndex * 100}%)`;

      buttons.forEach((node) => {
        const el = /** @type {HTMLElement} */ (node);
        el.classList.toggle("is-active", el.dataset.view === viewName);
        el.setAttribute("aria-pressed", String(el.dataset.view === viewName));
      });

      if (viewName === "about") {
        viewHost.append(updateModule.createView({ t }));
      } else if (viewName === "report") {
        if (!reportView) reportView = reportModule.createView({ t });
        viewHost.append(reportView);
      } else {
        if (viewName === "advanced") {
          viewHost.append(advancedBundle.view);
        } else {
          viewHost.append(homeBundle.view);
          homeBundle.syncThumbs?.();
        }
      }

      if (
        prevHeight > 0 &&
        typeof viewHost.animate === "function" &&
        !window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches
      ) {
        const nextHeight = viewHost.getBoundingClientRect().height;
        if (Math.abs(nextHeight - prevHeight) > 2) {
          const frame = { overflow: "hidden" };
          viewHost.animate(
            [
              { ...frame, height: `${prevHeight}px` },
              { ...frame, height: `${nextHeight}px` },
            ],
            { duration: 260, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
          );
        }
      }
    };

    const autosave = () => {
      const requestedDownloadLocation = /** @type {HTMLSelectElement} */ (
        homeBundle.downloadMode.select
      ).value;
      if (
        requestedDownloadLocation === "picker" &&
        state.settings.downloadLocation !== "picker" &&
        !downloadCompatibility.isSavePromptSupported()
      ) {
        showNotification(
          t(
            "settings.downloadMode.pickerUnsupported",
            "System picker is unavailable in this browser. Fallback strategy will be used.",
          ),
          "info",
          4500,
        );
      }
      const nextSettings = collectAllSettings();
      nextSettings.downloadLocation = /** @type {TelDownloadLocation} */ (
        requestedDownloadLocation
      );
      const languageChanged = nextSettings.uiLanguage !== state.settings.uiLanguage;
      applyAndRefreshSettings(nextSettings, { closePanel: false });
      if (languageChanged) reopen("advanced");
    };

    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) hide();
    });
    const holdOpen = autoHide(overlay, panel);

    panel.addEventListener("keydown", (event) => {
      if (event.defaultPrevented) return;
      if (event.key === "Escape") {
        event.preventDefault();
        hide();
        return;
      }

      if (event.key !== "Tab") return;

      const focusables = Array.from(
        panel.querySelectorAll(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((node) => {
        const el = /** @type {HTMLElement & { disabled?: boolean }} */ (node);
        return !el.disabled && el.tabIndex >= 0 && el.offsetParent !== null;
      });

      if (focusables.length === 0) return;

      const first = /** @type {HTMLElement} */ (focusables[0]);
      const last = /** @type {HTMLElement} */ (focusables[focusables.length - 1]);
      const active = getShadowRoot()?.activeElement || document.activeElement;

      if (event.shiftKey && (active === first || active === panel)) {
        event.preventDefault();
        last.focus();
        return;
      }

      if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    });

    const homeSidebarIcon = settingsBuilder.createIcon([
      {
        d: "M2 12.2039C2 9.91549 2 8.77128 2.5192 7.82274C3.0384 6.87421 3.98695 6.28551 5.88403 5.10813L7.88403 3.86687C9.88939 2.62229 10.8921 2 12 2C13.1079 2 14.1106 2.62229 16.116 3.86687L18.116 5.10812C20.0131 6.28551 20.9616 6.87421 21.4808 7.82274C22 8.77128 22 9.91549 22 12.2039V13.725C22 17.6258 22 19.5763 20.8284 20.7881C19.6569 22 17.7712 22 14 22H10C6.22876 22 4.34315 22 3.17157 20.7881C2 19.5763 2 17.6258 2 13.725V12.2039Z",
        stroke: "currentColor",
        "stroke-width": "1.5",
        opacity: "0.5",
        fill: "none",
      },
      {
        d: "M15 18H9",
        stroke: "currentColor",
        "stroke-width": "1.5",
        "stroke-linecap": "round",
        fill: "none",
      },
    ]);
    homeSidebarIcon.setAttribute("fill", "none");

    const advancedSidebarIcon = settingsBuilder.createIcon([
      {
        d: "M2 12C2 7.28595 2 4.92893 3.46447 3.46447C4.92893 2 7.28595 2 12 2C16.714 2 19.0711 2 20.5355 3.46447C22 4.92893 22 7.28595 22 12",
        stroke: "currentColor",
        "stroke-width": "1.5",
        opacity: "0.5",
        fill: "none",
      },
      {
        d: "M2 14C2 11.1997 2 9.79961 2.54497 8.73005C3.02433 7.78924 3.78924 7.02433 4.73005 6.54497C5.79961 6 7.19974 6 10 6H14C16.8003 6 18.2004 6 19.27 6.54497C20.2108 7.02433 20.9757 7.78924 21.455 8.73005C22 9.79961 22 11.1997 22 14C22 16.8003 22 18.2004 21.455 19.27C20.9757 20.2108 20.2108 20.9757 19.27 21.455C18.2004 22 16.8003 22 14 22H10C7.19974 22 5.79961 22 4.73005 21.455C3.78924 20.9757 3.02433 20.2108 2.54497 19.27C2 18.2004 2 16.8003 2 14Z",
        stroke: "currentColor",
        "stroke-width": "1.5",
        fill: "none",
      },
      {
        d: "M9.5 14.4L10.9286 16L14.5 12",
        stroke: "currentColor",
        "stroke-width": "1.5",
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
        fill: "none",
      },
    ]);
    advancedSidebarIcon.setAttribute("fill", "none");

    const reportSidebarIcon = settingsBuilder.createIcon([
      {
        d: "M4 6V19C4 20.6569 5.34315 22 7 22H17C18.6569 22 20 20.6569 20 19V9C20 7.34315 18.6569 6 17 6H4ZM4 6V5",
        stroke: "currentColor",
        "stroke-width": "1.5",
        fill: "none",
      },
      {
        d: "M18 6.00002V6.75002H18.75V6.00002H18ZM15.7172 2.32614L15.6111 1.58368L15.7172 2.32614ZM4.91959 3.86865L4.81353 3.12619H4.81353L4.91959 3.86865ZM5.07107 6.75002H18V5.25002H5.07107V6.75002ZM18.75 6.00002V4.30604H17.25V6.00002H18.75ZM15.6111 1.58368L4.81353 3.12619L5.02566 4.61111L15.8232 3.0686L15.6111 1.58368ZM4.81353 3.12619C3.91638 3.25435 3.25 4.0227 3.25 4.92895H4.75C4.75 4.76917 4.86749 4.63371 5.02566 4.61111L4.81353 3.12619ZM18.75 4.30604C18.75 2.63253 17.2678 1.34701 15.6111 1.58368L15.8232 3.0686C16.5763 2.96103 17.25 3.54535 17.25 4.30604H18.75ZM5.07107 5.25002C4.89375 5.25002 4.75 5.10627 4.75 4.92895H3.25C3.25 5.9347 4.06532 6.75002 5.07107 6.75002V5.25002Z",
        fill: "currentColor",
      },
      {
        d: "M8 12H16",
        stroke: "currentColor",
        "stroke-width": "1.5",
        "stroke-linecap": "round",
        opacity: "0.5",
        fill: "none",
      },
      {
        d: "M8 15.5H13.5",
        stroke: "currentColor",
        "stroke-width": "1.5",
        "stroke-linecap": "round",
        opacity: "0.5",
        fill: "none",
      },
    ]);
    reportSidebarIcon.setAttribute("fill", "none");

    const aboutSidebarIcon = settingsBuilder.createIcon([
      {
        d: "M15.5 9L15.6716 9.17157C17.0049 10.5049 17.6716 11.1716 17.6716 12C17.6716 12.8284 17.0049 13.4951 15.6716 14.8284L15.5 15",
        stroke: "currentColor",
        "stroke-width": "1.5",
        "stroke-linecap": "round",
        fill: "none",
      },
      {
        d: "M13.2942 7.17041L12.0001 12L10.706 16.8297",
        stroke: "currentColor",
        "stroke-width": "1.5",
        "stroke-linecap": "round",
        fill: "none",
      },
      {
        d: "M8.49994 9L8.32837 9.17157C6.99504 10.5049 6.32837 11.1716 6.32837 12C6.32837 12.8284 6.99504 13.4951 8.32837 14.8284L8.49994 15",
        stroke: "currentColor",
        "stroke-width": "1.5",
        "stroke-linecap": "round",
        fill: "none",
      },
      {
        d: "M2 12C2 7.28595 2 4.92893 3.46447 3.46447C4.92893 2 7.28595 2 12 2C16.714 2 19.0711 2 20.5355 3.46447C22 4.92893 22 7.28595 22 12C22 16.714 22 19.0711 20.5355 20.5355C19.0711 22 16.714 22 12 22C7.28595 22 4.92893 22 3.46447 20.5355C2 19.0711 2 16.714 2 12Z",
        stroke: "currentColor",
        "stroke-width": "1.5",
        opacity: "0.5",
        fill: "none",
      },
    ]);
    aboutSidebarIcon.setAttribute("fill", "none");

    const sidebarItems = [
      { iconNode: homeSidebarIcon, title: t("settings.nav.home", "Settings"), view: "home" },
      {
        iconNode: advancedSidebarIcon,
        title: t("settings.nav.advanced", "Advanced"),
        view: "advanced",
      },
      { iconNode: reportSidebarIcon, title: t("settings.nav.report", "Report"), view: "report" },
      { iconNode: aboutSidebarIcon, title: t("settings.nav.about", "About"), view: "about" },
    ];

    sidebarItems.forEach((item, index) => {
      const button = createElement("button", {
        type: "button",
        className: `tel-settings-sidebar-btn${index === 0 ? " is-active" : ""}`,
        ariaLabel: item.title,
        title: item.title,
        attributes: { "data-view": item.view },
      });
      button.append(item.iconNode, createElement("span", { text: item.title }));
      button.addEventListener("click", () => {
        holdOpen();
        setView(item.view);
        viewHost.scrollTop = 0;
      });
      sidebar.append(button);
    });

    contentRow.append(sidebar, viewHost);
    content.append(contentRow);
    main.append(content);
    panel.append(main);
    overlay.appendChild(panel);
    setView("home");
    appendToShell(overlay);
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => homeBundle.syncThumbs?.());
    }
    return overlay;
  };

  /** Draws the open panel again in the new language. @param {string} view */
  const reopen = (view) => {
    if (!settingsPanel) return;
    const old = settingsPanel;
    settingsPanel = createPanel();
    settingsPanel.style.display = "block";
    old.remove();
    /** @type {HTMLElement | null} */ (
      settingsPanel.querySelector(`[data-view="${view}"]`)
    )?.click();
    /** @type {HTMLElement | null} */ (
      settingsPanel.querySelector("#tel-setting-language")
    )?.focus();
  };
  onPageExit(() => flushPending?.());

  return {
    /** @param {{ onBeforeShow?: () => void, onAfterApply?: () => void }} [options] */
    configure({ onBeforeShow: beforeShow, onAfterApply: afterApply } = {}) {
      onBeforeShow = beforeShow || onBeforeShow;
      onAfterApply = afterApply || onAfterApply;
    },
    ensurePanel() {
      if (!settingsPanel?.isConnected) {
        settingsPanel = createPanel();
      }
      return settingsPanel;
    },
    show() {
      onBeforeShow?.();
      if (!lastFocusedElement) {
        lastFocusedElement = /** @type {HTMLElement} */ (
          document.activeElement?.shadowRoot?.activeElement || document.activeElement
        );
      }
      const overlay = this.ensurePanel();
      shellTheme.applyTo(overlay);
      overlay.style.display = "block";
      /** @type {HTMLElement | null} */ (overlay.querySelector(".tel-settings-shell"))?.focus({
        preventScroll: true,
      });
    },
    hide,
  };
})();
