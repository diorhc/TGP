import { createElement } from "./dom.js";
import { i18n } from "./i18n.js";
import {
  appendToShell,
  ensureHost,
  getShellContainer,
  queryAllShell,
  queryShell,
} from "./shadow-host.js";
import { state } from "./state.js";
import telegramSurfaceCss from "./styles/telegram-surface.css";

const PAGE_THEME_STYLE_ID = "tel-page-theme";

const ACCENT_VARS = [
  "--color-primary",
  "--primary-color",
  "--accent-color",
  "--color-interactive-active",
];
const INVALID_COLOR = new Set(["", "none", "transparent", "initial", "inherit", "unset"]);

/** @type {TelThemeOverrides | null} */
let preview = null;
/** @type {string | null} */
let cachedAccent = null;
/** @type {boolean | null} */
let cachedAccentDark = null;

export const getTheme = () => {
  const mode = preview?.uiTheme || state?.settings?.uiTheme;
  if (mode === "dark") return true;
  if (mode === "light") return false;
  return Boolean(state?.themeIsDark);
};

/** @param {boolean} [isDarkOverride] */
export const computeAccent = (isDarkOverride = undefined) => {
  const isDark = typeof isDarkOverride === "boolean" ? isDarkOverride : getTheme();
  const fallback = isDark ? "#a78bfa" : "#3390ec";
  if (typeof getComputedStyle !== "function") return fallback;
  const roots = [document.documentElement, document.body].filter(
    /** @type {(el: Element | null) => el is Element} */ ((el) => Boolean(el)),
  );
  for (const root of roots) {
    try {
      const computed = getComputedStyle(root);
      for (const prop of ACCENT_VARS) {
        const val = String(computed.getPropertyValue(prop) || "").trim();
        if (val && !INVALID_COLOR.has(val.toLowerCase())) return val;
      }
    } catch {}
  }
  return fallback;
};

/** @param {boolean} [isDarkOverride] */
export const detectAccent = (isDarkOverride = undefined) => {
  const isDark = typeof isDarkOverride === "boolean" ? isDarkOverride : getTheme();
  if (cachedAccent !== null && cachedAccentDark === isDark) {
    return cachedAccent;
  }
  cachedAccent = computeAccent(isDark);
  cachedAccentDark = isDark;
  return cachedAccent;
};

export const invalidateAccent = () => {
  cachedAccent = null;
  cachedAccentDark = null;
};

/** @param {string | null | undefined} [rawStyle] */
const resolveStyleName = (rawStyle) => {
  const val = String(
    rawStyle || preview?.uiStyle || state?.settings?.uiStyle || "convex",
  ).toLowerCase();
  if (val === "minflair" || val === "island") return "island";
  return "convex";
};

/** @param {string | null | undefined} [rawSurface] */
const resolveSurfaceName = (rawSurface) => {
  const val = String(
    rawSurface || preview?.uiSurface || state?.settings?.uiSurface || "native",
  ).toLowerCase();
  if (val === "acrylic" || val === "glass" || val === "glassmorphism") return "acrylic";
  return "native";
};

/** @param {TelThemeOverrides} [overrides] */
const resolveThemeDark = (overrides = {}) => {
  const themeOverride = overrides.uiTheme;
  if (themeOverride === "auto") return Boolean(state.themeIsDark);
  if (themeOverride === "dark") return true;
  if (themeOverride === "light") return false;
  return getTheme();
};

/**
 * @template {Element} T
 * @param {T} node
 * @param {TelThemeOverrides} [overrides]
 * @returns {T}
 */
