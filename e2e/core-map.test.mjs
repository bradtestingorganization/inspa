import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { DAEMON_ENTRY, merge, pickProjects, reduce, reduceProject, ranPastLoad, sourceOf } from "./core-map.mjs";

const root = "/repo";
const sources = new Set(["packages/core/src/edit.ts", "packages/core/src/index.ts", "packages/cli/src/index.ts", "packages/cli/src/ui/Sheet.tsx"]);
const exists = (p) => sources.has(p.slice(root.length + 1));
const url = (rel) => pathToFileURL(join(root, rel)).href;
const wrapper = (count = 1) => ({ functionName: "", ranges: [{ startOffset: 0, endOffset: 900, count }] });
const fn = (name, count) => ({ functionName: name, ranges: [{ startOffset: 10, endOffset: 50, count }] });

describe("sourceOf", () => {
  it("maps a cli/core dist file to its .ts or .tsx source", () => {
    expect(sourceOf(url("packages/core/dist/edit.js"), root, exists)).toBe("packages/core/src/edit.ts");
    expect(sourceOf(url("packages/cli/dist/ui/Sheet.js"), root, exists)).toBe("packages/cli/src/ui/Sheet.tsx");
  });

  it("ignores other packages, node:, node_modules and dist files with no source (copied overlay/kit files)", () => {
    expect(sourceOf(url("packages/editor/dist/edit.js"), root, exists)).toBeNull();
    expect(sourceOf("node:fs", root, exists)).toBeNull();
    expect(sourceOf(url("node_modules/vite/dist/index.js"), root, exists)).toBeNull();
    expect(sourceOf(url("packages/cli/dist/overlay/overlay.js"), root, exists)).toBeNull();
  });
});

describe("ranPastLoad", () => {
  it("does not count the module wrapper", () => {
    expect(ranPastLoad([wrapper(), fn("unused", 0)])).toBe(false);
  });

  it("counts any other function with a count above 0", () => {
    expect(ranPastLoad([wrapper(), fn("unused", 0), fn("applyEdit", 3)])).toBe(true);
  });
});

describe("reduceProject", () => {
  it("records a loaded-only barrel in loaded but not ran", () => {
    const sets = reduceProject(
      [
        { result: [{ url: url("packages/core/dist/index.js"), functions: [wrapper()] }] },
        { result: [{ url: url("packages/core/dist/edit.js"), functions: [wrapper(), fn("applyEdit", 1)] }] },
      ],
      root,
      exists,
    );
    expect(sets).toEqual({ ran: ["packages/core/src/edit.ts"], loaded: ["packages/core/src/edit.ts", "packages/core/src/index.ts"] });
  });
});

describe("reduce", () => {
  let dir;
  afterEach(() => dir && rmSync(dir, { recursive: true, force: true }));

  it("marks a project whose daemon wrote no coverage as unmapped, never as reaching nothing", () => {
    dir = mkdtempSync(join(tmpdir(), "core-map-"));
    const write = (project, result) => {
      mkdirSync(join(dir, "raw", project), { recursive: true });
      writeFileSync(join(dir, "raw", project, "coverage-1.json"), JSON.stringify({ result }));
    };
    write("dev", [
      { url: url("packages/cli/dist/index.js"), functions: [wrapper(), fn("main", 1)] },
      { url: url("packages/core/dist/edit.js"), functions: [wrapper()] },
    ]);
    // Only the Playwright worker's own coverage: the daemon was killed before it could write its file.
    write("killed", [{ url: url("packages/core/dist/edit.js"), functions: [wrapper(), fn("applyEdit", 1)] }]);
    const map = reduce(dir, root, exists);
    expect(map.projects).toEqual({ dev: { ran: [DAEMON_ENTRY], loaded: [DAEMON_ENTRY, "packages/core/src/edit.ts"] } });
    expect(map.unmapped).toEqual(["killed"]);
  });
});

describe("merge", () => {
  it("unions a project's sets across parts and keeps every other project as its part had it", () => {
    const map = merge([
      { projects: { a: { ran: ["x.ts"], loaded: ["x.ts", "y.ts"] }, b: { ran: [], loaded: ["y.ts"] } }, unmapped: ["dev"] },
      { projects: { a: { ran: ["z.ts"], loaded: ["z.ts"] } }, unmapped: ["prod"] },
    ]);
    expect(map.projects).toEqual({ a: { ran: ["x.ts", "z.ts"], loaded: ["x.ts", "y.ts", "z.ts"] }, b: { ran: [], loaded: ["y.ts"] } });
    expect(map.unmapped).toEqual(["dev", "prod"]);
  });

  it("keeps a project unmapped when any part had it unmapped (unmapped means it reaches everything)", () => {
    const map = merge([
      { projects: { a: { ran: ["x.ts"], loaded: ["x.ts"] } }, unmapped: [] },
      { projects: {}, unmapped: ["a"] },
    ]);
    expect(map.projects).toEqual({});
    expect(map.unmapped).toEqual(["a"]);
  });
});

describe("pickProjects", () => {
  const all = ["a", "b", "c", "draw-perf", "d", "e", "perf"];

  it("takes every spec project but the perf ones with --all", () => {
    expect(pickProjects("--all", undefined, all)).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("splits the list into n parts by count, every project in exactly one", () => {
    const parts = [1, 2, 3].map((i) => pickProjects("--all", `${i}/3`, all));
    expect(parts).toEqual([["a", "d"], ["b", "e"], ["c"]]);
    expect(parts.flat().sort()).toEqual(pickProjects("--all", undefined, all));
  });

  it("takes a comma list as given, and refuses a part outside 1..n", () => {
    expect(pickProjects("perf,a", undefined, all)).toEqual(["perf", "a"]);
    expect(() => pickProjects("--all", "0/4", all)).toThrow(/--part/);
    expect(() => pickProjects("--all", "5/4", all)).toThrow(/--part/);
    expect(() => pickProjects("--all", "x", all)).toThrow(/--part/);
  });
});
