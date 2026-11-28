#!/usr/bin/env node
// Bump the Node pinned in runtime.lock.json (#1468).
//
//   node apps/desktop/scripts/update-runtime.mjs                 the newest release of the pinned major (e.g. 24)
//   node apps/desktop/scripts/update-runtime.mjs 24.23.0         an exact version
//   node apps/desktop/scripts/update-runtime.mjs --major 26      the newest LTS release of another major
//   ... --no-download     only read the checksums; skip downloading the tarballs to verify them
//   ... --dry-run         print what would change; write nothing
//   ... --allow-downgrade accept a version lower than the current pin (refused otherwise)
//
// Reads https://nodejs.org/dist/index.json (to pick a version) and https://nodejs.org/dist/v<version>/SHASUMS256.txt,
// over HTTPS only, takes the SHA-256 of each target's tarball from it, then downloads each tarball and checks it
// against that sum before writing the lock. The bundle script then refuses any tarball that does not match.
// Not done: verifying SHASUMS256.txt.sig with the Node release keys (needs gpg and the keyring, not on the runner);
// HTTPS to nodejs.org is the trust root, as it was for the first pin.
// After a bump: run bundle-runtime.mjs, which checks the result outside the repo, and note the new version in the ADR.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { TARGETS, checkDistUrl, cleanStaleTemp, download, isNodeVersion, tempDir } from "./bundle-runtime.mjs";

const DESKTOP = join(dirname(fileURLToPath(import.meta.url)), "..");

/** { file name: sha256 } from a SHASUMS256.txt. Only plain file names (no folder, no `..`) are kept. */
export function parseShasums(text) {
  const out = {};
  for (const line of text.split("\n")) {
    const m = /^([0-9a-f]{64})\s+\*?([A-Za-z0-9][A-Za-z0-9._-]*)$/.exec(line.trim());
    if (m && !m[2].includes("..")) out[m[2]] = m[1];
  }
  return out;
}

/** The archive name of a target, from a validated version: exactly `node-v<x.y.z>-<platform>.tar.xz` (`.zip` on Windows). */
export function tarballName(version, t) {
  if (!isNodeVersion(version)) throw new Error(`not a Node version: ${JSON.stringify(version)}`);
  const name = `node-v${version}-${t.node}.${t.archive ?? "tar.xz"}`;
  if (!/^node-v\d+\.\d+\.\d+-(?:(?:darwin|linux)-(?:arm64|x64)\.tar\.xz|win-(?:arm64|x64)\.zip)$/.test(name)) throw new Error(`unexpected file name ${name}`);
  return name;
}

/** -1, 0, 1 for two validated versions. */
export function compareVersions(a, b) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  return 0;
}

/** The newest version of `major` in nodejs.org's index.json; with `lts`, only LTS releases. */
export function newestOf(index, major, { lts = true } = {}) {
  if (!/^\d+$/.test(String(major))) throw new Error(`not a major version: ${JSON.stringify(major)}`);
  if (!Array.isArray(index)) throw new Error("index.json is not a list");
  // Only entries whose version is exactly vX.Y.Z count: anything else in index.json is ignored, never used in a path.
  const hit = index.find((r) => typeof r?.version === "string" && /^v\d+\.\d+\.\d+$/.test(r.version) && r.version.startsWith(`v${major}.`) && (!lts || r.lts));
  if (!hit) throw new Error(`no ${lts ? "LTS " : ""}release of Node ${major} in index.json`);
  return hit.version.slice(1);
}

/** The new lock: the same shape, every target's sum from the SHASUMS file. */
export function nextLock(lock, version, sums) {
  if (!isNodeVersion(version)) throw new Error(`not a Node version: ${JSON.stringify(version)}`);
  const sha256 = {};
  for (const [triple, t] of Object.entries(TARGETS)) {
    const file = tarballName(version, t);
    if (!sums[file]) throw new Error(`SHASUMS256.txt for v${version} has no ${file}`);
    sha256[triple] = sums[file];
  }
  return { ...lock, node: { ...lock.node, version, note: lock.node.note?.replace(/v\d+\.\d+\.\d+/g, `v${version}`), sha256 } };
}

async function text(url) {
  checkDistUrl(url);
  const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res.text();
}

export async function main(argv) {
  const dist = (argv.includes("--dist-url") ? argv[argv.indexOf("--dist-url") + 1] : "https://nodejs.org/dist").replace(/\/+$/, "");
  const lockFile = argv.includes("--lock") ? argv[argv.indexOf("--lock") + 1] : join(DESKTOP, "runtime.lock.json");
  const lock = JSON.parse(readFileSync(lockFile, "utf8"));
  const flagValues = new Set(["--major", "--dist-url", "--lock"].filter((f) => argv.includes(f)).map((f) => argv[argv.indexOf(f) + 1]));
  const positional = argv.filter((a) => !a.startsWith("--") && !flagValues.has(a));
  const bad = positional.find((a) => !isNodeVersion(a));
  if (bad !== undefined) throw new Error(`not a Node version: ${JSON.stringify(bad)} (expected x.y.z)`);
  const exact = positional[0];
  if (!isNodeVersion(lock.node.version)) throw new Error(`runtime.lock.json has no valid version: ${JSON.stringify(lock.node.version)}`);
  const major = argv.includes("--major") ? argv[argv.indexOf("--major") + 1] : lock.node.version.split(".")[0];
  const version = exact ?? newestOf(JSON.parse(await text(`${dist}/index.json`)), major);
  if (!isNodeVersion(version)) throw new Error(`not a Node version: ${JSON.stringify(version)}`);
  if (compareVersions(version, lock.node.version) < 0 && !argv.includes("--allow-downgrade")) {
    throw new Error(`refusing to go down from Node ${lock.node.version} to ${version}; pass --allow-downgrade if that is meant`);
  }
  const sums = parseShasums(await text(`${dist}/v${version}/SHASUMS256.txt`));
  const next = nextLock(lock, version, sums);
  if (!argv.includes("--no-download")) {
    cleanStaleTemp();
    const work = tempDir("inspa-runtime-update");
    const onSignal = () => {
      rmSync(work, { recursive: true, force: true });
      process.exit(130);
    };
    process.once("SIGINT", onSignal);
    process.once("SIGTERM", onSignal);
    try {
      for (const [triple, t] of Object.entries(TARGETS)) {
        const file = tarballName(version, t);
        const got = await download(`${dist}/v${version}/${file}`, join(work, file));
        if (got !== next.node.sha256[triple]) throw new Error(`${file}: downloaded SHA-256 ${got} does not match SHASUMS256.txt ${next.node.sha256[triple]}`);
        console.log(`verified ${file}`);
      }
    } finally {
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
      rmSync(work, { recursive: true, force: true });
    }
  }
  console.log(`Node ${lock.node.version} -> ${version}`);
  for (const triple of Object.keys(TARGETS)) console.log(`  ${triple}  ${next.node.sha256[triple]}`);
  if (argv.includes("--dry-run")) return console.log("dry run: runtime.lock.json not written");
  writeFileSync(lockFile, `${JSON.stringify(next, null, 2)}\n`);
  console.log(`wrote ${lockFile}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(`update-runtime: ${e.message}`);
    process.exit(1);
  });
}
