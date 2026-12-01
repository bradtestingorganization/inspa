/**
 * What a snapshot ships of `inspa/fixtures/` in the new layout (DA-8, master doc › Architecture 3 · Data without a
 * backend): the fixtures as one JSON file and the data service worker, so a static Pages snapshot clicks through with
 * data and no backend. Share links only ever use synthetic fixtures, so the same rules as the old flat files hold:
 * an endpoint whose manifest `from` is `recording` (a recorded real API response) never ships, and an entry whose
 * JSON looks like a credential (core `scanSnapshot`) is left out too. Core can't import `@inspa/data`, so this is the
 * cli's part; core only takes the result (`SnapshotData`).
 */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type SnapshotData, scanSnapshot } from "@inspa/core";
import { fixturesDirOf, hasDataLayout, readFixtureDir } from "@inspa/data/node";

export interface SnapshotDataResult {
  data: SnapshotData | undefined;
  /** Fixture files left out: recorded, or credential-shaped. */
  leftOut: number;
}

function defaultWorkerFile(): string | null {
  try {
    return fileURLToPath(import.meta.resolve("@inspa/data/sw"));
  } catch {
    return null;
  }
}

export function buildSnapshotData(root: string, workerFile: string | null = defaultWorkerFile()): SnapshotDataResult {
  const dir = fixturesDirOf(root);
  if (!workerFile || !existsSync(workerFile) || !hasDataLayout(dir)) return { data: undefined, leftOut: 0 };
  const set = readFixtureDir(dir);
  let leftOut = 0;
  const entries = set.entries.filter((e) => {
    const recorded = set.manifest.endpoints[e.stem]?.from === "recording";
    const secret = !recorded && scanSnapshot([{ path: `${e.state}/${e.stem}.json`, data: JSON.stringify(e.fixture) }]).length > 0;
    if (recorded || secret) leftOut++;
    return !recorded && !secret;
  });
  if (!entries.length) return { data: undefined, leftOut };
  const kept = new Set(entries.map((e) => e.stem));
  const endpoints = Object.fromEntries(Object.entries(set.manifest.endpoints).filter(([stem]) => kept.has(stem)));
  const states: Record<string, number> = {};
  for (const e of entries) states[e.state] = (states[e.state] ?? 0) + 1;
  return {
    data: {
      fixtures: entries.length,
      states,
      fixturesJson: JSON.stringify({ manifest: { ...set.manifest, endpoints }, entries, problems: [] }),
      worker: readFileSync(workerFile, "utf8"),
    },
    leftOut,
  };
}
