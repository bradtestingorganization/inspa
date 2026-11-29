#!/usr/bin/env node
// Is Tauri's CEF runtime stable yet (#226)? The desktop shell keeps Tauri; Chromium frames on macOS
// come through Tauri's CEF runtime once it is stable (master doc, ARCH-Target › Choices › Desktop, and
// Designer panel P0-5). This says when that is, so the switch is one PR when it happens.
//
// It reads crates.io's REST API (no token, no secret): the `tauri-runtime-cef` crate, the newest
// non-prerelease, non-yanked version, and that version's dependencies, whose `tauri` (or `tauri-runtime`)
// requirement gives the Tauri major it needs. That must match the `tauri` major the shell uses
// (apps/desktop/src-tauri/Cargo.toml). The release link comes from the Tauri GitHub releases, falling back
// to the crate's crates.io page; it never changes the verdict. A network error gives "unknown", never a
// failure.
//
//   node scripts/desktop/cef-watch.mjs --dry-run   prints one line: "not stable yet", "stable: <version>" or "unknown"
//   node scripts/desktop/cef-watch.mjs --json      prints the verdict as JSON (the cef-watch workflow reads it)
//
// Both exit 0 whatever the verdict.
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

export const CRATE = "tauri-runtime-cef";
export const CARGO_TOML = fileURLToPath(new URL("../../apps/desktop/src-tauri/Cargo.toml", import.meta.url));
const CRATES_API = "https://crates.io/api/v1/crates";
const RELEASES_API = "https://api.github.com/repos/tauri-apps/tauri/releases/tags";
// crates.io refuses requests without a User-Agent; a generic one names no person or project.
const HEADERS = { "user-agent": "tauri-cef-watch (scheduled check)", accept: "application/json" };

/** The major version of `tauri` in a Cargo.toml's text (`tauri = "2"` or `tauri = { version = "2.12", ... }`), or null. */
export function tauriMajor(cargoToml) {
  const m = /^\s*tauri\s*=\s*(?:"([^"]+)"|\{[^}\n]*?\bversion\s*=\s*"([^"]+)")/m.exec(cargoToml);
  return m ? reqMajor(m[1] ?? m[2]) : null;
}

/** The first integer of a Cargo version requirement (`^3.0.0-alpha.6`, `~2.1`, `=2.0.0`, `>=2, <3`), or null. */
export function reqMajor(req) {
  const m = /^[\s^~=<>]*(\d+)/.exec(String(req ?? ""));
  return m ? Number(m[1]) : null;
}

function parseVersion(num) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(num);
  return m ? m.slice(1).map(Number) : null;
}

/** The crate's non-prerelease, non-yanked versions, newest first (by semver, not by the API's order). */
export function stableVersions(crateJson) {
  const versions = Array.isArray(crateJson?.versions) ? crateJson.versions : [];
  return versions
    .filter((v) => v && !v.yanked && typeof v.num === "string" && parseVersion(v.num))
    .map((v) => v.num)
    .sort((a, b) => {
      const [x, y] = [parseVersion(a), parseVersion(b)];
      return y[0] - x[0] || y[1] - x[1] || y[2] - x[2];
    });
}

/** The Tauri major a version's dependency list asks for: its `tauri` requirement, else `tauri-runtime`'s; null when neither. */
export function requiredTauriMajor(depsJson) {
  const deps = Array.isArray(depsJson?.dependencies) ? depsJson.dependencies : [];
  const normal = deps.filter((d) => !d.kind || d.kind === "normal");
  for (const name of ["tauri", "tauri-runtime"]) {
    const dep = normal.find((d) => d.crate_id === name);
    if (dep) return reqMajor(dep.req);
  }
  return null;
}

export const crateLink = (version) => `https://crates.io/crates/${CRATE}/${version}`;

