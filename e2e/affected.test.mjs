// Affected-only CI (#526): the map selects what the ticket promises; the projects map is computed, not committed (#680).
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe as group, expect, it } from "vitest";
import {
  CI_PER_SHARD,
  CI_SHARDS,
  CI_SKIP,
  CORE_MAP_MAX_AGE_DAYS,
  ciPlan,
  ciPlanOutput,
  computeProjects,
  configProjects,
  coreMapReach,
  describe,
  editorKitSheets,
  globToRegExp,
  kebab,
  loadHandWritten,
  loadCoreMap,
  loadMap,
  perfPlan,
  perfPlanOutput,
  perfSpecFiles,
  SHARED_CARVE_OUTS,
  select,
  UNIT_ALWAYS,
  unitDeps,
  unitDirs,
  unitGraph,
  unitPlan,
  workspaceTests,
} from "./affected.mjs";

const product = fileURLToPath(new URL("..", import.meta.url));
// The hand-written rules below are tested without the measured cli/core map (#1679): loadMap() reads no
// e2e/core-map.json here, so a committed or refreshed map can't change them. The map's own rules have their group.
process.env.INSPA_CORE_MAP = join(product, "e2e", "no-core-map-in-tests.json");

/**
 * #514's guard for a kit file only the editor's specs see: it selects exactly the always-run projects and every
 * editor-* spec, never "shared file changed". How many shards that takes is not the guard (#1079): it grows with
 * every editor spec. The plan runs that selection, unless it is half the suite or more, when ciPlan's own
 * half-the-suite rule runs it all and says so. Returns the plan.
 */
function expectEditorOnlyPlan(file, map, editorSpecs) {
  const selected = [...loadHandWritten().always, ...editorSpecs].sort();
  const sel = select([file], map);
  expect(sel.all, file).toBe(false);
  expect(sel.unmapped, file).toEqual([]);
  expect([...sel.projects].sort(), file).toEqual(selected);
  const plan = ciPlan([file], map);
  expect(plan.summary, file).not.toContain("shared file changed");
  expect(plan.summary, file).not.toContain("no project maps");
  const run = selected.filter((p) => !CI_SKIP.includes(p));
  const total = Object.keys(map.projects).length;
  if (run.length * 2 >= total) {
    expect(plan.all, file).toBe(true);
    expect(plan.summary, file).toContain(`${run.length} of ${total} projects affected`);
  } else {
    expect(plan.all, file).toBe(false);
    expect([...plan.projects].sort(), file).toEqual(run);
    expect(plan.projects.length, file).toBeLessThan(total);
    expect(plan.shards, file).toBe(Math.min(CI_SHARDS, Math.ceil(run.length / CI_PER_SHARD)));
  }
  return plan;
}

/**
 * A small synthetic tree for the selector's own rules (spec, name, name-prefix, manual, a perf-style glob): the
 * classic editor's specs and sources that used to illustrate them went with it (#312), the rules did not.
 */
function fixtureMap() {
  const specs = ["loop", "settings", "library", "inspector", "states", "appearance", "perf", "swap"].map((n) => `${n}.spec.ts`);
  const sources = ["packages/ui/src/Settings.tsx", "packages/ui/src/LibraryPanel.tsx", "packages/ui/src/Inspector.tsx", "packages/ui/src/NotAThing.tsx"];
  return {
    ...loadHandWritten(),
    always: ["loop"],
    shared: ["packages/ui/src/main.tsx"],
    manual: { states: ["packages/ui/src/Inspector.tsx"], appearance: ["packages/ui/src/Inspector.tsx"], perf: ["packages/ui/**"] },
    projects: computeProjects(configProjects(specs), sources),
  };
}

