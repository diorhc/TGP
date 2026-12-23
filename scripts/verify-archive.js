#!/usr/bin/env node
// Offline verifier for Telegram + STORE archives. Never extract paths or run media.
const { readFileSync, statSync } = require("node:fs");
const { createHash } = require("node:crypto");
const { crc32 } = require("node:zlib");
const assert = require("node:assert/strict");
function verifyArchive(data) {
  const end = data.length - 22;
  assert.ok(end > 0 && data.readUInt32LE(end) === 0x06054b50, "Missing end record");
  const total = data.readUInt16LE(end + 10);
  assert.ok(
    total >= 2 && total <= 251 && data.readUInt16LE(end + 8) === total,
    "Invalid entry count",
  );
  const directory = data.readUInt32LE(end + 16);
  assert.equal(directory + data.readUInt32LE(end + 12), end, "Invalid directory size");
  const files = [];
  let p = 0,
    q = directory;
  for (let i = 1; i <= total; i++) {
    assert.equal(data.readUInt32LE(p), 0x04034b50, "Invalid local header");
    assert.equal(data.readUInt32LE(q), 0x02014b50, "Invalid directory entry");
    assert.equal(data.readUInt32LE(q + 42), p, "Invalid offset");
    assert.ok(data.subarray(p + 4, p + 30).equals(data.subarray(q + 6, q + 32)), "Header mismatch");
    assert.equal(data.readUInt32LE(p + 6), 0, "Expected unencrypted ZIP STORE");
    const size = data.readUInt32LE(p + 18);
    const n = data.readUInt16LE(p + 26);
    assert.ok(
      size > 0 &&
        size === data.readUInt32LE(p + 22) &&
        data.readUInt16LE(p + 28) === 0 &&
        data.readUInt16LE(q + 32) === 0,
      "Invalid sizes",
    );
    const start = p + 30 + n;
    const name = data.toString("utf8", p + 30, start);
    assert.equal(name, data.toString("utf8", q + 46, q + 46 + n), "Name mismatch");
    const item = data.subarray(start, start + size);
    assert.equal(item.length, size);
    assert.equal(crc32(item), data.readUInt32LE(p + 14), `CRC mismatch at entry ${i}`);
    if (i < total) {
      assert.ok(
        name.startsWith(`${String(i).padStart(3, "0")}.`) && /^\d{3}\.[a-z0-9]+$/.test(name),
        "Unexpected path",
      );
      files.push({ name, bytes: size, sha256: createHash("sha256").update(item).digest("hex") });
    } else {
      assert.ok(name === "manifest.json" && size < 1048576, "Invalid manifest");
      const manifest = JSON.parse(item.toString());
      assert.ok(
        manifest.version === 1 &&
          Array.isArray(manifest.files) &&
          manifest.files.length === files.length,
        "Invalid manifest list",
      );
      for (const [index, file] of files.entries()) {
        const entry = manifest.files[index];
        assert.ok(
          entry.name === file.name && entry.bytes === file.bytes && entry.sha256 === file.sha256,
          `SHA-256 or metadata mismatch at entry ${index + 1}`,
        );
      }
    }
    p = start + size;
    q += 46 + n;
  }
  assert.ok(p === directory && q === end, "Unexpected additional bytes");
  return files.length;
}
module.exports = { verifyArchive };
if (require.main === module) {
  try {
    const path = process.argv[2];
    assert.ok(path, "Usage: node scripts/verify-archive.js album.zip");
    assert.ok(statSync(path).size < 130 * 1024 * 1024, "Archive exceeds the supported size");
    console.log(`CRC32 and SHA-256 OK · ${verifyArchive(readFileSync(path))} files`);
  } catch (error) {
    console.error("Verification failed:", error.message);
    process.exitCode = 1;
  }
}
