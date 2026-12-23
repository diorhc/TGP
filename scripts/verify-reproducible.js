#!/usr/bin/env node

// Build twice and compare the bundle digest. Any timestamp, ordering or
// environment leak in the build appears here.
const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const BUNDLE = path.join(ROOT, "telegram.user.js");
const BUILD = path.join(ROOT, "scripts", "build.js");

const build = () => {
  execFileSync(process.execPath, [BUILD], { cwd: ROOT, stdio: "inherit" });
  return crypto.createHash("sha256").update(fs.readFileSync(BUNDLE)).digest("hex");
};

const first = build();
const second = build();

if (first !== second) {
  console.error(`✗ Build is not reproducible: ${first} != ${second}`);
  process.exit(1);
}

console.log(`✓ Reproducible build: ${second}`);
