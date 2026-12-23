import { createElement } from "../../dom.js";
import { downloadCompatibility } from "../../download/compat.js";
import { state } from "../../state.js";
import { settingsBuilder } from "../controls.js";

/**
 * @param {{
 *   t: (key: string, fallback?: string) => string,
 *   markDirty: (event?: Event) => void,
 *   getDraftAppearance: () => { uiStyle: TelUiStyle, uiTheme: TelUiTheme, uiSurface: TelUiSurface },
 *   setDraftAppearance: (next: { uiStyle?: TelUiStyle, uiTheme?: TelUiTheme, uiSurface?: TelUiSurface }) => void,
 *   onPreviewSync: () => void,
 * }} params
 */
export const createHomeView = ({
  t,
  markDirty,
  getDraftAppearance,
  setDraftAppearance,
  onPreviewSync,
}) => {
  const homeView = createElement("div", {
    className: "tel-settings-view tel-settings-settings-view",
  });
  const homeList = createElement("div", { className: "tel-settings-list" });

  const notifications = settingsBuilder.createToggleCard(
    "tel-setting-notifications",
    t("settings.notifications.title", "Notifications"),
    t("settings.notifications.desc", "Show download status, errors and successful saves"),
    state.settings.enableNotifications,
  );
  const keyboard = settingsBuilder.createToggleCard(
    "tel-setting-keyboard",
    t("settings.keyboard.title", "Keyboard shortcuts"),
    t("settings.keyboard.desc", "Video control with arrows, M, P and Home in WebK/WebZ"),
    state.settings.enableKeyboardShortcuts,
  );
  const adblock = settingsBuilder.createToggleCard(
    "tel-setting-adblock",
    t("settings.adblock.title", "Ad blocking"),
    t("settings.adblock.desc", "Hide sponsored blocks and ad inserts"),
    state.settings.enableAdBlocking,
  );
  const streamCapture = settingsBuilder.createToggleCard(
    "tel-setting-stream-capture",
    t("settings.streamCapture.title", "Experimental stream capture"),
    t(
      "settings.streamCapture.desc",
      "For blob/MSE videos, try MediaRecorder capture on click (best effort)",
    ),
    state.settings.enableExperimentalStreamCapture,
  );

  const pickerSupported = downloadCompatibility.isSavePromptSupported();
  const pickerLabel = t("settings.downloadMode.picker", "Ask where to save");
  const downloadMode = settingsBuilder.createSelectCard(
    "tel-setting-download-mode",
    t("settings.downloadMode.title", "Download strategy"),
    t("settings.downloadMode.desc", "Browser mode, system picker or graceful fallback"),
    state.settings.downloadLocation,
    [
      {
        value: "browser",
        label: t("settings.downloadMode.browser", "Through browser"),
      },
      {
        value: "picker",
        label: pickerSupported
          ? pickerLabel
          : `${pickerLabel} ${t("settings.downloadMode.pickerUnsupportedSuffix", "(Chrome/Edge only)")}`,
      },
      {
        value: "tab",
        label: t("settings.downloadMode.tab", "Open in new tab"),
      },
      {
        value: "auto",
        label: t("settings.downloadMode.auto", "Auto-select with fallback"),
      },
    ],
  );

  const concurrency = settingsBuilder.createSelectCard(
    "tel-setting-concurrency",
    t("settings.concurrency.title", "Simultaneous downloads"),
    t("settings.concurrency.desc", "How many files the queue may transfer at once"),
    String(state.settings.maxActiveDownloads),
    [1, 2, 3, 4].map((value) => ({ value: String(value), label: String(value) })),
  );

  const fileNameTemplate = settingsBuilder.createTextCard(
    "tel-setting-file-name",
    t("settings.fileName.title", "File name pattern"),
    t("settings.fileName.desc", "Placeholders: {name}, {ext}, {date}, {time}, {index}, {chat}"),
    state.settings.fileNameTemplate,
    "{name}",
  );
  const rememberFileNames = settingsBuilder.createToggleCard(
    "tel-setting-file-history",
    t("settings.fileName.history.title", "Remember file names"),
    t("settings.fileName.history.desc", "Keep recent names to avoid duplicates between sessions"),
    state.settings.rememberFileNames,
  );

  [notifications.input, keyboard.input, adblock.input, streamCapture.input].forEach((node) => {
    node.addEventListener("change", markDirty);
  });
  concurrency.select.addEventListener("change", markDirty);
  fileNameTemplate.input.addEventListener("input", markDirty);
  rememberFileNames.input.addEventListener("change", markDirty);

  /** @param {HTMLElement} group */
  const attachSlidingThumb = (group) => {
    const thumb = createElement("span", {
      className: "tel-seg-thumb",
      attributes: { "aria-hidden": "true" },
    });
    group.prepend(thumb);
    const syncThumb = () => {
      const active = /** @type {HTMLElement | null} */ (
        group.querySelector(".tel-seg-btn.is-active")
      );
      if (!active || active.offsetWidth <= 0 || active.offsetHeight <= 0) {
        group.classList.remove("has-thumb");
        return;
      }
      group.classList.add("has-thumb");
      thumb.style.width = `${active.offsetWidth}px`;
      thumb.style.height = `${active.offsetHeight}px`;
      thumb.style.transform = `translate3d(${active.offsetLeft}px, ${active.offsetTop}px, 0)`;
    };
    if (typeof ResizeObserver === "function") {
      const ro = new ResizeObserver(syncThumb);
      ro.observe(group);
    }
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(syncThumb);
    }
    return syncThumb;
  };

  let syncStrategyThumb = () => {};
  const strategySelectWrap = downloadMode.row.querySelector(".tel-settings-select-wrap");
  if (strategySelectWrap) {
    strategySelectWrap.classList.add("is-enhanced");
    const strategyPills = createElement("div", {
      className: "tel-seg-group tel-seg-group--grid",
    });
    const strategyButtons = Array.from(downloadMode.select.options).map((option) => {
      const pill = createElement("button", {
        type: "button",
        className: `tel-seg-btn${option.value === downloadMode.select.value ? " is-active" : ""}`,
        text: option.textContent || option.value,
        title: option.textContent || option.value,
        attributes: { "data-strategy": option.value },
      });
      pill.addEventListener("click", () => {
        downloadMode.select.value = option.value;
        downloadMode.select.dispatchEvent(new Event("change", { bubbles: true }));
      });
      strategyPills.append(pill);
      return pill;
    });
    syncStrategyThumb = attachSlidingThumb(strategyPills);
    downloadMode.select.addEventListener("change", () => {
      markDirty();
      strategyButtons.forEach((pill) => {
        pill.classList.toggle("is-active", pill.dataset.strategy === downloadMode.select.value);
      });
      syncStrategyThumb();
    });
    strategySelectWrap.append(strategyPills);
  }

  homeList.append(
    notifications.row,
    keyboard.row,
    adblock.row,
    streamCapture.row,
    downloadMode.row,
    concurrency.row,
    fileNameTemplate.row,
    rememberFileNames.row,
  );

  const appearanceCard = createElement("div", { className: "tel-settings-view-card" });
  appearanceCard.append(
    createElement("p", {
      className: "tel-settings-row-title",
      text: t("settings.appearance.title", "Appearance"),
    }),
    createElement("p", {
      className: "tel-settings-row-desc",
      text: t("settings.appearance.desc", "Shell style, theme and Telegram surface"),
    }),
  );

  /**
   * @template {string} TVal
   * @param {Array<{ value: TVal, label: string }>} options
   * @param {"style" | "theme" | "surface"} datasetKey
   * @param {() => TVal} getValue
   * @param {(value: TVal) => void} onSelect
   */
  const createAppearanceGroup = (options, datasetKey, getValue, onSelect) => {
    const group = createElement("div", { className: "tel-seg-group" });
    const buttons = options.map((opt) => {
      const btn = createElement("button", {
        type: "button",
        className: `tel-seg-btn${opt.value === getValue() ? " is-active" : ""}`,
        text: opt.label,
        attributes: { [`data-${datasetKey}`]: opt.value },
      });
      btn.addEventListener("click", () => {
        onSelect(opt.value);
        markDirty();
        syncAppearanceButtons();
        onPreviewSync();
      });
      group.append(btn);
      return { value: opt.value, btn };
    });
    const syncThumb = attachSlidingThumb(group);
    return {
      group,
      sync: () => {
        const current = getValue();
        buttons.forEach((item) => {
          item.btn.classList.toggle("is-active", item.value === current);
        });
        syncThumb();
      },
      syncThumb,
    };
  };

  const styleSeg = createAppearanceGroup(
    [
      { value: "convex", label: t("settings.style.convex", "Convex") },
      { value: "island", label: t("settings.style.island", "Island") },
    ],
    "style",
    () => getDraftAppearance().uiStyle,
    (uiStyle) => setDraftAppearance({ uiStyle }),
  );
  const themeSeg = createAppearanceGroup(
    [
      { value: "auto", label: t("settings.theme.auto", "Auto") },
      { value: "dark", label: t("settings.theme.dark", "Dark") },
      { value: "light", label: t("settings.theme.light", "Light") },
    ],
    "theme",
    () => getDraftAppearance().uiTheme,
    (uiTheme) => setDraftAppearance({ uiTheme }),
  );
  const surfaceSeg = createAppearanceGroup(
    [
      { value: "native", label: t("settings.surface.native", "Native") },
      { value: "acrylic", label: t("settings.surface.acrylic", "Acrylic") },
    ],
    "surface",
    () => getDraftAppearance().uiSurface,
    (uiSurface) => setDraftAppearance({ uiSurface }),
  );

  const syncAppearanceButtons = () => {
    styleSeg.sync();
    themeSeg.sync();
    surfaceSeg.sync();
  };

  const syncThumbs = () => {
    syncStrategyThumb();
    styleSeg.syncThumb();
    themeSeg.syncThumb();
    surfaceSeg.syncThumb();
  };

  appearanceCard.append(styleSeg.group, themeSeg.group, surfaceSeg.group);
  homeView.append(homeList, appearanceCard);

  return {
    view: homeView,
    notifications,
    keyboard,
    adblock,
    streamCapture,
    downloadMode,
    concurrency,
    fileNameTemplate,
    rememberFileNames,
    syncAppearanceButtons,
    syncThumbs,
  };
};
