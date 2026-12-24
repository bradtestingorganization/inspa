// Unit tests of the compat harness (#1457): scripts/compat/. No browser and no dev server here;
// the real run is `node scripts/compat/run.mjs examples/ledgerly` (https://inspa.app/docs/testing.html, "Compat harness").
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { generateManifest, listSourceFiles, textElements } from "./compat/lib/generate.mjs";
import { isRequiredIn, parseSource, resolveMode, validateManifest } from "./compat/lib/manifest.mjs";
import { changedFiles, HYDRATION_RE, isHydrationError, JSC_STACKS, launchHelp, snapshotFiles } from "./compat/lib/measure.mjs";
import {
  acquireLock,
  applyMode,
  cacheKey,
  cleanEnv,
  FIXTURES,
  installKind,
  prepareLockfileFixture,
  publishedFiles,
  resolveFixture,
  unlinkMode,
} from "./compat/lib/prepare.mjs";
import { compareSource, renderReport, renderTable, scoreSources, tableRow, verdict } from "./compat/lib/result.mjs";
import { collectResults } from "./compat/report.mjs";
import { loadManifest, parseArgs, UsageError } from "./compat/run.mjs";
import { buildEnv, inspect, SCENARIOS } from "./compat/preview-builds.mjs";

const PRODUCT = fileURLToPath(new URL("..", import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), "compat-test-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const valid = () => ({
  schemaVersion: 1,
  name: "vite-swc",
  labels: { bundler: "vite 8", react: "19" },
  route: "/",
  modes: {
    plugin: { via: "plugin", link: ["@inspa/vite-plugin"], files: { "vite.config.ts": "vite.config.plugin.ts" } },
    "zero-config": { via: "proxy", expected: "fail", ticket: 1518, reason: "the proxy is not on main yet" },
  },
  elements: [
    { id: "title", selector: "h1", source: "src/App.tsx:5:7" },
    { id: "hint", selector: 'p:text-is("Hint")', source: "src/App.tsx:6:7", optional: true },
  ],
  edit: { element: "title", text: "Renamed" },
});

describe("compat.json validation", () => {
  it("accepts a manifest with a plugin mode and a proxy mode marked expected-fail", () => {
    expect(validateManifest(valid())).toEqual([]);
  });

  it("names every problem", () => {
    const m = valid();
    m.schemaVersion = 2;
    m.name = "Vite SWC";
    m.route = "home";
    m.modes.plugin.via = "magic";
    m.modes.nope = {};
    m.elements[0].source = "src/App.tsx:5";
    m.elements[1].id = "title";
    m.edit.element = "missing";
    m.extra = true;
    const errors = validateManifest(m).join("\n");
    for (const part of [
      'unknown key "extra"',
      "schemaVersion must be 1",
      "name must be",
      "route must start",
      "modes.plugin.via",
      "modes.nope: unknown mode",
      'elements[0].source must be "file:line:column"',
      '"title" is used twice',
      "edit.element",
    ])
      expect(errors).toContain(part);
  });

  it('expected "fail" needs a ticket id, and a ticket needs expected "fail"', () => {
    const m = valid();
    delete m.modes["zero-config"].ticket;
    expect(validateManifest(m)).toEqual(['modes.zero-config: expected "fail" needs the ticket id that tracks it (ticket: <issue number>)']);
    const n = valid();
    n.modes.plugin.ticket = 12;
    expect(validateManifest(n)).toEqual(['modes.plugin.ticket only goes with expected "fail"']);
  });

  it("a proxy mode links no Inspa package, and files stay inside the fixture", () => {
    const m = valid();
    m.modes["zero-config"].link = ["@inspa/vite-plugin"];
    m.modes.plugin.files = { "../vite.config.ts": "/etc/passwd" };
    const errors = validateManifest(m).join("\n");
    expect(errors).toContain("via the proxy links no Inspa package");
    const c = valid();
    c.modes["zero-config"].copy = ["@inspa/next"];
    c.modes.plugin.copy = "@inspa/next";
    const copyErrors = validateManifest(c).join("\n");
    expect(copyErrors).toContain("via the proxy links no Inspa package");
    expect(copyErrors).toContain("modes.plugin.copy must be a list of workspace package names");
    expect(errors).toContain("relative paths inside the fixture");
  });

  it("a monorepo fixture names its app's folder, inside the fixture (#1611)", () => {
    expect(validateManifest({ ...valid(), app: "apps/web" })).toEqual([]);
    expect(validateManifest({ ...valid(), app: "../web" }).join("\n")).toContain("app must be a relative path inside the fixture");
  });

  it("rejects a manifest with nothing to measure", () => {
    expect(validateManifest([])).toEqual(["compat.json must be a JSON object"]);
    const errors = validateManifest({ schemaVersion: 1, name: "x" }).join("\n");
    expect(errors).toContain("modes must declare at least one");
    expect(errors).toContain("elements must list at least one");
    expect(errors).toContain("edit is required");
  });

  it("resolveMode fills the defaults and refuses a mode the fixture does not declare", () => {
    const m = valid();
    expect(resolveMode(m, "zero-config")).toEqual({
      mode: "zero-config",
      via: "proxy",
      link: [],
      copy: [],
      files: {},
      args: [],
      env: {},
      expected: "fail",
      ticket: 1518,
      reason: "the proxy is not on main yet",
    });
    expect(resolveMode({ ...m, modes: { "zero-config": {} } }, "zero-config")).toMatchObject({ via: "proxy", expected: "pass", ticket: null });
    expect(resolveMode({ ...m, modes: { plugin: {} } }, "plugin").via).toBe("plugin");
    expect(() => resolveMode({ ...m, modes: { plugin: {} } }, "zero-config")).toThrow(/declares no "zero-config" mode/);
    expect(() => resolveMode(m, "turbo")).toThrow(/unknown mode/);
  });

  it("parseSource splits file:line:column", () => {
    expect(parseSource("src/a b/App.tsx:12:3")).toEqual({ file: "src/a b/App.tsx", line: 12, column: 3 });
    for (const bad of ["src/App.tsx:12", "src/App.tsx:0:1", "/abs/App.tsx:1:1", "src\\App.tsx:1:1", "", null]) expect(parseSource(bad)).toBeNull();
  });
});

