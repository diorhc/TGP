#!/usr/bin/env node
/**
 * scripts/check-modules.js — sanity-check the ESM source tree:
 *   - src/index.js entrypoint exists,
 *   - src/styles/ contains CSS modules,
 *   - userscript.js contains a valid metadata header block,
 *   - src/*.js files do not ship CommonJS module.exports or stray trailing IIFEs.
 */

const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const SRC_DIR = path.join(ROOT, "src");
const ENTRY_FILE = path.join(SRC_DIR, "index.js");
const STYLES_DIR = path.join(SRC_DIR, "styles");
const META_FILE = path.join(ROOT, "userscript.js");

function walk(dir, ext) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full, ext));
    else if (entry.isFile() && entry.name.endsWith(ext)) out.push(full);
  }
  return out;
}

function main() {
  let errors = 0;

  if (!fs.existsSync(ENTRY_FILE)) {
    console.error("✗ Missing entrypoint: src/index.js");
    errors += 1;
  }

  const jsFiles = walk(SRC_DIR, ".js");
  const cssFiles = walk(STYLES_DIR, ".css");
  if (jsFiles.length === 0) {
    console.error("✗ No JS modules found under src/");
    errors += 1;
  }
  if (cssFiles.length === 0) {
    console.error("✗ No CSS modules found under src/styles/");
    errors += 1;
  }

  for (const file of jsFiles) {
    const src = fs.readFileSync(file, "utf8");
    const rel = path.relative(ROOT, file).replace(/\\/g, "/");
    if (/\bmodule\.exports\b/.test(src)) {
      console.error(`✗ CommonJS module.exports found in ESM module ${rel}`);
      errors += 1;
    }
    if (/^\(\(\)\s*=>\s*\{/m.test(src.trim())) {
      console.error(`✗ Top-level unexported IIFE wrapper in ${rel}`);
      errors += 1;
    }
  }

  if (!fs.existsSync(META_FILE)) {
    console.error("✗ Missing metadata file: userscript.js");
    errors += 1;
  } else {
    const metaSrc = fs.readFileSync(META_FILE, "utf8");
    if (!/\/\/ ==UserScript==[\s\S]*?\/\/ ==\/UserScript==/.test(metaSrc)) {
      console.error("✗ userscript.js must contain a valid // ==UserScript== metadata block.");
      errors += 1;
    }
  }

  if (errors === 0) {
    console.log(
      `✓ ESM layout OK (${jsFiles.length} JS module(s), ${cssFiles.length} CSS module(s)).`,
    );
  } else {
    console.error(`Failed with ${errors} error(s).`);
    process.exit(1);
  }
}

main();
