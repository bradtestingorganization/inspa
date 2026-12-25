/**
 * DA-4, "Where fixtures come from: once, then they're just files" (master doc › Architecture 3):
 *
 *  1. reuse the repo's mocks (no AI, `mocks.ts`);
 *  2. else ONE run of the designer's own agent through the existing agent adapter (the shape of every endpoint, the
 *     project's context and the fixed brief, `brief.ts`); inspa ships no model, and with no agent nothing is made;
 *  3. check every fixture against its shape before it counts; what fails goes back to the agent ONCE with the errors
 *     (a second pass of the same run); what still fails is listed and never written (the file is removed, or put back);
 *  4. only what changed: `dataStatus` marks fixtures whose shape hash moved (`outOfDate`), and a hand-edited fixture
 *     is never overwritten without `confirm`.
 *
 * The manifest says where each fixture came from (`agent-run`, `repo-mock`, `hand`), the shape hash it was checked
 * against, `sample: true` (frames show a Sample tag; share links only use these) and `contentHash` (what inspa wrote,
 * so a later difference is a hand edit).
 *
 * shortcut: the agent is limited to the fixtures folder by its brief and checked afterwards (`outside` lists any
 * other file it changed; they are reported, not reverted), because the adapter interface has no per-run write scope.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type AgentAdapter, type AgentUsage, contextForRun } from "@inspa/core";
import { FIXTURES_MANIFEST_FILE, FixtureManifestSchema, type FixtureManifest } from "@inspa/protocol";
import { fixtureFileName, parseFixtureName } from "../codec.js";
import { type Shape, checkFixture } from "../shape.js";
import { shapeHash } from "../shape-hash.js";
import { checkFixtureDir, findShapes, type FoundShape, recordShapes } from "../shapes/index.js";
import { fixturesDirOf, hasDataLayout, readFixtureDir, writeFixtureDir } from "../node.js";
import { buildFixturesPrompt, fileOf, GENERATED_STATES, isList } from "./brief.js";
import { readRepoMocks } from "./mocks.js";

export type GenerateMode = "auto" | "mocks" | "agent";
export interface FailedFixture {
  key: string;
  state: string;
  errors: string[];
}
export interface NeedsConfirm {
  key: string;
  reason: string;
  /** The data fixture as it is now. */
  current: unknown;
}
export interface GenerateOptions {
  root: string;
  /** The designer's agent; null: none is configured. */
  agent: AgentAdapter | null;
  /** Only these endpoints (manifest keys). Absent: every endpoint the app calls that has no data fixture yet. */
  endpoints?: string[];
  mode?: GenerateMode;
  /** Overwrite hand-edited fixtures among `endpoints` (the old files go to `.inspa/recovered/fixtures/`). */
  confirm?: boolean;
  signal?: AbortSignal;
  /** The run's id, passed to the adapter. */
  runId?: string;
  today?: Date;
  onEvent?: (message: string) => void;
}
export interface GenerateResult {
  /** Keys filled from the repo's mocks. */
  imported: string[];
  /** Keys filled by the agent run. */
  generated: string[];
  failed: FailedFixture[];
  /** Mocks seen and not converted, and shapes that gave a mock no match, with the reason. */
  skipped: string[];
  /** Hand-edited fixtures that were not touched. */
  needsConfirm: NeedsConfirm[];
  /** `no-agent`: the agent was needed and there is none; nothing invented was written. */
  error?: "no-agent";
  usage?: AgentUsage;
  /** Files the agent changed outside the fixtures folder (reported, not reverted). */
  outside: string[];
  /** Fixtures that replaced a confirmed hand edit: before and after. */
  replaced: Array<{ file: string; before: string; after: string }>;
  /** Endpoints no mock covered (the agent run is for these). */
  pending: string[];
  /** Agent calls made (1, or 2 when a fixture was sent back). */
  passes: number;
}

const read = (f: string): string | undefined => (existsSync(f) ? readFileSync(f, "utf8") : undefined);
const dataFile = (dir: string, key: string) => path.join(dir, "data", `${key}.json`);