describe("generated manifests", () => {
  const app = join(tmp, "gen-app");
  mkdirSync(join(app, "src", "parts"), { recursive: true });
  mkdirSync(join(app, "node_modules", "dep"), { recursive: true });
  writeFileSync(join(app, "node_modules", "dep", "index.jsx"), "export const X = () => <p>Ignored dep</p>;\n");
  writeFileSync(join(app, "src", "App.test.tsx"), "export const T = () => <p>Ignored test</p>;\n");
  writeFileSync(
    join(app, "src", "App.tsx"),
    [
      "export function App({ name }: { name: string }) {",
      "  return (",
      "    <main>",
      "      <h1>Team settings</h1>",
      "      <p>Hello {name}</p>",
      "      <p>Twice</p>",
      "      <button>Save changes</button>",
      "    </main>",
      "  );",
      "}",
      "",
    ].join("\n"),
  );
  writeFileSync(join(app, "src", "parts", "Row.jsx"), "export const Row = () => (\n  <tr>\n    <th>Plan</th>\n    <td>Twice</td>\n  </tr>\n);\n");

  it("lists .tsx/.jsx sources, not tests or node_modules", () => {
    expect(listSourceFiles(app)).toEqual(["src/App.tsx", "src/parts/Row.jsx"]);
  });

  it("finds text-only host elements with the 1-based line and column of their `<`", () => {
    expect(textElements(readFileSync(join(app, "src", "App.tsx"), "utf8"), "src/App.tsx")).toEqual([
      { tag: "h1", text: "Team settings", source: "src/App.tsx:4:7" },
      { tag: "p", text: "Twice", source: "src/App.tsx:6:7" },
    ]);
    expect(textElements("this is not <<< jsx", "x.tsx")).toEqual([]);
  });

  it("builds a valid manifest from texts that occur once, spread over the files", () => {
    const m = generateManifest(app);
    expect(validateManifest(m)).toEqual([]);
    expect(m.name).toBe("gen-app");
    expect(m.modes).toEqual({ plugin: { via: "plugin" } });
    expect(m.elements).toEqual([
      { id: "h1-team-settings", selector: 'h1:text-is("Team settings")', source: "src/App.tsx:4:7", optional: true },
      { id: "th-plan", selector: 'th:text-is("Plan")', source: "src/parts/Row.jsx:3:5", optional: true },
    ]);
    expect(m.edit.element).toBe("h1-team-settings");
    expect(generateManifest(app, { max: 1 }).elements).toHaveLength(1);
  });

  it("says so when an app has nothing to pick, and loadManifest prefers the fixture's own compat.json", () => {
    const empty = join(tmp, "empty-app");
    mkdirSync(empty);
    expect(() => generateManifest(empty)).toThrow(/write its compat.json by hand/);
    expect(loadManifest(app).generated).toBe(true);
    const own = join(tmp, "own-app");
    mkdirSync(own);
    writeFileSync(join(own, "compat.json"), JSON.stringify(valid()));
    expect(loadManifest(own)).toMatchObject({ generated: false, manifest: { name: "vite-swc" } });
    writeFileSync(join(own, "compat.json"), JSON.stringify({ ...valid(), edit: {} }));
    expect(() => loadManifest(own)).toThrow(UsageError);
    writeFileSync(join(own, "compat.json"), "{ nope");
    expect(() => loadManifest(own)).toThrow(/not valid JSON/);
  });

  it("the demo app's generated manifest matches where its headings are", () => {
    const m = generateManifest(join(PRODUCT, "examples", "ledgerly"));
    expect(validateManifest(m)).toEqual([]);
    const customer = m.elements.find((el) => el.selector === 'th:text-is("Customer")');
    const { file, line, column } = parseSource(customer.source);
    expect(file).toBe("src/billing/InvoiceTable.tsx");
    const lines = readFileSync(join(PRODUCT, "examples", "ledgerly", file), "utf8").split("\n");
    expect(lines[line - 1].slice(column - 1)).toMatch(/^<th scope="col">Customer<\/th>/);
  });
});

