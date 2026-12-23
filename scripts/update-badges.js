#!/usr/bin/env node

// Writes the exact Greasy Fork install count and the package version into the README badges.
//   node scripts/update-badges.js

const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const README = path.join(ROOT, "README.md");
const SOURCES = [
  "https://api.greasyfork.org/scripts/537433.json",
  "https://greasyfork.org/scripts/537433.json",
];

/** @param {string} text @param {string} name @param {string} value */
function setBadge(text, name, value) {
  const pattern = new RegExp(`(img\\.shields\\.io/badge/${name}-)[^-?]+(-)`, "g");
  if (!pattern.test(text)) throw new Error(`README.md has no "${name}" badge`);
  // A hyphen or an underscore inside a shields.io value is written twice.
  const safe = encodeURIComponent(value.replace(/[-_]/g, "$&$&"));
  return text.replace(pattern, (_, start, end) => `${start}${safe}${end}`);
}

async function readInstalls() {
  const problems = [];
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, 5000 * attempt));
    for (const source of SOURCES) {
      try {
        const response = await fetch(source, {
          headers: { accept: "application/json", "user-agent": "TGP-badges" },
          signal: AbortSignal.timeout(20000),
        });
        if (!response.ok) throw new Error(`answered ${response.status}`);
        const installs = (await response.json()).total_installs;
        if (!Number.isSafeInteger(installs) || installs <= 0) throw new Error("no install count");
        return installs;
      } catch (error) {
        problems.push(`${new URL(source).host}: ${error.cause?.code || error.message}`);
      }
    }
  }
  throw new Error([...new Set(problems)].join("; "));
}

async function main() {
  const installs = await readInstalls();
  const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));

  const before = fs.readFileSync(README, "utf8");
  const after = setBadge(
    setBadge(before, "downloads", installs.toLocaleString("en-US")),
    "version",
    version,
  );
  if (after !== before) fs.writeFileSync(README, after);
  console.log(
    `✓ Badges ${after === before ? "already current" : "updated"}: ${installs}, ${version}`,
  );
}

main().catch((error) => {
  // GitHub shows a "::error::" line on the page of the run.
  console.error(`${process.env.GITHUB_ACTIONS ? "::error::" : "✗ "}${error.message}`);
  process.exitCode = 1;
});
