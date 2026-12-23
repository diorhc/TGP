import { appendToRoot, createElement } from "./dom.js";
import hudCss from "./styles/hud.css";
import shellCss from "./styles/shell.css";
import tokensCss from "./styles/tokens.css";

const HOST_ID = "tel-plus-root";
const FS_HOST_ID = "tel-plus-fs-root";
const CONTAINER_ID = "tel-shell-container";
const FS_CONTAINER_ID = "tel-fs-container";
const COMBINED_CSS = `${tokensCss}\n${shellCss}\n${hudCss}`;

/**
 * @param {string} hostId
 * @param {string} containerId
 * @param {Element | null} parent
 */
const mountShadowContainer = (hostId, containerId, parent) => {
  let host = document.getElementById(hostId);
  if (!(host instanceof HTMLElement) || (parent && host.parentElement !== parent)) {
    host?.remove();
    host = createElement("div", { attributes: { id: hostId } });
    if (!appendToRoot(host, parent)) return null;
  }

  let shadow = host.shadowRoot;
  if (!shadow) {
    shadow = host.attachShadow({ mode: "open" });
  }

  if (!shadow.getElementById("tel-shell-styles")) {
    const style = createElement("style", {
      attributes: { id: "tel-shell-styles" },
      text: COMBINED_CSS,
    });
    shadow.appendChild(style);
  }

  let container = shadow.getElementById(containerId);
  if (!container) {
    container = createElement("div", {
      attributes: { id: containerId, "data-tel-shell": "1" },
    });
    shadow.appendChild(container);
  }

  return container;
};

export const ensureHost = () => {
  const parent = document.body || document.documentElement;
  return mountShadowContainer(HOST_ID, CONTAINER_ID, parent);
};

export const getShadowRoot = () => document.getElementById(HOST_ID)?.shadowRoot || null;

export const getShellContainer = () => ensureHost();

/** @param {Node} node */
export const appendToShell = (node) => {
  const container = getShellContainer();
  if (!container) return false;
  container.appendChild(node);
  return true;
};

/** @param {string} selector */
export const queryShell = (selector) => getShadowRoot()?.querySelector(selector) || null;

/** @param {string} selector */
export const queryAllShell = (selector) =>
  Array.from(getShadowRoot()?.querySelectorAll(selector) || []);

export const ensureFullscreenOsdHost = () => {
  const fullscreenEl = document.fullscreenElement || document.webkitFullscreenElement || null;
  if (fullscreenEl instanceof Element) {
    return mountShadowContainer(FS_HOST_ID, FS_CONTAINER_ID, fullscreenEl);
  }
  document.getElementById(FS_HOST_ID)?.remove();
  return getShellContainer();
};