describe("scoring", () => {
  it("compareSource: exact, line, file, none", () => {
    expect(compareSource("src/A.tsx:4:7", "src/A.tsx:4:7")).toBe("exact");
    expect(compareSource("src/A.tsx:4:7", "src/A.tsx:4:9")).toBe("line");
    expect(compareSource("src/A.tsx:4:7", "src/A.tsx:5:7")).toBe("file");
    expect(compareSource("src/A.tsx:4:7", "src/B.tsx:4:7")).toBe("none");
    expect(compareSource("src/A.tsx:4:7", null)).toBe("none");
  });

  const entries = [
    { id: "a", expected: "src/A.tsx:4:7", located: "src/A.tsx:4:7", rendered: true, optional: false },
    { id: "b", expected: "src/A.tsx:5:7", located: "src/A.tsx:5:1", rendered: true, optional: true },
    { id: "c", expected: "src/A.tsx:6:7", located: null, rendered: false, optional: true },
    { id: "d", expected: "src/A.tsx:7:7", located: null, rendered: false, optional: false },
  ];

  it("an optional element that is not on the page is skipped; a required one is a miss", () => {
    const s = scoreSources(entries);
    expect(s).toMatchObject({ total: 3, exact: 1, lineOnly: 1, skipped: 1 });
    expect(s.accuracy).toBeCloseTo(1 / 3);
    expect(s.entries.map((e) => e.match)).toEqual(["exact", "line", "skipped", "none"]);
    expect(scoreSources([])).toMatchObject({ total: 0, accuracy: null });
  });

  it("an element this mode cannot locate (a Server Component's, #1530) is right when it selects nothing or its exact place (#1372), and wrong anywhere else", () => {
    const server = (located) => ({ id: "s", expected: "app/page.tsx:10:9", located, rendered: true, optional: false, refuse: true });
    const s = scoreSources([entries[0], server(null)]);
    expect(s).toMatchObject({ total: 2, exact: 1, refused: 1, accuracy: 1 });
    expect(s.entries.map((e) => e.match)).toEqual(["exact", "refused"]);
    expect(verdict({ firstSelectableMs: 1, sources: s, edit: { attempted: true, success: true }, error: null }, "pass")).toMatchObject({ outcome: "pass" });
    // Its own place: Next's dev server hands out the map that knows it.
    const found = scoreSources([entries[0], server("app/page.tsx:10:9")]);
    expect(found).toMatchObject({ total: 2, exact: 2, refused: 0, accuracy: 1 });
    // The right line but another column is still a wrong answer.
    const wrong = scoreSources([entries[0], server("app/page.tsx:10:5")]);
    expect(wrong.entries.map((e) => e.match)).toContain("wrong");
    expect(verdict({ firstSelectableMs: 1, sources: wrong, edit: { attempted: true, success: true }, error: null }, "pass")).toMatchObject({
      outcome: "fail",
      reasons: ["click-to-source 1/2 exact"],
    });
  });

  const good = {
    firstSelectableMs: 4200,
    sources: scoreSources(entries.slice(0, 1)),
    edit: { attempted: true, success: true, fileChanged: true, pageChanged: true },
    error: null,
  };

  it("verdict: pass, fail, expected-fail and unexpected-pass", () => {
    expect(verdict(good, "pass")).toEqual({ passed: true, outcome: "pass", ok: true, reasons: [] });
    expect(verdict(good, "fail")).toMatchObject({ outcome: "unexpected-pass", ok: false });
    const bad = {
      ...good,
      sources: scoreSources(entries),
      edit: { attempted: true, success: false, fileChanged: true, pageChanged: false, error: "the page does not show the new text" },
    };
    expect(verdict(bad, "pass")).toEqual({
      passed: false,
      outcome: "fail",
      ok: false,
      reasons: ["click-to-source 1/3 exact", "direct edit failed: the page does not show the new text"],
    });
    expect(verdict(bad, "fail")).toMatchObject({ outcome: "expected-fail", ok: true });
    const dead = {
      firstSelectableMs: null,
      sources: scoreSources([]),
      edit: { attempted: false, success: false },
      error: "inspa exited (code 1) before starting",
    };
    expect(verdict(dead, "pass").reasons).toEqual(["inspa exited (code 1) before starting"]);
    expect(verdict({ ...dead, error: null }, "pass").reasons).toEqual(["no element became selectable", "no element was scored", "direct edit failed"]);
  });

  it("verdict: a hydration error in the app frame fails a run that otherwise passes (#1630)", () => {
    const hydration = ["Warning: Expected server HTML to contain a matching <meta> in <head>."];
    expect(verdict({ ...good, hydration }, "pass")).toMatchObject({
      outcome: "fail",
      ok: false,
      reasons: [`the app frame logged 1 hydration error(s): ${hydration[0]}`],
    });
    expect(verdict({ ...good, hydration: [] }, "pass").outcome).toBe("pass");
    expect(HYDRATION_RE.test("Error: Hydration failed because the initial UI does not match what was rendered on the server.")).toBe(true);
    expect(HYDRATION_RE.test("Warning: Did not expect server HTML to contain a <div> in <html>.")).toBe(true);
    expect(HYDRATION_RE.test("Failed to load resource: 404")).toBe(false);
    // #1774: a module load that a navigation cancelled, in Firefox, of the overlay's `hydration.js`, is no hydration error.
    const cancelled =
      '[JavaScript Warning: "Loading failed for the module with source \u201chttp://127.0.0.1:36905/__inspa/overlay/hydration.js\u201d." {file: "http://127.0.0.1:36905/__inspa/client.js" line: 0}]';
    expect(HYDRATION_RE.test(cancelled)).toBe(true); // what the harness counted before
    expect(isHydrationError(cancelled)).toBe(false);
    expect(isHydrationError("Error: Hydration failed because the initial UI does not match what was rendered on the server.")).toBe(true);
    expect(isHydrationError("Warning: Expected server HTML to contain a matching <div> in <main> (at http://localhost:5173/src/App.tsx:3:4)")).toBe(true);
  });

  const result = (over = {}) => ({
    fixture: "vite-swc",
    mode: "plugin",
    via: "plugin",
    outcome: "pass",
    ok: true,
    ticket: null,
    reasons: [],
    timings: { install: "lockfile", installMs: 41_200, installCached: false, firstSelectableMs: 4234 },
    sources: scoreSources(entries.slice(0, 1)),
    edit: { attempted: true, success: true, fileChanged: true, pageChanged: true },
    ...over,
  });

  it("renders a table a person can read, and a report with each element", () => {
    const failing = result({
      mode: "zero-config",
      via: "proxy",
      outcome: "expected-fail",
      ticket: 1518,
      reasons: ["click-to-source 1/3 exact"],
      timings: { install: "lockfile", installMs: 0, installCached: true, firstSelectableMs: null },
      sources: scoreSources(entries),
      edit: { attempted: true, success: false, fileChanged: true, pageChanged: false },
    });
    expect(renderTable([result(), failing]).split("\n")).toEqual([
      "| Fixture  | Mode                | Install | First selectable | Click-to-source | Direct edit            | Outcome               |",
      "| -------- | ------------------- | ------- | ---------------- | --------------- | ---------------------- | --------------------- |",
      "| vite-swc | plugin (plugin)     | 41.2s   | 4.2s             | 1/1 (100%)      | yes                    | pass                  |",
      "| vite-swc | zero-config (proxy) | cached  | -                | 1/3 (33%)       | no (file yes, page no) | expected-fail (#1518) |",
    ]);
    const report = renderReport(failing);
    expect(report).toContain("- a: expected src/A.tsx:4:7 → exact");
    expect(report).toContain("- b: expected src/A.tsx:5:7 → LINE ONLY: located src/A.tsx:5:1");
    expect(report).toContain("- c: expected src/A.tsx:6:7 → not on the page (optional)");
    expect(report).toContain("- d: expected src/A.tsx:7:7 → MISS: located nothing");
    expect(report).toContain("expected-fail: click-to-source 1/3 exact");
    expect(renderTable([result({ timings: { install: "workspace", installMs: 0, installCached: true, firstSelectableMs: 900 } })])).toContain(
      "| workspace | 0.9s",
    );
  });

  it("report.mjs collects every result.json under a folder, sorted", () => {
    const dir = join(tmp, "results");
    for (const [name, mode] of [
      ["b", "plugin"],
      ["a", "zero-config"],
      ["a", "plugin"],
    ]) {
      mkdirSync(join(dir, name, mode), { recursive: true });
      writeFileSync(join(dir, name, mode, "result.json"), JSON.stringify(result({ fixture: name, mode })));
    }
    expect(collectResults(dir).map((r) => `${r.fixture}/${r.mode}`)).toEqual(["a/plugin", "a/zero-config", "b/plugin"]);
    expect(collectResults(join(tmp, "no-such"))).toEqual([]);
  });
});

