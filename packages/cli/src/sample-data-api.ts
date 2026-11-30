/**
 * Fill with sample data (Decisions > Sample data, PF-Workflow): a frame whose app returns no data shows its real empty
 * state first, and this makes synthetic fixtures with the same API shapes: `POST /api/fixtures/sample` reads what is
 * recorded in `inspa/fixtures/*.json` (opt-in, on this computer), keeps every shape and swaps every value for an
 * invented one, writes `inspa/fixtures/sample.json` (each answer's `from` is `sample`: the frame is labelled Sample)
 * and has the app's proxy answer from it. Real values never reach the copy, so it is safe to share and commit.
 * Without any recorded shape there is nothing to copy: 422 `nothing-recorded`.
 */
import { readdirSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { FIXTURES_DIR, parseFixturesFile, type Fixture } from "@inspa/core";
import { sendJson } from "./http.js";
import { createFixtureStore, type FixtureControl, fixturesFilePath } from "./proxy/fixtures.js";

export const SAMPLE_PATH = "/api/fixtures/sample";
export const SAMPLE_NAME = "sample";
const MAX_ITEMS = 5;

const WORDS = ["Acme Co", "Northwind", "Globex", "Initech", "Umbrella", "Hooli"];
const PEOPLE = ["Ada Lovelace", "Grace Hopper", "Alan Turing", "Edsger Dijkstra", "Barbara Liskov"];

/** A value of the same kind as `value`, invented. Deterministic: the same shape gives the same sample. */
export function synthetic(value: unknown, key = "", i = 0): unknown {
  if (Array.isArray(value)) return value.slice(0, MAX_ITEMS).map((v, n) => synthetic(v, key, n));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, synthetic(v, k, i)]));
  const k = key.toLowerCase();
  if (typeof value === "number") return /id$|^id$/.test(k) ? i + 1 : /amount|price|total|cents|balance/.test(k) ? 1200 + i * 350 : i + 1;
  if (typeof value === "boolean" || value === null) return value;
  if (typeof value !== "string") return value;
  if (/mail/.test(k)) return `person${i + 1}@example.com`;
  if (/url|link|href|avatar|image/.test(k)) return "https://example.com/sample";
  if (/date|time|at$/.test(k) || /^\d{4}-\d\d-\d\d/.test(value)) return new Date(Date.UTC(2026, 0, 5 + i * 3)).toISOString();
  if (/id$|^id$|uuid|key|token|secret/.test(k)) return `sample-${i + 1}`;
  if (/status|state|kind|type|role|currency/.test(k)) return value.length <= 24 ? value : "sample";
  if (/name|customer|client|owner|author|user/.test(k)) return /company|org|customer|client/.test(k) ? WORDS[i % WORDS.length] : PEOPLE[i % PEOPLE.length];
  return `Sample ${k || "text"} ${i + 1}`;
}

export interface SampleDataOptions {
  root: string;
  control: () => FixtureControl | null;
}

export function createSampleDataApi(opts: SampleDataOptions) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    if (new URL(req.url ?? "/", "http://x").pathname !== SAMPLE_PATH) return false;
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, reason: "method-not-allowed", error: "Fill with sample data is a POST" });
      return true;
    }
    const dir = path.join(opts.root, FIXTURES_DIR);
    let recorded: Fixture[] = [];
    try {
      for (const f of readdirSync(dir)) {
        if (!f.endsWith(".json") || f === `${SAMPLE_NAME}.json`) continue;
        recorded = recorded.concat(parseFixturesFile(readFileSync(path.join(dir, f), "utf8")) ?? []);
      }
    } catch {
      // No fixtures folder yet.
    }
    const json = recorded.filter((f) => f.status >= 200 && f.status < 300 && typeof f.body !== "string");
    if (!json.length) {
      sendJson(res, 422, {
        ok: false,
        reason: "nothing-recorded",
        error: "inspa hasn't seen this app's data yet, so it has no shapes to copy. Record it once (Settings > Connections > Data), then fill with sample data.",
      });
      return true;
    }
    const made: Fixture[] = json.map((f) => ({ ...f, body: synthetic(f.body), from: "sample", recordedAt: new Date().toISOString() }));
    const file = fixturesFilePath(opts.root, SAMPLE_NAME);
    const store = createFixtureStore({ file });
    store.add(made);
    const control = opts.control();
    let active = false;
    if (control?.useFile) {
      control.useFile(file);
      control.setMode("replay");
      active = true;
    }
    sendJson(res, 200, { ok: true, name: SAMPLE_NAME, count: made.length, active });
    return true;
  };
}
