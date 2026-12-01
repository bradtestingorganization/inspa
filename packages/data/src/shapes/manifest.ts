import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { FIXTURES_MANIFEST_FILE } from "@inspa/protocol";
import { checkFixture } from "../shape.js";
import { createFixtureSet } from "../match.js";
import { readFixtureDir, writeFixtureDir } from "../node.js";
import type { FoundShape, ShapeReport } from "./find.js";

export interface OutOfDate {
  key: string;
  /** The hash the manifest had (what the fixtures were made against). */
  was: string;
  /** The hash of the shape now. */
  now: string;
}
export interface RecordResult {
  /** Keys that are new in the manifest. */
  added: string[];
  /** Keys whose shape changed since the manifest was written: their fixtures are out of date (DA-4 step 4). */
  outOfDate: OutOfDate[];
  written: boolean;
}

/**
 * Write each found shape's source and hash into `<fixturesDir>/_manifest.json`, with the DA-3 writer. An endpoint
 * the manifest already has keeps its `from`, `host` and `sample`; a new one is `synthetic` until a fixture is made.
 * An endpoint whose hash differs from the one stored is reported (and its hash is updated, so the report is once).
 * With `write: false` it only reports.
 */
export function recordShapes(fixturesDir: string, report: ShapeReport | readonly FoundShape[], options: { write?: boolean } = {}): RecordResult {
  const found = Array.isArray(report) ? report : (report as ShapeReport).shapes;
  const file = path.join(fixturesDir, FIXTURES_MANIFEST_FILE);
  const manifest = createFixtureSet([], existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined).manifest;
  const result: RecordResult = { added: [], outOfDate: [], written: false };
  for (const s of found as readonly FoundShape[]) {
    const old = manifest.endpoints[s.key];
    if (!old) result.added.push(s.key);
    else if (old.hash && old.hash !== s.hash) result.outOfDate.push({ key: s.key, was: old.hash, now: s.hash });
    manifest.endpoints[s.key] = { ...(old ?? { from: "synthetic" }), shape: s.source, hash: s.hash };
  }
  if (options.write !== false) {
    writeFixtureDir(fixturesDir, [], manifest);
    result.written = true;
  }
  return result;
}

export interface FixtureProblem {
  key: string;
  state: string;
  errors: string[];
}

/** Check every successful (2xx) fixture in `fixturesDir` against the shape found for its endpoint. */
export function checkFixtureDir(fixturesDir: string, report: ShapeReport | readonly FoundShape[]): FixtureProblem[] {
  const found = Array.isArray(report) ? report : (report as ShapeReport).shapes;
  const byKey = new Map((found as readonly FoundShape[]).map((s) => [s.key, s]));
  const out: FixtureProblem[] = [];
  for (const e of readFixtureDir(fixturesDir).entries) {
    const s = byKey.get(e.stem);
    if (!s || e.fixture.status < 200 || e.fixture.status > 299 || e.state === "error") continue;
    const r = checkFixture(s.shape, e.fixture.body);
    if (!r.ok) out.push({ key: e.stem, state: e.state, errors: r.errors });
  }
  return out;
}