/**
 * The verdict from what the APIs answered. Pure: every input is already fetched.
 *   crate: { status, json } of GET /crates/<crate> (status 0 = network error)
 *   deps:  { status, json } of GET /crates/<crate>/<version>/dependencies for the newest stable version, when there is one
 *   shellMajor: the `tauri` major of the shell's Cargo.toml
 * Returns { status: "stable" | "not-stable" | "unknown", line, reason, version?, link?, needsTauri?, shellMajor }.
 */
export function verdict({ crate, deps, shellMajor, releaseUrl }) {
  const out = (status, reason, extra = {}) => {
    const line = status === "stable" ? `stable: ${extra.version}` : status === "not-stable" ? "not stable yet" : "unknown";
    return { status, line, reason, shellMajor, ...extra };
  };
  if (shellMajor == null) return out("unknown", "could not read the tauri version from apps/desktop/src-tauri/Cargo.toml");
  if (!crate || !crate.status) return out("unknown", `crates.io could not be reached${crate?.error ? ` (${crate.error})` : ""}`);
  if (crate.status === 404) return out("not-stable", `crates.io has no ${CRATE} crate`);
  if (crate.status !== 200 || !crate.json?.crate) return out("unknown", `crates.io answered ${crate.status} for ${CRATE}`);
  const stable = stableVersions(crate.json);
  if (stable.length === 0) {
    const newest = crate.json.crate.newest_version ?? crate.json.crate.max_version;
    return out("not-stable", `only prereleases of ${CRATE}${newest ? ` (newest ${newest})` : ""}`, newest ? { newest } : {});
  }
  const version = stable[0];
  if (!deps || deps.status !== 200) return out("unknown", `crates.io did not list the dependencies of ${CRATE} ${version}`, { version });
  const needsTauri = requiredTauriMajor(deps.json);
  if (needsTauri == null) return out("unknown", `${CRATE} ${version} names no tauri dependency`, { version });
  if (needsTauri !== shellMajor) {
    return out("not-stable", `stable ${CRATE} ${version} needs tauri ${needsTauri}; the shell is on tauri ${shellMajor}`, {
      version,
      needsTauri,
    });
  }
  return out("stable", `${CRATE} ${version} is stable and needs tauri ${needsTauri}, the shell's major`, {
    version,
    needsTauri,
    link: releaseUrl || crateLink(version),
  });
}

async function getJson(fetchImpl, url) {
  try {
    const res = await fetchImpl(url, { headers: HEADERS, signal: AbortSignal.timeout(20_000) });
    let json = null;
    try {
      json = await res.json();
    } catch {
      // A body that is not JSON: the status alone decides.
    }
    return { status: res.status, json };
  } catch (err) {
    return { status: 0, json: null, error: err?.message ?? String(err) };
  }
}

/** Fetches what the verdict needs (an injectable fetch, so tests need no network) and returns the verdict. */
export async function check({ fetch: fetchImpl = globalThis.fetch, cargoToml } = {}) {
  let shellMajor = null;
  try {
    shellMajor = tauriMajor(cargoToml ?? readFileSync(CARGO_TOML, "utf8"));
  } catch {
    // No Cargo.toml: the verdict says so.
  }
  const crate = await getJson(fetchImpl, `${CRATES_API}/${CRATE}`);
  let deps;
  let releaseUrl;
  const version = crate.status === 200 ? stableVersions(crate.json)[0] : undefined;
  if (version) {
    deps = await getJson(fetchImpl, `${CRATES_API}/${CRATE}/${version}/dependencies`);
    // Tauri tags each crate's release `<crate>-v<version>`. Only the link comes from here.
    const release = await getJson(fetchImpl, `${RELEASES_API}/${CRATE}-v${version}`);
    if (release.status === 200 && typeof release.json?.html_url === "string" && !release.json.prerelease) releaseUrl = release.json.html_url;
  }
  return verdict({ crate, deps, shellMajor, releaseUrl });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await check();
  if (process.argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } else {
    // --dry-run, or no flag: the verdict line, then why.
    console.log(result.line);
    console.log(`  ${result.reason}${result.link ? ` (${result.link})` : ""}`);
  }
}
