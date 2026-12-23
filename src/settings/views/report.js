import { createElement, openInNewTab } from "../../dom.js";
import { downloadCompatibility } from "../../download/compat.js";
import { queueManager } from "../../download/queue.js";
import { i18n } from "../../i18n.js";
import { showNotification } from "../../notifications.js";
import { pageBridge } from "../../page-bridge.js";
import { normalizeSettings } from "../../pure.js";
import { getSelectorHealth, queryFirst } from "../../selectors.js";
import { appendToShell } from "../../shadow-host.js";
import { state } from "../../state.js";

export const reportModule = (() => {
  const REPO_URL = "https://github.com/diorhc/TGP";
  const ISSUES_URL = `${REPO_URL}/issues/new`;
  const DISCUSSIONS_URL = `${REPO_URL}/discussions/new?category=ideas`;

  const getScriptVersion = () => {
    if (typeof GM_info !== "undefined" && GM_info?.script?.version) {
      return String(GM_info.script.version);
    }
    return SCRIPT_VERSION;
  };

  /** @param {string} text */
  const copyText = async (text) => {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }

    const textarea = createElement("textarea", {
      style: {
        position: "fixed",
        left: "-9999px",
        top: "0",
      },
      text,
    });
    appendToShell(textarea);
    textarea.focus();
    textarea.select();
    try {
      if (!document.execCommand("copy")) throw new Error("Clipboard unavailable");
    } finally {
      textarea.remove();
    }
  };

  /** Filter rules are the user's private words and chat names; only their size is shared. */
  const shareableSettings = () => {
    const { messageFilters, ...settings } = normalizeSettings(state.settings);
    return { ...settings, messageFilterLines: messageFilters.split("\n").filter(Boolean).length };
  };

  /**
   * @param {{
   *   type: string,
   *   title: string,
   *   email: string,
   *   details: string,
   *   includeDebug: boolean,
   *   t: (key: string, fallback?: string) => string,
   * }} params
   */
  const buildReportText = ({ type, title, email, details, includeDebug, t }) => {
    const typeLabel =
      type === "feature"
        ? t("report.typeFeature", "Idea")
        : type === "bug"
          ? t("report.typeBug", "Bug")
          : t("report.typeOther", "Other");
    const lines = [
      `${t("report.kind", "Type")}: ${typeLabel}`,
      `${t("report.title", "Title")}: ${title || "-"}`,
      `${t("report.email", "Email")}: ${email || "-"}`,
      "",
      t("report.description", "Description"),
      details || "-",
    ];

    if (includeDebug) {
      lines.push(
        "",
        "---",
        t("report.debug", "Debug information"),
        `Version: ${getScriptVersion()}`,
        `URL: ${location.origin}`,
        `Theme: ${state.themeIsDark ? "dark" : "light"}`,
        `User Agent: ${navigator.userAgent}`,
        `Settings: ${JSON.stringify(shareableSettings(), null, 2)}`,
      );
    }

    return lines.join("\n");
  };

  /** What this script can still reach in the open Telegram page. */
  const checkTelegram = async () => {
    const probe = pageBridge.supported() ? await pageBridge.probe() : null;
    /** @type {string[]} */
    const missing = [];
    if (!queryFirst("chatRoot")) missing.push("chat");
    if (pageBridge.supported())
      for (const name of ["chat", "message", "history", "photo"])
        if (probe?.[name] !== true) missing.push(`bridge.${name}`);
    return { client: pageBridge.supported() ? "K" : "A", missing };
  };

  /** @param {(key: string, fallback?: string) => string} [t] @param {unknown} [telegram] */
  const buildDiagnosticsText = (t = i18n.t, telegram = null) => {
    const queueDiagnostics = queueManager.getDiagnosticsSnapshot();

    const payload = {
      generatedAt: new Date().toISOString(),
      version: getScriptVersion(),
      url: location.origin,
      theme: state.themeIsDark ? "dark" : "light",
      uiStyle: state.settings.uiStyle,
      uiTheme: state.settings.uiTheme,
      userAgent: navigator.userAgent,
      downloadStrategy: state.settings.downloadLocation,
      notificationsEnabled: Boolean(state.settings.enableNotifications),
      nativePickerSupported: downloadCompatibility.isPickerSupported(),
      savePromptSupported: downloadCompatibility.isSavePromptSupported(),
      telegram,
      selectorHealth: getSelectorHealth(),
      queue: queueDiagnostics
        ? {
            ...queueDiagnostics,
            recentEvents: queueDiagnostics.recentEvents.map(({ at, event, mediaKind }) => ({
              at,
              event,
              mediaKind,
            })),
          }
        : null,
    };

    return [t("report.debug", "Debug information"), "---", JSON.stringify(payload, null, 2)].join(
      "\n",
    );
  };

  const copyDiagnostics = async (t = i18n.t) => {
    await copyText(buildDiagnosticsText(t, await checkTelegram()));
  };

  /** @param {{ t: (key: string, fallback?: string) => string }} params */
  const createView = ({ t }) => {
    const view = createElement("section", {
      className: "tel-settings-view tel-settings-report-view",
    });
    const card = createElement("div", {
      className: "tel-settings-view-card tel-settings-report-card",
    });
    const typeInput = createElement("select", {
      className: "tel-settings-select",
    });
    [
      { value: "bug", label: t("report.typeBug", "Bug") },
      { value: "feature", label: t("report.typeFeature", "Idea") },
      { value: "other", label: t("report.typeOther", "Other") },
    ].forEach((option) => {
      typeInput.append(
        createElement("option", {
          value: option.value,
          text: option.label,
        }),
      );
    });
    const titleInput = createElement("input", {
      className: "tel-settings-form-input",
      attributes: {
        type: "text",
        maxlength: "120",
        placeholder: t("report.titlePlaceholder", "Short one-line title"),
      },
    });
    const emailInput = createElement("input", {
      className: "tel-settings-form-input",
      attributes: {
        type: "email",
        placeholder: t("report.emailPlaceholder", "Your email (optional)"),
      },
    });
    const detailsInput = createElement("textarea", {
      className: "tel-settings-form-textarea tel-scroll",
      attributes: {
        rows: "7",
        placeholder: t(
          "report.detailsPlaceholder",
          "Describe the problem, reproduction steps, expected and actual result",
        ),
      },
    });
    typeInput.setAttribute("aria-label", t("report.kind", "Type"));
    titleInput.setAttribute("aria-label", t("report.title", "Title"));
    emailInput.setAttribute("aria-label", t("report.email", "Email"));
    detailsInput.setAttribute("aria-label", t("report.description", "Description"));

    const debugToggle = createElement("input", {
      type: "checkbox",
      className: "tel-settings-hidden-input",
      checked: false,
      attributes: {
        id: "tel-report-debug-toggle",
        tabindex: "-1",
        "aria-hidden": "true",
        "aria-label": t(
          "report.includeDebug",
          "Include debug information (version, URL, settings)",
        ),
      },
    });
    const debugCheck = createElement("span", {
      className: "tel-settings-check",
      attributes: { "aria-hidden": "true" },
    });
    const debugRow = createElement("div", {
      className: "tel-settings-report-debug",
      role: "switch",
      attributes: { tabindex: "0" },
    });
    const syncDebug = () => {
      debugCheck.classList.toggle("is-on", debugToggle.checked);
      debugRow.setAttribute("aria-checked", debugToggle.checked ? "true" : "false");
    };

    const toggleDebug = () => {
      debugToggle.checked = !debugToggle.checked;
      debugToggle.dispatchEvent(new Event("change", { bubbles: true }));
    };

    syncDebug();
    debugToggle.addEventListener("change", syncDebug);
    debugRow.addEventListener("click", (event) => {
      if (event.target instanceof Element && event.target.closest("button, a, select, input")) {
        return;
      }
      toggleDebug();
    });
    debugRow.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        toggleDebug();
      }
    });
    debugRow.append(
      debugCheck,
      createElement("span", {
        text: t("report.includeDebug", "Include debug information (version, URL, settings)"),
      }),
      debugToggle,
    );

    const actionRow = createElement("div", { className: "tel-settings-report-actions" });
    const githubButton = createElement("button", {
      type: "button",
      className: "tel-settings-secondary-btn",
      text: t("report.openGithub", "Open issue on GitHub"),
    });
    const copyButton = createElement("button", {
      type: "button",
      className: "tel-settings-secondary-btn",
      text: t("report.copy", "Copy report"),
    });

    const getPayload = () => ({
      type: typeInput.value,
      title: titleInput.value.trim(),
      email: emailInput.value.trim(),
      details: detailsInput.value.trim(),
      includeDebug: debugToggle.checked,
      t,
    });

    githubButton.addEventListener("click", () => {
      const payload = getPayload();
      const title = payload.title || t("report.defaultTitle", "Telegram + report");
      const body = buildReportText({ ...payload, email: "" });
      const targetUrl =
        payload.type === "feature"
          ? `${DISCUSSIONS_URL}&title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`
          : `${ISSUES_URL}?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
      openInNewTab(targetUrl);
    });

    copyButton.addEventListener("click", async () => {
      try {
        await copyText(buildReportText(getPayload()));
        showNotification(t("report.copied", "Report copied"), "success");
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        showNotification(`${t("report.copyError", "Copy failed")}: ${msg}`, "error");
      }
    });

    actionRow.append(githubButton, copyButton);
    card.append(
      typeInput,
      titleInput,
      emailInput,
      detailsInput,
      debugRow,
      actionRow,
      createElement("p", {
        className: "tel-settings-helper-text",
        text: t(
          "report.footer",
          "Do not include passwords, tokens or private personal data in the report.",
        ),
      }),
    );
    view.append(card);
    return view;
  };

  return { createView, buildDiagnosticsText, copyDiagnostics, checkTelegram };
})();
