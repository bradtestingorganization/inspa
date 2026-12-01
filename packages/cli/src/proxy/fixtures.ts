/**
 * Fixtures in the proxy (#242, master doc › PANEL-Actions › P0-1 "Run without a local backend").
 *
 * - `record`: every API response that passes through (JSON, or a text answer to a fetch; never pages,
 *   scripts, styles or images) is turned into a fixture by `@inspa/core`'s rules (`responseToFixture`: only
 *   `content-type` kept, credentials redacted, one per method + path + sorted query) and written to the
 *   fixtures file (`inspa/fixtures/<name>.json`).
 * - `replay`: a request a fixture matches is answered from it and never reaches the target. Any other request
 *   goes to the target; when that fails, the 502 says that no fixture matched.
 * - `fallback`: the target first; a fixture answers when the target cannot be reached or answers 5xx.
 *
 * The file is read again when it changes on disk, so a hand edit applies to the next request. A file that is
 * not a fixtures file is never overwritten.
 */
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import zlib from "node:zlib";
import {
  FIXTURES_DIR,
  fixtureBodyText,
  harToFixtures,
  isFixtureCandidate,
  isFixturesName,
  matchFixture,
  mergeFixtures,
  parseFixturesFile,
  responseToFixture,
  serializeFixturesFile,
  type Fixture,
  type FixtureMode,
  type Har,
} from "@inspa/core";
import { answerAsFixture, createDataLayout } from "./data-layout.js";

/** The largest response body recorded; a larger one passes through unrecorded. */
export const MAX_FIXTURE_BYTES = 5 * 1024 * 1024;
/** On every answer from a fixture: the name of the fixtures file it came from. */
export const FIXTURE_HEADER = "x-inspa-fixture";

export interface ProxyFixturesOptions {
  /** Absolute path of the fixtures file (`fixturesFilePath(root, name)`). */
  file: string;
  /** Default `off`. Changed later with `ProxyHandle.fixtures.setMode`. */
  mode?: FixtureMode;
}

/** What the proxy exposes for the fixtures commands (`fixtures.mode`, `fixtures.list`, `fixtures.record.*`). */
export interface FixtureControl {
  readonly file: string;
  /** Answer from another fixtures file from now on (Fill with sample data). */
  useFile?(file: string): void;
  mode(): FixtureMode;
  setMode(mode: FixtureMode): void;
  list(): Fixture[];
}

export interface FixtureStore extends FixtureControl {
  match(method: string, url: string): Fixture | undefined;
  /** Add (or replace) fixtures and write the file. False when the file on disk is not a fixtures file. */
  add(fixtures: Fixture[]): boolean;
}

/** `<root>/inspa/fixtures/<name>.json`. Throws on a name that is not a fixtures name. */
export function fixturesFilePath(root: string, name = "default"): string {
  if (!isFixturesName(name)) throw new Error(`"${name}" is not a fixtures name: use lower case letters, digits, "-" and "_".`);
  return path.join(root, FIXTURES_DIR, `${name}.json`);
}

function nameOf(file: string): string {
  return path.basename(file, ".json");
}

function writeAtomically(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}

export function createFixtureStore(options: ProxyFixturesOptions, log: (line: string) => void = () => {}): FixtureStore {
  let file = options.file;
  let mode: FixtureMode = options.mode ?? "off";
  let cache: Fixture[] = [];
  let stamp = "";
  /** The file on disk is not a fixtures file: never written over. */
  let foreign = false;
  const layout = createDataLayout(() => path.dirname(file));

  const load = (): Fixture[] => {
    const stat = statSync(file, { throwIfNoEntry: false });
    const now = stat ? `${stat.mtimeMs}:${stat.size}` : "none";
    if (now === stamp) return cache;
    stamp = now;
    if (!stat) {
      cache = [];
      foreign = false;
      return cache;
    }
    const parsed = parseFixturesFile(readFileSync(file, "utf8"));
    foreign = parsed === null;
    if (foreign) log(`Inspa proxy: ${file} is not a fixtures file; it is left alone and no fixtures are read from it.`);
    cache = parsed ?? [];
    return cache;
  };

  return {
    get file() {
      return file;
    },
    useFile: (next) => {
      file = next;
      stamp = "";
      cache = [];
      foreign = false;
    },
    mode: () => mode,
    setMode: (next) => {
      mode = next;
    },
    list: () => [...load()],
    match: (method, url) => {
      // The new layout (`@inspa/data`) first; none in the folder, or no match: the old flat file, as before.
      const hit = layout.match(method, url);
      return hit?.kind === "answer" ? answerAsFixture(hit, method, url) : matchFixture(load(), { method, url });
    },
    add: (fixtures) => {
      const existing = load();
      if (foreign) return false;
      cache = mergeFixtures(existing, fixtures);
      writeAtomically(file, serializeFixturesFile(nameOf(file), cache));
      const stat = statSync(file, { throwIfNoEntry: false });
      stamp = stat ? `${stat.mtimeMs}:${stat.size}` : "none";
      return true;
    },
  };
}

