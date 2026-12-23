#!/usr/bin/env node

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { fileURLToPath } = require("node:url");

const ROOT = path.resolve(__dirname, "..");
const MIN_PURE_LINE_COVERAGE = 80;
const MIN_MEDIA_LINE_COVERAGE = 75;

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tel-v8cov-"));
let res;
try {
  res = spawnSync(process.execPath, ["--test", "test/pure.test.js", "test/ui.test.js"], {
    cwd: ROOT,
    env: { ...process.env, NODE_V8_COVERAGE: tmpDir },
    encoding: "utf8",
    stdio: "inherit",
  });
} finally {
  if (res && res.status !== 0) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    process.exit(res.status || 1);
  }
}

const targets = new Map([
  [path.join(ROOT, "src", "pure.js").toLowerCase(), { label: "src/pure.js", lines: new Map() }],
  [
    path.join(ROOT, "src", "ui", "media-helpers.js").toLowerCase(),
    { label: "src/ui/media-helpers.js", lines: new Map() },
  ],
]);

try {
  for (const fileName of fs.readdirSync(tmpDir)) {
    const raw = fs.readFileSync(path.join(tmpDir, fileName), "utf8");
    const data = JSON.parse(raw);
    for (const script of data.result || []) {
      if (!script.url?.startsWith("file://")) continue;
      let fsPath;
      try {
        fsPath = fileURLToPath(script.url);
      } catch {
        continue;
      }
      const entry = targets.get(fsPath.toLowerCase());
      if (!entry) continue;

      const source = fs.readFileSync(fsPath, "utf8");
      const cov = new Int32Array(source.length).fill(-1);
      for (const fn of script.functions || []) {
        const sorted = [...(fn.ranges || [])].sort(
          (a, b) => b.endOffset - b.startOffset - (a.endOffset - a.startOffset),
        );
        for (const range of sorted) {
          const end = Math.min(range.endOffset, cov.length);
          for (let i = range.startOffset; i < end; i++) {
            cov[i] = range.count;
          }
        }
      }

      const rawLines = source.split(/\r?\n/);
      let offset = 0;
      for (let i = 0; i < rawLines.length; i++) {
        const line = rawLines[i];
        const eolLen = source[offset + line.length] === "\r" ? 2 : 1;
        const nextOffset = offset + line.length + eolLen;
        const trimmed = line.trim();
        const isExecutable =
          Boolean(trimmed) &&
          !trimmed.startsWith("//") &&
          !trimmed.startsWith("/*") &&
          !trimmed.startsWith("*") &&
          !/^[{}()[\];,]+$/.test(trimmed) &&
          !trimmed.startsWith("import ") &&
          !trimmed.startsWith("export ");
        if (isExecutable) {
          let seen = false;
          let hit = false;
          const end = Math.min(offset + line.length, cov.length);
          for (let j = offset; j < end; j++) {
            if (cov[j] !== -1) {
              seen = true;
              if (cov[j] > 0) hit = true;
            }
          }
          if (seen) {
            entry.lines.set(i, Boolean(entry.lines.get(i)) || hit);
          }
        }
        offset = nextOffset;
      }
    }
  }
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

const pctFor = (targetKey) => {
  const entry = targets.get(path.join(ROOT, targetKey).toLowerCase());
  if (!entry || entry.lines.size === 0) return null;
  const vals = Array.from(entry.lines.values());
  const covered = vals.filter(Boolean).length;
  return Number(((covered / vals.length) * 100).toFixed(2));
};

const pureCov = pctFor(path.join("src", "pure.js"));
const mediaCov = pctFor(path.join("src", "ui", "media-helpers.js"));

let failed = false;
if (pureCov === null || pureCov < MIN_PURE_LINE_COVERAGE) {
  console.error(
    `✗ Coverage gate failed for src/pure.js: got ${pureCov ?? "N/A"}%, required >= ${MIN_PURE_LINE_COVERAGE}%`,
  );
  failed = true;
}
if (mediaCov === null || mediaCov < MIN_MEDIA_LINE_COVERAGE) {
  console.error(
    `✗ Coverage gate failed for src/ui/media-helpers.js: got ${mediaCov ?? "N/A"}%, required >= ${MIN_MEDIA_LINE_COVERAGE}%`,
  );
  failed = true;
}

if (failed) process.exit(1);
console.log(`✓ Coverage OK (src/pure.js: ${pureCov}%, src/ui/media-helpers.js: ${mediaCov}%).`);