function loadManifest(dir: string): FixtureManifest {
  const text = read(path.join(dir, FIXTURES_MANIFEST_FILE));
  const m = FixtureManifestSchema.safeParse(text ? JSON.parse(text) : { version: 1 });
  return m.success ? m.data : { version: 1, endpoints: {} };
}

/** Hash of a fixture file's content, the way the manifest records it. */
export const contentHashOf = (text: string): string => {
  try {
    return shapeHash(JSON.parse(text));
  } catch {
    return `raw:${text.length}`;
  }
};

/** True when the data fixture for `key` is a person's: from `hand`, or it differs from what inspa wrote. */
export function isHandEdited(dir: string, manifest: FixtureManifest, key: string): boolean {
  const text = read(dataFile(dir, key));
  if (text === undefined) return false;
  const e = manifest.endpoints[key];
  if (!e || (e.from !== "agent-run" && e.from !== "repo-mock")) return true;
  return !!e.contentHash && e.contentHash !== contentHashOf(text);
}

export interface StatusOptions {
  /** No agent is configured. */
  missingAgent?: boolean;
}
export interface EndpointStatus {
  key: string;
  fixtures: { data: boolean; empty: boolean; error: boolean };
  from: FixtureManifest["endpoints"][string]["from"] | null;
  sample: boolean;
  outOfDate: boolean;
  handEdited: boolean;
}
export interface DataStatus {
  layout: boolean;
  endpoints: EndpointStatus[];
  outOfDate: number;
  missingAgent: boolean;
}

/** Every endpoint the app calls (and every fixture the folder has), with what is made, where from, and what is out of date. */
export function dataStatus(root: string, options: StatusOptions = {}): DataStatus {
  const dir = fixturesDirOf(root);
  const layout = hasDataLayout(dir);
  const report = findShapes(root);
  const manifest = loadManifest(dir);
  const stale = new Set(layout ? recordShapes(dir, report, { write: false }).outOfDate.map((o) => o.key) : []);
  const keys = new Set([...report.shapes.map((s) => s.key), ...report.unresolved, ...Object.keys(manifest.endpoints)]);
  const set = layout ? readFixtureDir(dir) : null;
  for (const e of set?.entries ?? []) keys.add(e.stem);
  const endpoints = [...keys].sort().map((key): EndpointStatus => {
    const has = (state: string) => !!set?.entries.some((e) => e.stem === key && e.state === state);
    const m = manifest.endpoints[key];
    const hasData = has("data");
    return {
      key,
      fixtures: { data: hasData, empty: has("empty"), error: has("error") },
      from: hasData ? (m?.from ?? "hand") : null,
      sample: hasData && !!m?.sample,
      outOfDate: hasData && stale.has(key),
      handEdited: layout && isHandEdited(dir, manifest, key),
    };
  });
  return { layout, endpoints, outOfDate: endpoints.filter((e) => e.outOfDate).length, missingAgent: !!options.missingAgent };
}

/** What the project says it is: its name, description and the start of its README. */
export function projectContext(root: string): string {
  const parts: string[] = [];
  try {
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { name?: string; description?: string };
    if (pkg.name || pkg.description) parts.push(`${pkg.name ?? ""}${pkg.description ? `: ${pkg.description}` : ""}`);
  } catch {
    /* no package.json */
  }
  const readme = read(path.join(root, "README.md"));
  if (readme) parts.push(readme.slice(0, 1500));
  return parts.join("\n\n");
}

/** Files of `keys` the check looks at that are missing or fail their shape. */
function problemsOf(dir: string, keys: readonly string[], shapes: Map<string, Shape | undefined>): FailedFixture[] {
  const out: FailedFixture[] = [];
  const set = readFixtureDir(dir);
  for (const key of keys) {
    const shape = shapes.get(key);
    for (const state of GENERATED_STATES) {
      if (state === "empty" && !(shape && isList(shape))) continue;
      const entry = set.entries.find((e) => e.stem === key && e.state === state);
      if (!entry) {
        out.push({ key, state, errors: [`${state}/${fileOf(key)} was not written (or is not valid JSON)`] });
        continue;
      }
      if (state === "error" && entry.fixture.status < 400)
        out.push({ key, state, errors: [`status ${entry.fixture.status}: an error fixture needs a 4xx or 5xx status`] });
      if (state === "empty") {
        const b = entry.fixture.body;
        if (!Array.isArray(b) || b.length) out.push({ key, state, errors: ["body: expected an empty list"] });
      }
    }
  }
  const found = [...shapes].filter(([k, s]) => s && keys.includes(k)).map(([key, shape]) => ({ key, shape: shape! })) as unknown as FoundShape[];
  for (const p of checkFixtureDir(dir, found)) if (keys.includes(p.key)) out.push(p);
  return out;
}

