// Unit tests of the compat matrix's render-diff check (#225): lib/render-diff.mjs on tiny committed
// PNGs (scripts/fixtures/render-diff/), the check in the matrix's plan, and the report's WebKit-only
// differences section. No dev server and no browser here.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import pixelmatch from "pixelmatch";
import { PNG } from "pngjs";
import { afterAll, describe, expect, it } from "vitest";
import { loadBudgets, planMatrix, renderDiffTolerance, renderPlan, validateBudgets } from "./compat/lib/matrix.mjs";
import { collectRenderDiffs, DEFAULT_TOLERANCE, percent, renderDiff, webkitOnlyDifferences } from "./compat/lib/render-diff.mjs";
import { validateManifest } from "./compat/lib/manifest.mjs";
import { parseArgs, screensOf } from "./compat/render-diff.mjs";

const PRODUCT = fileURLToPath(new URL("..", import.meta.url));
const png = (name) => readFileSync(join(PRODUCT, "scripts", "fixtures", "render-diff", `${name}.png`));
const tmp = mkdtempSync(join(tmpdir(), "compat-render-diff-test-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("renderDiff", () => {
  it("finds nothing between two identical screenshots", () => {
    const d = renderDiff(png("base"), png("same"));
    expect(d).toMatchObject({ width: 64, height: 64, sizeMatch: true, differing: 0, ratio: 0, over: false });
    expect(PNG.sync.read(d.diff)).toMatchObject({ width: 64, height: 64 });
  });

  it("puts a changed block over the tolerance", () => {
    const d = renderDiff(png("base"), png("block"));
    expect(d.differing).toBe(12 * 12);
    expect(d.ratio).toBeCloseTo(144 / 4096, 6);
    expect(d.over).toBe(true);
    // The diff image marks the block in red.
    const diff = PNG.sync.read(d.diff);
    const at = (x, y) => [...diff.data.subarray((y * 64 + x) * 4, (y * 64 + x) * 4 + 3)];
    expect(at(8, 8)).toEqual([255, 0, 0]);
  });

  it("leaves anti-aliasing noise under the tolerance", () => {
    const a = PNG.sync.read(png("base"));
    const b = PNG.sync.read(png("aa-noise"));
    // The edges really are drawn differently: counted with anti-aliased pixels in, they differ.
    expect(pixelmatch(a.data, b.data, null, 64, 64, { threshold: 0.1, includeAA: true })).toBeGreaterThan(0);
    const d = renderDiff(png("base"), png("aa-noise"));
    expect(d.ratio).toBeLessThanOrEqual(DEFAULT_TOLERANCE);
    expect(d.over).toBe(false);
  });

  it("counts the part only one screenshot has as differing", () => {
    const d = renderDiff(png("base"), png("taller"));
    expect(d).toMatchObject({ width: 64, height: 72, sizeMatch: false, differing: 64 * 8, over: true });
  });

  it("takes the tolerance it is given, and refuses one that is not a share", () => {
    expect(renderDiff(png("base"), png("block"), { tolerance: 0.5 }).over).toBe(false);
    expect(() => renderDiff(png("base"), png("same"), { tolerance: 2 })).toThrow(/tolerance/);
    expect(() => renderDiff(Buffer.from("not a png"), png("same"))).toThrow();
    expect(percent(0.00423)).toBe("0.42%");
  });
});

/** A fixture as findFixtures returns it. */
const fixture = (name, { browsers, modes = { plugin: {}, "zero-config": {} } } = {}) => ({
  name,
  dir: `/x/${name}`,
  path: `scripts/compat/test/fixtures/${name}`,
  manifest: { name, modes, ...(browsers ? { browsers } : {}) },
  pkg: { dependencies: { vite: "8.0.0", react: "19.0.0" } },
  rootPkg: {},
  lockfile: false,
});

