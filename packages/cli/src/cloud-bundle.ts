/**
 * The host side of the Cloud UI bundle (#1062, #953 part 2; master doc › E15 SY-8 "UI surface" and "Cloud bundle";
 * Decisions › Cloud code). The editor verifies the bundle against the key built into the app and mounts it; this side
 * only fetches it from Cloud with the computer's sign-in (`inspa login`) and keeps the last verified one on disk, so
 * a restart offline still has it. Nothing here verifies or runs the bundle.
 *
 * - {@link fetchCloudBundle}: `GET <cloud>/api/ui-bundle` with the sign-in's token. Fails fast (a short timeout) when
 *   Cloud can't be reached, so the editor goes offline and retries quietly.
 * - {@link readBundleCache} / {@link writeBundleCache}: `cloud-bundle.json` in the per-user config dir, beside
 *   `credentials.json` (never the project).
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CLOUD_BUNDLE_MAX_BYTES } from "@inspa/protocol";
import { api, CloudError, configDir, credentialsPath, readCredentials, type ApiReply, type CloudDeps, type Env } from "./cloud-auth.js";

/** Cloud's endpoint for the signed UI bundle (private Cloud repo; payment is enforced there). */
export const CLOUD_BUNDLE_PATH = "/api/ui-bundle";

/** How long the bundle fetch waits for Cloud before saying it can't be reached. */
export const CLOUD_BUNDLE_TIMEOUT_MS = 5_000;

export { CLOUD_BUNDLE_MAX_BYTES };

/** The signed bundle as Cloud serves it (@inspa/editor `SignedBundle`), unverified. */
export interface CloudBundle {
  apiVersion: number;
  version: string;
  code: string;
  signature?: string;
}

/** The bundle's own fields, or null when `v` isn't shaped like one. Extra fields are dropped. */
export function asBundle(v: unknown): CloudBundle | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const b = v as Record<string, unknown>;
  if (typeof b.apiVersion !== "number" || !Number.isInteger(b.apiVersion) || b.apiVersion < 0) return null;
  if (typeof b.version !== "string" || !b.version || typeof b.code !== "string") return null;
  if (b.signature !== undefined && typeof b.signature !== "string") return null;
  return { apiVersion: b.apiVersion, version: b.version, code: b.code, ...(typeof b.signature === "string" ? { signature: b.signature } : {}) };
}

/** What the daemon answers for `GET /api/cloud/bundle`: the HTTP status and the JSON body. */
export type BundleReply = readonly [status: number, body: CloudBundle | { error: string }];

/**
 * The signed bundle for the signed-in account. 200 with the bundle as Cloud served it; 401 when not signed in or the
 * token was revoked; Cloud's own 402/403/404 (not a paid account, no bundle) passed on; 502 when Cloud can't be reached
 * in {@link CLOUD_BUNDLE_TIMEOUT_MS}, errs, or answers something that isn't a bundle.
 */
export async function fetchCloudBundle(deps: CloudDeps = {}, timeoutMs = CLOUD_BUNDLE_TIMEOUT_MS): Promise<BundleReply> {
  const creds = readCredentials(credentialsPath(deps.env ?? process.env));
  if (!creds) return [401, { error: "Not signed in to Inspa Cloud. Run `inspa login`." }];
  let r: ApiReply;
  try {
    r = await api(deps, creds.cloud, "GET", CLOUD_BUNDLE_PATH, { token: creds.token, timeoutMs });
  } catch (e) {
    if (e instanceof CloudError) return [502, { error: e.message }];
    throw e;
  }
  if (r.status === 401) return [401, { error: "Your Inspa Cloud token was revoked or expired. Run `inspa login` again." }];
  if (r.status === 402 || r.status === 403 || r.status === 404) {
    const why = r.body && typeof r.body.message === "string" ? r.body.message : r.body && typeof r.body.error === "string" ? r.body.error : null;
    return [r.status, { error: why ?? `Inspa Cloud has no bundle for this account (${r.status})` }];
  }
  if (r.status !== 200) return [502, { error: `Inspa Cloud answered ${r.status}` }];
  const bundle = asBundle(r.body);
  return bundle ? [200, bundle] : [502, { error: "Inspa Cloud's answer isn't a bundle" }];
}

/** Where the last verified bundle is kept: `cloud-bundle.json` in the per-user config dir. */
export const bundleCachePath = (env: Env = process.env) => join(configDir(env), "cloud-bundle.json");

/** The cached bundle, or null when there is none or the file isn't one (a broken file reads as no cache). */
export function readBundleCache(file: string): CloudBundle | null {
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch {
    return null;
  }
  if (raw.length > CLOUD_BUNDLE_MAX_BYTES * 2) return null;
  try {
    const saved = JSON.parse(raw) as { bundle?: unknown };
    return asBundle(saved?.bundle);
  } catch {
    return null;
  }
}

/** Keep a bundle, replacing the last one atomically, so a crash mid-write never leaves half a bundle. */
export function writeBundleCache(file: string, bundle: CloudBundle): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify({ savedAt: new Date().toISOString(), bundle }), { mode: 0o600 });
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}
