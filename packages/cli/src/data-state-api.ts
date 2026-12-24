/**
 * Saved states and the Signed out state (DA-7, master doc › Architecture 3 · Data without a backend).
 *
 * - `POST /api/data/save-state { name, files: [{ key, body, status? }] }`: "Save as state" on an Edited data chip. Writes
 *   the frame's current in-memory collections as `inspa/fixtures/<name>/<key>.json` (`from: "hand"` in the manifest for a
 *   fixture the manifest doesn't list yet), a new state folder only: a name that isn't a lower-case slug, one the engine
 *   uses (`data`, `empty`, `error`, `loading`) or one that exists is refused, and a key is a fixture name, never a path.
 *   -> `{ ok, state, files }` or 400 / 409 `{ error }`. A state with a fixture missing falls back to `data/` in the matcher.
 * - `GET /api/data/states`: the states the frame menu adds to the app's own: every other folder of `inspa/fixtures`
 *   (saved states), and `signed-out` when the manifest has an `auth` block. -> `{ states: [{ id, label }] }`.
 */
import { existsSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { createFixtureSet, fixtureStem, parseFixtureName, SIGNED_OUT } from "@inspa/data";
import { fixturesDirOf, hasDataLayout, readFixtureDir, sampleDirOf, sampleOn, writeFixtureDir } from "@inspa/data/node";
import { FIXTURE_STATE_FOLDERS, FIXTURES_MANIFEST_FILE, FixtureStateFolderSchema } from "@inspa/protocol";
import { BodyTooLargeError, bodyErrorStatus, readJsonBody, sendJson } from "./http.js";

export const DATA_SAVE_STATE_PATH = "/api/data/save-state";
export const DATA_STATES_PATH = "/api/data/states";
const ENVELOPE_KEYS = ["status", "headers", "delay", "body"];
const label = (id: string): string => id.charAt(0).toUpperCase() + id.slice(1).replace(/[-_]/g, " ");

/** What a page looks like with nothing in it, and with too much: only while sample data answers it (proxy/sample-data.ts). */
const SAMPLE_STATES = [
  { id: "sample-empty", label: "Empty" },
  { id: "sample-few", label: "A little data" },
  { id: "sample-lots", label: "Lots of data" },
];

/**
 * The states the frame menu adds to the app's own (DA-7): every other folder of `inspa/fixtures` (saved states), and
 * `signed-out` when the manifest has an `auth` block, sorted. Also listed by the frame-states report (#1873).
 */
export function savedDataStates(root: string): { id: string; label: string }[] {
  const dir = fixturesDirOf(root);
  const ids = new Set<string>();
  if (hasDataLayout(dir)) {
    const set = readFixtureDir(dir);
    for (const e of set.entries) if (!(FIXTURE_STATE_FOLDERS as readonly string[]).includes(e.state)) ids.add(e.state);
    if (set.manifest.auth) ids.add(SIGNED_OUT);
  }
  const sample = sampleOn(sampleDirOf(root)) ? SAMPLE_STATES : [];
  return [...sample, ...[...ids].sort().map((id) => ({ id, label: label(id) }))];
}

export function createDataStateApi(opts: { root: string }) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    const pathname = new URL(req.url ?? "/", "http://x").pathname;
    const dir = fixturesDirOf(opts.root);
    if (pathname === DATA_STATES_PATH) {
      if (req.method !== "GET") {
        sendJson(res, 405, { error: "Listing states is a GET" });
        return true;
      }
      sendJson(res, 200, { states: savedDataStates(opts.root) });
      return true;
    }
    if (pathname !== DATA_SAVE_STATE_PATH) return false;
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "Saving a state is a POST" });
      return true;
    }
    const refuse = (error: string, status = 400): true => (sendJson(res, status, { error }), true);
    let input: { name?: unknown; files?: unknown };
    try {
      input = (await readJsonBody(req, { maxBytes: 20_000_000 })) as typeof input;
    } catch (e) {
      sendJson(res, bodyErrorStatus(e), { error: e instanceof BodyTooLargeError ? "That data is too large" : "The request body is not valid JSON" });
      return true;
    }
    const name = input?.name;
    if (typeof name !== "string" || !FixtureStateFolderSchema.safeParse(name).success) return refuse("name must be a lower-case word like `big-customer`");
    if ((FIXTURE_STATE_FOLDERS as readonly string[]).includes(name) || name === SIGNED_OUT)
      return refuse(`\`${name}\` is a state inspa already uses; pick another name`);
    if (existsSync(path.join(dir, name))) return refuse(`A state called \`${name}\` already exists`, 409);
    const list = Array.isArray(input.files) ? (input.files as { key?: unknown; body?: unknown; status?: unknown }[]) : [];
    if (!list.length || list.length > 200) return refuse("files must list the fixtures to save");
    const files = [];
    const stems: string[] = [];
    for (const f of list) {
      const key = typeof f?.key === "string" ? parseFixtureName(f.key) : null;
      const stem = key ? fixtureStem(key) : "";
      if (!key || stem !== f.key || /[\\/]/.test(stem) || !("body" in f)) return refuse("each file needs a key like `GET api.invoices` and a body");
      const status = f.status ?? 200;
      if (typeof status !== "number" || !Number.isInteger(status) || status < 100 || status > 599) return refuse("status must be an HTTP status");
      const body = f.body;
      const envelope = typeof body === "object" && body !== null && !Array.isArray(body) && Object.keys(body).some((k) => ENVELOPE_KEYS.includes(k));
      files.push({ state: name, name: `${stem}.json`, content: status !== 200 || envelope ? { status, body } : body });
      stems.push(stem);
    }
    const manifestFile = path.join(dir, FIXTURES_MANIFEST_FILE);
    let raw: unknown;
    try {
      raw = existsSync(manifestFile) ? JSON.parse(readFileSync(manifestFile, "utf8")) : undefined;
    } catch {
      raw = undefined;
    }
    const manifest = createFixtureSet([], raw).manifest;
    for (const stem of stems) manifest.endpoints[stem] ??= { from: "hand" };
    try {
      writeFixtureDir(dir, files, manifest);
    } catch (e) {
      return refuse((e as Error).message, 500);
    }
    sendJson(res, 200, { ok: true, state: name, files: stems.map((s) => `inspa/fixtures/${name}/${s}.json`) });
    return true;
  };
}
