import { createConcaveWing, createElement } from "../dom.js";
import { i18n } from "../i18n.js";
import { appendToShell, queryShell } from "../shadow-host.js";
import { MAX_RETRIES, PROGRESS_CONTAINER_ID } from "../state.js";
import { shellTheme } from "../theme.js";

export const progressFactory = (() => {
  /**
   * @param {string} key
   * @param {string} [fallback]
   */
  const t = (key, fallback = "") => i18n.t(key, fallback);
  /** @type {(taskId: string) => void} */
  let onCancel = () => {};
  /** @type {(taskId: string) => void} */
  let onRetry = () => {};
  /** @type {(taskId: string) => void} */
  let onPause = () => {};
  /** @type {(taskId: string) => void} */
  let onResume = () => {};
  /** @type {(sourceId: string, targetId: string) => void} */
  let onReorder = () => {};
  /** @type {() => void} */
  let onExportLogs = () => {};
  /** @type {(batchId?: string) => void} */
  let onCancelBatch = () => {};
  /** @type {(batchId?: string) => void} */
  let onRetryBatch = () => {};
  /** @type {(batchId?: string) => void} */
  let onDismissBatch = () => {};
  let isCollapsed = false;
  /** @type {TelBatchRenderData | null} */
  let lastBatch = null;

  /** @param {Element | null} container */
  const getDock = (container) => container?.querySelector('[data-role="progress-dock"]') || null;
  /** @param {Element | null} container */
  const getList = (container) => container?.querySelector('[data-role="progress-list"]') || null;

  /** @param {Element} container */
  const syncVisibility = (container) => {
    const dock = getDock(container);
    const list = getList(container);
    if (dock instanceof HTMLElement) {
      dock.style.display = isCollapsed ? "none" : "flex";
    }
    if (list instanceof HTMLElement) {
      list.style.display = isCollapsed ? "none" : "flex";
    }
  };

  const updateSummary = () => {
    const container = queryShell(`#${PROGRESS_CONTAINER_ID}`);
    if (!(container instanceof HTMLElement)) return;
    const countNode = container.querySelector('[data-role="progress-count"]');
    const capsuleText = container.querySelector('[data-role="progress-capsule-text"]');
    const toggleNode = container.querySelector('[data-role="progress-toggle"]');
    const capsule = container.querySelector('[data-role="progress-capsule"]');
    const cards = Array.from(container.querySelectorAll('[id^="tel-downloader-progress-"]'));

    const total = cards.length;
    const inQueue = cards.filter((card) => {
      const status = (card instanceof HTMLElement ? card.dataset.state : "") || "queued";
      return ["queued", "active", "retrying"].includes(status);
    }).length;

    if (toggleNode) toggleNode.setAttribute("aria-expanded", String(!isCollapsed));
    if (capsule) capsule.setAttribute("aria-expanded", String(!isCollapsed));
    if (countNode) {
      countNode.textContent = `${inQueue}/${total}`;
    }
    if (capsuleText) {
      capsuleText.textContent = `${t("progress.queueTitle", "Downloads")} · ${inQueue}/${total}`;
    }

    if (toggleNode) {
      toggleNode.textContent = isCollapsed ? "▾" : "▴";
      toggleNode.setAttribute(
        "aria-label",
        isCollapsed
          ? t("progress.expand", "Expand download queue")
          : t("progress.collapse", "Collapse download queue"),
      );
    }

    if (total === 0 && !lastBatch) {
      container.style.display = "none";
      isCollapsed = false;
      syncVisibility(container);
      if (toggleNode) toggleNode.textContent = "▴";
      return;
    }

    container.style.display = "flex";
    syncVisibility(container);
  };

  const ensureContainer = () => {
    const existing = queryShell(`#${PROGRESS_CONTAINER_ID}`);
    if (existing instanceof HTMLElement) {
      shellTheme.applyTo(existing);
      return existing;
    }

    const container = createElement("div", {
      attributes: {
        id: PROGRESS_CONTAINER_ID,
        role: "region",
        "aria-live": "polite",
        "aria-atomic": "false",
      },
    });
    shellTheme.applyTo(container);

    const capsule = createElement("button", {
      type: "button",
      className: "tel-progress-capsule",
      attributes: { "data-role": "progress-capsule", "aria-expanded": "true" },
    });
    const capsuleDot = createElement("span", { className: "tel-progress-capsule-dot" });
    const capsuleText = createElement("span", {
      attributes: { "data-role": "progress-capsule-text" },
      text: t("progress.queueTitle", "Downloads"),
    });
    capsule.append(capsuleDot, capsuleText);
    capsule.addEventListener("click", () => {
      isCollapsed = !isCollapsed;
      updateSummary();
    });

    const dock = createElement("div", {
      className: "tel-progress-dock",
      attributes: { "data-role": "progress-dock" },
    });
    dock.append(createConcaveWing("tel-wing-top"), createConcaveWing("tel-wing-bottom"));

    const header = createElement("div", {
      className: "tel-progress-header",
      attributes: { "data-role": "progress-header" },
    });

    const title = createElement("span", {
      className: "tel-progress-title",
      attributes: { "data-role": "progress-title" },
      text: t("progress.queueTitle", "Downloads"),
    });

    const right = createElement("div", { className: "tel-progress-header-actions" });
    const count = createElement("span", {
      className: "tel-progress-count",
      text: "0/0",
      attributes: { "data-role": "progress-count" },
    });
    const exportButton = createElement("button", {
      type: "button",
      text: "CSV",
      className: "tel-progress-icon-btn",
      attributes: { "data-role": "progress-export" },
      ariaLabel: t("progress.exportLog", "Export CSV log"),
    });
    const devModeEnabled = (() => {
      try {
        return localStorage.getItem("tel_devmode") === "1";
      } catch {
        return false;
      }
    })();
    exportButton.style.display = devModeEnabled ? "inline-flex" : "none";
    exportButton.addEventListener("click", () => onExportLogs());
    const toggle = createElement("button", {
      type: "button",
      text: "▴",
      className: "tel-progress-icon-btn",
      attributes: { "data-role": "progress-toggle" },
      ariaLabel: t("progress.collapse", "Collapse download queue"),
    });
    toggle.addEventListener("click", () => {
      isCollapsed = !isCollapsed;
      updateSummary();
    });
    right.append(exportButton, count, toggle);
    header.append(title, right);

    const list = createElement("div", {
      className: "tel-progress-list tel-scroll",
      attributes: { "data-role": "progress-list" },
    });

    dock.append(header, list);
    container.append(capsule, dock);
    container.style.display = "none";
    appendToShell(container);
    updateSummary();
    return container;
  };

  /** @param {string} taskId */
  const getCard = (taskId) => {
    const el = queryShell(`#tel-downloader-progress-${taskId}`);
    return el instanceof HTMLElement ? el : null;
  };

  /**
   * @param {string} taskId
   * @param {string} fileName
   */
  const createCard = (taskId, fileName) => {
    const card = createElement("div", {
      className: "tel-progress-card",
      attributes: { id: `tel-downloader-progress-${taskId}` },
    });
    card.dataset.taskId = taskId;
    card.draggable = false;

    card.addEventListener("dragstart", (event) => {
      if (card.dataset.state !== "queued") {
        event.preventDefault();
        return;
      }
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", taskId);
      }
      card.style.opacity = "0.6";
    });
    card.addEventListener("dragend", () => {
      card.style.opacity = "1";
    });
    card.addEventListener("dragover", (event) => {
      if (card.dataset.state !== "queued") return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
    });
    card.addEventListener("drop", (event) => {
      event.preventDefault();
      if (card.dataset.state !== "queued") return;
      const sourceTaskId = event.dataTransfer?.getData("text/plain") || "";
      if (!sourceTaskId || sourceTaskId === taskId) return;
      onReorder(sourceTaskId, taskId);
    });

    const top = createElement("div", { className: "tel-progress-card-top" });
    const title = createElement("p", {
      className: "filename",
      text: fileName,
    });
    const pause = createElement("button", {
      type: "button",
      className: "tel-progress-pause",
      text: t("progress.pause", "Pause"),
      ariaLabel: `${t("progress.pause", "Pause")} · ${fileName}`,
    });
    pause.hidden = true;
    pause.addEventListener("click", () => {
      const state = card.dataset.state || "";
      if (state === "paused") onResume(taskId);
      else if (state === "queued" || state === "active") onPause(taskId);
    });
    const close = createElement("button", {
      type: "button",
      className: "tel-progress-cancel",
      text: "×",
      ariaLabel: `${t("progress.cancel", "Cancel")} · ${fileName}`,
    });
    close.addEventListener("click", () => {
      if (["completed", "aborted"].includes(card.dataset.state || "")) {
        card.remove();
        updateSummary();
      } else {
        onCancel(taskId);
      }
    });
    top.append(title, pause, close);

    const bar = createElement("div", {
      className: "progress tel-progress-bar",
      role: "progressbar",
      ariaLabel: `${t("progress.downloading", "Downloading")} · ${fileName}`,
    });
    bar.setAttribute("aria-valuemin", "0");
    bar.setAttribute("aria-valuemax", "100");
    bar.setAttribute("aria-valuenow", "0");

    const label = createElement("p", {
      className: "progress-label tel-progress-label",
      text: t("progress.queued", "Queued"),
    });
    const fill = createElement("div", {
      className: "progress-fill tel-progress-fill",
    });
    bar.append(label, fill);

    const message = createElement("div", { className: "task-message" });

    card.append(top, bar, message);
    return card;
  };

  const createBatchBar = () => {
    const barElement = createElement("div", {
      className: "tel-progress-batch",
      attributes: { "data-role": "progress-batch", role: "group" },
    });

    const head = createElement("div", { className: "tel-progress-batch-head" });
    const title = createElement("span", {
      className: "tel-batch-title",
      attributes: { "data-role": "batch-title" },
    });
    const retry = createElement("button", {
      type: "button",
      className: "tel-batch-btn",
      text: t("progress.retryFailed", "Retry errors"),
      attributes: { "data-role": "batch-retry" },
    });
    retry.addEventListener("click", () => onRetryBatch(lastBatch?.id));
    const cancel = createElement("button", {
      type: "button",
      className: "tel-batch-btn tel-batch-btn--danger",
      text: t("progress.cancelBatch", "Cancel all"),
      attributes: { "data-role": "batch-cancel" },
    });
    cancel.addEventListener("click", () => onCancelBatch(lastBatch?.id));
    const dismiss = createElement("button", {
      type: "button",
      className: "tel-progress-cancel",
      text: "×",
      attributes: { "data-role": "batch-dismiss" },
      ariaLabel: t("progress.dismiss", "Dismiss"),
    });
    dismiss.addEventListener("click", () => onDismissBatch(lastBatch?.id));
    head.append(title, retry, cancel, dismiss);

    const status = createElement("div", {
      className: "tel-batch-status",
      attributes: { "data-role": "batch-status" },
    });
    const progress = createElement("div", {
      className: "progress tel-progress-bar",
      role: "progressbar",
    });
    progress.setAttribute("aria-valuemin", "0");
    progress.setAttribute("aria-valuemax", "100");
    progress.setAttribute("aria-valuenow", "0");
    const fill = createElement("div", {
      className: "progress-fill tel-progress-fill",
    });
    progress.append(fill);
    const delivery = createElement("div", {
      className: "tel-batch-delivery",
      attributes: { "data-role": "batch-delivery" },
    });

    barElement.append(head, status, progress, delivery);
    return barElement;
  };

  const clearBatch = () => {
    lastBatch = null;
    const container = queryShell(`#${PROGRESS_CONTAINER_ID}`);
    container?.querySelector('[data-role="progress-batch"]')?.remove();
    if (container) updateSummary();
  };

  /** @param {TelBatchRenderData | null} data */
  const renderBatch = (data) => {
    if (!data) {
      clearBatch();
      return;
    }
    lastBatch = data;
    const container = ensureContainer();
    const dock = getDock(container);
    const existingBatch = container.querySelector('[data-role="progress-batch"]');
    let batchBar;
    if (existingBatch instanceof HTMLElement) {
      batchBar = existingBatch;
    } else {
      batchBar = createBatchBar();
      dock?.insertBefore(batchBar, getList(container));
    }
    if (container.style.display === "none") updateSummary();
    batchBar.dataset.batchId = String(data.id || "");
    batchBar.dataset.outcome = data.outcome;

    const title = batchBar.querySelector('[data-role="batch-title"]');
    if (title) title.textContent = data.title || "";
    const status = batchBar.querySelector('[data-role="batch-status"]');
    if (status) status.textContent = data.status || "";
    const delivery = batchBar.querySelector('[data-role="batch-delivery"]');
    if (delivery instanceof HTMLElement) {
      delivery.textContent = data.delivery || "";
      delivery.style.display = data.delivery ? "block" : "none";
    }

    const retry = batchBar.querySelector('[data-role="batch-retry"]');
    if (retry instanceof HTMLElement) {
      retry.textContent = t("progress.retryFailed", "Retry errors");
      retry.style.display = data.canRetry ? "inline-flex" : "none";
    }
    const cancel = batchBar.querySelector('[data-role="batch-cancel"]');
    if (cancel instanceof HTMLElement) {
      cancel.textContent = t("progress.cancelBatch", "Cancel all");
      cancel.style.display = data.canCancel ? "inline-flex" : "none";
    }
    const dismiss = batchBar.querySelector('[data-role="batch-dismiss"]');
    if (dismiss) dismiss.setAttribute("aria-label", t("progress.dismiss", "Dismiss"));

    const progress = batchBar.querySelector(".progress");
    const fill = batchBar.querySelector(".progress-fill");
    const percent = Math.max(0, Math.min(100, Math.round(Number(data.percent) || 0)));
    if (progress) {
      progress.setAttribute("aria-label", data.title);
      progress.setAttribute("aria-valuenow", String(percent));
      progress.setAttribute("aria-valuetext", data.status || `${percent}%`);
    }
    batchBar.setAttribute("data-complete", percent === 100 ? "true" : "false");
    if (fill instanceof HTMLElement) {
      fill.style.width = `${percent}%`;
    }
  };

  /**
   * @param {string} taskId
   * @param {string} fileName
   */
  const ensureTask = (taskId, fileName) => {
    const container = ensureContainer();
    const list = getList(container);
    let card = getCard(taskId);
    if (!card) {
      card = createCard(taskId, fileName);
      list?.appendChild(card);
      updateSummary();
    }
    return card;
  };

  /** @param {HTMLElement} card */
  const syncPauseButton = (card) => {
    const button = card.querySelector(".tel-progress-pause");
    if (!(button instanceof HTMLButtonElement)) return;
    const state = card.dataset.state || "";
    const resumable = state === "paused";
    const pausable = state === "queued" || state === "active";
    button.hidden = !(resumable || pausable);
    button.textContent = resumable ? t("progress.resume", "Resume") : t("progress.pause", "Pause");
    button.disabled = card.dataset.pausing === "1";
    const name = card.querySelector(".filename")?.textContent || "";
    button.setAttribute("aria-label", `${button.textContent} · ${name}`);
  };

  /**
   * @param {string} taskId
   * @param {(card: HTMLElement) => void} updateFn
   */
  const updateState = (taskId, updateFn) => {
    const card = getCard(taskId);
    if (!card) return;
    const previous = card.dataset.state;
    updateFn(card);
    syncPauseButton(card);
    if (previous !== card.dataset.state) updateSummary();
  };

  /** @param {HTMLElement | null} card */
  const refreshCardTexts = (card) => {
    if (!card) return;
    const label = card.querySelector(".progress-label");
    const message = card.querySelector(".task-message");
    const cardState = card.dataset.state || "queued";

    if (cardState === "queued") {
      const queuedLabel = t("progress.queued", "Queued");
      const position = Number(card.dataset.queuePosition || "0");
      if (label) label.textContent = position > 0 ? `${queuedLabel} #${position}` : queuedLabel;
      if (message) {
        message.replaceChildren(
          createElement("span", {
            text: t("progress.waitingSlot", "Waiting for a free slot"),
          }),
        );
      }
      return;
    }

    if (cardState === "active") {
      if (message) message.textContent = t("progress.downloading", "Downloading");
      return;
    }

    if (cardState === "paused") {
      if (label) label.textContent = t("progress.paused", "Paused");
      if (message) message.textContent = t("progress.pausedHint", "Paused. Progress is kept.");
      return;
    }

    if (cardState === "retrying") {
      const attempt = card.dataset.retryAttempt || "1";
      const delaySec = card.dataset.retryDelaySec || "1";
      if (label) label.textContent = `${t("progress.retrying", "Retry")} ${attempt}/${MAX_RETRIES}`;
      if (message) {
        message.textContent = `${t("progress.retryingIn", "Retrying in")} ${delaySec}s`;
      }
      return;
    }

    if (cardState === "completed") {
      if (label) label.textContent = t("progress.completed", "Completed");
      if (message) {
        message.textContent =
          card.dataset.delivery === "disk"
            ? t("progress.savedToDisk", "Saved to disk")
            : t("progress.handedToBrowser", "Handed to browser");
      }
      return;
    }

    if (cardState === "aborted") {
      if (label) label.textContent = t("progress.aborted", "Aborted");
      if (message) message.textContent = t("progress.cancelledByUser", "Cancelled by user");
      return;
    }

    if (cardState === "failed") {
      if (label) label.textContent = t("progress.failed", "Failed");
      const retryLink = message?.querySelector("button");
      if (retryLink) retryLink.textContent = t("progress.retryButton", "Retry");
    }
  };

  /**
   * @param {string} taskId
   * @param {string} fileName
   * @param {number} position
   */
  const setQueued = (taskId, fileName, position) => {
    ensureTask(taskId, fileName);
    updateState(taskId, (card) => {
      if (card.dataset.state === "queued" && Number(card.dataset.queuePosition) === position)
        return;
      card.dataset.state = "queued";
      card.dataset.queuePosition = String(position || 0);
      delete card.dataset.retryAttempt;
      delete card.dataset.retryDelaySec;
      delete card.dataset.pausing;
      const label = card.querySelector(".progress-label");
      const fill = card.querySelector(".progress-fill");
      const message = card.querySelector(".task-message");
      const title = card.querySelector(".filename");
      card.draggable = true;
      if (title) title.textContent = fileName;
      if (label) {
        const queuedLabel = t("progress.queued", "Queued");
        label.textContent = position > 0 ? `${queuedLabel} #${position}` : queuedLabel;
      }
      if (fill instanceof HTMLElement) fill.style.width = "100%";
      if (message) {
        message.replaceChildren(
          createElement("span", {
            text: t("progress.waitingSlot", "Waiting for a free slot"),
          }),
        );
      }
    });
  };

  /**
   * @param {string} taskId
   * @param {string} fileName
   */
  const setActive = (taskId, fileName) => {
    ensureTask(taskId, fileName);
    updateState(taskId, (card) => {
      delete card.dataset.pausing;
      card.dataset.state = "active";
      const label = card.querySelector(".progress-label");
      const progress = card.querySelector(".progress");
      if (label) label.textContent = "0%";
      if (progress) {
        progress.setAttribute("aria-valuenow", "0");
        progress.removeAttribute("aria-valuetext");
      }
      card.dataset.queuePosition = "0";
      delete card.dataset.retryAttempt;
      delete card.dataset.retryDelaySec;
      const title = card.querySelector(".filename");
      const fill = card.querySelector(".progress-fill");
      const message = card.querySelector(".task-message");
      card.draggable = false;
      if (title) title.textContent = fileName;
      if (fill instanceof HTMLElement) fill.style.width = "0%";
      if (message) message.textContent = t("progress.downloading", "Downloading");
    });
  };

  /**
   * @param {string} taskId
   * @param {string} fileName
   * @param {number} percent
   * @param {string} [speedText]
   */
  const update = (taskId, fileName, percent, speedText = "") => {
    updateState(taskId, (card) => {
      if (card.dataset.pausing === "1") return;
      const title = card.querySelector(".filename");
      const bar = card.querySelector(".progress");
      const label = card.querySelector(".progress-label");
      const fill = card.querySelector(".progress-fill");
      const message = card.querySelector(".task-message");
      if (title) title.textContent = fileName;
      if (label) label.textContent = `${percent}%${speedText}`;
      if (fill instanceof HTMLElement) fill.style.width = `${percent}%`;
      if (bar) {
        bar.setAttribute("aria-label", `${t("progress.downloading", "Downloading")} · ${fileName}`);
        bar.setAttribute("aria-valuenow", String(percent));
        bar.setAttribute("aria-valuetext", `${percent}% ${speedText}`);
      }
      if (message && message.textContent !== t("progress.downloading", "Downloading")) {
        message.textContent = t("progress.downloading", "Downloading");
      }
    });
  };

  /** @param {string} taskId */
  const setPausing = (taskId) => {
    updateState(taskId, (card) => {
      if (!["queued", "active"].includes(card.dataset.state || "")) return;
      card.dataset.pausing = "1";
      const message = card.querySelector(".task-message");
      if (message) message.textContent = t("progress.pausing", "Pausing…");
    });
  };

  /** @param {string} taskId */
  const setPaused = (taskId) => {
    updateState(taskId, (card) => {
      delete card.dataset.pausing;
      card.dataset.state = "paused";
      card.dataset.queuePosition = "0";
      card.draggable = false;
      const label = card.querySelector(".progress-label");
      const message = card.querySelector(".task-message");
      if (label) label.textContent = t("progress.paused", "Paused");
      if (message) message.textContent = t("progress.pausedHint", "Paused. Progress is kept.");
    });
  };

  /**
   * @param {string} taskId
   * @param {string} fileName
   * @param {number} attempt
   * @param {number} delay
   */
  const setRetrying = (taskId, fileName, attempt, delay) => {
    updateState(taskId, (card) => {
      card.dataset.state = "retrying";
      card.dataset.retryAttempt = String(attempt || 1);
      card.dataset.retryDelaySec = String(Math.ceil(delay / 1000));
      const title = card.querySelector(".filename");
      const label = card.querySelector(".progress-label");
      const fill = card.querySelector(".progress-fill");
      const message = card.querySelector(".task-message");
      card.draggable = false;
      if (title) title.textContent = fileName;
      if (label) {
        label.textContent = `${t("progress.retrying", "Retry")} ${attempt}/${MAX_RETRIES}`;
      }
      if (fill instanceof HTMLElement) fill.style.width = "100%";
      if (message) {
        message.textContent = `${t("progress.retryingIn", "Retrying in")} ${Math.ceil(delay / 1000)}s`;
      }
    });
  };

  /**
   * @param {string} taskId
   * @param {string} [delivery]
   */
  const setCompleted = (taskId, delivery = "browser") => {
    updateState(taskId, (card) => {
      card.dataset.state = "completed";
      card.dataset.delivery = delivery === "disk" ? "disk" : "browser";
      const progress = card.querySelector(".progress");
      if (progress) {
        progress.setAttribute("aria-valuenow", "100");
        progress.removeAttribute("aria-valuetext");
      }
      delete card.dataset.retryAttempt;
      delete card.dataset.retryDelaySec;
      const label = card.querySelector(".progress-label");
      const fill = card.querySelector(".progress-fill");
      const message = card.querySelector(".task-message");
      card.draggable = false;
      if (label) label.textContent = t("progress.completed", "Completed");
      if (fill instanceof HTMLElement) fill.style.width = "100%";
      if (message) {
        message.textContent =
          delivery === "disk"
            ? t("progress.savedToDisk", "Saved to disk")
            : t("progress.handedToBrowser", "Handed to browser");
      }
      setTimeout(() => {
        card.remove();
        updateSummary();
      }, 5000);
    });
  };

  /** @param {string} taskId */
  const setAborted = (taskId) => {
    updateState(taskId, (card) => {
      card.dataset.state = "aborted";
      delete card.dataset.retryAttempt;
      delete card.dataset.retryDelaySec;
      const label = card.querySelector(".progress-label");
      const fill = card.querySelector(".progress-fill");
      const message = card.querySelector(".task-message");
      card.draggable = false;
      if (label) label.textContent = t("progress.aborted", "Aborted");
      if (fill instanceof HTMLElement) fill.style.width = "100%";
      if (message) message.textContent = t("progress.cancelledByUser", "Cancelled by user");
      setTimeout(() => {
        card.remove();
        updateSummary();
      }, 6000);
    });
  };

  /**
   * @param {string} taskId
   * @param {string} [errorMessage]
   */
  const setFailed = (taskId, errorMessage) => {
    updateState(taskId, (card) => {
      card.dataset.state = "failed";
      delete card.dataset.retryAttempt;
      delete card.dataset.retryDelaySec;
      const label = card.querySelector(".progress-label");
      const fill = card.querySelector(".progress-fill");
      const message = card.querySelector(".task-message");
      card.draggable = false;
      if (label) label.textContent = t("progress.failed", "Failed");
      if (fill instanceof HTMLElement) fill.style.width = "100%";
      if (message) {
        const retryLink = createElement("button", {
          type: "button",
          className: "tel-retry-inline",
          text: t("progress.retryButton", "Retry"),
        });
        retryLink.addEventListener("click", () => onRetry(taskId));
        message.replaceChildren(
          createElement("span", {
            text: errorMessage || "Download failed",
          }),
          retryLink,
        );
      }
    });
  };

  return {
    /**
     * @param {{
     *   cancelHandler: (taskId: string) => void,
     *   retryHandler: (taskId: string) => void,
     *   pauseHandler?: (taskId: string) => void,
     *   resumeHandler?: (taskId: string) => void,
     *   reorderHandler?: (sourceId: string, targetId: string) => void,
     *   exportLogsHandler?: () => void,
     *   cancelBatchHandler?: (batchId?: string) => void,
     *   retryBatchHandler?: (batchId?: string) => void,
     *   dismissBatchHandler?: (batchId?: string) => void,
     * }} handlers
     */
    configure({
      cancelHandler,
      retryHandler,
      pauseHandler,
      resumeHandler,
      reorderHandler,
      exportLogsHandler,
      cancelBatchHandler,
      retryBatchHandler,
      dismissBatchHandler,
    }) {
      onCancel = cancelHandler;
      onRetry = retryHandler;
      onPause = pauseHandler || (() => {});
      onResume = resumeHandler || (() => {});
      onReorder = reorderHandler || (() => {});
      onExportLogs = exportLogsHandler || (() => {});
      onCancelBatch = cancelBatchHandler || (() => {});
      onRetryBatch = retryBatchHandler || (() => {});
      onDismissBatch = dismissBatchHandler || (() => {});
    },
    ensureContainer,
    ensureTask,
    /** @param {string[]} ids */
    reorderCards(ids) {
      const list = getList(ensureContainer());
      for (const id of ids) {
        const card = getCard(id);
        if (card) list?.append(card);
      }
    },
    setQueued,
    setActive,
    setPausing,
    setPaused,
    update,
    setRetrying,
    setCompleted,
    setAborted,
    setFailed,
    renderBatch,
    clearBatch,
    refreshTexts() {
      const container = ensureContainer();
      const titleNode = container.querySelector('[data-role="progress-title"]');
      if (titleNode) titleNode.textContent = t("progress.queueTitle", "Downloads");
      container
        .querySelector('[data-role="progress-export"]')
        ?.setAttribute("aria-label", t("progress.exportLog", "Export CSV log"));
      container.querySelectorAll('[id^="tel-downloader-progress-"]').forEach((card) => {
        if (card instanceof HTMLElement) refreshCardTexts(card);
      });
      if (lastBatch) renderBatch(lastBatch);
      updateSummary();
    },
    refreshTheme() {
      const container = queryShell(`#${PROGRESS_CONTAINER_ID}`);
      if (!(container instanceof HTMLElement)) return;
      shellTheme.applyTo(container);
      const exportButtonNode = container.querySelector('[data-role="progress-export"]');
      if (exportButtonNode instanceof HTMLElement) {
        const devMode = (() => {
          try {
            return localStorage.getItem("tel_devmode") === "1";
          } catch {
            return false;
          }
        })();
        exportButtonNode.style.display = devMode ? "inline-flex" : "none";
      }
    },
  };
})();
