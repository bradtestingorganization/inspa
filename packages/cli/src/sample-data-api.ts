/**
 * Sample data (Decisions > Sample data, PF-Workflow): a frame whose app returns no data shows its real empty state
 * first, with "Fill with sample data". That makes synthetic fixtures with the app's own API shapes, saved in
 * `inspa/fixtures/sample.json` (every answer's `from` is `synthetic`, which is what share links and snapshots accept)
 * and has the app's proxy answer from it. Real values never reach the copy.
 *
 *   GET  /api/fixtures/sample -> { endpoints, empty, active, exists }
 *        `endpoints`: the `/api/...` addresses the app's source asks for. `empty`: true when every one of them answers
 *        with no data (an empty list, null, an empty object); null when none could be asked.
 *   POST /api/fixtures/sample -> { ok, name, count, active, from: "recorded" | "types" }
 *        Shapes come from what is recorded in `inspa/fixtures/*.json` (opt-in, on this computer); an endpoint with no
 *        recording is generated from the app's own TypeScript type (`/api/invoices` -> `interface Invoice`), field by
 *        field. With neither, 422 `nothing-to-copy`.
 */
import { readdirSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { FIXTURES_DIR, parseFixturesFile, walkProjectFiles, type Fixture } from "@inspa/core";
import { sendJson } from "./http.js";
import { createFixtureStore, type FixtureControl, fixturesFilePath } from "./proxy/fixtures.js";

export const SAMPLE_PATH = "/api/fixtures/sample";
export const SAMPLE_NAME = "sample";
const MAX_ITEMS = 5;
const SOURCE = /\.(?:tsx?|jsx?|mjs)$/;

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
  if (/date|time|at$|due/.test(k) || /^\d{4}-\d\d-\d\d/.test(value)) return new Date(Date.UTC(2026, 0, 5 + i * 3)).toISOString();
  if (/id$|^id$|uuid|key|token|secret/.test(k)) return `sample-${i + 1}`;
  if (/status|state|kind|type|role|currency/.test(k)) return value.length <= 24 ? value : "sample";
  if (/name|customer|client|owner|author|user/.test(k)) return /company|org|customer|client/.test(k) ? WORDS[i % WORDS.length] : PEOPLE[i % PEOPLE.length];
  return `Sample ${k || "text"} ${i + 1}`;
}