/** Answer one request from a fixture. */
export function sendFixture(req: IncomingMessage, res: ServerResponse, fixture: Fixture, file: string): void {
  const bytes = Buffer.from(fixtureBodyText(fixture));
  const headers: Record<string, string | number> = { "Content-Length": bytes.length, "Cache-Control": "no-store", [FIXTURE_HEADER]: nameOf(file) };
  if (fixture.headers["content-type"]) headers["Content-Type"] = fixture.headers["content-type"];
  res.writeHead(fixture.status, headers);
  res.end(req.method === "HEAD" ? undefined : bytes);
}

const DECODE: Record<string, (b: Buffer) => Buffer> = {
  gzip: (b) => zlib.gunzipSync(b),
  "x-gzip": (b) => zlib.gunzipSync(b),
  deflate: (b) => zlib.inflateSync(b),
  br: (b) => zlib.brotliDecompressSync(b),
};

function first(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

/**
 * Record mode: watch an upstream response as it streams to the browser (it is not held back) and, when it is an
 * API response, add it to the store at its end. `url` is the path and query the target was asked for.
 */
export function recordResponse(req: IncomingMessage, url: string, up: IncomingMessage, store: FixtureStore, from: string, log: (line: string) => void): void {
  const contentType = first(up.headers["content-type"]) || undefined;
  if (req.method === "HEAD" || !isFixtureCandidate(contentType, resourceTypeOf(req))) return;
  const coding = first(up.headers["content-encoding"]).trim().toLowerCase();
  const decode = coding === "" || coding === "identity" ? (b: Buffer) => b : DECODE[coding];
  if (!decode) return;
  const chunks: Buffer[] = [];
  let size = 0;
  let over = false;
  up.on("data", (chunk: Buffer) => {
    if (over) return;
    size += chunk.length;
    if (size > MAX_FIXTURE_BYTES) {
      over = true;
      chunks.length = 0;
    } else chunks.push(chunk);
  });
  up.on("end", () => {
    if (over) return;
    try {
      const fixture = responseToFixture({
        method: req.method ?? "GET",
        url,
        status: up.statusCode ?? 0,
        contentType,
        resourceType: resourceTypeOf(req),
        text: decode(Buffer.concat(chunks)).toString("utf8"),
        recordedAt: new Date().toISOString(),
        from,
      });
      if (fixture && !store.add([fixture])) log(`Inspa proxy: not recording ${fixture.method} ${fixture.urlPattern}: ${store.file} is not a fixtures file.`);
    } catch (err) {
      log(`Inspa proxy: could not record a fixture (${(err as NodeJS.ErrnoException).code ?? (err as Error).name}).`);
    }
  });
}

/** `Sec-Fetch-Dest: empty` is a fetch or XHR; the HAR resource type for it. */
function resourceTypeOf(req: IncomingMessage): string | undefined {
  const dest = first(req.headers["sec-fetch-dest"]).toLowerCase();
  if (dest === "") return undefined;
  return dest === "empty" ? "fetch" : dest;
}

/**
 * `inspa fixtures import <file.har>`: the HAR's API responses into `inspa/fixtures/<name>.json`, merged over what
 * is there. `origin`: the app's origin in the HAR (default: its first page's). Returns the file and how many
 * fixtures the HAR gave.
 */
export function importHarFile(harFile: string, root: string, options: { name?: string; origin?: string } = {}): { file: string; added: number; total: number } {
  const har = JSON.parse(readFileSync(harFile, "utf8")) as Har;
  const added = harToFixtures(har, { origin: options.origin, from: `har:${path.basename(harFile)}` });
  const store = createFixtureStore({ file: fixturesFilePath(root, options.name) });
  if (!store.add(added)) throw new Error(`${store.file} is not a fixtures file; it was left alone.`);
  return { file: store.file, added: added.length, total: store.list().length };
}
