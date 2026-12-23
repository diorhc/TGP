import { randomId, triggerAnchorDownload } from "../dom.js";
import { i18n } from "../i18n.js";
import { showNotification, showNotificationIfEnabled } from "../notifications.js";
import {
  getCancelPlan,
  getQueueActivationIndexes,
  getRetryPlan,
  shouldRetryDownloadError,
  summarizeBatch,
} from "../pure.js";
import { logger, MAX_ACTIVE_DOWNLOADS, MAX_RETRIES, RETRY_DELAY_BASE, state } from "../state.js";
import { progressFactory } from "./progress-ui.js";

/**
 * @typedef {{
 *   status: string,
 *   delivery?: string,
 *   detached?: boolean,
 * }} TelBatchOutcome
 *
 * @typedef {{
 *   id: string,
 *   total: number,
 *   taskIds: Set<string>,
 *   outcomes: Map<string, TelBatchOutcome>,
 *   hideTimer: ReturnType<typeof setTimeout> | null,
 * }} TelDownloadBatch
 *
 * @typedef {{
 *   at: string,
 *   event: string,
 *   taskId: string,
 *   mediaKind: string,
 *   details: string,
 * }} TelQueueEvent
 */

export const queueManager = (() => {
  /** @type {Map<string, TelDownloadTask>} */
  const tasks = new Map();
  /** @type {TelDownloadTask[]} */
  const pending = [];
  /** @type {Set<string>} */
  const active = new Set();
  /** @type {TelQueueEvent[]} */
  const eventLog = [];
  const MAX_LOG_ENTRIES = 500;
  /** @type {Map<string, TelDownloadBatch>} */
  const batches = new Map();
  const BATCH_HIDE_DELAY_MS = 12000;
  /** @type {string | null} */
  let visibleBatchId = null;

  /**
   * @param {string} event
   * @param {TelDownloadTask | null} task
   * @param {string} [details]
   */
  const pushEventLog = (event, task, details = "") => {
    eventLog.push({
      at: new Date().toISOString(),
      event,
      taskId: task?.id || "",
      mediaKind: task?.mediaKind || "",
      details,
    });
    if (eventLog.length > MAX_LOG_ENTRIES) {
      eventLog.splice(0, eventLog.length - MAX_LOG_ENTRIES);
    }
  };

  const exportLogsCsv = () => {
    if (eventLog.length === 0) {
      showNotification(i18n.t("progress.noLog", "No download events yet"), "info");
      return;
    }

    /** @param {unknown} value */
    const escapeCsv = (value) => {
      const text = String(value ?? "");
      return `"${/^\s*[=+@-]/.test(text) ? "'" : ""}${text.replace(/"/g, '""')}"`;
    };
    const rows = [
      ["at", "event", "taskId", "mediaKind", "details"],
      ...eventLog.map((entry) => [
        entry.at,
        entry.event,
        entry.taskId,
        entry.mediaKind,
        entry.details,
      ]),
    ];
    const csv = `${rows.map((row) => row.map(escapeCsv).join(",")).join("\n")}\n`;

    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const blobUrl = URL.createObjectURL(blob);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    try {
      triggerAnchorDownload(blobUrl, `telegram-plus-download-log-${stamp}.csv`);
      showNotification(i18n.t("progress.logExported", "Download log exported"), "success");
    } finally {
      setTimeout(() => URL.revokeObjectURL(blobUrl), 3000);
    }
  };

  const hasRetryTimers = () => Array.from(tasks.values()).some((task) => Boolean(task?.retryTimer));

  const getDiagnosticsSnapshot = () => {
    /** @type {Record<string, number>} */
    const initialCounts = {};
    const statusCounts = Array.from(tasks.values()).reduce((acc, task) => {
      const status = task?.status || "unknown";
      acc[status] = (acc[status] || 0) + 1;
      return acc;
    }, initialCounts);

    return {
      batchCount: batches.size,
      pendingCount: pending.length,
      activeCount: active.size,
      totalTasks: tasks.size,
      maxActiveDownloads: activeLimit(),
      statusCounts,
      recentEvents: eventLog.slice(-20),
    };
  };

  const isQueueIdle = () => active.size === 0 && pending.length === 0 && !hasRetryTimers();

  const activeLimit = () => {
    const value = Number(state.settings?.maxActiveDownloads);
    if (!Number.isFinite(value)) return MAX_ACTIVE_DOWNLOADS;
    return Math.min(4, Math.max(1, Math.round(value)));
  };

  const updateQueuedPositions = () => {
    pending.forEach((task, index) => {
      progressFactory.setQueued(task.id, task.fileName, index + 1);
    });
  };

  /**
   * @param {string} sourceTaskId
   * @param {string} targetTaskId
   */
  const reorder = (sourceTaskId, targetTaskId) => {
    const sourceIndex = pending.findIndex((task) => task.id === sourceTaskId);
    const targetIndex = pending.findIndex((task) => task.id === targetTaskId);
    if (sourceIndex < 0 || targetIndex < 0 || sourceIndex === targetIndex) return;

    const [moved] = pending.splice(sourceIndex, 1);
    pending.splice(targetIndex, 0, moved);
    progressFactory.reorderCards(pending.map((item) => item.id));
    pushEventLog("reordered", moved, `position:${targetIndex + 1}`);
    updateQueuedPositions();
  };

  /**
   * @param {TelDownloadBatch} batch
   * @returns {Array<{ status: string, delivery?: string }>}
   */
  const getBatchEntries = (batch) =>
    Array.from(batch.taskIds, (taskId) => {
      const storedOutcome = batch.outcomes.get(taskId);
      if (storedOutcome?.detached) return storedOutcome;
      const task = tasks.get(taskId);
      if (task) return { status: task.status, delivery: task.delivery };
      return storedOutcome || { status: "queued" };
    });

  /** @param {TelDownloadTask} task */
  const recordOutcome = (task) => {
    if (!task?.batchIds) return;
    for (const batchId of task.batchIds) {
      const batch = batches.get(batchId);
      if (batch) batch.outcomes.set(task.id, { status: task.status, delivery: task.delivery });
    }
  };

  /** @param {string | null} [batchId] */
  const dismissBatch = (batchId = visibleBatchId) => {
    if (!batchId) return;
    const batch = batches.get(batchId);
    if (batch?.hideTimer) clearTimeout(batch.hideTimer);
    if (batch) {
      for (const id of batch.taskIds) tasks.get(id)?.batchIds?.delete(batchId);
    }
    batches.delete(batchId);
    if (batchId === visibleBatchId) {
      visibleBatchId = null;
      progressFactory.clearBatch();
    }
  };

  /** @param {string} batchId */
  const publishBatch = (batchId) => {
    if (!batchId || batchId !== visibleBatchId) return;
    const batch = batches.get(batchId);
    if (!batch) return;

    const summary = summarizeBatch(getBatchEntries(batch));
    const count = Math.max(batch.total, summary.total);
    const percent = count > 0 ? Math.floor((summary.done / count) * 100) : 0;
    const outcome = summary.failed
      ? "failed"
      : percent < 100
        ? "pending"
        : summary.aborted
          ? "cancelled"
          : "success";
    const terminal = summary.finished + summary.failed + summary.aborted;

    progressFactory.renderBatch({
      id: batch.id,
      title: i18n.t("progress.batchTitle", "Batch · {count}").replace("{count}", String(count)),
      status: i18n
        .t("progress.batchStatus", "{done} of {total} · {failed} failed")
        .replace("{done}", String(summary.done))
        .replace("{total}", String(count))
        .replace("{failed}", String(summary.failed)),
      delivery: terminal
        ? i18n
            .t(
              "progress.batchDelivery",
              "{disk} saved to disk · {browser} handed to browser · {aborted} cancelled",
            )
            .replace("{disk}", String(summary.savedToDisk))
            .replace("{browser}", String(summary.handedToBrowser))
            .replace("{aborted}", String(summary.aborted))
        : "",
      percent,
      outcome,
      canCancel: summary.outstanding > 0,
      canRetry: summary.failed > 0,
    });

    if (batch.hideTimer) {
      clearTimeout(batch.hideTimer);
      batch.hideTimer = null;
    }
    if (summary.total >= count && summary.outstanding === 0 && summary.failed === 0) {
      batch.hideTimer = setTimeout(() => {
        batch.hideTimer = null;
        if (visibleBatchId === batch.id) dismissBatch(batch.id);
      }, BATCH_HIDE_DELAY_MS);
    }
  };

  /** @param {TelDownloadTask} task */
  const publishTaskBatches = (task) => {
    if (!task?.batchIds) return;
    for (const batchId of task.batchIds) publishBatch(batchId);
  };

  const createBatch = (total = 0) => {
    if (visibleBatchId) dismissBatch(visibleBatchId);
    const id = randomId("batch");
    /** @type {TelDownloadBatch} */
    const batch = {
      id,
      total: Number.isFinite(total) ? Math.max(0, Math.floor(total)) : 0,
      taskIds: new Set(),
      outcomes: new Map(),
      hideTimer: null,
    };
    batches.set(id, batch);
    visibleBatchId = id;
    return id;
  };

  /**
   * @param {TelDownloadTask} task
   * @param {string} batchId
   */
  const attachTaskToBatch = (task, batchId) => {
    const batch = batches.get(batchId);
    if (!batch) return;
    if (!task.batchIds) task.batchIds = new Set();
    task.batchIds.add(batchId);
    batch.taskIds.add(task.id);
    batch.outcomes.set(task.id, { status: task.status, delivery: task.delivery });
  };

  /**
   * @param {TelDownloadTask} task
   * @param {boolean} [removeTask]
   */
  const finalizeTask = (task, removeTask = false) => {
    active.delete(task.id);
    task.abortController = null;
    updateQueuedPositions();
    processQueue();
    if (removeTask) {
      if (task.retryTimer) {
        clearTimeout(task.retryTimer);
        task.retryTimer = null;
      }
      tasks.delete(task.id);
      task.release?.();
    }
    recordOutcome(task);
    publishTaskBatches(task);
  };

  /**
   * @param {TelDownloadTask} task
   * @param {TelErrorLike} error
   */
  const scheduleRetry = (task, error) => {
    // The limit is for attempts without progress: a long file on a weak network may
    // drop many times and still finish.
    const kept = task.pausedSink?.part.nextOffset ?? task.resumeState?.nextOffset ?? 0;
    if (kept > (task.retryOffset || 0)) {
      task.retryOffset = kept;
      task.retryCount = 0;
    }
    const retryPlan = getRetryPlan({
      retryCount: task.retryCount,
      error,
      maxRetries: MAX_RETRIES,
      baseDelay: RETRY_DELAY_BASE,
    });
    task.retryCount = retryPlan.retryCount;

    if (retryPlan.action === "fail") {
      const errorMessage = String(error?.message || "");
      task.status = "failed";
      task.resumeState = null;
      // Browser errors can contain private URLs and filenames. Keep only a status category.
      const status = /^Unexpected response: (\d{3})$/.exec(errorMessage)?.[1];
      pushEventLog("failed", task, status ? `HTTP ${status}` : "transfer failed");
      progressFactory.setFailed(
        task.id,
        errorMessage || i18n.t("notification.downloadFailed", "Download failed"),
      );
      showNotificationIfEnabled(
        `${i18n.t("notification.downloadFailed", "Download failed")}: ${task.fileName}`,
        "error",
      );
      finalizeTask(task);
      return;
    }

    const delay = retryPlan.delay;
    task.status = "retrying";
    pushEventLog("retrying", task, `attempt:${task.retryCount} delayMs:${delay}`);
    progressFactory.setRetrying(task.id, task.fileName, task.retryCount, delay);
    finalizeTask(task);
    task.retryTimer = setTimeout(() => {
      task.retryTimer = null;
      task.status = "queued";
      pending.unshift(task);
      updateQueuedPositions();
      processQueue();
      recordOutcome(task);
      publishTaskBatches(task);
    }, delay);
  };

  const processQueue = () => {
    if (pending.length === 0) return;

    const activationIndexes = getQueueActivationIndexes({
      pendingStatuses: pending.map((task) => task.status),
      activeCount: active.size,
      maxActive: activeLimit(),
    });

    if (activationIndexes.length === 0) return;

    /** @type {TelDownloadTask[]} */
    const tasksToStart = [];
    for (let index = activationIndexes.length - 1; index >= 0; index -= 1) {
      const pendingIndex = activationIndexes[index];
      const [task] = pending.splice(pendingIndex, 1);
      if (task) tasksToStart.unshift(task);
    }

    tasksToStart.forEach((task) => {
      if (task?.status !== "queued") return;

      active.add(task.id);
      task.status = "active";
      pushEventLog("started", task);
      const controller = new AbortController();
      task.abortController = controller;
      progressFactory.setActive(task.id, task.fileName);
      recordOutcome(task);
      publishTaskBatches(task);
      updateQueuedPositions();

      Promise.resolve()
        .then(() => {
          controller.signal.throwIfAborted();
          return task.execute(task);
        })
        .then(() => {
          controller.signal.throwIfAborted();
          task.status = "completed";
          pushEventLog("completed", task);
          try {
            task.onComplete?.();
          } catch {}
          progressFactory.setCompleted(task.id, task.delivery);
          finalizeTask(task, true);
          if (
            isQueueIdle() &&
            !Array.from(tasks.values()).some((item) => item.status === "failed")
          ) {
            showNotificationIfEnabled(
              `${i18n.t("notification.downloadCompleted", "Download completed")}: ${task.fileName}`,
              "success",
            );
          }
        })
        .catch((error) => {
          const errName = error && typeof error === "object" && "name" in error ? error.name : "";
          // A pause can race with a dropped connection; cancelling always wins over it.
          if (
            task.pauseRequested &&
            task.status !== "aborted" &&
            (errName === "AbortError" || shouldRetryDownloadError(error))
          ) {
            task.pauseRequested = false;
            task.status = "paused";
            pushEventLog(
              "paused",
              task,
              task.resumeState || task.pausedSink ? "kept partial data" : "no partial data",
            );
            progressFactory.setPaused(task.id);
            recordOutcome(task);
            finalizeTask(task);
            return;
          }
          if (errName === "AbortError" || task.status === "aborted") {
            task.clearResume?.();
            task.status = "aborted";
            pushEventLog("aborted", task, "abort signal");
            progressFactory.setAborted(task.id);
            finalizeTask(task, true);
            return;
          }

          const failure =
            error && typeof error === "object" && "message" in error
              ? /** @type {TelErrorLike} */ (error)
              : new Error(String(error));
          logger.error(String(failure.message || failure));
          scheduleRetry(task, failure);
        });
    });
  };

  /**
   * @param {TelDownloadTask} task
   * @param {{ batchId?: string }} [options]
   */
  const enqueue = (task, options = {}) => {
    const existing = Array.from(tasks.values()).find(
      (item) =>
        item.url === task.url &&
        item.mediaKind === task.mediaKind &&
        ["queued", "active", "retrying", "paused"].includes(item.status),
    );
    if (existing) {
      if (options.batchId) {
        attachTaskToBatch(existing, options.batchId);
        publishBatch(options.batchId);
      }
      // An explicit individual request must survive cancellation of a shared batch.
      if (!options.batchId) existing.ownerBatchId = null;
      // Asking for a paused file again means "continue", not a second copy.
      if (existing.status === "paused") resume(existing.id);
      return existing.id;
    }
    task.ownerBatchId = options.batchId || null;
    task.retryCount = task.retryCount || 0;
    task.status = "queued";
    tasks.set(task.id, task);
    if (options.batchId) attachTaskToBatch(task, options.batchId);
    pushEventLog("queued", task);
    progressFactory.ensureTask(task.id, task.fileName);
    pending.push(task);
    progressFactory.setQueued(task.id, task.fileName, pending.length);
    processQueue();
    publishTaskBatches(task);
    return task.id;
  };

  /**
   * Hold a task without discarding the bytes it already received.
   * @param {string} taskId
   */
  const pause = (taskId) => {
    const task = tasks.get(taskId);
    if (!task || task.committing) return;
    if (task.status === "queued") {
      const index = pending.findIndex((item) => item.id === taskId);
      if (index < 0) return;
      pending.splice(index, 1);
      task.status = "paused";
      pushEventLog("paused", task, "while queued");
      progressFactory.setPaused(task.id);
      updateQueuedPositions();
      recordOutcome(task);
      publishTaskBatches(task);
      return;
    }
    if (task.status !== "active" || !task.abortController) return;
    task.pauseRequested = true;
    pushEventLog("pausing", task);
    progressFactory.setPausing(task.id);
    task.abortController.abort(new DOMException("Paused", "AbortError"));
  };

  /** @param {string} taskId */
  const resume = (taskId) => {
    const task = tasks.get(taskId);
    if (task?.status !== "paused") return;
    task.pauseRequested = false;
    task.status = "queued";
    pushEventLog("resumed", task);
    pending.unshift(task);
    updateQueuedPositions();
    processQueue();
    recordOutcome(task);
    publishTaskBatches(task);
  };

  /** @param {string} taskId */
  const cancel = (taskId) => {
    const task = tasks.get(taskId);
    if (!task || task.committing || task.status === "aborted") return;
    if (["failed", "retrying"].includes(task.status)) {
      if (task.retryTimer) clearTimeout(task.retryTimer);
      task.retryTimer = null;
      task.status = "aborted";
      task.clearResume?.();
      progressFactory.setAborted(task.id);
      tasks.delete(task.id);
      task.release?.();
      pushEventLog("aborted", task, "dismissed");
      recordOutcome(task);
      publishTaskBatches(task);
      return;
    }

    if (task.retryTimer) {
      clearTimeout(task.retryTimer);
      task.retryTimer = null;
    }

    if (task.status === "paused") {
      task.pauseRequested = false;
      task.status = "aborted";
      task.resumeState = null;
      pushEventLog("aborted", task, "cancelled while paused");
      progressFactory.setAborted(task.id);
      task.clearResume?.();
      tasks.delete(task.id);
      task.release?.();
      recordOutcome(task);
      publishTaskBatches(task);
      return;
    }

    const pendingIndex = pending.findIndex((item) => item.id === taskId);
    const cancelPlan = getCancelPlan({
      inPendingQueue: pendingIndex >= 0,
      hasAbortController: Boolean(task.abortController),
    });

    if (cancelPlan === "remove-pending") {
      pending.splice(pendingIndex, 1);
      task.status = "aborted";
      pushEventLog("aborted", task, "cancelled while queued");
      progressFactory.setAborted(task.id);
      task.clearResume?.();
      tasks.delete(task.id);
      task.release?.();
      updateQueuedPositions();
      recordOutcome(task);
      publishTaskBatches(task);
      return;
    }

    if (cancelPlan === "abort-active") {
      task.pauseRequested = false;
      task.status = "aborted";
      pushEventLog("aborted", task, "cancelled while active");
      task.clearResume?.();
      task.abortController?.abort();
      recordOutcome(task);
      publishTaskBatches(task);
    }
  };

  /** @param {string} taskId */
  const retry = (taskId) => {
    const task = tasks.get(taskId);
    if (!task) return;
    if (task.status !== "failed" || active.has(taskId)) return;
    if (
      Array.from(tasks.values()).some(
        (item) =>
          item !== task &&
          item.url === task.url &&
          item.mediaKind === task.mediaKind &&
          ["queued", "active", "retrying"].includes(item.status),
      )
    )
      return;
    if (task.retryTimer) {
      clearTimeout(task.retryTimer);
      task.retryTimer = null;
    }
    task.retryCount = 0;
    task.status = "queued";
    pushEventLog("manual-retry", task);
    pending.unshift(task);
    updateQueuedPositions();
    processQueue();
    recordOutcome(task);
    publishTaskBatches(task);
  };

  /** Re-read the concurrency setting and start waiting tasks if slots were added. */
  const refreshConcurrency = () => {
    processQueue();
    updateQueuedPositions();
    if (visibleBatchId) publishBatch(visibleBatchId);
  };

  /** @param {string | null} [batchId] */
  const cancelBatch = (batchId = visibleBatchId) => {
    if (!batchId) return;
    const batch = batches.get(batchId);
    if (!batch) return;
    let cancelled = 0;
    for (const taskId of Array.from(batch.taskIds)) {
      const task = tasks.get(taskId);
      if (!task || task.committing || !task.batchIds?.has(batchId)) continue;
      if (!["queued", "active", "retrying", "paused"].includes(task.status)) continue;
      if (task.ownerBatchId === batchId) cancel(taskId);
      else {
        task.batchIds?.delete(batchId);
        batch.outcomes.set(task.id, { status: "aborted", detached: true });
      }
      cancelled += 1;
    }
    if (cancelled > 0) {
      pushEventLog("batch-cancelled", null, `cancelled:${cancelled}`);
      publishBatch(batch.id);
    }
  };

  /** @param {string | null} [batchId] */
  const retryFailedBatch = (batchId = visibleBatchId) => {
    if (!batchId) return;
    const batch = batches.get(batchId);
    if (!batch) return;
    let retried = 0;
    for (const taskId of Array.from(batch.taskIds)) {
      const task = tasks.get(taskId);
      if (!task?.batchIds?.has(batchId) || task.status !== "failed" || active.has(taskId)) continue;
      retry(taskId);
      retried += 1;
    }
    if (retried > 0) {
      pushEventLog("batch-retry", null, `retried:${retried}`);
      publishBatch(batch.id);
    }
  };

  progressFactory.configure({
    cancelHandler: cancel,
    retryHandler: retry,
    pauseHandler: pause,
    resumeHandler: resume,
    reorderHandler: reorder,
    exportLogsHandler: exportLogsCsv,
    cancelBatchHandler: cancelBatch,
    retryBatchHandler: retryFailedBatch,
    dismissBatchHandler: dismissBatch,
  });

  return {
    enqueue,
    cancel,
    retry,
    pause,
    resume,
    refreshConcurrency,
    createBatch,
    cancelBatch,
    retryFailedBatch,
    dismissBatch,
    isIdle: isQueueIdle,
    exportLogsCsv,
    getDiagnosticsSnapshot,
  };
})();