describe("run.mjs arguments", () => {
  it("defaults to plugin mode", () => {
    expect(parseArgs(["examples/ledgerly"])).toEqual({
      fixture: "examples/ledgerly",
      mode: "plugin",
      browser: "chromium",
      stacks: null,
      out: null,
      timeoutMs: 180_000,
      headed: false,
      keep: false,
      printManifest: false,
    });
    expect(parseArgs(["--mode", "zero-config", "next-app", "--out", "o", "--timeout", "30", "--headed", "--keep"])).toMatchObject({
      fixture: "next-app",
      mode: "zero-config",
      out: "o",
      timeoutMs: 30_000,
      headed: true,
      keep: true,
    });
  });

  it("refuses what it does not know", () => {
    expect(() => parseArgs([])).toThrow(/usage: node scripts\/compat\/run.mjs <fixture>/);
    expect(() => parseArgs(["a", "--mode", "turbo"])).toThrow(/--mode must be plugin or zero-config/);
    expect(() => parseArgs(["a", "b"])).toThrow(/one fixture per run/);
    expect(() => parseArgs(["a", "--all"])).toThrow(UsageError);
    expect(() => parseArgs(["a", "--timeout"])).toThrow(/needs a value/);
  });

  it("takes the browser to run in (#1688)", () => {
    expect(parseArgs(["a", "--browser", "webkit"])).toMatchObject({ fixture: "a", browser: "webkit" });
    expect(parseArgs(["a", "--browser", "firefox", "--mode", "zero-config"])).toMatchObject({ browser: "firefox", mode: "zero-config" });
    expect(() => parseArgs(["a", "--browser", "safari"])).toThrow(/--browser must be one of chromium, firefox, webkit \(got "safari"\)/);
    expect(() => parseArgs(["a", "--browser"])).toThrow(/needs a value/);
  });

  it("can make Chromium print JavaScriptCore-shaped stacks, and only Chromium", () => {
    expect(parseArgs(["a", "--stacks", "javascriptcore"])).toMatchObject({ browser: "chromium", stacks: "javascriptcore" });
    expect(() => parseArgs(["a", "--stacks", "v8"])).toThrow(/--stacks takes javascriptcore/);
    expect(() => parseArgs(["a", "--stacks", "javascriptcore", "--browser", "webkit"])).toThrow(/does not go with --browser webkit/);
    expect(existsSync(JSC_STACKS)).toBe(true);
  });
});

