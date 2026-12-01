/**
 * Old flat fixtures (`inspa/fixtures/<name>.json`, P0-1) -> the new layout (DA-3). Pure: it takes parsed old files
 * and plans the new ones; `./node.ts` reads and writes.
 *
 * - Recordings and imports go to `data/` (`default` first, so it wins a clash).
 * - A file that `fixturesStateKind` calls empty or error goes to `empty/` or `error/`; a loading-named one to `loading/`.
 * - `sample.json` goes to `data/` after the recordings, its endpoints flagged `sample` in the manifest.
 * - `empty/` and `error/` are derived for every data endpoint that has none, by `deriveStates` (what the proxy derived
 *   at run time, so a frame in Empty or Error shows the same after the move).
 * - Redacted values stay redacted. A redacted path segment becomes a `[redacted]` parameter, a redacted query value is
 *   dropped from the name, so the fixture still answers what the old matcher answered.
 */

import { deriveStates, type Fixture, fixturesStateKind, REDACTED } from "@inspa/core";
import type { FixtureManifest, ManifestEndpoint } from "@inspa/protocol";
import { type FixtureKey, fixtureStem } from "./codec.js";
import type { FixtureFile } from "./match.js";

export interface OldFixturesFile {
  /** The file name without `.json`. */
  name: string;
  fixtures: readonly Fixture[];
}

export interface MigrationPlan {
  files: FixtureFile[];
  manifest: FixtureManifest;
  /** Old files used, in order. */
  sources: string[];
  /** Answers not carried over (the same endpoint in the same folder came from an earlier file). */
  clashes: string[];
}

const LOADING_NAME = /loading|pending|held|skeleton|spinner/i;

function keyOf(f: Fixture): Extract<FixtureKey, { kind: "rest" }> {
  const url = new URL(f.urlPattern, "http://fixture.invalid");
  const segs = url.pathname
    .split("/")
    .filter(Boolean)
    .map((s) => {
      let d = s;
      try {
        d = decodeURIComponent(s);
      } catch {
        /* keep it raw */
      }
      return d === REDACTED ? "[redacted]" : d;
    });
  const query: Record<string, string> = {};
  for (const [k, v] of url.searchParams) if (!v.includes(REDACTED)) query[k] = v;
  return { kind: "rest", method: f.method.toUpperCase(), path: `/${segs.join("/")}`, ...(Object.keys(query).length ? { query } : {}) };
}

function contentOf(f: Fixture): unknown {
  return { status: f.status, headers: { ...f.headers }, body: f.body };
}

interface Placed {
  folder: string;
  fixture: Fixture;
  sample: boolean;
}

export function planMigration(old: readonly OldFixturesFile[]): MigrationPlan {
  const order = [...old].sort(
    (a, b) =>
      Number(b.name === "default") - Number(a.name === "default") || Number(a.name === "sample") - Number(b.name === "sample") || (a.name < b.name ? -1 : 1),
  );
  const placed: Placed[] = [];
  const sources: string[] = [];
  for (const file of order) {
    sources.push(file.name);
    const sample = file.name === "sample";
    const kind = LOADING_NAME.test(file.name) ? "loading" : sample ? "data" : fixturesStateKind(file.fixtures);
    for (const fixture of file.fixtures) placed.push({ folder: kind, fixture, sample: sample || fixture.from === "synthetic" });
  }
  // The states the proxy derived at run time, written out for data endpoints that have no empty/error of their own.
  const data = placed.filter((p) => p.folder === "data");
  const derived = deriveStates(data.map((p) => p.fixture));
  for (const [i, kind] of [
    [1, "empty"],
    [3, "error"],
  ] as const) {
    const base = (f: Fixture): string => fixtureStem({ ...keyOf(f), query: undefined } as FixtureKey);
    const own = new Set(placed.filter((p) => p.folder === kind).map((p) => base(p.fixture)));
    (derived[i]?.fixtures ?? []).forEach((fixture, n) => {
      if (!own.has(base(fixture))) placed.push({ folder: kind, fixture, sample: (data[n] as Placed).sample });
    });
  }

  const files: FixtureFile[] = [];
  const endpoints: Record<string, ManifestEndpoint> = {};
  const clashes: string[] = [];
  const seen = new Set<string>();
  for (const folder of ["data", "empty", "error", "loading"]) {
    // Group by method + path: more than one query variant keeps the query in the names, and the first is also the plain file.
    const groups = new Map<string, { key: ReturnType<typeof keyOf>; p: Placed }[]>();
    for (const p of placed.filter((x) => x.folder === folder)) {
      const key = keyOf(p.fixture);
      const g = `${key.method} ${key.path}`;
      groups.set(g, [...(groups.get(g) ?? []), { key, p }]);
    }
    for (const all of groups.values()) {
      const list = all.filter((x, i) => {
        const dup = all.findIndex((y) => fixtureStem(y.key) === fixtureStem(x.key)) !== i;
        if (dup) clashes.push(`${folder}/${fixtureStem(x.key)}`);
        return !dup;
      });
      const plainFrom = list.find((x) => !x.key.query) ?? list[0];
      const write = (key: FixtureKey, p: Placed): void => {
        const stem = fixtureStem(key);
        if (seen.has(`${folder}/${stem}`)) return void clashes.push(`${folder}/${stem}`);
        seen.add(`${folder}/${stem}`);
        files.push({ state: folder, name: `${stem}.json`, content: contentOf(p.fixture) });
        if (folder === "data") {
          endpoints[stem] = { from: p.fixture.from === "synthetic" ? "synthetic" : "recording", ...(p.sample ? { sample: true } : {}) };
        }
      };
      if (plainFrom) write({ ...plainFrom.key, query: undefined } as FixtureKey, plainFrom.p);
      if (list.length > 1) for (const x of list) if (x.key.query) write(x.key, x.p);
    }
  }
  return { files, manifest: { version: 1, endpoints }, sources, clashes };
}
