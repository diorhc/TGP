#!/usr/bin/env node

// Write a portable SHA-256 sidecar for the built userscript.
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const BUNDLE = path.join(ROOT, "telegram.user.js");

if (!fs.existsSync(BUNDLE)) {
  console.error("✗ telegram.user.js is missing; run the build first.");
  process.exit(1);
}

const digest = crypto.createHash("sha256").update(fs.readFileSync(BUNDLE)).digest("hex");
fs.writeFileSync(`${BUNDLE}.sha256`, `${digest}  telegram.user.js\n`, "utf8");
console.log(`${digest}  telegram.user.js`);
