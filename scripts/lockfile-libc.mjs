#!/usr/bin/env node
// Restore `libc` on the lockfile's Linux native-binary entries (#199).
//
// Packages like @anthropic-ai/claude-agent-sdk, rolldown and lightningcss ship one optional dependency per
// platform, with a glibc and a musl build for Linux. Their registry manifests declare `libc`, and a fresh
// `npm install` uses it to pick just one. npm 10, though, does not write `libc` into package-lock.json, so
// `npm ci` from our lockfile installs both builds on Linux (about 310 MB wasted for the Claude SDK alone).
// npm does honor `libc` if the lockfile has it, so this script adds it back. Run it after any lockfile change
// (`npm run lockfile:libc`); `npm test` runs `--check`, which fails if an entry is missing it.
//
// The libc comes from the package name, the same convention these packages use: `*-musl` is musl, `*-gnu` is glibc,
// and a package that has a `<name>-musl` sibling is the glibc build. Builds with no musl counterpart (such as
// `*-gnueabihf`) are left alone, as their manifests declare no libc either.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const LOCKFILE = fileURLToPath(new URL("../package-lock.json", import.meta.url));

/** The libc a lockfile entry should declare, or null if it isn't a libc-specific Linux build. */
export function expectedLibc(key, entry, keys) {
  if (!Array.isArray(entry.os) || !entry.os.includes("linux")) return null;
  const name = key.slice(key.lastIndexOf("node_modules/") + "node_modules/".length);
  if (name.endsWith("-musl")) return ["musl"];
  if (name.endsWith("-gnu")) return ["glibc"];
  if (keys.has(`${key}-musl`)) return ["glibc"];
  return null;
}

/** Entries whose `libc` is missing or wrong: [{ key, expected, actual }]. */
export function libcProblems(lock) {
  const packages = lock.packages ?? {};
  const keys = new Set(Object.keys(packages));
  const problems = [];
  for (const [key, entry] of Object.entries(packages)) {
    const expected = expectedLibc(key, entry, keys);
    if (expected && JSON.stringify(entry.libc) !== JSON.stringify(expected)) problems.push({ key, expected, actual: entry.libc });
  }
  return problems;
}

/** Adds `libc` (placed after `os`, as npm 11 writes it) to every entry that needs it. Returns the fixed keys. */
export function addLibc(lock) {
  const problems = libcProblems(lock);
  for (const { key, expected } of problems) {
    const entry = lock.packages[key];
    const rebuilt = {};
    for (const [k, v] of Object.entries(entry)) {
      if (k === "libc") continue;
      rebuilt[k] = v;
      if (k === "os") rebuilt.libc = expected;
    }
    lock.packages[key] = rebuilt;
  }
  return problems.map((p) => p.key);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const lock = JSON.parse(readFileSync(LOCKFILE, "utf8"));
  if (process.argv.includes("--check")) {
    const problems = libcProblems(lock);
    if (problems.length) {
      console.error(`package-lock.json: ${problems.length} Linux binary entries lack the right "libc", so npm ci would install both glibc and musl builds:`);
      for (const p of problems) console.error(`  ${p.key}: expected ${JSON.stringify(p.expected)}, has ${JSON.stringify(p.actual)}`);
      console.error("Run `npm run lockfile:libc` to fix it.");
      process.exit(1);
    }
    console.log("package-lock.json: libc set on all Linux binary entries");
  } else {
    const fixed = addLibc(lock);
    if (fixed.length) writeFileSync(LOCKFILE, JSON.stringify(lock, null, 2) + "\n");
    console.log(`package-lock.json: set libc on ${fixed.length} entries`);
  }
}
