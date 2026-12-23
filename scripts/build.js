#!/usr/bin/env node
/**
 * scripts/build.js — bundle src/index.js ES modules into telegram.user.js via esbuild.
 *
 * Non-English locales are deduplicated against `en` at build time so identical
 * fallback strings are omitted from the runtime dictionary without altering
 * the full locale files on disk.
 */

const fs = require("node:fs");
const path = require("node:path");
const esbuild = require("esbuild");

const ROOT = path.resolve(__dirname, "..");
const ENTRY_FILE = path.join(ROOT, "src", "index.js");
const OUT_FILE = path.join(ROOT, "telegram.user.js");
const META_FILE = path.join(ROOT, "userscript.js");
const LOCALES_DIR = path.join(ROOT, "locales");

function readUserscriptMetadata() {
  if (!fs.existsSync(META_FILE)) {
    throw new Error("Missing metadata file: userscript.js");
  }
  const source = fs.readFileSync(META_FILE, "utf8").replace(/\r\n/g, "\n");
  const match = source.match(/\/\/ ==UserScript==[\s\S]*?\/\/ ==\/UserScript==/);
  if (!match) {
    throw new Error(
      "userscript.js must contain a full // ==UserScript== ... // ==/UserScript== block",
    );
  }
  return match[0];
}

function buildCompactLocales() {
  const files = fs
    .readdirSync(LOCALES_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort();
  const rawByCode = new Map(
    files.map((file) => [
      path.basename(file, ".json"),
      JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, file), "utf8")),
    ]),
  );
  const enDict = rawByCode.get("en") || {};
  const compact = {};

  for (const [code, dict] of rawByCode.entries()) {
    if (code === "en") {
      compact[code] = dict;
      continue;
    }
    const reduced = {};
    for (const key of Object.keys(dict).sort()) {
      if (dict[key] !== enDict[key]) {
        reduced[key] = dict[key];
      }
    }
    compact[code] = reduced;
  }

  return compact;
}

function build({ test = false } = {}) {
  if (!fs.existsSync(ENTRY_FILE)) {
    throw new Error("Missing entrypoint: src/index.js");
  }

  const metadata = readUserscriptMetadata();
  const locales = buildCompactLocales();
  const version = require("../package.json").version;

  const result = esbuild.buildSync({
    entryPoints: [ENTRY_FILE],
    bundle: true,
    define: { __TEL_TEST_BUILD__: String(test) },
    write: false,
    format: "iife",
    target: "es2020",
    minify: false,
    minifySyntax: true,
    legalComments: "none",
    charset: "utf8",
    loader: { ".css": "text" },
  });

  const bundledCode = result.outputFiles[0].text.replace(/\r\n/g, "\n").trim();

  const bundlePrologue =
    "(() => {\n" +
    '  "use strict";\n\n' +
    "  const PAGE_WINDOW = (() => {\n" +
    "    try {\n" +
    '      if (typeof unsafeWindow !== "undefined" && unsafeWindow) {\n' +
    "        return unsafeWindow.wrappedJSObject || unsafeWindow;\n" +
    "      }\n" +
    "    } catch {}\n" +
    "    return window;\n" +
    "  })();\n\n" +
    '  const START_FLAG = "__TELEGRAM_PLUS_STARTED__";\n' +
    "  if (window[START_FLAG]) {\n" +
    '    console.warn("[Tel Download] Script already initialized");\n' +
    "    return;\n" +
    "  }\n" +
    "  window[START_FLAG] = true;\n\n" +
    `  const SCRIPT_VERSION = ${JSON.stringify(version)};\n` +
    `  const TELEGRAM_PLUS_LOCALES = ${JSON.stringify(locales)};\n`;

  const bundleEpilogue = "\n})();\n";
  const output = `${metadata}\n\n${bundlePrologue}\n${bundledCode}\n${bundleEpilogue}`;

  return output;
}
module.exports = { build };

if (require.main === module) {
  const output = build();
  fs.writeFileSync(OUT_FILE, output, "utf8");
  console.log(
    `Built ${path.relative(ROOT, OUT_FILE)} via esbuild (${Buffer.byteLength(output)} bytes).`,
  );
}