function sumUsage(a: AgentUsage | undefined, b: AgentUsage | undefined): AgentUsage | undefined {
  if (!a || !b) return a ?? b;
  const add = (x?: number, y?: number) => (x === undefined && y === undefined ? undefined : (x ?? 0) + (y ?? 0));
  const inputTokens = add(a.inputTokens, b.inputTokens);
  const outputTokens = add(a.outputTokens, b.outputTokens);
  const costUsd = add(a.costUsd, b.costUsd);
  return {
    ...a,
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(costUsd !== undefined ? { costUsd } : {}),
  };
}

/** Delete a fixture file; the folder stays. */
const drop = (file: string) => rmSync(file, { force: true });

/** Steps 1 to 3, then the manifest. Never throws for a failed fixture: they are in `failed`. */
export async function generateSampleData(options: GenerateOptions): Promise<GenerateResult> {
  const { root, agent } = options;
  const mode = options.mode ?? "auto";
  const dir = fixturesDirOf(root);
  const report = findShapes(root);
  const found = new Map<string, FoundShape>(report.shapes.map((s) => [s.key, s]));
  const manifest = loadManifest(dir);
  const result: GenerateResult = { imported: [], generated: [], failed: [], skipped: [], needsConfirm: [], outside: [], replaced: [], pending: [], passes: 0 };
  const say = options.onEvent ?? (() => {});

  // Which endpoints: the ones asked for, else every call the app makes that has no data fixture yet.
  const explicit = options.endpoints !== undefined;
  const wanted = options.endpoints ?? [...found.keys(), ...report.unresolved];
  const targets: string[] = [];
  const backups = new Map<string, string>();
  for (const key of [...new Set(wanted)]) {
    if (!parseFixtureName(key)) {
      result.skipped.push(`${key}: not an endpoint key`);
      continue;
    }
    const exists = existsSync(dataFile(dir, key));
    if (exists && !explicit) continue; // fills gaps only; regenerating is asked for by key
    if (exists && isHandEdited(dir, manifest, key) && !options.confirm) {
      result.needsConfirm.push({
        key,
        reason:
          manifest.endpoints[key]?.from === "agent-run" || manifest.endpoints[key]?.from === "repo-mock"
            ? "edited by hand since it was generated"
            : "a fixture you made yourself",
        current: JSON.parse(read(dataFile(dir, key))!),
      });
      continue;
    }
    targets.push(key);
  }
  const protectedKeys = new Set(targets.filter((k) => existsSync(dataFile(dir, k)) && isHandEdited(dir, manifest, k)));
  for (const key of targets)
    for (const state of GENERATED_STATES) {
      const f = path.join(dir, state, `${key}.json`);
      const t = read(f);
      if (t !== undefined) backups.set(f, t);
    }
  if (protectedKeys.size) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    for (const [f, t] of backups) {
      const k = path.basename(f, ".json");
      if (!protectedKeys.has(k)) continue;
      const to = path.join(root, ".inspa", "recovered", "fixtures", stamp, path.relative(dir, f));
      mkdirSync(path.dirname(to), { recursive: true });
      writeFileSync(to, t);
    }
  }

  const done = new Map<string, FixtureManifest["endpoints"][string]["from"]>();
  const shapeOf = new Map<string, Shape | undefined>(targets.map((k) => [k, found.get(k)?.shape]));
  const write = (key: string, body: unknown, shape: Shape | undefined) => {
    const files = [{ state: "data", name: fixtureFileName(parseFixtureName(key)!), content: body }];
    if (shape && isList(shape)) files.push({ state: "empty", name: files[0]!.name, content: [] });
    files.push({ state: "error", name: files[0]!.name, content: { status: 500, body: { error: "Internal Server Error" } } });
    writeFixtureDir(dir, files);
  };

  // 1. The repo's mocks.
  let remaining = targets;
  result.pending = targets;
  if (mode !== "agent" && targets.length) {
    const mocks = readRepoMocks(root, [...found.keys(), ...report.unresolved, ...targets]);
    result.skipped.push(...mocks.skipped);
    for (const m of mocks.mocks) {
      if (!targets.includes(m.key)) continue;
      const shape = found.get(m.key)?.shape;
      const check = shape ? checkFixture(shape, m.body) : { ok: true, errors: [] as string[] };
      if (!check.ok) {
        result.skipped.push(`${m.source}: ${m.key} does not match its shape (${check.errors[0]})`);
        continue;
      }
      write(m.key, m.body, shape);
      done.set(m.key, "repo-mock");
      result.imported.push(m.key);
    }
    remaining = targets.filter((k) => !done.has(k));
    result.pending = remaining;
  }

  // 2. One run of the designer's agent, 3. check, retry once.
  if (mode !== "mocks" && remaining.length) {
    if (!agent) {
      result.error = "no-agent";
    } else {
      const today = options.today ?? new Date();
      const contextFiles = (await contextForRun(root)).map((f) => f.path);
      const task = (fix?: FailedFixture[]) => ({
        prompt: buildFixturesPrompt({
          dir: "inspa/fixtures",
          endpoints: remaining.map((key) => ({ key, shape: found.get(key)?.shape ?? { type: "any" } })),
          context: projectContext(root),
          contextFiles,
          today,
          ...(fix ? { fix } : {}),
        }),
        context: { target: { file: "inspa/fixtures/_manifest.json", line: 1 } },
        mode: "open" as const,
        visualOnly: false,
      });
      const run = async (fix?: FailedFixture[]) => {
        say(fix ? "Sending the fixtures that failed their shape back to the agent" : "Asking the agent for sample data");
        const r = await agent.run(task(fix), {
          cwd: root,
          ...(options.signal ? { signal: options.signal } : {}),
          ...(options.runId ? { runId: options.runId } : {}),
          onEvent: (e) => say(e.message),
        });
        result.passes++;
        result.usage = sumUsage(result.usage, r.usage);
        result.outside.push(...r.changedFiles.filter((f) => !f.startsWith("inspa/fixtures/") && !result.outside.includes(f)));
      };
      mkdirSync(dir, { recursive: true });
      await run();
      let bad = problemsOf(dir, remaining, shapeOf);
      if (bad.length) {
        await run(bad);
        bad = problemsOf(dir, remaining, shapeOf);
      }
      const badKeys = new Set(bad.map((b) => b.key));
      for (const b of bad) result.failed.push(b);
      // What still fails is never written: the file goes, or the one it replaced comes back.
      for (const key of badKeys) {
        for (const state of GENERATED_STATES) {
          const f = path.join(dir, state, `${key}.json`);
          const old = backups.get(f);
          if (old !== undefined) writeFileSync(f, old);
          else drop(f);
        }
      }
      for (const key of remaining) {
        if (badKeys.has(key)) continue;
        done.set(key, "agent-run");
        result.generated.push(key);
      }
    }
  }

  // The manifest: shape hash, origin, Sample, and the hash of what was written.
  if (done.size) {
    recordShapes(
      dir,
      [...done.keys()].flatMap((k) => (found.get(k) ? [found.get(k)!] : [])),
    );
    const m = loadManifest(dir);
    for (const [key, from] of done) {
      const text = read(dataFile(dir, key));
      m.endpoints[key] = { ...(m.endpoints[key] ?? { from }), from, sample: true, ...(text ? { contentHash: contentHashOf(text) } : {}) };
    }
    writeFixtureDir(dir, [], m);
  }
  for (const [f, before] of backups) {
    const after = read(f);
    if (after !== undefined && after !== before && protectedKeys.has(path.basename(f, ".json")))
      result.replaced.push({ file: path.relative(root, f).split(path.sep).join("/"), before, after });
  }
  return result;
}