describe("browsers (#1688)", () => {
  it("a fixture's outcome is required in Chromium unless its compat.json says where", () => {
    const m = valid();
    expect(isRequiredIn(m, "chromium")).toBe(true);
    expect(isRequiredIn(m, "webkit")).toBe(false);
    m.browsers = ["chromium", "webkit"];
    expect(validateManifest(m)).toEqual([]);
    expect(isRequiredIn(m, "webkit")).toBe(true);
    expect(isRequiredIn(m, "firefox")).toBe(false);
  });

  it("refuses a browsers list that is empty, repeats or names a browser it cannot drive", () => {
    for (const browsers of [[], ["chromium", "chromium"], ["safari"], "webkit"]) {
      expect(validateManifest({ ...valid(), browsers })).toEqual(["browsers must be a list, without repeats, of chromium, firefox, webkit"]);
    }
  });

  it("the table names a browser other than Chromium, and says when its outcome is not required", () => {
    const row = (over) =>
      tableRow({
        fixture: "f",
        mode: "zero-config",
        via: "proxy",
        outcome: "pass",
        ok: true,
        ticket: null,
        reasons: [],
        timings: { install: "lockfile", installMs: 0, installCached: true, firstSelectableMs: 1000 },
        sources: scoreSources([]),
        edit: { attempted: false },
        ...over,
      })[1];
    expect(row({})).toBe("zero-config (proxy)"); // a result from before the option
    expect(row({ browser: "chromium", required: true })).toBe("zero-config (proxy)");
    expect(row({ browser: "webkit", required: true })).toBe("zero-config (proxy), webkit");
    expect(row({ browser: "firefox", required: false })).toBe("zero-config (proxy), firefox (not required)");
    expect(row({ browser: "chromium", required: true, stacks: "javascriptcore" })).toBe("zero-config (proxy), javascriptcore-shaped stacks");
  });

  it("a browser that does not start says how to set it up, with the system libraries WebKit needs on Linux", () => {
    const webkit = launchHelp(
      "webkit",
      new Error("browserType.launch: \nHost system is missing dependencies to run browsers.\nMissing libraries: libgtk-4.so.1"),
    );
    expect(webkit).toMatch(/^could not start webkit \(browserType\.launch: Host system is missing dependencies to run browsers\.\)/);
    expect(webkit).toContain("npx playwright install webkit");
    expect(webkit).toContain("npx playwright install-deps webkit");
    // As Playwright really prints it: a box.
    const boxed = launchHelp(
      "webkit",
      new Error(
        "browserType.launch: \n╔══════════════════╗\n║ Host system is missing dependencies to run browsers. ║\n║ Missing libraries: ║\n╚══════════════════╝",
      ),
    );
    expect(boxed).toMatch(/^could not start webkit \(browserType\.launch: Host system is missing dependencies to run browsers\.\)/);
    const firefox = launchHelp("firefox", new Error("Executable doesn't exist"));
    expect(firefox).toContain("npx playwright install firefox");
    expect(firefox).not.toContain("install-deps");
  });

  it("the fixtures that must work in the desktop app's engine say so", () => {
    for (const name of ["vite-react19", "vite-react19-data-router", "next-app-client"]) {
      const { manifest } = loadManifest(join(FIXTURES, name));
      expect([name, isRequiredIn(manifest, "webkit"), isRequiredIn(manifest, "chromium")]).toEqual([name, true, true]);
    }
  });
});

