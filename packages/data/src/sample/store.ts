/**
 * Where sample data is kept: `<project>/.inspa/sample-data/` (git-ignored, so never in a pull request), one for the
 * project and all its designs. `model.json` is what the answers are made from; `on` is there while it is switched on.
 * `server.log` is what the dev server's own requests did (`register-sample.cts` writes it).
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { fixtureStem, parseFixtureName } from "../codec.js";
import { findShapes } from "../shapes/find.js";
import { readRepoMocks } from "../generate/mocks.js";
import { type Shape, unionOf, objectOf } from "../shape.js";
import { createSample, type SampleModel, type SampleShape } from "./engine.js";
import { supabaseTables } from "./supabase.js";

/** `<project>/.inspa/sample-data`, also for a design's own copy of the project. */
export function sampleDirOf(root: string): string {
  const at = root.split(path.sep).join("/").indexOf("/.inspa/worktrees/");
  return path.join(at < 0 ? root : root.slice(0, at), ".inspa", "sample-data");
}
const modelFile = (dir: string) => path.join(dir, "model.json");
const onFile = (dir: string) => path.join(dir, "on");

export const sampleOn = (dir: string): boolean => existsSync(onFile(dir));
export function setSampleOn(dir: string, on: boolean): void {
  if (!on) return rmSync(onFile(dir), { force: true });
  mkdirSync(dir, { recursive: true });
  writeFileSync(onFile(dir), "");
}

/** Changes whenever the pages' sample data does; empty while it is off. */
export const sampleVersion = (dir: string): string => (sampleOn(dir) ? `-sample-${statSync(modelFile(dir), { throwIfNoEntry: false })?.mtimeMs ?? 0}` : "");

export function readSampleModel(dir: string): SampleModel | null {
  try {
    const m = JSON.parse(readFileSync(modelFile(dir), "utf8")) as SampleModel;
    return m?.version === 1 && Array.isArray(m.shapes) ? m : null;
  } catch {
    return null;
  }
}
/** Keep what the AI read of more requests. */
export function learnShapes(dir: string, learned: Record<string, Shape>): void {
  const now = readSampleModel(dir);
  if (now && Object.keys(learned).length) writeSampleModel(dir, keeping(now, { ...now, learned: { ...now.learned, ...learned } }));
}
export function writeSampleModel(dir: string, model: SampleModel): void {
  mkdirSync(dir, { recursive: true });
  const tmp = `${modelFile(dir)}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(model, null, 2)}\n`);
  renameSync(tmp, modelFile(dir));
}

/** Somewhere in it is a value nothing says anything of: `{ result: any }`. */
export const isLoose = (s: Shape): boolean =>
  s.type === "any" ||
  (s.type === "array" ? isLoose(s.items) : s.type === "union" ? s.of.some(isLoose) : s.type === "object" && Object.values(s.props).some(isLoose));

/** The shape of a mock the project already has, for a request nothing else describes. */
export function shapeOfValue(v: unknown): Shape {
  if (v === null) return { type: "null" };
  if (Array.isArray(v)) return { type: "array", items: v.length ? unionOf(v.slice(0, 5).map(shapeOfValue)) : { type: "any" } };
  if (typeof v === "object") return objectOf(Object.fromEntries(Object.entries(v as object).map(([k, x]) => [k, shapeOfValue(x)])));
  return { type: typeof v as "string" };
}

/** Read the app's code: what it asks for, and what it expects back. The seed and the person's changes are kept. */
export function makeSampleModel(root: string, old: SampleModel | null, today: Date = new Date()): SampleModel {
  const report = findShapes(root);
  const shapes: SampleShape[] = report.shapes.map((s) => {
    const type = s.source.ref?.split("#")[1];
    return { key: s.key, shape: s.shape, ...(type ? { type } : {}) };
  });
  const have = new Set(shapes.map((s) => s.key));
  try {
    for (const m of readRepoMocks(root, [...have, ...report.unresolved]).mocks) if (!have.has(m.key)) shapes.push({ key: m.key, shape: shapeOfValue(m.body) });
  } catch {
    // Mocks are a bonus.
  }
  try {
    shapes.push(...supabaseTables(root));
  } catch {
    // Its queries are guessed then.
  }
  for (const key of report.unresolved) if (!shapes.some((s) => s.key === key)) shapes.push({ key, shape: { type: "any" } });
  return keeping({ version: 1, seed: 1, made: today.toISOString().slice(0, 10), shapes, words: report.words, edits: {} }, old);
}

/** `model` as it was just read from the code, with what the person and the AI had made of the one before. */
function keeping(model: SampleModel, old: SampleModel | null): SampleModel {
  if (!old) return model;
  const { seed, edits, learned, written, writtenBy } = old;
  // What the AI read counts where the code itself says too little.
  const read = Object.entries(learned ?? {}).filter(([key]) => !model.shapes.some((s) => s.key === key && !isLoose(s.shape)));
  return {
    ...model,
    seed,
    edits,
    shapes: [...read.map(([key, shape]) => ({ key, shape })), ...model.shapes.filter((s) => !read.some(([key]) => key === s.key))],
    ...(learned ? { learned } : {}),
    ...(written ? { written } : {}),
    ...(writtenBy ? { writtenBy } : {}),
  };
}

/** The tables of the app's database, as things there is sample data of. Kept beside the model: reading the code again doesn't lose them. */
export function writeSampleTables(dir: string, shapes: readonly SampleShape[]): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "tables.json"), JSON.stringify(shapes));
}
function sampleTables(dir: string): SampleShape[] {
  try {
    return JSON.parse(readFileSync(path.join(dir, "tables.json"), "utf8")) as SampleShape[];
  } catch {
    return [];
  }
}

/** Read the app again and save it. The reading takes a while: what was written or changed meanwhile is kept. */
export async function refreshSampleModel(dir: string, root: string): Promise<void> {
  const read = await readAppForSample(root, null);
  writeSampleModel(dir, keeping({ ...read, shapes: [...read.shapes, ...sampleTables(dir)] }, readSampleModel(dir)));
}

/** {@link makeSampleModel} beside this process's own work: reading a big project takes seconds. */
function readAppForSample(root: string, old: SampleModel | null): Promise<SampleModel> {
  // From source (a test) there is no built worker file.
  if (!import.meta.url.endsWith(".js")) return Promise.resolve(makeSampleModel(root, old));
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./read-app.js", import.meta.url), { workerData: { root, old } });
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", (code) => reject(new Error(`Reading the app stopped (${code})`)));
  });
}

/** The answers from what is saved, read again when it changes. */
export function createSampleReader(dir: string): () => { model: SampleModel; sample: ReturnType<typeof createSample> } | null {
  let stamp = "";
  let cache: { model: SampleModel; sample: ReturnType<typeof createSample> } | null = null;
  return () => {
    const st = statSync(modelFile(dir), { throwIfNoEntry: false });
    const now = st ? `${st.mtimeMs}:${st.size}` : "";
    if (now !== stamp) {
      stamp = now;
      const model = readSampleModel(dir);
      cache = model && { model, sample: createSample(model) };
    }
    return cache;
  };
}

/** The addresses the app is known to ask for (`/customers/[id]`), for telling its own requests from others. */
export const samplePaths = (model: SampleModel | null): string[] => [
  ...new Set(
    (model?.shapes ?? []).flatMap((s) => {
      const k = parseFixtureName(s.key);
      return k?.kind === "rest" && fixtureStem(k).startsWith("GET ") ? [k.path] : [];
    }),
  ),
];
