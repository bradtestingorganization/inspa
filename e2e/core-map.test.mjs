import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { isInspaBin } from "./core-map-mark.mjs";
import { DAEMON_ENTRY, merge, pickProjects, reduce, reduceProject, ranPastLoad, sourceOf, withMark } from "./core-map.mjs";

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

describe("per-daemon completeness", () => {
  let dir;
  afterEach(() => dir && rmSync(dir, { recursive: true, force: true }));

  it("maps a project only when every marked daemon wrote coverage with the daemon entry", () => {
    dir = mkdtempSync(join(tmpdir(), "core-map-"));
    const daemon = [
      { url: url("packages/cli/dist/index.js"), functions: [wrapper(), fn("main", 1)] },
      { url: url("packages/core/dist/edit.js"), functions: [wrapper(), fn("applyEdit", 1)] },
    ];
    const put = (project, name, body) => {
      mkdirSync(join(dir, "raw", project), { recursive: true });
      writeFileSync(join(dir, "raw", project, name), typeof body === "string" ? body : JSON.stringify({ result: body }));
    };
    // Two daemons, both wrote their file; the worker's file (pid 7) is not a daemon and has no mark.
    put("whole", "daemon-100.started", "[]");
    put("whole", "daemon-101.started", "[]");
    put("whole", "coverage-100-1-0.json", daemon);
    put("whole", "coverage-101-1-0.json", daemon);
    put("whole", "coverage-7-1-0.json", [{ url: url("packages/core/dist/edit.js"), functions: [wrapper()] }]);
    // Two daemons, the second SIGKILLed: the first's sets alone would pass the per-project check.
    put("partial", "daemon-200.started", "[]");
    put("partial", "daemon-201.started", "[]");
    put("partial", "coverage-200-1-0.json", daemon);
    // A run from before the mark: no marks, daemon coverage present, mapped as before.
    put("unmarked", "coverage-300-1-0.json", daemon);
    // Daemon coverage complete, but the run stayed red: it stopped at the failure and reached less.
    put("red", "daemon-400.started", "[]");
    put("red", "coverage-400-1-0.json", daemon);
    put("red", "red.exit", "1\n");
    const map = reduce(dir, root, exists);
    expect(Object.keys(map.projects)).toEqual(["unmarked", "whole"]);
    expect(map.unmapped).toEqual(["partial", "red"]);
    expect(map.lost).toEqual({ partial: { started: 2, lost: 1 } });
    expect(map.red).toEqual(["red"]);
    expect(merge([map, { projects: {}, unmapped: ["x"], red: ["x"] }]).red).toEqual(["red", "x"]);
    expect(merge([map, { projects: {}, unmapped: ["partial"], lost: { partial: { started: 1, lost: 1 } } }]).lost).toEqual({
      partial: { started: 3, lost: 2 },
    });
  });

  it("marks only the inspa bin, through a symlink, and never throws", () => {
    const real = (p) => (p === "/link/inspa" ? "/repo/packages/cli/bin/inspa.js" : p);
    const bin = new URL("../packages/cli/bin/inspa.js", import.meta.url).pathname;
    expect(isInspaBin(bin)).toBe(true);
    expect(isInspaBin("/link/inspa", (p) => (p === bin ? "/repo/packages/cli/bin/inspa.js" : real(p)))).toBe(true);
    expect(isInspaBin("/repo/node_modules/@playwright/test/cli.js", real)).toBe(false);
    expect(isInspaBin(undefined)).toBe(false);
    expect(isInspaBin("/no/such/file")).toBe(false);
  });

  it("preloads the mark once, keeping an existing NODE_OPTIONS", () => {
    const mark = withMark(undefined);
    expect(mark).toMatch(/^--import file:\/\/.*\/e2e\/core-map-mark\.mjs$/);
    expect(withMark("--max-old-space-size=4096")).toBe(`--max-old-space-size=4096 ${mark}`);
    expect(withMark(withMark("--x"))).toBe(withMark("--x"));
  });
});
