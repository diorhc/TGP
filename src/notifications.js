import { createConcaveWing, createElement } from "./dom.js";
import { i18n } from "./i18n.js";
import { appendToShell, queryShell } from "./shadow-host.js";
import { logger, MAX_NOTIFICATIONS, state } from "./state.js";
import { shellTheme } from "./theme.js";

export const notificationFactory = (() => {
  /** @type {((accepted: boolean) => void) | null} */
  let activeConfirmCleanup = null;

  const ensureContainer = () => {
    let container = queryShell("#tel-notification-container");
    if (container) {
      shellTheme.applyTo(container);
      return container;
    }
    container = createElement("div", {
      attributes: { id: "tel-notification-container" },
    });
    shellTheme.applyTo(container);
    appendToShell(container);
    return container;
  };

  /**
   * @param {string} message
   * @param {string} [type]
   * @param {number} [duration]
   */
  const show = (message, type = "info", duration = 3000) => {
    try {
      const container = ensureContainer();
      const existingToasts = Array.from(
        container.querySelectorAll(":scope > .tel-notch-toast:not(.tel-notch-confirm)"),
      );
      while (existingToasts.length >= MAX_NOTIFICATIONS) {
        existingToasts.shift()?.remove();
      }

      const notification = createElement("div", {
        className: "tel-notch-toast",
        role: type === "error" ? "alert" : "status",
        tabIndex: 0,
      });
      notification.dataset.telNotificationType = type;
      notification.setAttribute("aria-live", type === "error" ? "assertive" : "polite");
      notification.setAttribute("aria-atomic", "true");

      const leftWing = createConcaveWing("tel-notch-wing-left");
      const rightWing = createConcaveWing("tel-notch-wing-right");
      const dot = createElement("span", { className: "tel-notch-dot" });
      const text = createElement("span", {
        className: "tel-notch-text tel-scroll",
        text: message,
      });
      notification.append(leftWing, rightWing, dot, text);
      notification.addEventListener("click", () => notification.remove());
      notification.addEventListener("keydown", (event) => {
        if (["Enter", " ", "Escape"].includes(event.key)) {
          event.preventDefault();
          notification.remove();
        }
      });

      container.appendChild(notification);
      setTimeout(() => {
        notification.classList.add("is-leaving");
        setTimeout(() => notification.remove(), 260);
      }, duration);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger.error(`Failed to show notification: ${msg}`);
    }
  };

  /**
   * @param {{ message: string, details?: string[], acceptLabel?: string, cancelLabel?: string, customize?: (box: HTMLElement, accept: HTMLButtonElement) => void }} params
   * @returns {Promise<boolean>}
   */
  const confirm = ({
    message,
    details = [],
    customize,
    acceptLabel = i18n.t("confirm.accept", "Confirm"),
    cancelLabel = i18n.t("confirm.cancel", "Cancel"),
  }) => {
    if (typeof activeConfirmCleanup === "function") {
      activeConfirmCleanup(false);
    }

    return new Promise((resolve) => {
      const container = ensureContainer();
      const box = createElement("div", {
        className: "tel-notch-toast tel-notch-confirm",
        role: "alertdialog",
        attributes: {
          "data-role": "notch-confirm",
          "aria-modal": "false",
          "aria-label": message,
        },
      });
      const leftWing = createConcaveWing("tel-notch-wing-left");
      const rightWing = createConcaveWing("tel-notch-wing-right");
      const msgNode = createElement("div", {
        className: "tel-notch-confirm-msg",
        text: message,
      });
      const detailLines = Array.isArray(details)
        ? details.filter((line) => typeof line === "string" && line)
        : [];
      const detailsNode =
        detailLines.length > 0
          ? createElement("ul", { className: "tel-notch-confirm-details" })
          : null;
      if (detailsNode) {
        for (const line of detailLines) detailsNode.append(createElement("li", { text: line }));
      }
      const actions = createElement("div", { className: "tel-notch-confirm-actions" });
      const cancelBtn = createElement("button", {
        type: "button",
        className: "tel-notch-btn",
        text: cancelLabel,
        attributes: { "data-role": "confirm-cancel" },
      });
      const acceptBtn = createElement("button", {
        type: "button",
        className: "tel-notch-btn tel-notch-btn--accept",
        text: acceptLabel,
        attributes: { "data-role": "confirm-accept" },
      });

      const previous = document.activeElement?.shadowRoot?.activeElement || document.activeElement;
      let settled = false;
      /** @param {boolean} accepted */
      const finish = (accepted) => {
        if (settled) return;
        settled = true;
        if (activeConfirmCleanup === finish) activeConfirmCleanup = null;
        document.removeEventListener("keydown", onKeyDown, true);
        const shadowActive = document.activeElement?.shadowRoot?.activeElement || null;
        const restoreFocus =
          box.matches(":focus-within") || (shadowActive !== null && box.contains(shadowActive));
        box.remove();
        if (restoreFocus && previous instanceof HTMLElement && previous.isConnected)
          previous.focus({ preventScroll: true });
        resolve(Boolean(accepted));
      };

      /** @param {KeyboardEvent} event */
      const onKeyDown = (event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          finish(false);
        }
      };

      activeConfirmCleanup = finish;
      cancelBtn.addEventListener("click", () => finish(false));
      acceptBtn.addEventListener("click", () => finish(true));
      document.addEventListener("keydown", onKeyDown, true);

      actions.append(cancelBtn, acceptBtn);
      // Only the body scrolls: a scrolling card would clip the curves drawn outside it.
      const body = createElement("div", { className: "tel-notch-scroll tel-scroll" });
      body.append(msgNode, ...(detailsNode ? [detailsNode] : []));
      box.append(leftWing, rightWing, body, actions);
      customize?.(box, acceptBtn);
      container.prepend(box);
      // Do not steal focus from a message being typed during startup restore.
      if (
        !(previous instanceof HTMLElement) ||
        (!previous.matches("input,textarea,select,[contenteditable=true]") &&
          !previous.isContentEditable)
      )
        cancelBtn.focus({ preventScroll: true });
    });
  };

  const refreshTheme = () => {
    const container = queryShell("#tel-notification-container");
    if (!container) return;
    shellTheme.applyTo(container);
  };

  return { show, confirm, refreshTheme };
})();

/**
 * @param {string} message
 * @param {string} [type]
 * @param {number} [duration]
 */
export const showNotification = (message, type = "info", duration = 3000) => {
  notificationFactory.show(message, type, duration);
};

/**
 * @param {string} message
 * @param {string} [type]
 * @param {number} [duration]
 */
export const showNotificationIfEnabled = (message, type = "info", duration = 3000) => {
  if (type === "error" || state.settings.enableNotifications) {
    showNotification(message, type, duration);
  }
};

/** @param {{ message: string, details?: string[], acceptLabel?: string, cancelLabel?: string, customize?: (box: HTMLElement, accept: HTMLButtonElement) => void }} options */
export const confirmNotch = (options) => notificationFactory.confirm(options);