/** The `/api/...` addresses written as plain strings in the app's source. */
export function apiEndpoints(root: string): string[] {
  const found = new Set<string>();
  for (const file of walkProjectFiles(path.join(root, "src"))) {
    if (!SOURCE.test(file) || /\.(?:test|spec)\./.test(file)) continue;
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    for (const m of text.matchAll(/["'`](\/api\/[A-Za-z0-9_\-/]+)["'`]/g)) found.add(m[1]!);
  }
  return [...found].sort().slice(0, 20);
}

const singular = (w: string) => (/ies$/.test(w) ? `${w.slice(0, -3)}y` : /(?:ss|us)$/.test(w) ? w : w.replace(/s$/, ""));
const pascal = (w: string) => w.replace(/(?:^|[-_])(\w)/g, (_, c: string) => c.toUpperCase());

/** The fields of `interface Name {…}` or `type Name = {…}` anywhere in the source: name and TypeScript type text. */
export function typeFields(root: string, name: string): Array<{ key: string; type: string }> | null {
  const re = new RegExp(`(?:interface\\s+${name}\\b[^{=]*|type\\s+${name}\\s*=\\s*)\\{([^}]*)\\}`);
  for (const file of walkProjectFiles(path.join(root, "src"))) {
    if (!SOURCE.test(file)) continue;
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const body = re.exec(text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, ""))?.[1];
    if (body === undefined) continue;
    const fields = [...body.matchAll(/([A-Za-z_$][\w$]*)\??\s*:\s*([^;\n,]+)[;,\n]?/g)].map((m) => ({ key: m[1]!, type: m[2]!.trim() }));
    if (fields.length) return fields;
  }
  return null;
}

/** The text of `type Name = …;` anywhere in the source (a union of string literals, usually). */
function aliasOf(root: string, name: string): string | null {
  const re = new RegExp(`type\\s+${name}\\s*=\\s*([^;{]+);`);
  for (const file of walkProjectFiles(path.join(root, "src"))) {
    if (!SOURCE.test(file)) continue;
    const m = re.exec(safeRead(file) ?? "");
    if (m) return m[1]!.trim();
  }
  return null;
}

/** One value for a TypeScript type, by its text: primitives, string-literal unions, arrays and nothing else. */
function valueOfType(root: string, type: string, key: string, i: number): unknown {
  const t = type.trim();
  const lits = [...t.matchAll(/"([^"]*)"|'([^']*)'/g)].map((m) => m[1] ?? m[2]!);
  if (lits.length && /^(?:["'][^|]*["']\s*\|?\s*)+$/.test(t)) return lits[i % lits.length];
  if (/\[\]$|^Array</.test(t)) return [];
  if (t === "number") return synthetic(0, key, i);
  if (t === "boolean") return i % 2 === 0;
  if (t === "string") return synthetic("x", key, i);
  const alias = /^[A-Z]\w*$/.test(t) ? aliasOf(root, t) : null;
  if (alias && alias !== t) return valueOfType(root, alias, key, i);
  const named = /^[A-Z]\w*$/.test(t) ? typeFields(root, t) : null;
  if (named) return Object.fromEntries(named.map((f) => [f.key, valueOfType(root, f.type, f.key, i)]));
  return null;
}

/** An answer for `endpoint` from the app's own type (`/api/invoices` -> `Invoice`): a list of sample records. */
export function bodyFromTypes(root: string, endpoint: string): unknown | null {
  const last = endpoint.split("/").filter(Boolean).pop() ?? "";
  const fields = typeFields(root, pascal(singular(last)));
  if (!fields) return null;
  const record = (i: number) => Object.fromEntries(fields.map((f) => [f.key, valueOfType(root, f.type, f.key, i)]));
  return singular(last) === last ? record(0) : Array.from({ length: MAX_ITEMS }, (_, i) => record(i));
}

/** An empty answer: an empty list, null, an empty object, or an object whose lists are all empty. */
export function isEmptyAnswer(body: unknown): boolean {
  if (body === null || body === undefined || body === "") return true;
  if (Array.isArray(body)) return body.length === 0;
  if (typeof body === "object") {
    const values = Object.values(body as Record<string, unknown>);
    return values.length === 0 || values.every((v) => v === null || (Array.isArray(v) && v.length === 0) || v === 0 || v === "");
  }
  return false;
}

export interface SampleDataOptions {
  root: string;
  control: () => FixtureControl | null;
  /** The app's URL as the proxy serves it: asked for each endpoint to tell whether the app returns data. */
  appUrl?: () => string | undefined;
  fetch?: typeof fetch;
}

export function createSampleDataApi(opts: SampleDataOptions) {
  const doFetch = opts.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const sampleFile = () => fixturesFilePath(opts.root, SAMPLE_NAME);

  async function status() {
    const endpoints = apiEndpoints(opts.root);
    const control = opts.control();
    const active = !!control && path.basename(control.file, ".json") === SAMPLE_NAME && control.mode() === "replay";
    const base = opts.appUrl?.();
    let answers = 0;
    let empty = 0;
    if (base && !active) {
      for (const e of endpoints.filter((x) => !/\/:|\$\{/.test(x))) {
        try {
          const res = await doFetch(new URL(e, base), { headers: { accept: "application/json" }, signal: AbortSignal.timeout(3000) });
          if (!(res.headers.get("content-type") ?? "").includes("json")) continue;
          answers++;
          if (res.ok && isEmptyAnswer(await res.json())) empty++;
        } catch {
          // An endpoint that can't be asked says nothing.
        }
      }
    }
    return { endpoints, empty: answers > 0 ? empty === answers : null, active, exists: parseFixturesFile(safeRead(sampleFile()) ?? "") !== null };
  }

  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    if (new URL(req.url ?? "/", "http://x").pathname !== SAMPLE_PATH) return false;
    if (req.method === "GET") {
      sendJson(res, 200, await status());
      return true;
    }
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
    const stamp = new Date().toISOString();
    const made: Fixture[] = recorded
      .filter((f) => f.status >= 200 && f.status < 300 && typeof f.body !== "string")
      .map((f) => ({ ...f, body: synthetic(f.body), from: "synthetic", recordedAt: stamp }));
    const have = new Set(made.map((f) => f.urlPattern.split("?")[0]));
    let fromTypes = 0;
    for (const e of apiEndpoints(opts.root)) {
      if (have.has(e) || /\/:|\$\{/.test(e)) continue;
      const body = bodyFromTypes(opts.root, e);
      if (body === null) continue;
      made.push({ method: "GET", urlPattern: e, status: 200, headers: { "content-type": "application/json" }, body, recordedAt: stamp, from: "synthetic" });
      fromTypes++;
    }
    if (!made.length) {
      sendJson(res, 422, {
        ok: false,
        reason: "nothing-to-copy",
        error:
          "inspa couldn't find this app's API addresses or their types, and nothing is recorded. Record the app's data once (Settings > Connections > Data), then fill with sample data.",
      });
      return true;
    }
    createFixtureStore({ file: sampleFile() }).add(made);
    const control = opts.control();
    let active = false;
    if (control?.useFile) {
      control.useFile(sampleFile());
      control.setMode("replay");
      active = true;
    }
    sendJson(res, 200, { ok: true, name: SAMPLE_NAME, count: made.length, active, from: fromTypes && fromTypes === made.length ? "types" : "recorded" });
    return true;
  };
}

function safeRead(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}
