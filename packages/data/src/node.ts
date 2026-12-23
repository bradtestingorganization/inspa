/** @inspa/data/node: the file system side of the fixtures layout (reader, writer, migration). Node only. */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { FIXTURES_DIR, isFixturesName, parseFixturesFile } from "@inspa/core";
import { FIXTURE_STATE_FOLDERS, FIXTURES_MANIFEST_FILE, type FixtureManifest, FixtureStateFolderSchema } from "@inspa/protocol";
import { createFixtureSet, type FixtureFile, type FixtureSet } from "./match.js";
import { type MigrationPlan, type OldFixturesFile, planMigration } from "./migrate.js";

export * from "./shapes/index.js";
export * from "./generate/index.js";
export * from "./sample/index.js";
export { planMigration, type MigrationPlan, type OldFixturesFile } from "./migrate.js";

/** `<root>/inspa/fixtures`. */
export const fixturesDirOf = (root: string): string => path.join(root, FIXTURES_DIR);
/** Where `migrate --write` moves the old flat files. */
export const RECOVERED_DIR = ".inspa/recovered/fixtures";

const readJson = (file: string): unknown => JSON.parse(readFileSync(file, "utf8"));

/** State folders in `dir`: every sub folder with a state-folder name. */
function stateFolders(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && FixtureStateFolderSchema.safeParse(d.name).success)
    .map((d) => d.name);
}

/** True when `dir` (`inspa/fixtures`) uses the new layout: a manifest or a standard state folder. */
export function hasDataLayout(dir: string): boolean {
  return existsSync(path.join(dir, FIXTURES_MANIFEST_FILE)) || (FIXTURE_STATE_FOLDERS as readonly string[]).some((s) => existsSync(path.join(dir, s)));
}

/** Read `inspa/fixtures` in the new layout. A file that is not valid JSON is skipped and listed in `problems`. */
export function readFixtureDir(dir: string): FixtureSet {
  const bad: string[] = [];
  const files: FixtureFile[] = [];
  for (const state of stateFolders(dir)) {
    for (const name of readdirSync(path.join(dir, state))) {
      if (!name.endsWith(".json")) continue;
      try {
        files.push({ state, name, content: readJson(path.join(dir, state, name)) });
      } catch {
        bad.push(`${state}/${name}: not valid JSON`);
      }
    }
  }
  let manifest: unknown;
  try {
    manifest = existsSync(path.join(dir, FIXTURES_MANIFEST_FILE)) ? readJson(path.join(dir, FIXTURES_MANIFEST_FILE)) : undefined;
  } catch {
    bad.push(`${FIXTURES_MANIFEST_FILE}: not valid JSON`);
  }
  const set = createFixtureSet(files, manifest);
  set.problems.push(...bad);
  return set;
}

/** A reader that re-reads the folder when a file in it changed (a hand edit applies to the next request). */
export function createFixtureDirReader(dir: string): { load(): FixtureSet | null } {
  let stamp = "";
  let cache: FixtureSet | null = null;
  return {
    load() {
      if (!hasDataLayout(dir)) return (cache = null);
      const parts: string[] = [];
      for (const rel of [FIXTURES_MANIFEST_FILE, ...stateFolders(dir).flatMap((s) => readdirSync(path.join(dir, s)).map((f) => `${s}/${f}`))]) {
        const st = statSync(path.join(dir, rel), { throwIfNoEntry: false });
        parts.push(`${rel}:${st ? `${st.mtimeMs}:${st.size}` : "-"}`);
      }
      const now = parts.join("|");
      if (now !== stamp || !cache) {
        stamp = now;
        cache = readFixtureDir(dir);
      }
      return cache;
    },
  };
}

const text = (v: unknown): string => `${JSON.stringify(v, null, 2)}\n`;

/** Write files and the manifest into `dir`. An existing file is replaced; nothing else is touched. */
export function writeFixtureDir(dir: string, files: readonly FixtureFile[], manifest?: FixtureManifest): void {
  for (const f of files) {
    const target = path.join(dir, f.state, f.name.endsWith(".json") ? f.name : `${f.name}.json`);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, text(f.content));
  }
  if (manifest) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, FIXTURES_MANIFEST_FILE), text(manifest));
  }
}

/** The old flat files of `dir` (`<name>.json` that are fixtures files). */
export function readOldFixtureFiles(dir: string): OldFixturesFile[] {
  if (!existsSync(dir)) return [];
  const out: OldFixturesFile[] = [];
  for (const f of readdirSync(dir, { withFileTypes: true })) {
    const name = f.name.replace(/\.json$/, "");
    if (!f.isFile() || !f.name.endsWith(".json") || !isFixturesName(name)) continue;
    const fixtures = parseFixturesFile(readFileSync(path.join(dir, f.name), "utf8"));
    if (fixtures) out.push({ name, fixtures });
  }
  return out;
}

export interface MigrateResult {
  plan: MigrationPlan;
  /** True when files were written (`--write`). */
  written: boolean;
  /** Repo-relative paths the old files were moved to. */
  moved: string[];
}

/**
 * Old flat fixtures -> the new layout, for the project at `root`. Without `write` it only plans. With it, the new
 * files are written (an existing new-layout file is kept, never overwritten) and the old files are moved to
 * `.inspa/recovered/fixtures/`, so nothing is deleted.
 */
export function migrateFixtures(root: string, options: { write?: boolean } = {}): MigrateResult {
  const dir = fixturesDirOf(root);
  const plan = planMigration(readOldFixtureFiles(dir));
  const result: MigrateResult = { plan, written: false, moved: [] };
  if (!options.write || plan.sources.length === 0) return result;
  writeFixtureDir(
    dir,
    plan.files.filter((f) => !existsSync(path.join(dir, f.state, f.name))),
  );
  const manifestFile = path.join(dir, FIXTURES_MANIFEST_FILE);
  let manifest = plan.manifest;
  if (existsSync(manifestFile)) {
    const existing = createFixtureSet([], readJson(manifestFile)).manifest;
    manifest = { ...existing, endpoints: { ...plan.manifest.endpoints, ...existing.endpoints } };
  }
  writeFixtureDir(dir, [], manifest);
  const recovered = path.join(root, RECOVERED_DIR);
  mkdirSync(recovered, { recursive: true });
  for (const name of plan.sources) {
    renameSync(path.join(dir, `${name}.json`), path.join(recovered, `${name}.json`));
    result.moved.push(`${RECOVERED_DIR}/${name}.json`);
  }
  result.written = true;
  return result;
}