group("e2e/affected.mjs", () => {
  it("affected.json holds only the hand-written parts; projects are computed (#680)", () => {
    const raw = JSON.parse(readFileSync(join(product, "e2e", "affected.json"), "utf8"));
    expect(
      Object.keys(raw)
        .filter((k) => k !== "_readme")
        .sort(),
    ).toEqual(["always", "manual", "perfIgnore", "perfPaths", "shared", "smoke", "trainOnly", "unitAll"]);
    // The PR tier (the CI runner's `pr_tier`): both lists must name real projects, and the smoke set includes the always-run project.
    const names = configProjects().map((p) => p.name);
    for (const p of [...raw.smoke, ...raw.trainOnly]) expect(names).toContain(p);
    for (const p of raw.always) expect(raw.smoke).toContain(p);
    expect(raw.smoke.filter((p) => raw.trainOnly.includes(p))).toEqual([]);
    // The name rule, on the real tree: launcher/DevServerCard.* kebab to dev-server-card, which starts with `dev-`.
    expect(loadMap().projects.dev).toEqual(["e2e/dev.spec.ts", "packages/ui/src/launcher/DevServerCard.css", "packages/ui/src/launcher/DevServerCard.tsx"]);
  });

  it("a new spec needs no edit to affected.json: its project comes from the spec file (#544)", () => {
    const specs = ["check-pass.spec.ts", "frobnicate.spec.ts", "helpers.ts"];
    const projects = computeProjects(configProjects(specs), [
      "packages/ui/src/Frobnicate.tsx",
      "packages/ui/src/FrobnicatePanel.tsx",
      "packages/ui/src/Other.tsx",
    ]);
    expect(projects.frobnicate).toEqual(["e2e/frobnicate.spec.ts", "packages/ui/src/Frobnicate.tsx", "packages/ui/src/FrobnicatePanel.tsx"]);
    const sel = select(["product/e2e/frobnicate.spec.ts"], { ...loadMap(), projects });
    expect(sel.projects.sort()).toEqual(["check-pass", "frobnicate"]);
  });

  it("selects by each rule as the committed map did before #680 (one input per rule)", () => {
    const map = fixtureMap();
    const cases = {
      "e2e/swap.spec.ts": ["loop", "swap"], // a spec
      "packages/ui/src/Settings.tsx": ["loop", "perf", "settings"], // a UI component (name rule)
      "packages/ui/src/LibraryPanel.tsx": ["library", "loop", "perf"], // name-prefix rule
      "packages/ui/src/Inspector.tsx": ["appearance", "inspector", "loop", "perf", "states"], // manual + name rule
      "packages/ui/src/NotAThing.tsx": ["loop", "perf"], // only perf's packages/ui/** glob
    };
    for (const [f, want] of Object.entries(cases)) {
      const sel = select([`product/${f}`], map);
      expect(sel.all, f).toBe(false);
      expect(sel.projects.sort(), f).toEqual(want);
    }
    expect(select(["product/packages/ui/src/main.tsx"], map).all).toBe(true); // a shared file
  });

  it("maps every Playwright project, and every manual glob names a real file", () => {
    const map = loadMap();
    expect(Object.keys(map.projects)).toEqual(configProjects().map((p) => p.name));
    for (const p of [...map.always, ...Object.keys(map.manual)]) {
      // A glob key (`editor-*`, #514) names at least one project; a plain key is one.
      if (/[*?]/.test(p))
        expect(
          Object.keys(map.projects).some((n) => globToRegExp(p).test(n)),
          p,
        ).toBe(true);
      else expect(Object.keys(map.projects)).toContain(p);
    }
    for (const globs of Object.values(map.manual)) for (const g of globs) if (!g.includes("*")) expect(existsSync(join(product, g)), g).toBe(true);
  });

  it("a one-component change runs its project plus the always-run project", () => {
    const sel = select(["product/packages/ui/src/Settings.tsx"], fixtureMap());
    expect(sel.all).toBe(false);
    // perf (#742) runs on every packages/ui change: any of them can slow the editor down.
    expect(sel.projects.sort()).toEqual(["loop", "perf", "settings"]);
    expect(describe(sel)).toBe(`e2e: 3 of ${sel.total} projects (affected by packages/ui/src/Settings.tsx)`);
    expect(sel.unitAll).toBe(false);
    expect(sel.unitFiles).toEqual(["packages/ui/src/Settings.tsx"]);
  });

  it("a shared file runs everything", () => {
    for (const f of [
      "packages/ui/src/main.tsx",
      "e2e/helpers.ts",
      "packages/core/src/index.ts",
      "packages/cli/src/server.ts",
      "playwright.config.ts",
      "package-lock.json",
    ]) {
      const sel = select([`product/${f}`]);
      expect(sel.all, f).toBe(true);
      expect(sel.projects.length).toBe(sel.total);
      expect(describe(sel)).toContain(`all ${sel.total} projects`);
    }
  });

  it("a global CSS change runs the editor's specs, not everything (#867)", () => {
    // The classic shell's visual set (theme, canvas, design, present) went with it (#312); packages/ui now hosts
    // editor 2 (editor2/EditorHost.tsx), so its sheets run every editor-* spec.
    const editorSpecs = configProjects()
      .map((p) => p.name)
      .filter((n) => n.startsWith("editor-"));
    expect(editorSpecs.length).toBeGreaterThan(0);
    for (const f of ["packages/ui/src/base.css", "packages/ui/src/tokens.css", "packages/ui/src/kit.css"]) {
      const sel = select([`product/${f}`]);
      expect(sel.all, f).toBe(false);
      expect(sel.projects.length, f).toBeLessThan(sel.total);
      for (const p of [...loadHandWritten().always, ...editorSpecs]) expect(sel.projects, f).toContain(p);
      expect(sel.reasons[editorSpecs[0]], f).toEqual([f]);
    }
    // ... but CSS next to a shared file still runs everything
    expect(select(["product/packages/ui/src/base.css", "product/packages/ui/src/main.tsx"]).all).toBe(true);
  });

  it("the api.ts barrel no longer runs everything; core, cli and vite-plugin still do (#867)", () => {
    expect(select(["product/packages/ui/src/api.ts"]).all).toBe(false);
    expect(loadMap().shared).not.toContain("packages/ui/src/api.ts");
    for (const f of ["packages/core/src/index.ts", "packages/cli/src/server.ts", "packages/vite-plugin/src/index.ts"])
      expect(select([`product/${f}`]).all, f).toBe(true);
  });

  it("core and cli changes run the whole unit suite; ui changes don't", () => {
    expect(select(["product/packages/core/src/index.ts"]).unitAll).toBe(true);
    expect(select(["product/packages/cli/src/server.ts"]).unitAll).toBe(true);
    expect(select(["product/packages/ui/src/Settings.tsx"]).unitAll).toBe(false);
  });

  it("a workspace's package.json or tsconfig.json runs that workspace's unit tests, not all of them (#872)", () => {
    for (const ws of ["packages/ui", "examples/ledgerly", "packages/next", "packages/vite-plugin"]) {
      for (const f of [`${ws}/package.json`, `${ws}/tsconfig.json`]) {
        const sel = select([`product/${f}`]);
        expect(sel.unitAll, f).toBe(false);
        expect(sel.unitFiles.length, f).toBeGreaterThan(0);
        expect(sel.unitFiles, f).toEqual(workspaceTests(ws));
        for (const t of sel.unitFiles) expect(t.startsWith(`${ws}/`) && /\.test\.[cm]?[jt]sx?$/.test(t), t).toBe(true);
      }
    }
    expect(select(["product/packages/ui/package.json"]).unitFiles).toContain("packages/ui/src/Settings.test.tsx");
    // ... plus whatever else the change touches, once each
    const both = select(["product/packages/ui/package.json", "product/packages/ui/src/Settings.tsx", "product/packages/ui/tsconfig.json"]);
    expect(both.unitFiles[0]).toBe("packages/ui/src/Settings.tsx");
    expect(new Set(both.unitFiles).size).toBe(both.unitFiles.length);
  });

  it("root, core/cli and non-workspace config files still run the whole unit suite (#872)", () => {
    for (const f of [
      "package.json",
      "package-lock.json",
      "tsconfig.base.json",
      "packages/core/package.json",
      "packages/cli/tsconfig.json",
      "packages/core/test/fixtures/basic/package.json",
      "packages/ui/src/nested/package.json",
      "packages/ui/vitest.config.ts",
      "packages/ui/src/test-setup.ts",
    ])
      expect(select([`product/${f}`]).unitAll, f).toBe(true);
  });

  it("changes outside product/ run no e2e project", () => {
    const sel = select(["tools/ci.py", ".github/workflows/ci.yml"]);
    expect(sel.projects).toEqual([]);
    expect(sel.productFiles).toEqual([]);
  });

  it("a new spec's own file selects its project; an unknown source is listed as unmapped", () => {
    // (Not under packages/ui: the perf project (#742) claims every file there.)
    const sel = select(["product/e2e/dev.spec.ts", "product/apps/other/src/NotAThing.tsx"]);
    expect(sel.projects).toContain("dev");
    expect(sel.unmapped).toEqual(["apps/other/src/NotAThing.tsx"]);
  });

  it("ci plan: a one-component PR runs its projects on one shard, without perf (it has its own job) (#322)", () => {
    const plan = ciPlan(["packages/ui/src/Settings.tsx"], fixtureMap());
    expect(plan.all).toBe(false);
    expect(plan.shards).toBe(1);
    expect(plan.projects).toEqual(["loop", "settings"]);
    expect(CI_SKIP).toEqual(["perf", "draw-perf"]);
    expect(plan.summary).toMatch(/^e2e: 2 of \d+ projects \(affected by packages\/ui\/src\/Settings.tsx\) on 1 of 6 shards$/);
    expect(ciPlanOutput(plan).split("\n")).toEqual([
      "all=false",
      "shards=1",
      "projects=--project=loop --project=settings", // in spec file order
      `summary=${plan.summary}`,
    ]);
  });

  it("ci plan: an @inspa/editor change runs the editor's specs, not the whole suite (#416)", () => {
    const editorSpecs = configProjects()
      .map((p) => p.name)
      .filter((n) => n.startsWith("editor-"));
    for (const f of ["packages/editor/src/camera.ts", "packages/editor/src/Canvas.tsx", "packages/editor/src/editor.css"]) {
      const sel = select([f]);
      expect(sel.all, f).toBe(false);
      expect(sel.unmapped, f).toEqual([]);
      // The name rule never sees packages/editor: only the `editor-*` manual key selects for it.
      expect(sel.projects.sort(), f).toEqual([...loadHandWritten().always, ...editorSpecs].sort());
      const plan = ciPlan([f]);
      expect(plan.all, f).toBe(false);
      expect(plan.projects, f).toEqual(expect.arrayContaining(editorSpecs));
    }
  });

  it("ci plan: an @inspa/kit change runs every editor-* spec, not the whole suite; its shared sheets run it all (#514)", () => {
    // Computed, not listed: a new editor-* spec is selected with no edit to affected.json.
    const editorSpecs = configProjects()
      .map((p) => p.name)
      .filter((n) => n.startsWith("editor-"));
    expect(editorSpecs).toEqual(expect.arrayContaining(["editor-frames", "editor-lod", "editor-overlay", "editor-panels"]));
    // Which kit sheets run everything is derived from the editor's imports (editorKitSheets), so the kit files that
    // run only the editor specs are picked the same way: the test stays green when the editor imports a new sheet.
    const map = loadMap();
    const editorSheets = editorKitSheets();
    const kitOnly = ["runs.css", "bar.css", "frames.css", "tokens-dark.css", "composer.css", "inspector.css", "reorder.css"]
      .map((s) => `packages/kit/${s}`)
      .filter((f) => !editorSheets.includes(f));
    expect(kitOnly.length).toBeGreaterThan(0);
    for (const f of [...kitOnly, "packages/kit/motion.js", "packages/kit/reorder.d.ts", "packages/kit/fidelity.js"]) {
      expectEditorOnlyPlan(f, map, editorSpecs);
    }
    // The overlay imports tokens, fonts and canvas.css (overlay/src/kit-css.ts); the sheets the editor imports reach
    // packages/ui's built CSS through the @inspa/editor root (editor2/EditorHost.tsx imports it); kit's exports
    // resolve them all: every spec.
    for (const f of ["packages/kit/tokens.css", "packages/kit/fonts.css", "packages/kit/canvas.css", "packages/kit/package.json", ...editorSheets]) {
      expect(select([f], map).all, f).toBe(true);
      expect(ciPlan([f], map).all, f).toBe(true);
    }
  });

  it("a kit-only change stays editor-only however many editor-* specs there are, even on all 4 shards (#1079)", () => {
    // #514's guard used to be `shards < CI_SHARDS`: with 1 always-run project, 29 editor-* specs and CI_PER_SHARD 10
    // the next editor spec made it 4 of 4 and failed, though the plan was still editor-only (#1079). The guard is
    // what the plan selects, not how many shards that takes. A synthetic suite: today's specs plus extra editor specs.
    const real = configProjects().map((p) => p.spec.slice("e2e/".length));
    const kitOnly = ["bar.css", "runs.css", "frames.css", "composer.css"].map((s) => `packages/kit/${s}`).find((f) => !editorKitSheets().includes(f));
    expect(kitOnly).toBeTruthy();
    const suite = (extra) => {
      const files = [...real, ...Array.from({ length: extra }, (_, i) => `editor-zz${String(i).padStart(3, "0")}.spec.ts`)];
      const projects = configProjects(files);
      const map = { ...loadMap(), projects: computeProjects(projects) };
      return { map, editorSpecs: projects.map((p) => p.name).filter((n) => n.startsWith("editor-")) };
    };
    // Enough editor specs to need every shard, still under half the suite: editor-only on 4 of 4 shards.
    const always = loadHandWritten().always.filter((p) => !CI_SKIP.includes(p)).length;
    const realEditor = suite(0).editorSpecs.length;
    const extra = Math.max(1, CI_PER_SHARD * (CI_SHARDS - 1) + 1 - always - realEditor);
    const four = suite(extra);
    const plan = expectEditorOnlyPlan(kitOnly, four.map, four.editorSpecs);
    expect(plan.all, kitOnly).toBe(false);
    expect(plan.shards, kitOnly).toBe(CI_SHARDS);
    // So many editor specs that they are half the suite: the half-the-suite rule runs it all, and says why.
    const total = real.length;
    const half = suite(total);
    const big = expectEditorOnlyPlan(kitOnly, half.map, half.editorSpecs);
    expect(big.all, kitOnly).toBe(true);
  });

  it("the kit sheets @inspa/editor imports are found in its sources: packages/ui imports the editor root (#514)", () => {
    // A regression in the scan would quietly stop these running everything; the editor imports them today
    // (Editor.tsx, FrameBody.tsx), and tokens.css @imports fonts.css.
    expect(editorKitSheets()).toEqual(
      expect.arrayContaining(["packages/kit/tokens.css", "packages/kit/fonts.css", "packages/kit/islands.css", "packages/kit/canvas.css"]),
    );
  });

  it("a kit sheet the editor starts importing runs everything with no edit to affected.json (#514)", () => {
    const dir = mkdtempSync(join(tmpdir(), "inspa-affected-"));
    try {
      const src = join(dir, "src");
      const kit = join(dir, "kit");
      mkdirSync(join(src, "panels"), { recursive: true });
      mkdirSync(kit);
      writeFileSync(
        join(src, "Editor.tsx"),
        [
          "// Lays out @inspa/kit/composer.css's rows (a comment, not an import)",
          'import "@inspa/kit/bar.css";',
          "import {",
          "  a,",
          '} from "@inspa/kit/runs.css";',
          'const lazy = () => "@inspa/kit/inspector.css";',
        ].join("\n"),
      );
      writeFileSync(join(src, "panels", "panel.css"), '@import "@inspa/kit/menu.css";\n/* @import "@inspa/kit/surfaces.css"; */\n');
      writeFileSync(join(src, "Editor.test.tsx"), 'import "@inspa/kit/frames.css";\n');
      writeFileSync(join(kit, "menu.css"), '@import "./shell.css";\n');
      writeFileSync(join(kit, "shell.css"), '@import url("@inspa/kit/rail.css");\n');
      writeFileSync(join(kit, "rail.css"), '@import "./shell.css";\n');
      const sheets = editorKitSheets(src, kit);
      expect(sheets).toEqual(["bar.css", "menu.css", "rail.css", "runs.css", "shell.css"].map((s) => `packages/kit/${s}`));
      const map = loadMap();
      const withFixture = { ...map, shared: [...loadHandWritten().shared, ...sheets] };
      expect(select(["packages/kit/bar.css"], withFixture).all).toBe(true);
      expect(select(["packages/kit/rail.css"], withFixture).all).toBe(true);
      expect(select(["packages/kit/composer.css"], withFixture).all).toBe(false);
      expect(select(["packages/kit/frames.css"], withFixture).all).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a carved-out cli/core module runs its specs plus smoke, not everything; any other cli/core file still runs it all (#1135)", () => {
    const smoke = loadHandWritten().smoke;
    // The Figma import is no longer carved out (#1830): every mapped daemon runs figma-import.ts's top-level table, so
    // it is shared like any cli/core source (with no map here, the full suite).
    expect(SHARED_CARVE_OUTS["flow-options"]).toBeUndefined();
    for (const f of ["packages/core/src/figma-import.ts", "packages/core/src/figma-tokens.ts"]) expect(select([f]).all, f).toBe(true);
    const mcp = select(["packages/cli/src/mcp/server.ts", "packages/cli/src/mcp/tools/check.ts", "packages/cli/src/routes/mcp-status.ts"]);
    expect(mcp.all).toBe(false);
    expect(mcp.projects.sort()).toEqual([...new Set([...smoke, "editor-composer-core", "editor-sheets"])].sort());
    // mcp/coordination.ts runs in every daemon (scheduler-routes.ts, #1273; seen in check-pass's V8 coverage), so it
    // is not carved out, and neither is an mcp file nobody has checked yet.
    for (const daemon of ["packages/cli/src/mcp/coordination.ts", "packages/cli/src/mcp/new-file.ts"]) {
      expect(select([daemon]).all, daemon).toBe(true);
    }
    // Every carve-out names a real project, and its plain paths are real files.
    const names = Object.keys(loadMap().projects);
    for (const [p, globs] of Object.entries(SHARED_CARVE_OUTS)) {
      expect(names).toContain(p);
      for (const g of globs) if (!g.includes("*")) expect(existsSync(join(product, g)), g).toBe(true);
    }
    // Next to any other cli/core source the whole suite still runs.
    for (const other of ["packages/core/src/index.ts", "packages/cli/src/command-check.ts", "packages/core/src/agent/fake.ts"]) {
      const plan = ciPlan(["packages/cli/src/mcp/server.ts", other]);
      expect(plan.all, other).toBe(true);
      expect(plan.summary, other).toContain(`shared file changed: ${other}`);
    }
    // A carved-out file whose project is missing from the map is unmapped, so it still runs everything.
    const map = loadMap();
    const gone = Object.keys(SHARED_CARVE_OUTS);
    const without = { ...map, projects: Object.fromEntries(Object.entries(map.projects).filter(([p]) => !gone.includes(p))) };
    const lost = ciPlan(["packages/cli/src/mcp/server.ts"], without);
    expect(lost.all).toBe(true);
    expect(lost.summary).toContain("no project maps packages/cli/src/mcp/server.ts");
  });

  group("the measured cli/core map (#1679)", () => {
    const CHECK = "packages/cli/src/command-check.ts";
    const AGENT = "packages/core/src/agent/fake.ts";
    const NOW = Date.parse("2026-12-12T00:00:00Z");
    /** loadMap() with a fake core map: every spec project mapped (loading `common`), the listed ones loading more. */
    const withCoreMap = (loads, extra = {}, common = ["packages/cli/src/index.ts"]) => {
      const map = loadMap();
      const projects = {};
      for (const p of Object.keys(map.projects)) if (!CI_SKIP.includes(p)) projects[p] = { ran: [], loaded: [...common, ...(loads[p] ?? [])] };
      return {
        ...map,
        coreMap: {
          generated: "2026-12-11T00:00:00Z",
          sha: "abc",
          projects,
          unmapped: [],
          lost: {},
          red: [],
          ...extra,
        },
      };
    };
    const smoke = () => loadHandWritten().smoke;

    it("a cli/core file selects the projects whose `loaded` set holds it, plus smoke, not the whole suite", () => {
      const map = withCoreMap({
        "editor-sheets": [CHECK],
        "editor-frames": [CHECK, AGENT],
      });
      const sel = select([CHECK], map, SHARED_CARVE_OUTS, NOW);
      expect(sel.all).toBe(false);
      expect(sel.measured).toEqual([CHECK]);
      // perf and draw-perf are not in the map (CI_SKIP): they count as reaching everything, and ciPlan drops them.
      expect(sel.projects.sort()).toEqual([...new Set([...smoke(), "editor-frames", "editor-sheets", ...CI_SKIP])].sort());
      expect(sel.reasons["editor-sheets"]).toEqual([CHECK]);
      expect(sel.unmapped).toEqual([]);
      // ciPlan checks the map's age against the clock: a map generated now.
      const plan = ciPlan([CHECK], {
        ...map,
        coreMap: { ...map.coreMap, generated: new Date().toISOString() },
      });
      expect(plan.all).toBe(false);
      expect(plan.projects.sort()).toEqual([...new Set([...smoke(), "editor-frames", "editor-sheets"])].sort());
      expect(plan.shards).toBe(1);
      expect(plan.summary).toContain(`affected by ${CHECK}`);
      expect(coreMapReach(CHECK, map.coreMap, Object.keys(map.projects), NOW).sort()).toEqual(["editor-frames", "editor-sheets", ...CI_SKIP].sort());
      // Two placed files: the union of their projects.
      const two = select([CHECK, AGENT], withCoreMap({ "editor-sheets": [CHECK], "editor-frames": [AGENT] }), SHARED_CARVE_OUTS, NOW);
      expect(two.all).toBe(false);
      expect(two.projects).toEqual(expect.arrayContaining(["editor-sheets", "editor-frames", ...smoke()]));
    });

    it("perf still runs for a placed cli/core file", () => {
      const map = withCoreMap({ "editor-sheets": [CHECK] });
      const fresh = {
        ...map,
        coreMap: { ...map.coreMap, generated: new Date().toISOString() },
      };
      expect(select([CHECK], fresh).all).toBe(false);
      expect(perfPlan([CHECK], fresh).summary).toBe(`perf: run (shared file changed: ${CHECK})`);
    });

    it("a file in no project's `loaded` set, or a new file, runs the full suite", () => {
      const map = withCoreMap({ "editor-sheets": [CHECK] });
      for (const f of ["packages/core/src/edit.ts", "packages/cli/src/brand-new-route.ts"]) {
        const sel = select([f], map, SHARED_CARVE_OUTS, NOW);
        expect(sel.all, f).toBe(true);
        expect(sel.because, f).toEqual([f]);
      }
      // Next to a placed file, an unplaced one still runs everything.
      expect(select([CHECK, "packages/cli/src/brand-new-route.ts"], map, SHARED_CARVE_OUTS, NOW).all).toBe(true);
      // Non-source cli/core files (package.json, copied kit files) stay shared.
      expect(select(["packages/cli/package.json"], withCoreMap({ "editor-sheets": ["packages/cli/package.json"] }), SHARED_CARVE_OUTS, NOW).all).toBe(true);
    });

    it("unmapped, lost, red and new projects reach every cli/core file", () => {
      const names = Object.keys(loadMap().projects);
      const base = withCoreMap({ "editor-sheets": [CHECK] });
      for (const [extra, p] of [
        [{ unmapped: ["editor-frames"] }, "editor-frames"],
        [{ red: ["editor-frames"] }, "editor-frames"],
        [{ lost: { "editor-frames": { started: 2, lost: 1 } } }, "editor-frames"],
      ]) {
        const map = withCoreMap({ "editor-sheets": [CHECK] }, extra);
        expect(select([CHECK], map, SHARED_CARVE_OUTS, NOW).projects, JSON.stringify(extra)).toContain(p);
      }
      // A project missing from the map (a spec added after it was built) runs too.
      const { "flow-options": _gone, ...rest } = base.coreMap.projects;
      const missing = { ...base, coreMap: { ...base.coreMap, projects: rest } };
      expect(select([CHECK], missing, SHARED_CARVE_OUTS, NOW).projects).toContain("flow-options");
      // When every project is unmapped or red, a placed file still selects them all: the full suite by ciPlan's rule.
      const allRed = withCoreMap({ "editor-sheets": [CHECK] }, { red: names.filter((p) => p !== "editor-sheets") });
      expect(select([CHECK], allRed, SHARED_CARVE_OUTS, NOW).projects.length).toBe(names.length);
      // A file only unmapped projects could load is placed by no mapped project: the full suite.
      const none = withCoreMap({}, { unmapped: ["dev"] });
      expect(select([CHECK], none, SHARED_CARVE_OUTS, NOW).all).toBe(true);
    });

    it("no map, an unreadable map or a stale map places nothing: every cli/core file runs the full suite", () => {
      const map = withCoreMap({ "editor-sheets": [CHECK] });
      expect(select([CHECK], { ...map, coreMap: null }, SHARED_CARVE_OUTS, NOW).all).toBe(true);
      const old = NOW + (CORE_MAP_MAX_AGE_DAYS + 1) * 86_400_000;
      expect(select([CHECK], map, SHARED_CARVE_OUTS, old).all).toBe(true);
      expect(select([CHECK], { ...map, coreMap: { ...map.coreMap, generated: undefined } }, SHARED_CARVE_OUTS, NOW).all).toBe(true);
      const dir = mkdtempSync(join(tmpdir(), "core-map-"));
      try {
        expect(loadCoreMap(join(dir, "missing.json"))).toBeNull();
        writeFileSync(join(dir, "bad.json"), "{ not json");
        expect(loadCoreMap(join(dir, "bad.json"))).toBeNull();
        writeFileSync(join(dir, "empty.json"), "{}");
        expect(loadCoreMap(join(dir, "empty.json"))).toBeNull();
        writeFileSync(join(dir, "ok.json"), JSON.stringify(map.coreMap));
        expect(loadCoreMap(join(dir, "ok.json"))?.sha).toBe("abc");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("cli/core unit tests and carve-outs keep their own rules", () => {
      const map = withCoreMap({
        "flow-options": ["packages/core/src/decisions.test.ts", "packages/cli/src/mcp/server.ts"],
      });
      expect(select(["packages/core/src/decisions.test.ts"], map, SHARED_CARVE_OUTS, NOW).projects).toEqual(loadHandWritten().always);
      expect(select(["packages/cli/src/mcp/server.ts"], map, SHARED_CARVE_OUTS, NOW).projects).toContain("editor-sheets");
      expect(select(["packages/cli/src/mcp/server.ts"], map, SHARED_CARVE_OUTS, NOW).projects).not.toContain("flow-options");
    });

    // The committed map (core-map.yml run 48903748748 on main ea50e390). Each test is evaluated at the map's own
    // `generated` time, so it holds until the weekly refresh replaces the map; a refresh that changes these sets
    // updates the expectations with it.
    group("the committed e2e/core-map.json", () => {
      const committed = loadCoreMap(join(product, "e2e", "core-map.json"));
      const at = () => Date.parse(committed.generated);
      const withCommitted = () => ({ ...loadMap(), coreMap: committed });
      const holders = (f) => Object.keys(committed.projects).filter((p) => committed.projects[p].loaded.includes(f));

      it("records the main sha it was built on and when", () => {
        expect(committed).not.toBeNull();
        expect(committed.sha).toMatch(/^[0-9a-f]{40}$/);
        expect(Number.isNaN(at())).toBe(false);
      });

      it("a file only some daemons load selects its loaders, the unmapped and new projects and smoke, not all", () => {
        // Taken from the map, so a weekly refresh that moves the sets keeps this true: the first source some but not
        // all mapped daemons load (launcher/* on the map of 12 Dec).
        const mapped = Object.keys(committed.projects);
        const all = [...new Set(mapped.flatMap((p) => committed.projects[p].loaded))].sort();
        const partial = all.find((f) => /^packages\/(cli|core)\/src\/.+\.tsx?$/.test(f) && !/\.test\./.test(f) && holders(f).length < mapped.length);
        expect(partial).toBeDefined();
        const sel = select([partial], withCommitted(), SHARED_CARVE_OUTS, at());
        expect(sel.all).toBe(false);
        expect(sel.measured).toEqual([partial]);
        expect(sel.projects).toEqual(expect.arrayContaining([...holders(partial), ...smoke()]));
        // A mapped project that never loads it is left out.
        const outside = mapped.filter((p) => !holders(partial).includes(p) && !smoke().includes(p));
        expect(outside.length).toBeGreaterThan(0);
        for (const p of outside) expect(sel.projects).not.toContain(p);
        expect(sel.projects.length).toBeLessThan(sel.total);
      });

      it("command-check.ts selects exactly its loaders plus every project the map doesn't hold (#1679 AC2)", () => {
        // On the map of 12 Dec it is in every mapped daemon's `loaded` set, so it selects all 164 projects: the daemon's
        // static import closure loads it in every spec that starts inspa, and `loaded` counts as reached (#1830).
        const CMD = "packages/cli/src/command-check.ts";
        const sel = select([CMD], withCommitted(), SHARED_CARVE_OUTS, at());
        expect(sel.measured).toEqual([CMD]);
        const names = Object.keys(loadMap().projects);
        const notMapped = new Set([...committed.unmapped, ...committed.red, ...Object.keys(committed.lost)]);
        const expected = names.filter((p) => !Object.hasOwn(committed.projects, p) || notMapped.has(p) || holders(CMD).includes(p) || smoke().includes(p));
        expect(sel.projects.sort()).toEqual(expected.sort());
      });

      it("the Figma import goes through the map: every mapped daemon loads both files, so all of them run (#1830)", () => {
        const mapped = Object.keys(committed.projects).filter((p) => !committed.unmapped.includes(p));
        for (const f of ["packages/core/src/figma-import.ts", "packages/core/src/figma-tokens.ts"]) {
          expect(holders(f).length, f).toBeGreaterThan(0);
          const sel = select([f], withCommitted(), SHARED_CARVE_OUTS, at());
          expect(sel.measured, f).toEqual([f]);
          expect(sel.projects, f).toEqual(expect.arrayContaining([...holders(f).filter((p) => mapped.includes(p)), ...smoke()]));
        }
        // figma-import.ts's top-level table runs in every mapped daemon (the reason the carve-out went).
        for (const p of mapped) expect(committed.projects[p].ran, p).toContain("packages/core/src/figma-import.ts");
      });

      it("the map's unmapped, lost and red projects run for every placed file", () => {
        const LAUNCHER = "packages/cli/src/launcher/server.ts";
        const sel = select([LAUNCHER], withCommitted(), SHARED_CARVE_OUTS, at());
        const notMapped = [...committed.unmapped, ...committed.red, ...Object.keys(committed.lost)];
        const names = Object.keys(loadMap().projects);
        expect(sel.projects).toEqual(expect.arrayContaining(notMapped.filter((p) => names.includes(p))));
        // A spec added after the map was built is in no set: it runs too.
        expect(sel.projects).toEqual(expect.arrayContaining(names.filter((p) => !Object.hasOwn(committed.projects, p))));
      });
    });
  });

  it("cli/core unit tests alone run only the always-run projects and skip perf (#1135, #1872)", () => {
    for (const f of [
      "packages/core/src/decisions.test.ts",
      "packages/cli/test/check.integration.test.ts",
      "packages/core/src/edit/__snapshots__/x.test.ts.snap",
    ]) {
      const sel = select([f]);
      expect(sel.all, f).toBe(false);
      expect(sel.projects, f).toEqual(loadHandWritten().always);
      expect(sel.unitAll, f).toBe(true);
      // No perf build or spec loads a unit test or snapshot (check runs them), so they alone never start perf.
      expect(perfPlan([f]), f).toEqual({ run: false, summary: "perf skipped: no path it measures changed" });
    }
    // Next to the source it tests, perf runs.
    expect(perfPlan(["packages/core/src/decisions.test.ts", "packages/core/src/decisions.ts"]).run).toBe(true);
    // A cli/core test helper that is not a *.test.* file is still shared.
    expect(select(["packages/cli/test/self-signed.ts"]).all).toBe(true);
    expect(perfPlan(["packages/core/src/figma-import.ts"]).summary).toBe("perf: run (shared file changed: packages/core/src/figma-import.ts)");
  });

  it("ci plan: shared files, CI files and unmapped sources run all 4 shards (#322)", () => {
    for (const f of [
      "packages/ui/src/main.tsx",
      "packages/core/src/index.ts",
      "e2e/helpers.ts",
      "e2e/projects.mjs",
      "package-lock.json",
      ".github/workflows/ci.yml",
      ".github/scripts/playwright-install.sh",
      ".github/actions/setup/action.yml",
      "packages/overlay/src/index.ts",
      "packages/protocol/src/index.ts",
      "packages/kit/tokens.css",
    ]) {
      const plan = ciPlan([f]);
      expect(plan.all, f).toBe(true);
      expect(plan.shards, f).toBe(CI_SHARDS);
      expect(plan.projects, f).toEqual([]);
      expect(ciPlanOutput(plan), f).toContain("\nprojects=\n");
    }
    expect(ciPlan([".github/workflows/ci.yml"]).summary).toContain("CI changed: .github/workflows/ci.yml");
    // only ci.yml and what it calls (CI_PR_PATHS): main-e2e.yml runs on main, on its own schedule (#1135)
    expect(ciPlan([".github/workflows/main-e2e.yml"]).shards).toBe(0);
    expect(ciPlan(["packages/overlay/src/index.ts"]).summary).toContain("no project maps packages/overlay/src/index.ts");
    // ... even next to a small change
    expect(ciPlan(["packages/ui/src/Settings.tsx", "packages/overlay/src/index.ts"]).all).toBe(true);
  });

  it("ci plan: a renamed or deleted spec selects through its old path; the plan never selects zero projects for a product change", () => {
    // `git diff --no-renames` lists a rename as the old path (gone) and the new one.
    const plan = ciPlan(["e2e/dev.spec.ts", "e2e/dev-gone.spec.ts", "docs/polish.md"]);
    expect(plan.all).toBe(false);
    expect(plan.projects).toContain("dev");
    expect(plan.shards).toBeGreaterThan(0);
    const docs = ciPlan(["docs/polish.md"]);
    expect(docs.projects.sort()).toEqual([...loadHandWritten().always].sort());
    expect(docs.shards).toBe(1);
  });

  it("ci plan: more projects take more shards; half the suite or more runs it all (#322)", () => {
    // A synthetic suite of CI_PER_SHARD * 8 specs plus the always-run one: the real tree (101 specs) is too small to
    // reach 4 shards before the half-the-suite rule runs it all.
    const files = ["loop.spec.ts", ...Array.from({ length: CI_PER_SHARD * 8 }, (_, i) => `p${String(i).padStart(3, "0")}.spec.ts`)];
    const all = configProjects(files);
    const map = { ...loadHandWritten(), always: ["loop"], shared: [], manual: {}, projects: computeProjects(all, []) };
    const names = all.map((p) => p.name).filter((p) => !CI_SKIP.includes(p) && p !== "loop");
    const specs = (n) => names.slice(0, n).map((p) => all.find((c) => c.name === p).spec);
    const shardsFor = (n) => ciPlan(specs(n), map).shards;
    expect(shardsFor(CI_PER_SHARD - 1)).toBe(1); // CI_PER_SHARD with the always-run project
    expect(shardsFor(CI_PER_SHARD)).toBe(2);
    expect(shardsFor(CI_PER_SHARD * 2)).toBe(3);
    expect(shardsFor(CI_PER_SHARD * 3)).toBe(4);
    const total = all.length;
    const big = ciPlan(specs(Math.ceil(total / 2)), map);
    expect(big.all).toBe(true);
    expect(big.summary).toContain(`of ${total} projects affected`);
    // Every shard that runs gets at least one project: never more shards than projects.
    for (let n = 0; n < 40; n++) {
      const p = ciPlan(specs(n), map);
      if (!p.all) expect(p.projects.length, String(n)).toBeGreaterThanOrEqual(p.shards);
    }
  });

  it("ci plan: no product file changed runs no shard (tools/, .claude/, a root *.md; select's own rule)", () => {
    for (const files of [["tools/board.py"], [".claude/skills/engineer/SKILL.md"], ["CLAUDE.md", "tools/test_board.py"]]) {
      const plan = ciPlan(files);
      expect(plan, files.join()).toEqual({ all: false, shards: 0, projects: [], summary: "e2e: none (no product file changed)" });
    }
    expect(ciPlan([]).shards).toBe(0);
  });

  it("ci plan output: one line per key, project names checked", () => {
    expect(() => ciPlanOutput({ all: false, shards: 1, projects: ["ok", "$(nope)"], summary: "x" })).toThrow(/unexpected project name/);
    expect(ciPlanOutput({ all: false, shards: 1, projects: ["a"], summary: "two\nlines" }).split("\n")).toHaveLength(4);
  });

  it("the planner's own files run the always-run project on 1 shard and skip perf, but still the whole unit suite (#1135)", () => {
    // Nothing in a Playwright run loads e2e/affected.mjs or affected.json (playwright.config.ts reads e2e/projects.mjs,
    // which stays shared), so the full suite on 4 shards plus perf (about 45 runner-minutes) tested nothing they change.
    for (const f of ["e2e/affected.mjs", "e2e/affected.json", "e2e/affected.test.mjs"]) {
      const plan = ciPlan([f]);
      expect(plan, f).toMatchObject({ all: false, shards: 1, projects: ["check-pass"] });
      expect(perfPlan([f]), f).toEqual({ run: false, summary: "perf skipped: no path it measures changed" });
      expect(unitPlan([f]), f).toMatchObject({ run: true, all: true });
    }
    expect(select(["e2e/affected.mjs"]).unmapped).toEqual([]);
    // next to a shared file, that file still runs everything
    expect(ciPlan(["e2e/affected.mjs", "e2e/projects.mjs"]).all).toBe(true);
    expect(ciPlan(["e2e/affected.json", "packages/cli/src/server.ts"]).all).toBe(true);
  });

  it("globs and kebab-case", () => {
    expect(globToRegExp("packages/core/**").test("packages/core/src/a/b.ts")).toBe(true);
    expect(globToRegExp("**/package.json").test("package.json")).toBe(true);
    expect(globToRegExp("packages/ui/src/*.css").test("packages/ui/src/x/board.css")).toBe(false);
    expect(kebab("BoxModel")).toBe("box-model");
    expect(kebab("a11yModel")).toBe("a11y-model");
    expect(readFileSync(join(product, "e2e", "affected.json"), "utf8").endsWith("\n")).toBe(true);
  });
});

// #674: the PR tier's perf job and check's vitest run only for what a change affects; main runs both in full.
group("perf and unit plans (#674)", () => {
  it("a tools/-only PR runs neither perf nor product vitest", () => {
    for (const files of [["tools/board.py"], ["tools/board.py", "tools/test_board.py", ".claude/skills/x/SKILL.md"]]) {
      expect(perfPlan(files)).toEqual({ run: false, summary: "perf skipped: no product file changed" });
      expect(unitPlan(files)).toMatchObject({ run: false, all: false, dirs: [] });
    }
    expect(perfPlanOutput(perfPlan(["tools/board.py"]))).toBe("run=false\nsummary=perf skipped: no product file changed");
  });

  it("a .github/ change runs perf and the whole unit suite", () => {
    expect(perfPlan([".github/workflows/ci.yml"])).toMatchObject({ run: true, summary: expect.stringContaining("CI changed") });
    expect(perfPlan([".github/scripts/playwright-install.sh"])).toMatchObject({ run: true, summary: expect.stringContaining("CI changed") });
    expect(unitPlan([".github/workflows/ci.yml", "tools/board.py"])).toMatchObject({ run: true, all: true });
  });

  it("another workflow (not ci.yml or what it calls) runs no e2e shard and no perf, but still the whole unit suite (#1135)", () => {
    for (const f of [".github/workflows/release.yml", ".github/workflows/main-e2e.yml", ".github/workflows/merge-check.yml"]) {
      expect(ciPlan([f]), f).toEqual({ all: false, shards: 0, projects: [], summary: "e2e: none (no product file changed)" });
      expect(perfPlan([f]), f).toEqual({ run: false, summary: "perf skipped: no product file changed" });
      // scripts/ tests read the workflow files (scripts/gate11/workflow.test.mjs, compat-*.test.mjs).
      expect(unitPlan([f]), f).toMatchObject({ run: true, all: true });
    }
    // next to a product change, the product change alone decides
    const small = ciPlan(["packages/ui/src/Settings.tsx"]);
    expect(ciPlan(["packages/ui/src/Settings.tsx", ".github/workflows/release.yml"])).toEqual(small);
    expect(perfPlan(["packages/ui/src/Settings.tsx", ".github/workflows/release.yml"])).toEqual(perfPlan(["packages/ui/src/Settings.tsx"]));
    // ci.yml next to another workflow still runs everything
    expect(ciPlan([".github/workflows/release.yml", ".github/workflows/ci.yml"]).summary).toBe(
      `e2e: all ${ciPlan([".github/workflows/ci.yml"]).summary.match(/all (\d+)/)[1]} projects on ${CI_SHARDS} shards (CI changed: .github/workflows/ci.yml)`,
    );
  });

  it("a packages/kit/*.css PR runs perf: kit CSS is in the editor's frame", () => {
    for (const f of ["packages/kit/bar.css", "packages/kit/islands.css", "packages/kit/tokens.css"]) expect(perfPlan([f]).run, f).toBe(true);
  });

  it("perf runs for every path it measures, and for shared or unmapped files", () => {
    for (const f of [
      "packages/ui/src/Settings.tsx",
      "packages/editor/src/inspector/Inspector.tsx",
      "packages/overlay/src/client.ts",
      "packages/core/src/index.ts",
      "packages/agents/src/provider.ts",
      "packages/cli/src/server.ts",
      "packages/protocol/src/index.ts",
      "packages/vite-plugin/src/transform.ts",
      "packages/next/src/index.ts",
      "examples/ledgerly/src/App.tsx",
      "e2e/perf.spec.ts",
      "e2e/perf-fitness.ts",
      "e2e/perf-budgets.json",
      "e2e/perf-stats.mjs",
      "e2e/canvas-screens.mjs",
      "e2e/helpers.ts",
      "playwright.config.ts",
      "packages/ui/vite.config.ts",
      "turbo.json",
      "package-lock.json",
      "scripts/tsc-cached.mjs",
    ])
      expect(perfPlan([f]).run, f).toBe(true);
    // A source no project maps (a new package) still runs perf.
    expect(perfPlan(["packages/newthing/src/a.ts"]).run).toBe(true);
  });

  it("perf skips when no path it measures changed, and says so", () => {
    for (const files of [["e2e/canvas.spec.ts"], ["docs/architecture.md"], ["apps/desktop/src-tauri/src/main.rs", "e2e/canvas.spec.ts"]])
      expect(perfPlan(files), files.join()).toEqual({ run: false, summary: "perf skipped: no path it measures changed" });
  });

  it("perf skips a change to only unit tests, snapshots, Markdown or scripts/compat inside the paths it measures (#1135)", () => {
    for (const files of [
      ["scripts/compat/lib/measure.mjs", "scripts/compat/run.mjs"],
      ["scripts/compat-matrix.test.mjs", "scripts/compat-real-world-workflow.test.mjs"],
      ["packages/editor/src/history/turns.test.ts"],
      ["packages/ui/src/editor2/__snapshots__/x.test.tsx.snap"],
      ["packages/editor/README.md"],
    ])
      expect(perfPlan(files), files.join()).toEqual({ run: false, summary: "perf skipped: no path it measures changed" });
    // One measured file among them still runs it.
    expect(perfPlan(["scripts/compat/run.mjs", "scripts/tsc-cached.mjs"]).run).toBe(true);
    expect(perfPlan(["packages/editor/src/history/turns.test.ts", "packages/editor/src/history/turns.ts"]).run).toBe(true);
    // A unit test or Markdown under a shared path skips perf too (#1872); a shared source still runs it.
    expect(perfPlan(["packages/core/src/decisions.test.ts"]).run).toBe(false);
    expect(perfPlan(["packages/cli/README.md", "packages/core/src/edit/__snapshots__/x.test.ts.snap"]).run).toBe(false);
    expect(perfPlan(["packages/core/src/decisions.test.ts", "packages/cli/test/self-signed.ts"]).run).toBe(true);
  });

  it("every file perf.spec.ts imports runs perf, followed through helpers.ts (#1872)", () => {
    const files = perfSpecFiles();
    for (const f of [
      "e2e/perf.spec.ts",
      "e2e/helpers.ts",
      "e2e/inspa-process.ts",
      "e2e/clock.ts",
      "e2e/fake-presence-room.ts",
      "e2e/long-task-attribution.mjs",
      "e2e/perf-cold-start.ts",
      "e2e/perf-fitness.ts",
      "e2e/perf-stats.mjs",
      "e2e/canvas-screens.mjs",
    ])
      expect(files, f).toContain(f);
    for (const f of files) expect(perfPlan([f]).run, f).toBe(true);
    // Only e2e/ files, and never another spec.
    for (const f of files) expect(f, f).toMatch(/^e2e\/[^/]+$/);
    expect(files.filter((f) => f.endsWith(".spec.ts"))).toEqual(["e2e/perf.spec.ts"]);
  });

  it("perfSpecFiles follows import, export-from, side-effect and dynamic imports, and ignores missing files", () => {
    const root = mkdtempSync(join(tmpdir(), "perf-spec-files-"));
    try {
      mkdirSync(join(root, "e2e", "lib"), { recursive: true });
      writeFileSync(
        join(root, "e2e", "perf.spec.ts"),
        'import { a } from "./a";\nimport "./side.mjs";\nexport * from "./lib/b.ts";\nconst c = await import("./c.js");\nimport { x } from "@playwright/test";\nimport { gone } from "./gone";\n// from "./comment-only"\n',
      );
      writeFileSync(join(root, "e2e", "a.ts"), 'import { d } from "./lib";\n');
      writeFileSync(join(root, "e2e", "side.mjs"), "");
      writeFileSync(join(root, "e2e", "lib", "b.ts"), 'export { a } from "../a";\n');
      writeFileSync(join(root, "e2e", "lib", "index.ts"), "");
      writeFileSync(join(root, "e2e", "c.js"), "");
      writeFileSync(join(root, "e2e", "comment-only.ts"), "");
      expect(perfSpecFiles(root)).toEqual(["e2e/a.ts", "e2e/c.js", "e2e/lib/b.ts", "e2e/lib/index.ts", "e2e/perf.spec.ts", "e2e/side.mjs"]);
      expect(perfSpecFiles(join(root, "nowhere"))).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("other specs' e2e/fixtures skip perf: perf runs a copy of examples/ledgerly, never a fixture (#1872)", () => {
    expect(perfPlan(["e2e/fixtures/tokens-resolver/vite.config.mjs", "e2e/fixtures/tokens-dtcg2025/tsconfig.json"])).toEqual({
      run: false,
      summary: "perf skipped: no path it measures changed",
    });
    // If perf ever loads a fixture, take e2e/fixtures/** out of perfIgnore (affected.json) first.
    for (const f of perfSpecFiles()) expect(readFileSync(join(product, f), "utf8"), f).not.toMatch(/makeDemoCopy\([^)]*fixtures/);
    expect(readFileSync(join(product, "e2e", "perf.spec.ts"), "utf8")).not.toContain("fixtures/");
  });

  it("vitest.config.ts, the lockfile, scripts/, a test-setup file or a path in no workspace run the whole unit suite", () => {
    for (const f of [
      "vitest.config.ts",
      "packages/ui/vitest.config.ts",
      "package-lock.json",
      "package.json",
      "tsconfig.base.json",
      "turbo.json",
      "scripts/credential-literals.mjs",
      "packages/ui/src/test-setup.ts",
      "packages/cli/src/test-secrets.ts",
      "e2e/affected.mjs",
      "e2e/projects.mjs",
      "eslint.config.js",
      "docs/architecture.md",
      // scripts/compat-real-world-readme.test.mjs reads it, so a root *.md is not "no product file" here.
      "README.md",
    ])
      expect(unitPlan([f]), f).toMatchObject({ run: true, all: true, dirs: [] });
  });

  it("a packages/core/src change runs core's tests and those of its dependents, and e2e/ and scripts/", () => {
    const plan = unitPlan(["packages/core/src/index.ts"]);
    expect(plan.run).toBe(true);
    if (plan.all) return; // every workspace depends on core: the whole suite is the same set
    for (const d of ["packages/core/", "packages/cli/", "packages/ui/", ...UNIT_ALWAYS]) expect(plan.dirs).toContain(d);
    const graph = unitGraph();
    for (const d of graph["packages/core"]) expect(plan.dirs).toContain(`${d}/`);
  });

  it("a one-file packages/ui change runs ui, its dependents and e2e/ and scripts/, nothing else", () => {
    const plan = unitPlan(["packages/ui/src/Settings.tsx"]);
    const expected = ["packages/ui", ...unitGraph()["packages/ui"]].sort();
    if (expected.length === unitDirs().length) expect(plan.all).toBe(true);
    else expect(plan.dirs).toEqual([...expected.map((d) => `${d}/`), ...UNIT_ALWAYS]);
    expect(perfPlan(["packages/ui/src/Settings.tsx"]).run).toBe(true);
  });

  it("an e2e spec runs only the tree-wide tests (e2e/, scripts/); an apps/desktop file plans without a package.json", () => {
    // packages/cli's tests read e2e/perf-budgets.json, e2e/perf.spec.ts and e2e/fixtures/: e2e/ is in the graph, and
    // any e2e/ change runs the tree-wide tests plus the workspaces that read e2e/ files (and their importers).
    const readers = unitGraph().e2e;
    expect(readers).toContain("packages/cli");
    const spec = unitPlan(["e2e/canvas.spec.ts"]);
    if (!spec.all) expect(spec.dirs).toEqual([...readers.map((d) => `${d}/`), ...UNIT_ALWAYS]);
    const budgets = unitPlan(["e2e/perf-budgets.json"]);
    if (!budgets.all) expect(budgets.dirs).toContain("packages/cli/");
    expect(unitDirs()).toContain("apps/desktop");
    const plan = unitPlan(["apps/desktop/src-tauri/src/main.rs"]);
    expect(plan.run).toBe(true);
    if (!plan.all) expect(plan.dirs).toContain("apps/desktop/");
  });

  it("the graph: imports are followed transitively, a read of another package's files is one hop, comments don't count", () => {
    const root = mkdtempSync(join(tmpdir(), "inspa-unitgraph-"));
    try {
      const pkg = (dir, name, deps = {}, files = {}) => {
        mkdirSync(join(root, dir, "src"), { recursive: true });
        writeFileSync(join(root, dir, "package.json"), JSON.stringify({ name, dependencies: deps }));
        for (const [f, text] of Object.entries(files)) writeFileSync(join(root, dir, "src", f), text);
      };
      pkg("packages/a", "@inspa/a");
      pkg("packages/b", "@inspa/b", { "@inspa/a": "*" });
      pkg("packages/c", "@inspa/c", {}, { "x.test.ts": 'import { b } from "../../b/src/index";\n' });
      pkg("packages/r", "@inspa/r", {}, { "r.test.ts": 'const css = readFileSync(join(here, "..", "..", "c", "src", "x.css"));\n' });
      pkg("packages/s", "@inspa/s", {}, { "s.ts": "import { r } from '@inspa/r';\n" });
      pkg("packages/q", "@inspa/q", {}, { "q.ts": "// see packages/a and @inspa/a\n/* packages/b */\nexport const q = 1;\n" });
      pkg("apps/desk", "", {}, { "d.test.ts": 'const t = fileURLToPath(new URL("../../../packages/b/src/", import.meta.url));\n' });
      pkg("packages/f", "@inspa/f", {}, { "f.test.ts": 'const fx = new URL("../../../e2e/fixtures/x/", import.meta.url);\n' });
      const dirs = unitDirs(root);
      expect(dirs).toEqual(["apps/desk", "packages/a", "packages/b", "packages/c", "packages/f", "packages/q", "packages/r", "packages/s"]);
      const deps = unitDeps(root, dirs);
      expect([...deps["packages/b"].imports]).toEqual(["packages/a"]);
      expect([...deps["packages/c"].imports]).toEqual(["packages/b"]);
      expect([...deps["packages/r"].reads]).toEqual(["packages/c"]);
      expect([...deps["packages/s"].imports]).toEqual(["packages/r"]);
      expect([...deps["apps/desk"].reads]).toEqual(["packages/b"]);
      expect(deps["packages/q"]).toEqual({ imports: new Set(), reads: new Set() });
      const g = unitGraph(root, dirs);
      // a: b imports it, c imports b. r reads c's files (not a's), so r is not affected by a.
      expect(g["packages/a"]).toEqual(["packages/b", "packages/c"]);
      // c: r reads it, and s imports r (r's own code may read c at run time).
      expect(g["packages/c"]).toEqual(["packages/r", "packages/s"]);
      expect(g["packages/b"]).toEqual(["apps/desk", "packages/c"]);
      expect(g.e2e).toEqual(["packages/f"]);
      expect(unitPlan(["e2e/fixtures/x/a.css"], { graph: g, dirs }).dirs).toEqual(["packages/f/", ...UNIT_ALWAYS]);
      const plan = unitPlan(["packages/a/src/i.ts"], { graph: g, dirs });
      expect(plan.dirs).toEqual(["packages/a/", "packages/b/", "packages/c/", ...UNIT_ALWAYS]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
