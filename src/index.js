import { onDomReady } from "./dom.js";
import { downloadCompatibility } from "./download/compat.js";
import { folderStore } from "./download/folder.js";
import { downloadsModule } from "./download/index.js";
import { opfsStaging } from "./download/opfs.js";
import { progressFactory } from "./download/progress-ui.js";
import { queueManager } from "./download/queue.js";
import { i18n } from "./i18n.js";
import { showNotification } from "./notifications.js";
import { observersModule } from "./observers.js";
import { pageBridge } from "./page-bridge.js";
import { extractFileName, normalizeSettings } from "./pure.js";
import { settingsModule } from "./settings/panel.js";
import { reportModule } from "./settings/views/report.js";
import { IS_SAFARI, logger, state, storageCache } from "./state.js";
import { shellTheme } from "./theme.js";
import { chatMedia } from "./ui/chat-media.js";
import { extrasModule } from "./ui/extras.js";
import { uiModule } from "./ui/index.js";
import { keyboardModule } from "./ui/keyboard.js";
import { uiLauncher } from "./ui/launcher.js";
import { selectionModule } from "./ui/selection.js";

const safariSmokeMatrix = () => {
  const preferences = ["browser", "picker", "tab", "auto"];
  const lines = preferences.map((pref) => {
    const resolved = downloadCompatibility.resolveStrategy(pref);
    return `  ${pref.padEnd(7)} → ${resolved}`;
  });
  logger.info(`Strategy matrix on ${IS_SAFARI ? "Safari" : "non-Safari"}:\n${lines.join("\n")}`);
};

const selfTest = (() => {
  /**
   * @param {boolean} condition
   * @param {string} label
   */
  const assert = (condition, label) => {
    if (!condition) throw new Error(`FAIL: ${label}`);
    logger.info(`PASS: ${label}`);
  };

  /** @type {Record<string, () => void>} */
  const tests = {
    normalizeSettings() {
      const r1 = normalizeSettings({});
      assert(r1.enableNotifications === true, "normalizeSettings: default enableNotifications");
      assert(r1.downloadLocation === "browser", "normalizeSettings: default downloadLocation");
      const r2 = normalizeSettings({
        enableNotifications: 0,
        downloadLocation: "bad",
      });
      assert(r2.enableNotifications === false, "normalizeSettings: coerce to boolean");
      assert(r2.downloadLocation === "browser", "normalizeSettings: reject invalid location");
      const r3 = normalizeSettings({ downloadLocation: "picker" });
      assert(r3.downloadLocation === "picker", "normalizeSettings: accept valid location");
    },

    extractFileName() {
      const r1 = extractFileName("https://example.com/file.mp4?q=1", "mp4");
      assert(typeof r1 === "string" && r1.length > 0, "extractFileName: returns non-empty string");
      const plain = extractFileName("https://example.com/stream/someid", "mp4");
      assert(plain.endsWith(".mp4"), "extractFileName: appends extension for plain URL");
    },

    resolveStrategy() {
      const valid = new Set(["browser", "picker", "tab", "gm-picker"]);
      for (const pref of ["browser", "picker", "tab", "auto"]) {
        const result = downloadCompatibility.resolveStrategy(pref);
        assert(
          valid.has(result),
          `resolveStrategy("${pref}") returns valid strategy (got "${result}")`,
        );
      }
    },

    storageCache() {
      const saved = storageCache.getSettings();
      assert(
        typeof saved === "object" && saved !== null,
        "storageCache.getSettings returns object",
      );
      const p = storageCache.getProgress();
      assert(typeof p === "object" && p !== null, "storageCache.getProgress returns object");
    },
  };

  const run = () => {
    logger.info("─── Self-test start ───");
    let passed = 0;
    let failed = 0;
    for (const [name, fn] of Object.entries(tests)) {
      try {
        fn();
        passed++;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        logger.error(`[selfTest] ${name}: ${msg}`);
        failed++;
      }
    }
    logger.info(`─── Self-test end: ${passed} passed, ${failed} failed ───`);
    safariSmokeMatrix();
    return failed === 0;
  };

  window.__TEL_SELFTEST__ = run;
  return { run };
})();

const init = () => {
  // Two installed copies fight over selection clicks and the media viewer.
  if (window.__TEL_PLUS_LOADED__) return;
  window.__TEL_PLUS_LOADED__ = true;

  /**
   * @param {string} label
   * @param {() => void} action
   */
  const runSafe = (label, action) => {
    try {
      action();
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger.error(`[init] ${label}: ${msg}`);
    }
  };

  const isDevModeEnabled = () => {
    try {
      return localStorage.getItem("tel_devmode") === "1";
    } catch {
      return false;
    }
  };

  settingsModule.configure({
    onBeforeShow: () => uiLauncher.hideQuickDrawer(),
    onAfterApply: () => {
      uiModule.refresh();
      observersModule.refreshAdBlocking();
    },
  });

  uiLauncher.configure({
    onAdBlockChange: () => observersModule.refreshAdBlocking(),
  });

  runSafe("shell theme", () => {
    shellTheme.ensureBaseStyles();
    shellTheme.sync();
  });
  runSafe("opfs prune", () => {
    void opfsStaging.pruneStale();
  });
  runSafe("progress container", () => progressFactory.ensureContainer());
  runSafe("restore downloads", () => {
    void downloadsModule.restorePendingDownloads().catch((error) => {
      const msg = error instanceof Error ? error.message : String(error);
      logger.error(`[init] restore downloads: ${msg}`);
    });
  });
  runSafe("unfinished folders", () => {
    void folderStore.list().then((records) => {
      if (!records.length) return;
      showNotification(
        i18n
          .t(
            "folder.unfinished",
            "Unfinished: {chat}. Open the chat and choose “Media of this chat” to continue.",
          )
          .replace("{chat}", records.map((record) => record.title || record.folder).join(", ")),
        "info",
        9000,
      );
    });
  });
  runSafe("keyboard bind", () => keyboardModule.bind());
  runSafe("escape", () => void pageBridge.holdEscape());
  runSafe("extras bind", () => extrasModule.bind());
  runSafe("message menu bind", () => uiModule.bind());
  runSafe("observers bind", () => observersModule.bind());
  runSafe("initial ui refresh", () => uiModule.refresh());

  if (isDevModeEnabled()) {
    selfTest.run();
  }

  if (__TEL_TEST_BUILD__)
    window.__TEL_TEST_HOOK__?.({
      state,
      queueManager,
      downloadsModule,
      settingsModule,
      reportModule,
      uiModule,
      uiLauncher,
      selectionModule,
      observersModule,
      storageCache,
      downloadCompatibility,
      shellTheme,
      chatMedia,
    });

  logger.info(i18n.t("log.init", "Completed script setup. Press ? to open settings."));
};

onDomReady(init);
