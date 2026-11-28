#!/usr/bin/env node
// Write the release's latest.json, the manifest the desktop updater reads (#129).
//
//   node apps/desktop/scripts/updater-manifest.mjs --dir out --version 1.2.3 --repo owner/name --tag v1.2.3 > out/latest.json
//
// The release workflow signs each update bundle with `cargo tauri signer sign` (which writes <bundle>.sig next to
// it) only when the updater key secret exists. This script finds those bundles in --dir, and lists each one under
// its Tauri platform key with the URL it will have on the release and its signature:
//
//   Inspa-<v>-macos-arm64.app.tar.gz     darwin-aarch64   the signed app, as the updater replaces it
//   Inspa-<v>-macos-x64.app.tar.gz       darwin-x86_64
//   Inspa-<v>-windows-x64-setup.exe      windows-x86_64   the NSIS installer itself (Tauri 2 runs it with /UPDATE)
//
// A bundle without its .sig is an error (an unsigned update must never be listed), and so is a run with none.
// Apps find the manifest at https://github.com/<repo>/releases/latest/download/latest.json, so only a published
// (not draft) release is offered to them.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Bundle name → Tauri platform key, for a version. */
export function bundles(version) {
  return {
    [`Inspa-${version}-macos-arm64.app.tar.gz`]: "darwin-aarch64",
    [`Inspa-${version}-macos-x64.app.tar.gz`]: "darwin-x86_64",
    [`Inspa-${version}-windows-x64-setup.exe`]: "windows-x86_64",
  };
}

/**
 * The manifest, from the names of the files in the release folder and a way to read a file's text.
 * @param {{ version: string, repo: string, tag: string, files: string[], read: (name: string) => string, pubDate?: string, notes?: string }} o
 */
export function manifest({ version, repo, tag, files, read, pubDate = new Date().toISOString(), notes }) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`--version needs x.y.z (got ${JSON.stringify(version)})`);
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error(`--repo needs owner/name (got ${JSON.stringify(repo)})`);
  if (!tag) throw new Error("--tag is needed");
  const have = new Set(files);
  const platforms = {};
  for (const [name, platform] of Object.entries(bundles(version))) {
    const signed = have.has(`${name}.sig`);
    if (!have.has(name)) {
      if (signed) throw new Error(`${name}.sig without ${name}`);
      continue;
    }
    if (!signed) throw new Error(`${name} has no ${name}.sig: it was not signed for the updater`);
    const signature = read(`${name}.sig`).trim();
    if (!signature) throw new Error(`${name}.sig is empty`);
    platforms[platform] = { signature, url: `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(name)}` };
  }
  if (Object.keys(platforms).length === 0) throw new Error("no update bundles to list");
  return { version, notes: notes ?? `Inspa ${version}`, pub_date: pubDate, platforms };
}

export function parseArgs(argv) {
  const value = (flag) => {
    const i = argv.indexOf(flag);
    const v = i < 0 ? undefined : argv[i + 1];
    if (i >= 0 && (v === undefined || v.startsWith("--"))) throw new Error(`${flag} needs a value`);
    return v;
  };
  const dir = value("--dir");
  if (!dir) throw new Error("--dir is needed");
  return { dir, version: value("--version"), repo: value("--repo"), tag: value("--tag"), notes: value("--notes") };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const { dir, ...o } = parseArgs(process.argv.slice(2));
    const out = manifest({ ...o, version: o.version?.replace(/^v/, ""), files: readdirSync(dir), read: (name) => readFileSync(join(dir, name), "utf8") });
    process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
  } catch (e) {
    console.error(`updater-manifest: ${e instanceof Error ? e.message : e}`);
    process.exit(1);
  }
}
