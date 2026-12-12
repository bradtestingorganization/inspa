#!/usr/bin/env node
// Check that a release build carries the Cloud bundle's public key (#1541, master doc › E15 SY-8 "Cloud bundle").
//
//   node apps/desktop/scripts/check-cloud-key.mjs packages/ui/dist
//
// The editor checks the signed Cloud bundle against the key built into the app: `VITE_INSPA_CLOUD_PUBLIC_KEY`
// (base64 SPKI, ECDSA P-256), which Vite inlines into packages/ui/dist at build time (packages/ui/src/editor2/cloudHost.ts).
// The release workflow sets it from the repository's Actions variable of the same name. This runs right after the
// build, on every matrix leg (plain Node, so the same on macOS and Windows):
//
//   variable unset or blank   a ::notice:: and a job-summary line that Cloud is off in this release; exit 0
//   variable set              fails unless it is a P-256 public key the editor can import (the editor's own decode and
//                             importKey parameters) and the built UI contains it; exit 0 when both hold
//
// It never prints the key (a public key, but nothing gains from it in a log).
import { appendFileSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const VAR = "VITE_INSPA_CLOUD_PUBLIC_KEY";

/** The key as the editor reads it (cloudHost.ts builtInKey): the trimmed value, or null when it is unset or blank. */
export function builtInKey(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** Whether the editor can import this as its Cloud key: base64 SPKI of an ECDSA P-256 public key (editor/src/cloud/loader.ts). */
export async function importable(key) {
  let bytes;
  try {
    const bin = atob(key);
    bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return false;
  }
  if (!bytes.length) return false;
  try {
    await crypto.subtle.importKey("spki", bytes, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    return true;
  } catch {
    return false;
  }
}

/** Every file under dir, as paths relative to it. */
function filesUnder(dir, prefix = "") {
  const out = [];
  for (const name of readdirSync(join(dir, prefix))) {
    const rel = prefix ? `${prefix}/${name}` : name;
    if (statSync(join(dir, rel)).isDirectory()) out.push(...filesUnder(dir, rel));
    else out.push(rel);
  }
  return out;
}

/** The built files (relative to dir) whose text contains the key. */
export function filesWithKey(dir, key) {
  // As written, or as a JS string literal writes it (a value with a line break in it).
  const forms = [key, JSON.stringify(key).slice(1, -1)];
  return filesUnder(dir).filter((rel) => {
    if (!/\.(js|mjs|html)$/.test(rel)) return false;
    const text = readFileSync(join(dir, rel), "utf8");
    return forms.some((f) => text.includes(f));
  });
}

/**
 * The check: what to log and whether it passed.
 * @param {{ dir: string, value: string | undefined }} o
 * @returns {Promise<{ ok: boolean, lines: string[], summary?: string }>}
 */
export async function check({ dir, value }) {
  const key = builtInKey(value);
  if (!key) {
    return {
      ok: true,
      lines: [`::notice::No ${VAR} variable: Cloud is off in this release (the app has no key to check the Cloud bundle against, so it never mounts)`],
      summary: `Cloud skipped: no ${VAR} Actions variable, so this build has no Cloud bundle key and Cloud never mounts.`,
    };
  }
  if (!(await importable(key))) {
    return {
      ok: false,
      lines: [
        `::error::${VAR} is set but is not a base64 SPKI ECDSA P-256 public key (the key's base64 alone, without PEM header lines): the app could never check the Cloud bundle`,
      ],
    };
  }
  const found = filesWithKey(dir, key);
  if (!found.length) {
    return {
      ok: false,
      lines: [`::error::${VAR} is set but the key is not in the built app (${dir}): the build did not read the variable, so Cloud would never mount`],
    };
  }
  return {
    ok: true,
    lines: [`Cloud bundle key built in: ${found.join(", ")}`],
    summary: `Cloud on: the Cloud bundle key is built into ${found.length} file(s) of ${dir}.`,
  };
}

// The same main check as build-windows.mjs, which runs on the Windows leg.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = process.argv[2];
  if (!dir) {
    console.error("usage: check-cloud-key.mjs <built ui dir>");
    process.exit(2);
  }
  const r = await check({ dir, value: process.env[VAR] });
  for (const line of r.lines) console.log(line);
  if (r.summary && process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${r.summary}\n`);
  process.exit(r.ok ? 0 : 1);
}