const applyTo = (node, overrides = {}) => {
  if (!(node instanceof HTMLElement)) return node;
  const styleName = resolveStyleName(overrides.uiStyle);
  const surfaceName = resolveSurfaceName(overrides.uiSurface);
  const isDark = resolveThemeDark(overrides);
  const dir = i18n.getLocale() === "ar" ? "rtl" : "ltr";

  node.setAttribute("data-tel-shell", "1");
  node.setAttribute("data-tel-style", styleName);
  node.setAttribute("data-tel-theme", isDark ? "dark" : "light");
  node.setAttribute("data-tel-surface", surfaceName);
  node.setAttribute("dir", dir);
  node.style.setProperty("--tel-accent", detectAccent(isDark));
  if (node.id === "tel-download-selected") {
    node.style.setProperty("inset-inline-end", styleName === "island" ? "14px" : "0px");
  }
  return node;
};

/** @param {TelThemeOverrides} [overrides] */
const syncPageSurface = (overrides = {}) => {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (!root) return;
  const surfaceName = resolveSurfaceName(overrides.uiSurface);
  if (surfaceName === "native") {
    document.getElementById(PAGE_THEME_STYLE_ID)?.remove();
    root.removeAttribute("data-tel-page-surface");
    root.removeAttribute("data-tel-page-theme");
    root.removeAttribute("data-tel-page-style");
    return;
  }

  const parent = document.head || root;
  let styleEl = document.getElementById(PAGE_THEME_STYLE_ID);
  if (!(styleEl instanceof HTMLStyleElement)) {
    styleEl?.remove();
    styleEl = createElement("style", {
      attributes: { id: PAGE_THEME_STYLE_ID },
      text: telegramSurfaceCss,
    });
    parent.appendChild(styleEl);
  } else if (styleEl.textContent !== telegramSurfaceCss) {
    styleEl.textContent = telegramSurfaceCss;
  }

  // Telegram's own text keeps Telegram's colours, so its surface follows Telegram's
  // theme even when the panel is set to the other one.
  const isDark = Boolean(state.themeIsDark);
  const styleName = resolveStyleName(overrides.uiStyle);
  root.setAttribute("data-tel-page-surface", surfaceName);
  root.setAttribute("data-tel-page-theme", isDark ? "dark" : "light");
  root.setAttribute("data-tel-page-style", styleName);
};

/** @param {TelThemeOverrides} [overrides] */
const syncBezel = (overrides = {}) => {
  const styleName = resolveStyleName(overrides.uiStyle);
  let bezel = queryShell("#tel-convex-bezel");
  if (styleName !== "convex") {
    bezel?.remove();
    return;
  }
  if (!bezel) {
    bezel = createElement("div", {
      attributes: { id: "tel-convex-bezel", "aria-hidden": "true" },
    });
    appendToShell(bezel);
  }
  applyTo(bezel, overrides);
};

/** @param {TelThemeOverrides} [overrides] */
const sync = (overrides = {}) => {
  const container = ensureHost();
  if (container) applyTo(container, overrides);
  const host = document.getElementById("tel-plus-root");
  if (host) applyTo(host, overrides);

  syncBezel(overrides);
  syncPageSurface(overrides);

  const fsContainer = document
    .getElementById("tel-plus-fs-root")
    ?.shadowRoot?.getElementById("tel-fs-container");
  if (fsContainer instanceof HTMLElement) {
    applyTo(fsContainer, overrides);
  }

  const selectors = [
    "#tel-settings-launcher",
    "#tel-edge-quick-drawer",
    "#tel-settings-overlay",
    "#tel-notification-container",
    "#tel-downloader-progress-bar-container",
    "#tel-download-selected",
    ".tel-video-control-notification",
  ];
  selectors.forEach((selector) => {
    queryAllShell(selector).forEach((node) => {
      applyTo(node, overrides);
    });
  });
};

export const shellTheme = {
  /** @param {TelThemeOverrides | null} value */
  setPreview(value) {
    preview = value;
    sync();
  },
  ensureBaseStyles: ensureHost,
  detectAccent,
  invalidateAccent,
  computeAccent,
  applyTo,
  syncBezel,
  syncPageSurface,
  sync,
  getContainer: getShellContainer,
};
