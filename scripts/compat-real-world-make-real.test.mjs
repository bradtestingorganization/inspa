// Unit tests of the real-world apps' Make it real stage (CP-6, #1735): lib/real-world-make-real.mjs and its wiring in
// matrix.mjs / real-world-run.mjs. No browser, no inspa and no network: the process, the HTTP API and the render are
// faked; the checkout is a temp folder.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { parseArgs, realWorldMain } from "./compat/matrix.mjs";
import {
  DRAFT_FILE,
  DRAFT_NAME,
  driveMakeReal,
  isNoRouter,
  judgeMakeReal,
  lineDelta,
  MAKE_REAL_HEADING,
  MAKE_REAL_ROUTE,
  makeRealCell,
  placeRecordedDraft,
  RECORDED_DRAFT,
  runMakeReal,
  SCREEN_NAME,
} from "./compat/lib/real-world-make-real.mjs";
import { bugTitle, failureKind, owningLane, realWorldBugs, renderRealWorldReport } from "./compat/lib/real-world-run.mjs";

const tmp = mkdtempSync(join(tmpdir(), "compat-real-world-make-real-test-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const fresh = (files = {}) => {
  const dir = join(tmp, `d${n++}`);
  mkdirSync(dir, { recursive: true });
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(join(dir, file, ".."), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  return dir;
};

const ROUTER = 'import { Route } from "react-router-dom";\nexport const routes = [\n  { path: "/", element: <Home /> },\n];\n';
const FILES = {
  "src/routes.tsx": ROUTER,
  "src/Home.tsx": "export default function Home() { return <h1>Home</h1>; }\n",
};
const seg = MAKE_REAL_ROUTE.slice(1);

const PAGE = `src/pages/${seg}.tsx`;

/** A fake Inspa API over `dir`: make-page writes a page and one router entry; undo takes both back. */
function fakeApi(dir, { makePage } = {}) {
  const calls = [];
  const bodies = [];
  const json = (status, body) => ({ status, json: async () => body });
  const fetchFn = async (url, init) => {
    const path = new URL(url).pathname;
    calls.push(`${init.method} ${path}`);
    if (init.body) bodies.push(JSON.parse(init.body));
    if (path === "/api/drafts/make-page") {
      if (makePage) return makePage(dir);
      mkdirSync(join(dir, "src/pages"), { recursive: true });
      writeFileSync(join(dir, PAGE), `export default function P() { return <h1>${MAKE_REAL_HEADING}</h1>; }\n`);
      writeFileSync(join(dir, "src/routes.tsx"), ROUTER.replace("];", `  { path: "${MAKE_REAL_ROUTE}", element: <Nightly /> },\n];`));
      return json(200, {
        ok: true,
        route: MAKE_REAL_ROUTE,
        file: PAGE,
        component: "InspaNightlyCp6",
        router: "react-router-objects",
        routerFile: "src/routes.tsx",
        files: [PAGE, "src/routes.tsx"],
        step: 2,
      });
    }
    if (path === "/api/undo") {
      rmSync(join(dir, PAGE), { force: true });
      rmSync(join(dir, `src/routes/${seg}.tsx`), { force: true });
      writeFileSync(join(dir, "src/routes.tsx"), ROUTER);
      return json(200, { ok: true });
    }
    return json(404, { ok: false });
  };
  return { fetchFn, calls, bodies };
}

const good = () => ({
  error: null,
  file: PAGE,
  routerFile: "src/routes.tsx",
  newFiles: [PAGE],
  changed: [
    {
      file: "src/routes.tsx",
      added: [`{ path: "${MAKE_REAL_ROUTE}", element: <Nightly /> },`],
      removed: [],
    },
  ],
  rendered: true,
  undoneFiles: [],
});
/** A file router's reply: the page is the route, no routerFile. */
const fileRouter = () => ({ ...good(), routerFile: undefined, changed: [] });

describe("judgeMakeReal", () => {
  it("passes a page, one router entry, the heading rendered and one undo", () => {
    expect(judgeMakeReal(good())).toEqual({
      ok: true,
      na: false,
      infra: false,
      error: null,
    });
  });
  it("passes a file router (routerFile absent): the page and no other file", () => {
    expect(judgeMakeReal(fileRouter()).ok).toBe(true);
  });
  it("routerFile absent: any other changed file is red, even a one-line one", () => {
    expect(judgeMakeReal({ ...fileRouter(), changed: good().changed }).error).toBe("(b) a file router, yet src/routes.tsx changed (expected the page only)");
  });
  it("routerFile present: that file must change, by one entry, and no other", () => {
    expect(judgeMakeReal({ ...good(), changed: [] }).error).toBe("(b) the reply named src/routes.tsx, but it did not change");
    expect(judgeMakeReal({ ...good(), routerFile: "app/routes.ts" }).error).toBe("(b) changed src/routes.tsx, expected app/routes.ts only");
  });
  it("routerFile a generated route tree (TanStack, no plugin): its unions and children extended with the route are one entry", () => {
    const tree = "src/routeTree.gen.ts";
    const before = [
      "import { Route as rootRoute } from './routes/__root'",
      "import { Route as IndexRoute } from './routes/index'",
      "  fullPaths: '/' | '/invoices'",
      "const rootRouteChildren = { IndexRoute, InvoicesRoute }",
    ].join("\n");
    const after = [
      "import { Route as rootRoute } from './routes/__root'",
      "import { Route as IndexRoute } from './routes/index'",
      `import { Route as InspaNightlyCp6Route } from './routes/${seg}'`,
      `  fullPaths: '/' | '/invoices' | '/${seg}'`,
      "const rootRouteChildren = { IndexRoute, InvoicesRoute, InspaNightlyCp6Route }",
    ].join("\n");
    const page = `src/routes/${seg}.tsx`;
    const seen = {
      ...good(),
      file: page,
      newFiles: [page],
      component: "InspaNightlyCp6",
      routerFile: tree,
      changed: [{ file: tree, ...lineDelta(before, after) }],
    };
    expect(judgeMakeReal(seen)).toMatchObject({ ok: true });
    const rewrite = { ...seen, changed: [{ file: tree, ...lineDelta(before, `${after.replace("IndexRoute, ", "")}\n`.replace("'/' | ", "")) }] };
    expect(judgeMakeReal(rewrite).error).toMatch(/^\(b\) src\/routeTree.gen.ts changed by more than one entry/);
  });
  it("(a) the new file must be the page the reply named", () => {
    expect(judgeMakeReal({ ...good(), file: "src/pages/other.tsx" }).error).toBe(`(a) made ${PAGE}, but the reply named src/pages/other.tsx`);
  });
  it("is n/a, never red, when the app has no router inspa can wire", () => {
    const v = judgeMakeReal({ noRouter: true });
    expect(v).toMatchObject({ ok: true, na: true });
    expect(makeRealCell(v)).toBe("n/a (no router)");
  });
  it("fails (a) no page, (b) a rewrite or a stray file, (c) no heading, (d) undo left files", () => {
    expect(judgeMakeReal({ ...good(), newFiles: [] }).error).toBe(`(a) no page file was made (the reply named ${PAGE})`);
    expect(
      judgeMakeReal({
        ...good(),
        changed: [...good().changed, { file: "src/App.tsx", added: ["x"], removed: [] }],
      }).error,
    ).toBe("(b) changed src/App.tsx, expected src/routes.tsx only");
    expect(
      judgeMakeReal({
        ...good(),
        changed: [
          {
            file: "src/routes.tsx",
            added: [`"${MAKE_REAL_ROUTE}"`],
            removed: ["a", "b"],
          },
        ],
      }).error,
    ).toMatch(/more than one entry/);
    expect(
      judgeMakeReal({
        ...good(),
        changed: [{ file: "src/routes.tsx", added: ["x"], removed: [] }],
      }).error,
    ).toMatch(/names no/);
    expect(judgeMakeReal({ ...good(), rendered: false }).error).toMatch(/^\(c\)/);
    expect(judgeMakeReal({ ...good(), undoneFiles: ["src/routes.tsx"] }).error).toBe("(d) one undo left src/routes.tsx changed");
  });
  it("keeps infra apart from product reds in the cell", () => {
    expect(makeRealCell(judgeMakeReal({ error: "inspa did not start: boom", infra: true }))).toBe("infra: inspa did not start: boom");
    expect(makeRealCell(judgeMakeReal({ ...good(), rendered: false }))).toMatch(/^\*\*fail\*\*: \(c\)/);
  });
  it("reads the product's no-router refusal by reason or by sentence", () => {
    expect(isNoRouter(422, { reason: "no-router" })).toBe(true);
    expect(
      isNoRouter(409, {
        error: "This app has no router config inspa can read (its pages are switched by hand), so the page wasn't made",
      }),
    ).toBe(true);
    expect(isNoRouter(500, { error: "Something went wrong" })).toBe(false);
    expect(isNoRouter(200, { reason: "no-router" })).toBe(false);
  });
  it("counts the lines a router change added and removed", () => {
    expect(lineDelta("a\nb\n", "a\nc\nb\n")).toEqual({
      added: ["c"],
      removed: [],
    });
    expect(lineDelta("a\nb\n", "x\n")).toEqual({
      added: ["x"],
      removed: ["a", "b"],
    });
  });
});

describe("driveMakeReal", () => {
  it("makes the recorded draft real with the editor's make-page, renders the route, undoes once and sees every file back", async () => {
    const dir = fresh(FILES);
    const { fetchFn, calls, bodies } = fakeApi(dir);
    const rendered = [];
    const seen = await driveMakeReal({
      url: "http://127.0.0.1:1/",
      devUrl: "http://127.0.0.1:2/",
      appDir: dir,
      fetchFn,
      render: async (u) => (rendered.push(u), true),
    });
    expect(calls).toEqual(["POST /api/drafts/make-page", "POST /api/undo"]);
    expect(bodies[0]).toEqual({ name: SCREEN_NAME, route: MAKE_REAL_ROUTE, draft: DRAFT_NAME });
    expect(seen).toMatchObject({ file: PAGE, routerFile: "src/routes.tsx" });
    expect(rendered).toEqual([`http://127.0.0.1:2${MAKE_REAL_ROUTE}`]);
    expect(seen.newFiles).toEqual([PAGE]);
    expect(seen.changed).toEqual([
      {
        file: "src/routes.tsx",
        added: [`{ path: "${MAKE_REAL_ROUTE}", element: <Nightly /> },`],
        removed: [],
      },
    ]);
    expect(seen.undoneFiles).toEqual([]);
    expect(judgeMakeReal(seen).ok).toBe(true);
  });
  it("leaves a generated route tree out of the router-file check", async () => {
    const dir = fresh({ ...FILES, "src/routeTree.gen.ts": "// gen\n" });
    const { fetchFn } = fakeApi(dir, {
      makePage: (d) => {
        mkdirSync(join(d, "src/routes"), { recursive: true });
        writeFileSync(join(d, `src/routes/${seg}.tsx`), "x\n");
        writeFileSync(join(d, "src/routeTree.gen.ts"), "// gen\n// more\n");
        return {
          status: 200,
          json: async () => ({ ok: true, route: MAKE_REAL_ROUTE, file: `src/routes/${seg}.tsx`, router: "tanstack-file", files: [`src/routes/${seg}.tsx`] }),
        };
      },
    });
    const seen = await driveMakeReal({
      url: "http://h/",
      devUrl: "http://d/",
      appDir: dir,
      fetchFn,
      render: async () => true,
    });
    expect(seen.changed).toEqual([]);
    expect(seen.newFiles).toEqual([`src/routes/${seg}.tsx`]);
    expect(seen.routerFile).toBeUndefined();
    expect(judgeMakeReal(seen).ok).toBe(true);
  });
  it("keeps a generated route tree in when the reply names it as the router file", async () => {
    const dir = fresh({ ...FILES, "src/routeTree.gen.ts": "// gen\n" });
    const { fetchFn } = fakeApi(dir, {
      makePage: (d) => {
        mkdirSync(join(d, "src/routes"), { recursive: true });
        writeFileSync(join(d, `src/routes/${seg}.tsx`), "x\n");
        writeFileSync(join(d, "src/routeTree.gen.ts"), `// gen\nimport './routes/${seg}'\n`);
        const files = [`src/routes/${seg}.tsx`, "src/routeTree.gen.ts"];
        return { status: 200, json: async () => ({ ok: true, route: MAKE_REAL_ROUTE, file: files[0], routerFile: files[1], files }) };
      },
    });
    const seen = await driveMakeReal({ url: "http://h/", devUrl: "http://d/", appDir: dir, fetchFn, render: async () => true });
    expect(seen.changed.map((c) => c.file)).toEqual(["src/routeTree.gen.ts"]);
    // The fake undo leaves the tree changed: the undo check reads it too.
    expect(seen.undoneFiles).toEqual(["src/routeTree.gen.ts"]);
  }, 20_000);
  it("stops at the no-router refusal without rendering or undoing", async () => {
    const dir = fresh(FILES);
    const { fetchFn, calls } = fakeApi(dir, {
      makePage: () => ({
        status: 422,
        json: async () => ({
          ok: false,
          reason: "no-router",
          error: "This app's routes aren't in a file inspa can edit, so the page wasn't made",
        }),
      }),
    });
    const render = vi.fn();
    const seen = await driveMakeReal({
      url: "http://h/",
      devUrl: "http://d/",
      appDir: dir,
      fetchFn,
      render,
    });
    expect(seen.noRouter).toBe(true);
    expect(render).not.toHaveBeenCalled();
    expect(calls).not.toContain("POST /api/undo");
  });
  it("reports any other refusal as the product's red", async () => {
    const dir = fresh(FILES);
    const { fetchFn } = fakeApi(dir, {
      makePage: () => ({
        status: 409,
        json: async () => ({ ok: false, reason: "taken", error: "That route is taken" }),
      }),
    });
    const seen = await driveMakeReal({
      url: "http://h/",
      devUrl: "http://d/",
      appDir: dir,
      fetchFn,
      render: async () => true,
    });
    expect(judgeMakeReal(seen)).toMatchObject({
      ok: false,
      infra: false,
      error: "make-page answered 409: That route is taken (taken)",
    });
  });
});

describe("runMakeReal", () => {
  it("starts Inspa on the dev server, always stops it and puts the checkout back, even when undo did not", async () => {
    const dir = fresh(FILES);
    const stop = vi.fn();
    const r = await runMakeReal({ name: "demo" }, dir, "http://127.0.0.1:5173", {
      start: async (cwd, { args }) => (expect(args).toEqual(["--url", "http://127.0.0.1:5173", "--proxy"]), { url: "http://127.0.0.1:9/", child: { pid: 1 } }),
      stop,
      drive: async ({ appDir }) => {
        writeFileSync(join(appDir, "src/routes.tsx"), "broken\n");
        return { ...good(), undoneFiles: ["src/routes.tsx"] };
      },
    });
    expect(r).toMatchObject({
      ok: false,
      error: "(d) one undo left src/routes.tsx changed",
    });
    expect(stop).toHaveBeenCalledOnce();
    expect(readFileSync(join(dir, "src/routes.tsx"), "utf8")).toBe(ROUTER);
  });
  it("puts the recorded drawn draft in the app for the run and takes it away after, leaving an inspa/ folder it found", async () => {
    const dir = fresh(FILES);
    let during;
    await runMakeReal({ name: "demo" }, dir, "http://d", {
      start: async () => ({ url: "http://127.0.0.1:9/", child: { pid: 1 } }),
      stop: vi.fn(),
      drive: async ({ appDir }) => ((during = readFileSync(join(appDir, DRAFT_FILE), "utf8")), good()),
    });
    expect(during).toBe(RECORDED_DRAFT);
    expect(during).toContain(MAKE_REAL_HEADING);
    expect(existsSync(join(dir, "inspa"))).toBe(false);
    const kept = fresh({ ...FILES, "inspa/canvas.json": "{}\n" });
    const remove = placeRecordedDraft(kept);
    expect(existsSync(join(kept, DRAFT_FILE))).toBe(true);
    remove();
    expect(existsSync(join(kept, "inspa/drafts"))).toBe(false);
    expect(readFileSync(join(kept, "inspa/canvas.json"), "utf8")).toBe("{}\n");
  });
  it("calls Inspa not starting infra", async () => {
    const r = await runMakeReal({ name: "demo" }, fresh(FILES), "http://d", {
      start: async () => {
        throw new Error("no port");
      },
      stop: vi.fn(),
    });
    expect(r).toMatchObject({
      ok: false,
      infra: true,
      error: "inspa did not start: no port",
    });
  });
  it("keeps Inspa's whole output when it exits before starting, so the reason is in make-real-inspa.log", async () => {
    const r = await runMakeReal({ name: "demo" }, fresh(FILES), "http://d", {
      start: async () => {
        throw new Error("inspa exited (code 1) before starting\ninspa: This workspace has 3 apps. Pass one with --app <name|path>");
      },
      stop: vi.fn(),
    });
    expect(r.error).toBe("inspa did not start: inspa exited (code 1) before starting");
    expect(r.log).toContain("Pass one with --app");
  });
  it("starts Inspa in the workspace app the dev server runs (inspaApp), with the draft there, and returns its log", async () => {
    const dir = fresh({
      "package.json": "{}\n",
      "excalidraw-app/package.json": "{}\n",
      ...Object.fromEntries(Object.entries(FILES).map(([f, t]) => [`excalidraw-app/${f}`, t])),
    });
    const app = join(dir, "excalidraw-app");
    let cwdSeen;
    let draftSeen;
    const r = await runMakeReal({ name: "demo", inspaApp: "excalidraw-app" }, dir, "http://d", {
      start: async (cwd) => ((cwdSeen = cwd), { url: "http://127.0.0.1:9/", child: { pid: 1 }, log: () => "Inspa is running at http://127.0.0.1:9/" }),
      stop: vi.fn(),
      drive: async ({ appDir }) => ((draftSeen = existsSync(join(appDir, DRAFT_FILE))), good()),
    });
    expect(cwdSeen).toBe(app);
    expect(draftSeen).toBe(true);
    expect(r).toMatchObject({ ok: true, log: "Inspa is running at http://127.0.0.1:9/" });
    expect(existsSync(join(app, "inspa"))).toBe(false);
    expect(existsSync(join(dir, "inspa"))).toBe(false);
  });
});

const record = (makeReal, extra = {}) => ({
  name: "demo",
  framework: "vite-react",
  repo: "https://example.invalid/demo",
  sha: "a".repeat(40),
  ok: makeReal.ok,
  error: makeReal.ok ? null : `make-real: ${makeReal.error}`,
  checkout: { ok: true },
  install: { ok: true, cached: true },
  dev: { ok: true, readyMs: 1000 },
  routes: [{ route: "/", ok: true }],
  canvas: null,
  prompts: null,
  makeReal: { ...makeReal, ms: 12_000 },
  ...extra,
});

describe("report and bugs", () => {
  it("files a product red in the drafts lane and an infra one in platform's", () => {
    const red = record(judgeMakeReal({ ...good(), rendered: false }));
    expect(failureKind(red)).toEqual({ kind: "product", stage: "make-real" });
    expect(owningLane(failureKind(red))).toBe("drafts");
    const infra = record(judgeMakeReal({ error: "inspa did not start: x", infra: true }));
    expect(failureKind(infra)).toEqual({ kind: "infra", stage: "make-real" });
    expect(owningLane(failureKind(infra))).toBe("platform");
    const bugs = realWorldBugs([red]);
    expect(bugs[0]).toMatchObject({
      app: "demo",
      lane: "drafts",
      stage: "make-real",
      title: "compat real-world: demo make it real failing on main",
    });
    expect(bugTitle("demo", "engine")).toBe("compat real-world: demo failing on main");
    expect(bugs[0].row).toContain("| Make it real |");
  });
  it("a Make it real red behind a canvas red still files its own drafts bug; an n/a or infra one does not", () => {
    const behind = record(judgeMakeReal({ ...good(), rendered: false }), { ok: false, error: "canvas: boom", canvas: { ok: false, error: "boom" } });
    expect(realWorldBugs([behind]).map((b) => [b.lane, b.stage, b.title])).toEqual([
      ["engine", "canvas", "compat real-world: demo failing on main"],
      ["drafts", "make-real", "compat real-world: demo make it real failing on main"],
    ]);
    const na = record(judgeMakeReal({ noRouter: true }), { ok: false, error: "canvas: boom", canvas: { ok: false, error: "boom" } });
    expect(realWorldBugs([na]).map((b) => b.lane)).toEqual(["engine"]);
  });
  it("has a Make it real column for every app: pass, n/a (no router) or the red, and a total with its time", () => {
    const report = renderRealWorldReport([
      record(judgeMakeReal(good())),
      record(judgeMakeReal({ noRouter: true }), { name: "excalidraw" }),
      record(judgeMakeReal({ ...good(), newFiles: [] }), { name: "red" }),
    ]);
    expect(report).toContain("| Canvas | Prompts | Make it real | Outcome |");
    expect(report).toContain("Make it real: 1/2 app(s) with a wireable router made a drawn screen a routed page (1 n/a: no router), in 36s in all.");
    expect(report).toMatch(/\| demo \|.*\| pass \(12s\) \| pass \|/);
    expect(report).toMatch(/\| excalidraw \|.*\| n\/a \(no router\) \(12s\) \| pass \|/);
    expect(report).toMatch(/\| red \|.*\| \*\*fail\*\*: \(a\) no page file was made .*\(12s\) \| \*\*fail\*\* \(product, make-real\)/);
  });
});

describe("matrix wiring", () => {
  const cfg = () => {
    const file = join(fresh(), "real-world.json");
    writeFileSync(
      file,
      JSON.stringify({
        schemaVersion: 1,
        apps: [
          {
            name: "plain",
            repo: "https://github.com/example/plain",
            sha: "b".repeat(40),
            licence: "MIT",
            framework: "vite-react",
            packageManager: "npm",
            lockfile: "package-lock.json",
            install: ["npm", "ci"],
            dev: ["npm", "run", "dev"],
            routes: ["/"],
            verified: false,
          },
        ],
      }),
    );
    return file;
  };
  const deps = (file, makeReal, extra = {}) => ({
    log: () => {},
    file,
    checkout: () => ({
      appDir: fresh(FILES),
      repoDir: tmp,
      cached: true,
      durationMs: 0,
    }),
    install: () => ({ ok: true, cached: true, ms: 0 }),
    start: async () => ({
      url: "http://127.0.0.1:5173",
      readyMs: 1000,
      child: null,
      log: () => "",
    }),
    stop: async () => {},
    probe: async () => [{ route: "/", ok: true, ms: 10 }],
    port: async () => 5173,
    lock: async () => () => {},
    handleSignals: false,
    makeReal,
    ...extra,
  });
  const run = async (args, d) => {
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const out = fresh();
    const code = await realWorldMain(parseArgs(["--real-world", "all", "--out", out, ...args]), d).finally(() => stdout.mockRestore());
    return {
      code,
      result: JSON.parse(readFileSync(join(out, "real-world", "plain", "result.json"), "utf8")),
    };
  };
  it("runs on an app with no canvas entry once its routes rendered, and n/a keeps it green", async () => {
    const makeReal = vi.fn(async () => ({
      ...judgeMakeReal({ noRouter: true }),
      seen: { noRouter: true },
      ms: 5,
    }));
    const { code, result } = await run([], deps(cfg(), makeReal));
    expect(makeReal).toHaveBeenCalledOnce();
    expect(code).toBe(0);
    expect(result).toMatchObject({
      ok: true,
      makeReal: { ok: true, na: true },
    });
  });
  it("retries an infra failure once, never a product red", async () => {
    const infra = vi.fn(async () => ({
      ...judgeMakeReal({ error: "inspa did not start: x", infra: true }),
      seen: {},
      ms: 5,
    }));
    const a = await run([], deps(cfg(), infra));
    expect(infra).toHaveBeenCalledTimes(2);
    expect(a.result).toMatchObject({
      ok: false,
      retried: { stage: "make-real" },
      makeReal: { infra: true },
    });
    const product = vi.fn(async () => ({
      ...judgeMakeReal({ ...good(), rendered: false }),
      seen: {},
      ms: 5,
    }));
    const b = await run([], deps(cfg(), product));
    expect(product).toHaveBeenCalledOnce();
    expect(b.code).toBe(1);
    expect(b.result.error).toMatch(/^make-real: \*\*fail\*\*: \(c\)/);
  });
  it("still runs when the canvas was red, keeping the canvas's error on the row", async () => {
    const makeReal = vi.fn(async () => ({ ...judgeMakeReal(good()), seen: {}, ms: 5 }));
    const canvas = vi.fn(async () => ({ ok: false, error: "nothing in the canvas frame was selectable" }));
    const file = cfg();
    const conf = JSON.parse(readFileSync(file, "utf8"));
    conf.apps[0].canvas = {
      route: "/",
      elements: [{ id: "home", selector: "h1", source: "src/Home.tsx:1:37" }],
      edit: { element: "home", text: "Home!", file: "src/Home.tsx" },
    };
    writeFileSync(file, JSON.stringify(conf));
    const { code, result } = await run([], deps(file, makeReal, { canvas }));
    expect(canvas).toHaveBeenCalledOnce();
    expect(makeReal).toHaveBeenCalledOnce();
    expect(code).toBe(1);
    expect(result).toMatchObject({ ok: false, error: "canvas: nothing in the canvas frame was selectable", makeReal: { ok: true } });
  });
  it("is skipped with --no-make-real", async () => {
    const makeReal = vi.fn();
    const { result } = await run(["--no-make-real"], deps(cfg(), makeReal));
    expect(makeReal).not.toHaveBeenCalled();
    expect(result.makeReal).toBeNull();
  });
});
