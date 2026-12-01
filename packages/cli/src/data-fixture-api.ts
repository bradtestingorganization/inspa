/**
 * `POST /api/data/fixture { key, state?, body, status? }` (DA-6, Paste JSON on a Missing data chip): writes one fixture
 * by hand, `inspa/fixtures/<state>/<key>.json`, and marks it `from: "hand"` in the manifest so nothing regenerates it
 * over the person's words. `key` is the matcher's stem (`GET api.invoices`); `state` is a state folder (default `data`);
 * a `status` other than 200 (or a body that looks like an envelope) is written as `{ status, body }`. The worker
 * re-reads fixtures within a second, so the frame needs only a reload. -> `{ ok, file }` or 400 `{ error }`.
 */
import { existsSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { createFixtureSet, fixtureStem, parseFixtureName } from "@inspa/data";
import { fixturesDirOf, writeFixtureDir } from "@inspa/data/node";
import { FIXTURES_MANIFEST_FILE, FixtureStateFolderSchema } from "@inspa/protocol";
import { BodyTooLargeError, bodyErrorStatus, readJsonBody, sendJson } from "./http.js";

export const DATA_FIXTURE_PATH = "/api/data/fixture";
const ENVELOPE_KEYS = ["status", "headers", "delay", "body"];

export function createDataFixtureApi(opts: { root: string }) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    if (new URL(req.url ?? "/", "http://x").pathname !== DATA_FIXTURE_PATH) return false;
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "Saving a fixture is a POST" });
      return true;
    }
    const refuse = (error: string): true => (sendJson(res, 400, { error }), true);
    let input: { key?: unknown; state?: unknown; body?: unknown; status?: unknown };
    try {
      input = (await readJsonBody(req, { maxBytes: 5_000_000 })) as typeof input;
    } catch (e) {
      sendJson(res, bodyErrorStatus(e), { error: e instanceof BodyTooLargeError ? "That JSON is too large" : "The request body is not valid JSON" });
      return true;
    }
    const key = typeof input?.key === "string" ? parseFixtureName(input.key) : null;
    const stem = key ? fixtureStem(key) : "";
    if (!key || stem !== input.key || /[\\/]/.test(stem)) return refuse("key must be a fixture name like `GET api.invoices`");
    const state = input.state === undefined ? "data" : input.state;
    if (!FixtureStateFolderSchema.safeParse(state).success) return refuse("state must be a folder name like `data` or `empty`");
    const status = input.status === undefined ? 200 : input.status;
    if (typeof status !== "number" || !Number.isInteger(status) || status < 100 || status > 599) return refuse("status must be an HTTP status");
    if (!("body" in (input as object))) return refuse("body is required");

    const body = input.body;
    const looksLikeEnvelope = typeof body === "object" && body !== null && !Array.isArray(body) && Object.keys(body).some((k) => ENVELOPE_KEYS.includes(k));
    const content = status !== 200 || looksLikeEnvelope ? { status, body } : body;
    const dir = fixturesDirOf(opts.root);
    const manifestFile = path.join(dir, FIXTURES_MANIFEST_FILE);
    let raw: unknown;
    try {
      raw = existsSync(manifestFile) ? JSON.parse(readFileSync(manifestFile, "utf8")) : undefined;
    } catch {
      raw = undefined;
    }
    const manifest = createFixtureSet([], raw).manifest;
    const { sample: _sample, ...old } = manifest.endpoints[stem] ?? {};
    manifest.endpoints[stem] = { ...old, from: "hand" };
    try {
      writeFixtureDir(dir, [{ state: state as string, name: `${stem}.json`, content }], manifest);
    } catch (e) {
      sendJson(res, 500, { error: (e as Error).message });
      return true;
    }
    sendJson(res, 200, { ok: true, file: `inspa/fixtures/${state as string}/${stem}.json` });
    return true;
  };
}
