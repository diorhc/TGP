#!/usr/bin/env node

// Offline dependency sanity checks: versions, lockfile coverage and Node floor.
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const lock = JSON.parse(fs.readFileSync(path.join(ROOT, "package-lock.json"), "utf8"));

let errors = 0;
const fail = (message) => {
  console.error(`✗ ${message}`);
  errors += 1;
};

if (lock.name !== pkg.name) fail(`lock name ${lock.name} does not match ${pkg.name}`);
if (lock.version !== pkg.version)
  fail(`lock version ${lock.version} does not match ${pkg.version}`);
if (!lock.packages?.[""]) {
  fail("package-lock.json has no root package entry");
} else {
  const root = lock.packages[""];
  if (root.version !== pkg.version) {
    fail(`root lock version ${root.version} does not match ${pkg.version}`);
  }

  for (const field of ["dependencies", "devDependencies"]) {
    const expected = pkg[field] || {};
    const locked = root[field] || {};
    for (const [name, spec] of Object.entries(expected)) {
      if (!(name in locked)) fail(`${field}.${name} is missing from the lockfile root`);
      else if (locked[name] !== spec) {
        fail(`${field}.${name}: lock uses ${locked[name]}, package.json uses ${spec}`);
      }
      if (/^(file:|link:|git\+|https?:)/.test(String(spec))) {
        fail(`${field}.${name} uses a non-registry spec: ${spec}`);
      }
    }
  }
}

if (!Number.isInteger(lock.lockfileVersion) || lock.lockfileVersion < 2) {
  fail(`unexpected lockfileVersion: ${lock.lockfileVersion}`);
}

const nvmrc = fs.readFileSync(path.join(ROOT, ".nvmrc"), "utf8").trim();
const requestedMajor = Number((nvmrc.match(/\d+/) || [])[0]);
const engineMatch = String(pkg.engines?.node || "").match(/(\d+)/);
const engineMajor = engineMatch ? Number(engineMatch[1]) : NaN;
if (!Number.isFinite(requestedMajor)) fail(`cannot read the Node version from .nvmrc: ${nvmrc}`);
if (!Number.isFinite(engineMajor)) fail("package.json engines.node has no major version");
if (
  Number.isFinite(requestedMajor) &&
  Number.isFinite(engineMajor) &&
  requestedMajor < engineMajor
) {
  fail(`.nvmrc (${nvmrc}) is older than engines.node (${pkg.engines.node})`);
}

if (errors > 0) {
  console.error(`Dependency check failed with ${errors} error(s).`);
  process.exit(1);
}

const lockedCount = Object.keys(lock.packages || {}).length - 1;
console.log(
  `✓ Dependencies OK (${lockedCount} locked package(s), Node ${requestedMajor}, lockfile v${lock.lockfileVersion}).`,
);