describe("working copies, the install cache and the lock", () => {
  const lock = (name) =>
    `${JSON.stringify({ name, version: "1.0.0", lockfileVersion: 3, requires: true, packages: { "": { name, version: "1.0.0" } } }, null, 2)}\n`;

  it("the cache key follows the lockfile, Node's major and the platform", () => {
    const rt = { node: "22.4.0", platform: "darwin", arch: "arm64" };
    const key = cacheKey("next-app", "lock-a", rt);
    expect(key).toMatch(/^next-app-[0-9a-f]{12}$/);
    expect(cacheKey("next-app", "lock-a", { ...rt, node: "22.9.1" })).toBe(key);
    expect(cacheKey("next-app", "lock-b", rt)).not.toBe(key);
    expect(cacheKey("next-app", "lock-a", { ...rt, node: "24.0.0" })).not.toBe(key);
    expect(cacheKey("next-app", "lock-a", { ...rt, platform: "linux" })).not.toBe(key);
  });

  it("cleanEnv drops what `npm run` says about this workspace", () => {
    const env = cleanEnv(
      { INSPA_AGENT: "fake" },
      { PATH: "/bin", npm_package_name: "inspa-monorepo", npm_config_local_prefix: "/repo", INIT_CWD: "/repo", npm_config_registry: "https://r" },
    );
    expect(env).toEqual({ PATH: "/bin", npm_config_registry: "https://r", INSPA_AGENT: "fake" });
  });

  it("a lockfile fixture is installed once, then only its sources are replaced", () => {
    const fixture = join(tmp, "fixtures", "tiny");
    const root = join(tmp, "cache");
    mkdirSync(join(fixture, "src"), { recursive: true });
    mkdirSync(join(fixture, "node_modules", "stray"), { recursive: true });
    writeFileSync(join(fixture, "package.json"), `${JSON.stringify({ name: "tiny", version: "1.0.0", private: true })}\n`);
    writeFileSync(join(fixture, "package-lock.json"), lock("tiny"));
    writeFileSync(join(fixture, "src", "App.jsx"), "export const App = () => <h1>Tiny</h1>;\n");
    writeFileSync(join(fixture, "vite.config.plugin.js"), "export default 'plugin';\n");
    expect(installKind(fixture)).toBe("lockfile");
    expect(installKind(fixture, { install: "workspace" })).toBe("workspace");
    expect(installKind(join(fixture, "src"))).toBe("workspace");

    mkdirSync(join(root, "tiny-000000000000"), { recursive: true }); // an install of an older lockfile
    mkdirSync(join(root, "tiny-other-000000000000"), { recursive: true }); // another fixture's
    const first = prepareLockfileFixture(fixture, "tiny", { root });
    expect(first.installCached).toBe(false);
    expect(first.workDir).toBe(join(root, cacheKey("tiny", lock("tiny"))));
    expect(readdirSync(root).sort()).toEqual([cacheKey("tiny", lock("tiny")), "tiny-other-000000000000"].sort());
    expect(existsSync(join(first.workDir, "node_modules", "stray"))).toBe(false); // the fixture's own node_modules is not copied

    // What a run leaves behind: an edited source, a file of its own, a linked package.
    writeFileSync(join(first.workDir, "src", "App.jsx"), "edited\n");
    writeFileSync(join(first.workDir, "left-over.txt"), "x");
    const pkg = join(tmp, "pkg");
    mkdirSync(pkg);
    writeFileSync(join(pkg, "index.js"), "export default 1;\n");
    const spec = { mode: "plugin", link: ["@inspa/vite-plugin"], files: { "vite.config.js": "vite.config.plugin.js" } };
    applyMode(first.workDir, spec, new Map([["@inspa/vite-plugin", pkg]]));
    expect(readFileSync(join(first.workDir, "vite.config.js"), "utf8")).toBe("export default 'plugin';\n");
    expect(readFileSync(join(first.workDir, "node_modules", "@inspa", "vite-plugin", "index.js"), "utf8")).toBe("export default 1;\n");
    expect(() => applyMode(first.workDir, { mode: "plugin", link: ["left-pad"], files: {} }, new Map())).toThrow(/not a package of this repo/);
    expect(() => applyMode(first.workDir, { mode: "plugin", link: [], files: { a: "missing.js" } }, new Map())).toThrow(/is not in the fixture/);
    unlinkMode(first.workDir, spec);
    expect(existsSync(join(first.workDir, "node_modules", "@inspa", "vite-plugin"))).toBe(false);
    expect(existsSync(join(pkg, "index.js"))).toBe(true); // the link went, not the package

    // `copy`: a real folder with package.json and the package's `files`, as a registry install leaves it.
    const built = join(tmp, "built");
    mkdirSync(join(built, "dist"), { recursive: true });
    mkdirSync(join(built, "src"));
    writeFileSync(join(built, "package.json"), JSON.stringify({ name: "@inspa/next", files: ["dist"] }));
    writeFileSync(join(built, "dist", "index.js"), "export default 2;\n");
    writeFileSync(join(built, "src", "index.ts"), "export default 2;\n");
    // Its dependencies come with it: a workspace one as a copy, another one as a link to this repo's install.
    const dep = join(tmp, "dep");
    mkdirSync(join(dep, "dist"), { recursive: true });
    writeFileSync(join(dep, "package.json"), JSON.stringify({ name: "@inspa/vite-plugin", dependencies: { "third-party": "1", "apps-own": "1" } }));
    writeFileSync(join(dep, "dist", "index.js"), "export default 3;\n");
    for (const name of ["third-party", "apps-own"]) {
      mkdirSync(join(dep, "node_modules", name), { recursive: true });
      writeFileSync(join(dep, "node_modules", name, "package.json"), JSON.stringify({ name, version: "1.0.0" }));
    }
    mkdirSync(join(first.workDir, "node_modules", "apps-own"), { recursive: true }); // the app installed this one itself
    // A "!dist/**/*.map" entry, as the real package.json has (#1666), only leaves files out: not a folder to copy.
    writeFileSync(
      join(built, "package.json"),
      JSON.stringify({ name: "@inspa/next", files: ["dist", "!dist/**/*.map"], dependencies: { "@inspa/vite-plugin": "0.0.0" } }),
    );
    const copyPackages = new Map([
      ["@inspa/next", built],
      ["@inspa/vite-plugin", dep],
    ]);
    const copySpec = { mode: "plugin", link: [], copy: ["@inspa/next"], files: {} };
    applyMode(first.workDir, copySpec, copyPackages);
    const modules = join(first.workDir, "node_modules");
    expect(lstatSync(join(modules, "@inspa", "vite-plugin")).isSymbolicLink()).toBe(false);
    expect(readFileSync(join(modules, "@inspa", "vite-plugin", "dist", "index.js"), "utf8")).toBe("export default 3;\n");
    expect(lstatSync(join(modules, "third-party")).isSymbolicLink()).toBe(true);
    expect(lstatSync(join(modules, "apps-own")).isSymbolicLink()).toBe(false);
    const copied = join(first.workDir, "node_modules", "@inspa", "next");
    expect(lstatSync(copied).isSymbolicLink()).toBe(false);
    expect(readFileSync(join(copied, "dist", "index.js"), "utf8")).toBe("export default 2;\n");
    expect(existsSync(join(copied, "package.json"))).toBe(true);
    expect(existsSync(join(copied, "src"))).toBe(false); // only what the package publishes
    unlinkMode(first.workDir, copySpec, copyPackages);
    expect(existsSync(copied)).toBe(false);
    expect(existsSync(join(modules, "@inspa", "vite-plugin"))).toBe(false);
    expect(existsSync(join(modules, "third-party"))).toBe(false);
    expect(existsSync(join(modules, "apps-own"))).toBe(true); // the app's own install stays
    expect(existsSync(join(dep, "node_modules", "third-party", "package.json"))).toBe(true); // the link went, not its target
    rmSync(join(built, "dist"), { recursive: true });
    expect(() => applyMode(first.workDir, copySpec, copyPackages)).toThrow(/has no dist/);
    unlinkMode(first.workDir, copySpec, copyPackages);
    rmSync(join(modules, "apps-own"), { recursive: true });
    expect(existsSync(join(built, "package.json"))).toBe(true);

    const second = prepareLockfileFixture(fixture, "tiny", { root, npm: "no-such-npm-binary" }); // cached: npm is not run
    expect(second).toEqual({ workDir: first.workDir, installMs: 0, installCached: true });
    expect(readFileSync(join(second.workDir, "src", "App.jsx"), "utf8")).toContain("<h1>Tiny</h1>");
    expect(existsSync(join(second.workDir, "left-over.txt"))).toBe(false);
    expect(existsSync(join(second.workDir, "vite.config.js"))).toBe(false);

    rmSync(join(fixture, "package-lock.json"));
    expect(() => prepareLockfileFixture(fixture, "tiny", { root })).toThrow(/needs its own package.json and package-lock.json/);
  });

  it("copy reads a package's `files` as npm does: a negated entry leaves files out, it is never a path to copy (#1699)", () => {
    // What the repo's own packages declare since the publishing prep: the build output without its source maps.
    const pkg = join(tmp, "published");
    mkdirSync(join(pkg, "dist", "client"), { recursive: true });
    mkdirSync(join(pkg, "dist", "internal"));
    mkdirSync(join(pkg, "maps"));
    writeFileSync(
      join(pkg, "package.json"),
      JSON.stringify({ name: "@inspa/next", files: ["dist", "!dist/**/*.map", "!dist/internal", "maps", "!maps/notes.txt"] }),
    );
    for (const file of [
      "dist/index.js",
      "dist/index.js.map",
      "dist/client/overlay.js",
      "dist/client/overlay.js.map",
      "dist/internal/debug.js",
      "maps/keep.txt",
      "maps/notes.txt",
    ])
      writeFileSync(join(pkg, file), "x\n");
    const app = join(tmp, "published-app");
    mkdirSync(join(app, "node_modules"), { recursive: true });
    const spec = { mode: "plugin", link: [], copy: ["@inspa/next"], files: {} };
    const packages = new Map([["@inspa/next", pkg]]);
    applyMode(app, spec, packages);
    const copied = join(app, "node_modules", "@inspa", "next");
    const there = (file) => existsSync(join(copied, file));
    expect(["dist/index.js", "dist/client/overlay.js", "maps/keep.txt", "package.json"].filter((f) => !there(f))).toEqual([]);
    expect(["dist/index.js.map", "dist/client/overlay.js.map", "dist/internal", "maps/notes.txt", "!dist"].filter(there)).toEqual([]);
    unlinkMode(app, spec, packages);
    expect(existsSync(copied)).toBe(false);

    // A real entry that is missing still says so, by its own name.
    rmSync(join(pkg, "maps"), { recursive: true });
    expect(() => applyMode(app, spec, packages)).toThrow(/has no maps\//);
    unlinkMode(app, spec, packages);

    // The default when a package declares no `files`, and the two negated forms.
    expect(publishedFiles(undefined).include).toEqual(["dist"]);
    const { include, excluded } = publishedFiles(["./dist/", "README.md", "!dist/**/*.map", "!dist/internal"]);
    expect(include).toEqual(["dist", "README.md"]);
    expect(["dist/a.js.map", "dist/deep/er/b.map", "dist/internal", "dist/internal/x.js"].filter((f) => !excluded(f))).toEqual([]);
    expect(["dist/a.js", "dist/map.js", "dist/internals.js", "other/a.map", "README.md"].filter(excluded)).toEqual([]);
    // A pattern it does not read is an error that names it, never a silent "copy everything" or "copy nothing".
    for (const entry of ["dist/*.js", "!dist/**/*.{map,ts}", "!**", "../outside", "/abs", "!"])
      expect(() => publishedFiles(["dist", entry], "copy"), entry).toThrow(/does not read/);
  });

  it("resolveFixture takes a path or a name under the fixtures folder", () => {
    const fixtures = join(tmp, "named");
    mkdirSync(join(fixtures, "next-app"), { recursive: true });
    writeFileSync(join(fixtures, "next-app", "package.json"), "{}");
    expect(resolveFixture("next-app", { cwd: tmp, product: tmp, fixtures })).toBe(join(fixtures, "next-app"));
    expect(resolveFixture(join(fixtures, "next-app"), { cwd: "/", product: tmp, fixtures })).toBe(join(fixtures, "next-app"));
    expect(resolveFixture("examples/ledgerly")).toBe(join(PRODUCT, "examples", "ledgerly"));
    expect(() => resolveFixture("nope", { cwd: tmp, product: tmp, fixtures })).toThrow(/no fixture at "nope"/);
  });

  it("snapshotFiles and changedFiles see what an edit wrote", () => {
    const dir = join(tmp, "snap");
    mkdirSync(join(dir, "src"), { recursive: true });
    mkdirSync(join(dir, "node_modules"), { recursive: true });
    writeFileSync(join(dir, "src", "A.tsx"), "a");
    writeFileSync(join(dir, "src", "B.tsx"), "b");
    writeFileSync(join(dir, "node_modules", "x.js"), "x");
    const before = snapshotFiles(dir);
    expect([...before.keys()].sort()).toEqual(["src/A.tsx", "src/B.tsx"]);
    writeFileSync(join(dir, "src", "B.tsx"), "b2");
    writeFileSync(join(dir, "src", "C.json"), "{}");
    expect(changedFiles(before, snapshotFiles(dir))).toEqual(["src/B.tsx", "src/C.json"]);
  });

  it("one run at a time: the lock waits for a live holder and takes over a dead one", async () => {
    const root = join(tmp, "lock");
    const release = await acquireLock({ root });
    expect(JSON.parse(readFileSync(join(root, "run.lock"), "utf8")).pid).toBe(process.pid);
    await expect(acquireLock({ root, waitMs: 0, pollMs: 1 })).rejects.toThrow(/still holds/);
    const waited = [];
    const second = acquireLock({ root, waitMs: 5000, pollMs: 10, log: (line) => waited.push(line) });
    await new Promise((r) => setTimeout(r, 50));
    release();
    const releaseSecond = await second;
    expect(waited).toHaveLength(1);
    expect(waited[0]).toMatch(/one fixture at a time/);
    releaseSecond();
    expect(existsSync(join(root, "run.lock"))).toBe(false);

    writeFileSync(join(root, "run.lock"), JSON.stringify({ pid: 999_999_999 }));
    const takenOver = await acquireLock({ root, waitMs: 0, isAlive: () => false });
    expect(JSON.parse(readFileSync(join(root, "run.lock"), "utf8")).pid).toBe(process.pid);
    takenOver();
  });
});

describe("the fixtures folder (scripts/compat/test/fixtures)", () => {
  const names = existsSync(FIXTURES)
    ? readdirSync(FIXTURES, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith("."))
        .map((e) => e.name)
    : [];
  const filesOf = (dir) =>
    readdirSync(dir, { withFileTypes: true, recursive: true })
      .filter((e) => e.isFile() && !e.parentPath.split(/[\\/]/).includes("node_modules"))
      .map((e) => e.name);

  it("is outside the npm workspaces and inside a path eslint ignores", () => {
    const pkg = JSON.parse(readFileSync(join(PRODUCT, "package.json"), "utf8"));
    expect(pkg.workspaces.some((w) => w.startsWith("scripts"))).toBe(false);
    expect(FIXTURES.split(/[\\/]/).slice(-2)).toEqual(["test", "fixtures"]);
    expect(readFileSync(join(PRODUCT, "eslint.config.js"), "utf8")).toContain('"**/test/fixtures/**"');
  });

  it("every fixture has its own lockfile and a valid compat.json named after its folder, and no test files", () => {
    for (const name of names) {
      const dir = join(FIXTURES, name);
      expect(existsSync(join(dir, "package-lock.json")), `${name}/package-lock.json`).toBe(true);
      const manifest = JSON.parse(readFileSync(join(dir, "compat.json"), "utf8"));
      expect(validateManifest(manifest), `${name}/compat.json`).toEqual([]);
      expect(manifest.name).toBe(name);
      expect(
        filesOf(dir).filter((f) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(f)),
        `${name}: test files`,
      ).toEqual([]);
    }
  });
});

describe("preview builds (#1666)", () => {
  it("builds with only the scenario's host variables, never this shell's", () => {
    const env = buildEnv(
      { NETLIFY: "true", CONTEXT: "deploy-preview" },
      { PATH: "/bin", VERCEL: "1", VERCEL_ENV: "preview", INSPA_PREVIEW: "1", INPLACE_PREVIEW: "1", NODE_ENV: "test", INSPA_PREVIEW_LOGGED: "1" },
    ); // respa-rename: keep
    expect(env).toMatchObject({ PATH: "/bin", NETLIFY: "true", CONTEXT: "deploy-preview" });
    for (const k of ["VERCEL", "VERCEL_ENV", "INSPA_PREVIEW", "INPLACE_PREVIEW", "NODE_ENV", "INSPA_PREVIEW_LOGGED"]) expect(env[k]).toBeUndefined(); // respa-rename: keep
  });

  it("checks that hosts' preview builds stay plain and INSPA_PREVIEW=1 turns it on (https://inspa.app/docs/no-project-hosting.html)", () => {
    const names = SCENARIOS.map((s) => `${s.name}:${s.preview}`);
    expect(names).toEqual(expect.arrayContaining(["Vercel preview:false", "Netlify deploy-preview:false", "INSPA_PREVIEW=1:true"]));
  });

  it("reads the markers from the output", () => {
    const dir = join(tmp, "preview-out");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "a.js"), 'x("inspa:select")');
    writeFileSync(join(dir, "index.html"), '<div data-inspa-src="src/App.tsx:1:1"></div>');
    const seen = inspect({ all: [join(dir, "a.js"), join(dir, "index.html")], client: [join(dir, "a.js")] }, "/abs/project");
    expect(seen).toMatchObject({ stamped: true, overlay: true, leaksRoot: false });
    writeFileSync(join(dir, "a.js"), 'x("/abs/project/src")');
    expect(inspect({ all: [join(dir, "a.js")], client: [join(dir, "a.js")] }, "/abs/project")).toMatchObject({
      stamped: false,
      overlay: false,
      leaksRoot: true,
    });
  });
});
