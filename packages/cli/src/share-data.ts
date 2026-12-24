/**
 * The sample data a share link takes with it: the project's fixtures as one file, and the worker that answers the app's
 * requests with them, so the design clicks through with no backend. What was recorded from a real API never goes (its
 * manifest `from` is `recording`), and neither does anything that looks like a key.
 */
import { existsSync, readFileSync } from "node:fs";
import { type SnapshotData, scanSnapshot } from "@inspa/core";
import { fixturesDirOf, hasDataLayout, readFixtureDir } from "@inspa/data/node";
import { builtDataWorker } from "./proxy/data-worker.js";

export function shareData(root: string, workerFile: string | null = builtDataWorker()): SnapshotData | undefined {
  const dir = fixturesDirOf(root);
  if (!workerFile || !existsSync(workerFile) || !hasDataLayout(dir)) return undefined;
  const { manifest, entries: all } = readFixtureDir(dir);
  const entries = all.filter(
    (e) => manifest.endpoints[e.stem]?.from !== "recording" && !scanSnapshot([{ path: `${e.state}/${e.stem}.json`, data: JSON.stringify(e.fixture) }]).length,
  );
  if (!entries.length) return undefined;
  const kept = new Set(entries.map((e) => e.stem));
  const endpoints = Object.fromEntries(Object.entries(manifest.endpoints).filter(([stem]) => kept.has(stem)));
  return {
    fixtures: entries.length,
    fixturesJson: JSON.stringify({ manifest: { ...manifest, endpoints }, entries, problems: [] }),
    worker: readFileSync(workerFile, "utf8"),
  };
}