describe("the render-diff check in the plan", () => {
  const fixtures = [
    fixture("webkit-app", { browsers: ["chromium", "webkit"] }),
    fixture("chromium-app"),
    fixture("plugin-only", { browsers: ["webkit"], modes: { plugin: {} } }),
  ];

  it("is planned for each fixture that lists WebKit and goes through the proxy, required", () => {
    const plan = planMatrix({ fixtures, root: PRODUCT });
    expect(plan.checks.map((c) => [c.id, c.kind, c.required])).toEqual([["webkit-app/render-diff", "render-diff", true]]);
    expect(plan.checks[0].run).toEqual(["scripts/compat/render-diff.mjs", "scripts/compat/test/fixtures/webkit-app", "--tolerance", "0.005"]);
  });

  it("follows --browsers webkit to every proxy fixture, not required where the fixture does not list WebKit", () => {
    const plan = planMatrix({ fixtures, browsers: ["webkit"], root: PRODUCT });
    expect(plan.checks.map((c) => [c.id, c.required])).toEqual([
      ["webkit-app/render-diff", true],
      ["chromium-app/render-diff", false],
    ]);
    expect(renderPlan(plan)).toContain(
      "- check chromium-app/render-diff: node scripts/compat/render-diff.mjs scripts/compat/test/fixtures/chromium-app --tolerance 0.005 (screens: /) (not required)",
    );
  });

  it("takes its tolerance from budgets.json, and budgets.json can excuse one fixture's check", () => {
    const budgets = { schemaVersion: 1, renderDiff: { tolerance: 0.01 }, checks: [{ id: "webkit-app/render-diff", required: false }] };
    expect(validateBudgets(budgets)).toEqual([]);
    const plan = planMatrix({ fixtures, budgets, root: PRODUCT });
    expect(plan.checks[0]).toMatchObject({
      required: false,
      run: ["scripts/compat/render-diff.mjs", "scripts/compat/test/fixtures/webkit-app", "--tolerance", "0.01"],
    });
    expect(plan.unknownOverrides).toEqual([]);
    expect(validateBudgets({ schemaVersion: 1, renderDiff: { tolerance: 5 } }).join("\n")).toMatch(/renderDiff.tolerance/);
    expect(validateBudgets({ schemaVersion: 1, renderDiff: { size: 1 } }).join("\n")).toMatch(/unknown key "size"/);
  });

  it("starts at 0.5% in this checkout's budgets.json, with the reason written down", () => {
    const budgets = loadBudgets(join(PRODUCT, "scripts", "compat", "budgets.json"));
    expect(renderDiffTolerance(budgets)).toBe(0.005);
    expect(budgets.renderDiff.$comment).toMatch(/WebKit-only/);
  });

  it("is in the dry run of the matrix for each WebKit fixture of this checkout", async () => {
    const { main } = await import("./compat/matrix.mjs");
    let printed = "";
    const write = process.stdout.write;
    process.stdout.write = (chunk) => ((printed += chunk), true);
    try {
      expect(await main(["--dry-run", "--browsers", "webkit"], { handleSignals: false })).toBe(0);
    } finally {
      process.stdout.write = write;
    }
    for (const name of ["vite-react19", "next-app-client"])
      expect(printed).toContain(
        `- check ${name}/render-diff: node scripts/compat/render-diff.mjs scripts/compat/test/fixtures/${name} --tolerance 0.005 (screens: /)\n`,
      );
    // The data-router fixture lists its screens: each of its pages is shot, not only the measured /app.
    expect(printed).toContain(
      "- check vite-react19-data-router/render-diff: node scripts/compat/render-diff.mjs scripts/compat/test/fixtures/vite-react19-data-router --tolerance 0.005 (screens: /, /login, /app, /app/projects/harbor, /app/settings)\n",
    );
  });
});

describe("render-diff.mjs", () => {
  it("parses its options, the results folder coming from the matrix by default", () => {
    expect(parseArgs(["vite-react19"], { INSPA_COMPAT_CHECK_DIR: "/r/_checks/x" })).toMatchObject({
      fixture: "vite-react19",
      out: "/r/_checks/x",
      tolerance: 0.005,
    });
    expect(parseArgs(["vite-react19", "--out", "o", "--tolerance", "0.02"], {})).toMatchObject({ out: "o", tolerance: 0.02 });
    expect(() => parseArgs(["a", "--tolerance", "1"], {})).toThrow(/tolerance/);
    expect(() => parseArgs([], {})).toThrow(/usage/);
  });

  it("shoots the manifest's route as its screen when it lists no screens", () => {
    expect(screensOf({})).toEqual([{ name: "start", route: "/" }]);
    expect(screensOf({ route: "/projects/ledger" })).toEqual([{ name: "projects-ledger", route: "/projects/ledger" }]);
  });

  it("takes screens in compat.json only as a list of routes whose screenshots have names of their own", () => {
    const base = JSON.parse(readFileSync(join(PRODUCT, "scripts", "compat", "test", "fixtures", "vite-react19-data-router", "compat.json"), "utf8"));
    expect(validateManifest(base)).toEqual([]);
    expect(validateManifest({ ...base, screens: ["/", "/login"] })).toEqual([]);
    for (const bad of [[], "/", ["login"], ["/", 3]])
      expect(validateManifest({ ...base, screens: bad }).join("\n")).toMatch(/screens must be a list of routes/);
    expect(validateManifest({ ...base, screens: ["/a", "/a"] })).toEqual(['screens: "/a" and "/a" are the same route']);
    expect(validateManifest({ ...base, screens: ["/app/settings", "/app-settings"] })).toEqual([
      'screens: "/app-settings" and "/app/settings" both name their screenshots "app-settings"',
    ]);
  });

  it("shoots each of the manifest's screens, its route or not", () => {
    expect(screensOf({ route: "/app", screens: ["/", "/app/Settings/", "/search?q=a b"] })).toEqual([
      { name: "start", route: "/" },
      { name: "app-settings", route: "/app/Settings/" },
      { name: "search", route: "/search?q=a b" },
    ]);
  });
});

