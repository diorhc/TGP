/** @param {() => void} callback */
export const onDomReady = (callback) => {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", callback, { once: true });
    return;
  }
  callback();
};

/**
 * @param {Node} node
 * @param {Element | null} [preferredParent]
 */
export const appendToRoot = (node, preferredParent = document.body) => {
  const parent = preferredParent || document.body || document.documentElement;
  if (!parent) return false;
  parent.appendChild(node);
  return true;
};

/**
 * @template {HTMLElement} T
 * @param {T} element
 * @param {...(Partial<CSSStyleDeclaration> | null | undefined)} styles
 * @returns {T}
 */
export const applyStyles = (element, ...styles) => {
  Object.assign(element.style, ...styles.filter(Boolean));
  return element;
};

/**
 * Create a DOM element with attributes, text and inline styles.
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tagName
 * @param {Record<string, any>} [options]
 * @returns {HTMLElementTagNameMap[K]}
 */
export const createElement = (tagName, options = {}) => {
  const element = document.createElement(tagName);
  const {
    className,
    text,
    htmlFor,
    type,
    value,
    checked,
    title,
    role,
    ariaLabel,
    tabIndex,
    style,
    attributes,
  } = options;

  if (className) element.className = className;
  if (typeof text === "string") element.textContent = text;
  if (typeof htmlFor === "string" && "htmlFor" in element) {
    /** @type {HTMLLabelElement} */ (element).htmlFor = htmlFor;
  }
  if (typeof type === "string" && "type" in element) {
    /** @type {HTMLInputElement} */ (element).type = type;
  }
  if (typeof value === "string" && "value" in element) {
    /** @type {HTMLInputElement} */ (element).value = value;
  }
  if (typeof checked === "boolean" && "checked" in element) {
    /** @type {HTMLInputElement} */ (element).checked = checked;
  }
  if (typeof title === "string") element.title = title;
  if (typeof role === "string") element.setAttribute("role", role);
  if (typeof ariaLabel === "string") element.setAttribute("aria-label", ariaLabel);
  if (typeof tabIndex === "number") element.tabIndex = tabIndex;
  if (style) applyStyles(element, style);
  if (attributes) {
    Object.entries(attributes).forEach(([key, attributeValue]) => {
      element.setAttribute(key, String(attributeValue));
    });
  }

  return element;
};

/** @param {string} className */
export const createConcaveWing = (className) => {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", className);
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "M24 0 V24 H0 A24 24 0 0 0 24 0 Z");
  path.setAttribute("fill", "currentColor");
  svg.appendChild(path);
  return svg;
};

/**
 * @template {(...args: any[]) => void} F
 * @param {F} func
 * @param {number} wait
 * @returns {(...args: Parameters<F>) => void}
 */
export const debounce = (func, wait) => {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timeout;
  return function debouncedFunction(/** @type {Parameters<F>} */ ...args) {
    clearTimeout(timeout);
    timeout = setTimeout(() => func(...args), wait);
  };
};

/**
 * Revoke an owned blob URL. A "#photo=<id>" tag is ours, not part of the URL the
 * browser registered, and would turn the call into a no-op.
 * @param {string} url
 */
export const revokeBlobUrl = (url) => URL.revokeObjectURL(url.split("#")[0]);

/** @param {string} [prefix] */
export const randomId = (prefix = "task") =>
  `${prefix}_${Math.random().toString(36).slice(2, 10)}_${Date.now()}`;

/**
 * @param {string} href
 * @param {string} [fileName]
 */
export const triggerAnchorDownload = (href, fileName) => {
  const anchor = document.createElement("a");
  anchor.href = href;
  if (fileName) anchor.download = fileName;
  anchor.rel = "noopener noreferrer";
  anchor.style.display = "none";

  if (appendToRoot(anchor)) {
    anchor.click();
    anchor.remove();
    return true;
  }

  return false;
};

/** @param {string} href */
export const openInNewTab = (href) => {
  try {
    const target = new URL(href, location.href);
    if (
      target.protocol !== "https:" &&
      !(target.protocol === "blob:" && target.origin === location.origin)
    )
      return false;
  } catch {
    return false;
  }
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.rel = "noopener noreferrer";
  anchor.target = "_blank";
  anchor.style.display = "none";

  if (appendToRoot(anchor)) {
    anchor.click();
    anchor.remove();
    return true;
  }

  const openedWindow = window.open(href, "_blank", "noopener");
  return Boolean(openedWindow);
};

/**
 * @param {string} href
 * @param {string} fileName
 * @param {string} strategy
 */
export const openWithFallback = (href, fileName, strategy) => {
  if (strategy === "tab") {
    if (openInNewTab(href)) return "tab";
    if (triggerAnchorDownload(href, fileName)) return "browser";
    return "failed";
  }

  if (triggerAnchorDownload(href, fileName)) return "browser";
  if (openInNewTab(href)) return "tab";
  return "failed";
};

const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * A download arrow drawn by the script itself. Web K renumbers the glyphs of its
 * icon font between releases, so a hard-coded code point can turn into another
 * icon overnight; this one follows the button's color and font size instead.
 * @param {string} [className]
 */
export const createDownloadIcon = (className = "button-icon") => {
  const wrap = createElement("span", { className: `${className} tel-download-icon` });
  Object.assign(wrap.style, {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    lineHeight: "1",
  });
  const svg = document.createElementNS(SVG_NS, "svg");
  for (const [name, value] of Object.entries({
    viewBox: "0 0 24 24",
    width: "1em",
    height: "1em",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "2",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
    focusable: "false",
  }))
    svg.setAttribute(name, value);
  for (const d of ["M12 4v11", "M7 10.5l5 5 5-5", "M5 19.5h14"]) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  }
  wrap.appendChild(svg);
  return wrap;
};

// A persisted page is frozen, then restored without rerunning the userscript.
/** @param {() => void} cleanup */
export const onPageExit = (cleanup) => {
  /** @param {PageTransitionEvent} event */
  const exit = (event) => {
    if (event.persisted) return;
    window.removeEventListener("pagehide", exit);
    cleanup();
  };
  window.addEventListener("pagehide", exit);
};
