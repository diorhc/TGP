import { createElement, triggerAnchorDownload } from "../../dom.js";
import { downloadsModule } from "../../download/index.js";
import { i18n } from "../../i18n.js";
import { showNotification } from "../../notifications.js";
import { isPlainObject, normalizeSettings, parseFilterRules, safeJsonParse } from "../../pure.js";
import { state } from "../../state.js";
import { settingsBuilder } from "../controls.js";
import { reportModule } from "./report.js";

/**
 * @param {{
 *   t: (key: string, fallback?: string) => string,
 *   markDirty: (event?: Event) => void,
 *   onImport: (settings: Record<string, unknown>) => void,
 * }} params
 */
export const createAdvancedView = ({ t, markDirty, onImport }) => {
  const advancedView = createElement("div", {
    className: "tel-settings-view tel-settings-advanced-view",
  });
  const advancedList = createElement("div", { className: "tel-settings-list" });

  const language = settingsBuilder.createSelectCard(
    "tel-setting-language",
    t("settings.language.title", "Language"),
    t("settings.language.desc", "Choose interface language"),
    state.settings.uiLanguage,
    i18n.getLanguageOptions().map((option) => ({
      value: option.value,
      label:
        option.value === "auto" ? t("settings.language.auto", "Automatic (browser)") : option.label,
    })),
  );
  language.select.addEventListener("change", markDirty);

  const resumeCache = settingsBuilder.createToggleCard(
    "tel-setting-resume-cache",
    t("settings.resumeCache.title", "Resume cache"),
    t(
      "settings.resumeCache.desc",
      "Keep checkpoints of unfinished downloads for 24 hours (up to 256 MiB)",
    ),
    state.settings.enableResumeCache,
  );
  resumeCache.input.addEventListener("change", markDirty);

  const resumeCacheUsage = createElement("p", { className: "tel-settings-row-desc" });
  const clearResumeCacheButton = createElement("button", {
    type: "button",
    className: "tel-settings-secondary-btn",
    text: t("settings.resumeCache.clear", "Clear cache"),
  });

  const refreshResumeCacheStats = async () => {
    try {
      const stats = await downloadsModule.getResumeCacheStats();
      if (!stats?.supported) {
        resumeCacheUsage.textContent = t(
          "settings.resumeCache.unavailable",
          "Browser storage is unavailable",
        );
        /** @type {HTMLButtonElement} */ (clearResumeCacheButton).disabled = true;
        return;
      }
      const size = `${(stats.bytes / (1024 * 1024)).toFixed(1)} MiB`;
      resumeCacheUsage.textContent = t("settings.resumeCache.usage", "{count} checkpoints · {size}")
        .replace("{count}", String(stats.records))
        .replace("{size}", size);
      /** @type {HTMLButtonElement} */ (clearResumeCacheButton).disabled = stats.records === 0;
    } catch {
      resumeCacheUsage.textContent = t(
        "settings.resumeCache.unavailable",
        "Browser storage is unavailable",
      );
      /** @type {HTMLButtonElement} */ (clearResumeCacheButton).disabled = true;
    }
  };

  clearResumeCacheButton.addEventListener("click", async () => {
    try {
      if (!(await downloadsModule.clearResumeCache()))
        throw new Error(t("settings.resumeCache.unavailable", "Browser storage is unavailable"));
      showNotification(t("settings.resumeCache.cleared", "Resume cache cleared"), "success");
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      showNotification(msg, "error");
    }
    await refreshResumeCacheStats();
  });

  const shortcutsWrap = createElement("div");
  const kbdRow = createElement("div", { className: "tel-kbd-row" });
  ["←", "→", "↑", "↓", "Space", "M", "P", "Home", "Ctrl+C", "Alt+,"].forEach((keyLabel) => {
    kbdRow.append(createElement("kbd", { className: "tel-kbd", text: keyLabel }));
  });
  shortcutsWrap.append(
    createElement("p", {
      className: "tel-settings-row-title",
      text: t("settings.keyboard.title", "Keyboard shortcuts"),
    }),
    kbdRow,
  );
  const shortcutsRow = createElement("div", {
    className: "tel-settings-row tel-settings-info-row",
  });
  shortcutsRow.append(
    shortcutsWrap,
    createElement("div", { className: "tel-settings-row-controls" }),
  );

  const diagnosticsWrap = createElement("div");
  diagnosticsWrap.append(
    createElement("p", {
      className: "tel-settings-row-title",
      text: t("settings.diagnostics.title", "Diagnostics"),
    }),
    createElement("p", {
      className: "tel-settings-row-desc",
      text: t("settings.diagnostics.desc", "Copy runtime report for debugging and issue tickets"),
    }),
  );
  const diagnosticsButton = createElement("button", {
    type: "button",
    className: "tel-settings-secondary-btn",
    text: t("settings.diagnostics.copy", "Copy diagnostics report"),
  });
  diagnosticsButton.addEventListener("click", async () => {
    try {
      await reportModule.copyDiagnostics(t);
      showNotification(t("settings.diagnostics.copied", "Diagnostics copied"), "success");
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      showNotification(
        `${t("settings.diagnostics.copyError", "Failed to copy diagnostics")}: ${msg}`,
        "error",
      );
    }
  });
  const diagnosticsControls = createElement("div", { className: "tel-settings-row-controls" });
  diagnosticsControls.append(diagnosticsButton);
  const diagnosticsRow = createElement("div", {
    className: "tel-settings-row tel-settings-info-row",
  });
  diagnosticsRow.append(diagnosticsWrap, diagnosticsControls);
  const health = createElement("p", {
    className: "tel-settings-row-desc",
    attributes: { "data-role": "telegram-health" },
  });
  diagnosticsWrap.append(health);
  void reportModule.checkTelegram().then(({ missing }) => {
    health.textContent = missing.length
      ? t("settings.diagnostics.limited", "Not found in this page: {list}").replace(
          "{list}",
          missing.join(", "),
        )
      : t("settings.diagnostics.ok", "Everything the script needs was found");
  });

  /** @param {string} key @param {string} id @param {string} title @param {string} [description] */
  const toggle = (key, id, title, description = "") => {
    const card = settingsBuilder.createToggleCard(
      id,
      title,
      description,
      state.settings[/** @type {"confirmSend"} */ (key)] === true,
    );
    card.input.addEventListener("change", markDirty);
    return { key, card };
  };
  const toggles = [
    toggle(
      "confirmSend",
      "tel-setting-confirm-send",
      t("settings.confirmSend.title", "Ask before sending"),
      t("settings.confirmSend.desc", "Stickers, GIF and voice messages"),
    ),
    toggle(
      "messageDetails",
      "tel-setting-message-details",
      t("details.title", "Message details"),
      t("settings.details.desc", "Alt + click a message: exact time, ID, file name and size"),
    ),
    toggle(
      "rememberPlayback",
      "tel-setting-remember-playback",
      t("settings.playback.title", "Remember volume and speed"),
    ),
    toggle(
      "streamerMode",
      "tel-setting-streamer",
      t("settings.streamer.title", "Streamer mode"),
      t("settings.streamer.desc", "Blurs names, avatars and previews until you point at them"),
    ),
    toggle(
      "hideStories",
      "tel-setting-hide-stories",
      t("settings.hideStories.title", "Hide stories"),
    ),
    toggle(
      "hideReactions",
      "tel-setting-hide-reactions",
      t("settings.hideReactions.title", "Hide reactions"),
    ),
  ];
  const seekStep = settingsBuilder.createSelectCard(
    "tel-setting-seek-step",
    t("settings.seekStep.title", "Seek step"),
    "← →",
    String(state.settings.seekStep),
    [5, 10, 15, 30].map((value) => ({ value: String(value), label: String(value) })),
  );
  seekStep.select.addEventListener("change", markDirty);

  const filtersRow = createElement("div", {
    className: "tel-settings-row tel-settings-row--stacked",
  });
  const filtersWrap = createElement("div", { className: "tel-settings-select-meta" });
  const filtersTitle = t("settings.filters.title", "Message filters");
  const filters = createElement("textarea", {
    className: "tel-settings-input tel-scroll",
    attributes: {
      id: "tel-setting-filters",
      rows: "4",
      maxlength: "20000",
      spellcheck: "false",
      "aria-label": filtersTitle,
      placeholder: "casino\n/\\bpromo\\b/i\n[Chat name]\nspoiler",
    },
  });
  filters.value = state.settings.messageFilters;
  const filtersError = createElement("p", {
    className: "tel-settings-row-desc",
    attributes: { role: "status" },
  });
  const checkFilters = () => {
    const { errors } = parseFilterRules(filters.value);
    filtersError.textContent = errors.length
      ? t("settings.filters.error", "Skipped rules: {list}").replace(
          "{list}",
          errors.slice(0, 5).join(" · "),
        )
      : "";
  };
  filters.addEventListener("input", (event) => {
    markDirty(event);
    checkFilters();
  });
  checkFilters();
  filtersWrap.append(
    createElement("p", { className: "tel-settings-row-title", text: filtersTitle }),
    createElement("p", {
      className: "tel-settings-row-desc",
      text: t(
        "settings.filters.desc",
        "One rule per line: words or /regex/. [Chat name] limits the rules below it. Matching messages collapse only for you.",
      ),
    }),
    filters,
    filtersError,
  );
  filtersRow.append(filtersWrap);

  const backupRow = createElement("div", { className: "tel-settings-row tel-settings-info-row" });
  const backupWrap = createElement("div");
  backupWrap.append(
    createElement("p", {
      className: "tel-settings-row-title",
      text: t("settings.backup.title", "Settings file"),
    }),
  );
  const exportButton = createElement("button", {
    type: "button",
    className: "tel-settings-secondary-btn",
    text: t("settings.backup.export", "Export"),
  });
  const importButton = createElement("button", {
    type: "button",
    className: "tel-settings-secondary-btn",
    text: t("settings.backup.import", "Import"),
  });
  const importInput = createElement("input", {
    type: "file",
    className: "tel-settings-hidden-input",
    attributes: { accept: ".json,application/json", tabindex: "-1", "aria-hidden": "true" },
  });
  exportButton.addEventListener("click", () => {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(normalizeSettings(state.settings), null, 2)], {
        type: "application/json",
      }),
    );
    triggerAnchorDownload(url, "telegram-plus-settings.json");
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  });
  importButton.addEventListener("click", () => importInput.click());
  importInput.addEventListener("change", async () => {
    const file = importInput.files?.[0];
    importInput.value = "";
    if (!file) return;
    const parsed = file.size < 262144 ? safeJsonParse(await file.text(), null) : null;
    if (!isPlainObject(parsed) || !("downloadLocation" in parsed)) {
      showNotification(
        t("settings.backup.failed", "This is not a Telegram + settings file"),
        "error",
      );
      return;
    }
    onImport(parsed);
  });
  const backupControls = createElement("div", { className: "tel-settings-row-controls" });
  backupControls.append(exportButton, importButton, importInput);
  backupRow.append(backupWrap, backupControls);

  const resumeCacheWrap = createElement("div");
  resumeCacheWrap.append(
    createElement("p", {
      className: "tel-settings-row-title",
      text: t("settings.resumeCache.title", "Resume cache"),
    }),
    resumeCacheUsage,
  );
  const resumeCacheControls = createElement("div", { className: "tel-settings-row-controls" });
  resumeCacheControls.append(clearResumeCacheButton);
  const resumeCacheRow = createElement("div", {
    className: "tel-settings-row tel-settings-info-row",
  });
  resumeCacheRow.append(resumeCacheWrap, resumeCacheControls);

  advancedList.append(
    language.row,
    ...toggles.map(({ card }) => card.row),
    seekStep.row,
    filtersRow,
    resumeCache.row,
    resumeCacheRow,
    shortcutsRow,
    backupRow,
    diagnosticsRow,
  );
  void refreshResumeCacheStats();
  advancedView.append(advancedList);

  return {
    view: advancedView,
    language,
    resumeCache,
    /** Settings that only this view edits. */
    values: () => ({
      ...Object.fromEntries(toggles.map(({ key, card }) => [key, card.input.checked])),
      seekStep: Number(seekStep.select.value),
      messageFilters: filters.value,
    }),
  };
};