describe("the WebKit-only differences section", () => {
  it("lists each screen over its tolerance with its ratio and diff path, and names the others", () => {
    const dir = join(tmp, "run");
    const write = (id, record) => {
      mkdirSync(join(dir, "_checks", id), { recursive: true });
      writeFileSync(join(dir, "_checks", id, "render-diff.json"), typeof record === "string" ? record : JSON.stringify(record));
    };
    const screen = (ratio, over) => ({ screen: "start", route: "/", ratio, over, files: { diff: "start.diff.png" } });
    write("vite-react19__render-diff", { fixture: "vite-react19", tolerance: 0.005, screens: [screen(0.0312, true)] });
    write("next-app-client__render-diff", { fixture: "next-app-client", tolerance: 0.005, screens: [screen(0.001, false)] });
    write("broken__render-diff", "{");
    const collected = collectRenderDiffs(dir);
    expect(collected.unreadable).toEqual([join("_checks", "broken__render-diff", "render-diff.json")]);
    const { differences, markdown } = webkitOnlyDifferences(collected);
    expect(differences).toEqual([
      { fixture: "vite-react19", screen: "start", route: "/", ratio: 0.0312, tolerance: 0.005, diff: "_checks/vite-react19__render-diff/start.diff.png" },
    ]);
    expect(markdown).toContain("### WebKit-only differences");
    expect(markdown).toContain("| vite-react19 | start (`/`) | 3.12% | 0.50% | `_checks/vite-react19__render-diff/start.diff.png` |");
    expect(markdown).toContain("Within tolerance: next-app-client start 0.10%.");
  });

  it("names a screen that could not be shot, and counts the fixture's other screens", () => {
    const dir = join(tmp, "one-screen-failed");
    mkdirSync(join(dir, "_checks", "app__render-diff"), { recursive: true });
    const screens = [
      { screen: "start", route: "/", ratio: 0.02, over: true, files: { diff: "start.diff.png" } },
      { screen: "login", route: "/login", over: false, error: "page.goto: Timeout 180000ms exceeded.\nCall log: ..." },
      { screen: "app", route: "/app", ratio: 0.001, over: false, files: { diff: "app.diff.png" } },
    ];
    writeFileSync(join(dir, "_checks", "app__render-diff", "render-diff.json"), JSON.stringify({ fixture: "app", tolerance: 0.005, screens }));
    const { differences, notShot, markdown } = webkitOnlyDifferences(collectRenderDiffs(dir));
    expect(differences.map((d) => d.screen)).toEqual(["start"]);
    expect(notShot).toEqual([{ fixture: "app", screen: "login" }]);
    expect(markdown).toContain("- app login (`/login`): not shot (page.goto: Timeout 180000ms exceeded.)");
    expect(markdown).toContain("Within tolerance: app app 0.10%.");
    expect(markdown).toContain("1 fixture(s), 2 screen(s) shot in Chromium and WebKit");
    expect(markdown).not.toContain("every screen is within its tolerance");
  });

  it("does not say None when a screen within tolerance sits next to one that was not shot", () => {
    const dir = join(tmp, "mixed");
    mkdirSync(join(dir, "_checks", "app__render-diff"), { recursive: true });
    const screens = [
      { screen: "start", route: "/", ratio: 0.001, over: false, files: { diff: "start.diff.png" } },
      { screen: "login", route: "/login", over: false, error: "x" },
    ];
    writeFileSync(join(dir, "_checks", "app__render-diff", "render-diff.json"), JSON.stringify({ fixture: "app", tolerance: 0.005, screens }));
    const { differences, markdown } = webkitOnlyDifferences(collectRenderDiffs(dir));
    expect(differences).toEqual([]);
    expect(markdown).not.toContain("every screen is within its tolerance");
    expect(markdown).toContain("1 fixture(s), 1 screen(s) shot in Chromium and WebKit");
    expect(markdown).toContain("No WebKit-only difference among the 1 screen(s) shot; 1 not shot:");
    expect(markdown).toContain("- app login (`/login`): not shot (x)");
    expect(markdown).toContain("Within tolerance: app start 0.10%.");
  });

  it("says nothing was compared when every screen failed", () => {
    const dir = join(tmp, "all-failed");
    mkdirSync(join(dir, "_checks", "app__render-diff"), { recursive: true });
    const screens = ["/", "/login", "/app"].map((route, i) => ({
      screen: `s${i}`,
      route,
      over: false,
      error: "browserType.launch: Executable doesn't exist\nhelp",
    }));
    writeFileSync(join(dir, "_checks", "app__render-diff", "render-diff.json"), JSON.stringify({ fixture: "app", tolerance: 0.005, screens }));
    const { differences, markdown } = webkitOnlyDifferences(collectRenderDiffs(dir));
    expect(differences).toEqual([]);
    expect(markdown).not.toContain("every screen is within its tolerance");
    expect(markdown).not.toContain("shot in Chromium and WebKit at 1280x800");
    expect(markdown).not.toContain("Within tolerance");
    expect(markdown).toContain("No screen was shot in both Chromium and WebKit, so nothing was compared; 3 not shot:");
    expect(markdown).toContain("- app s1 (`/login`): not shot (browserType.launch: Executable doesn't exist)");
  });

  it("says so when no render-diff check ran", () => {
    expect(webkitOnlyDifferences(collectRenderDiffs(join(tmp, "none"))).markdown).toMatch(/No render-diff check ran/);
  });
});
