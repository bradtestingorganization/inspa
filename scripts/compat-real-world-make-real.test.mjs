// Unit tests of the real-world apps' Make it real stage (CP-6, #1735): lib/real-world-make-real.mjs and its wiring in
// matrix.mjs / real-world-run.mjs. No browser, no inspa and no network: the process, the HTTP API and the render are
// faked; the checkout is a temp folder.
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { parseArgs, realWorldMain } from "./compat/matrix.mjs";
import {
  driveMakeReal,
  isNoRouter,
  judgeMakeReal,
  lineDelta,
  MAKE_REAL_HEADING,
  MAKE_REAL_ROUTE,
  makeRealCell,
  runMakeReal,
} from "./compat/lib/real-world-make-real.mjs";
import {
  failureKind,
  owningLane,
  realWorldBugs,
  renderRealWorldReport,
} from "./compat/lib/real-world-run.mjs";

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

const ROUTER =
  'import { Route } from "react-router-dom";\nexport const routes = [\n  { path: "/", element: <Home /> },\n];\n';
const FILES = {
  "src/routes.tsx": ROUTER,
  "src/Home.tsx": "export default function Home() { return <h1>Home</h1>; }\n",
};
const seg = MAKE_REAL_ROUTE.slice(1);

/** A fake Inspa API over `dir`: make-real writes a page and one router entry; undo takes both back. */
function fakeApi(dir, { makeReal } = {}) {
  const calls = [];
  const json = (status, body) => ({ status, json: async () => body });
  const fetchFn = async (url, init) => {
    const path = new URL(url).pathname;
    calls.push(`${init.method} ${path}`);
    if (path === "/api/explore-drafts")
      return json(200, { ok: true, draft: { id: "nightly" } });
    if (path.endsWith("/make-real")) {
      if (makeReal) return makeReal(dir);
      mkdirSync(join(dir, "src/pages"), { recursive: true });
      writeFileSync(
        join(dir, `src/pages/${seg}.tsx`),
        `export default function P() { return <h1>${MAKE_REAL_HEADING}</h1>; }\n`,
      );
      writeFileSync(
        join(dir, "src/routes.tsx"),
        ROUTER.replace(
          "];",
          `  { path: "${MAKE_REAL_ROUTE}", element: <Nightly /> },\n];`,
        ),
      );
      return json(200, { ok: true, made: { id: "nightly", to: "route" } });
    }
    if (path === "/api/undo") {
      rmSync(join(dir, `src/pages/${seg}.tsx`), { force: true });
      writeFileSync(join(dir, "src/routes.tsx"), ROUTER);
      return json(200, { ok: true });
    }
    return json(404, { ok: false });
  };
  return { fetchFn, calls };
}

const good = () => ({
  error: null,
  newFiles: [`src/pages/${seg}.tsx`],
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

describe("judgeMakeReal", () => {
  it("passes a page, one router entry, the heading rendered and one undo", () => {
    expect(judgeMakeReal(good())).toEqual({
      ok: true,
      na: false,
      infra: false,
      error: null,
    });
  });
  it("passes a file router: a page and no router file", () => {
    expect(judgeMakeReal({ ...good(), changed: [] }).ok).toBe(true);
  });
  it("is n/a, never red, when the app has no router inspa can wire", () => {
    const v = judgeMakeReal({ noRouter: true });
    expect(v).toMatchObject({ ok: true, na: true });
    expect(makeRealCell(v)).toBe("n/a (no router)");
  });
  it("fails (a) no page, (b) a rewrite or a stray file, (c) no heading, (d) undo left files", () => {
    expect(judgeMakeReal({ ...good(), newFiles: [] }).error).toBe(
      "(a) no page file was made",
    );
    expect(
      judgeMakeReal({
        ...good(),
        changed: [
          ...good().changed,
          { file: "src/App.tsx", added: ["x"], removed: [] },
        ],
      }).error,
    ).toMatch(/^\(b\) changed src\/routes.tsx, src\/App.tsx/);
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
    expect(judgeMakeReal({ ...good(), rendered: false }).error).toMatch(
      /^\(c\)/,
    );
    expect(
      judgeMakeReal({ ...good(), undoneFiles: ["src/routes.tsx"] }).error,
    ).toBe("(d) one undo left src/routes.tsx changed");
  });
  it("keeps infra apart from product reds in the cell", () => {
    expect(
      makeRealCell(
        judgeMakeReal({ error: "inspa did not start: boom", infra: true }),
      ),
    ).toBe("infra: inspa did not start: boom");
    expect(makeRealCell(judgeMakeReal({ ...good(), rendered: false }))).toMatch(
      /^\*\*fail\*\*: \(c\)/,
    );
  });
  it("reads the product's no-router refusal by reason or by sentence", () => {
    expect(isNoRouter(422, { reason: "no-router" })).toBe(true);
    expect(
      isNoRouter(409, {
        error:
          "This app has no router config inspa can read (its pages are switched by hand), so the page wasn't made",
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
  it("keeps the recorded draft, makes it real, renders the route, undoes once and sees every file back", async () => {
    const dir = fresh(FILES);
    const { fetchFn, calls } = fakeApi(dir);
    const rendered = [];
    const seen = await driveMakeReal({
      url: "http://127.0.0.1:1/",
      devUrl: "http://127.0.0.1:2/",
      appDir: dir,
      fetchFn,
      render: async (u) => (rendered.push(u), true),
    });
    expect(calls).toEqual([
      "POST /api/explore-drafts",
      "POST /api/explore-drafts/nightly/make-real",
      "POST /api/undo",
    ]);
    expect(rendered).toEqual([`http://127.0.0.1:2${MAKE_REAL_ROUTE}`]);
    expect(seen.newFiles).toEqual([`src/pages/${seg}.tsx`]);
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
      makeReal: (d) => {
        mkdirSync(join(d, "src/routes"), { recursive: true });
        writeFileSync(join(d, `src/routes/${seg}.tsx`), "x\n");
        writeFileSync(join(d, "src/routeTree.gen.ts"), "// gen\n// more\n");
        return { status: 200, json: async () => ({ ok: true }) };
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
  });
  it("stops at the no-router refusal without rendering or undoing", async () => {
    const dir = fresh(FILES);
    const { fetchFn, calls } = fakeApi(dir, {
      makeReal: () => ({
        status: 422,
        json: async () => ({
          ok: false,
          reason: "no-router",
          error: "no router",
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
      makeReal: () => ({
        status: 409,
        json: async () => ({ ok: false, error: "That route is taken" }),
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
      error: "make-real answered 409: That route is taken",
    });
  });
});

describe("runMakeReal", () => {
  it("starts Inspa on the dev server, always stops it and puts the checkout back, even when undo did not", async () => {
    const dir = fresh(FILES);
    const stop = vi.fn();
    const r = await runMakeReal(
      { name: "demo" },
      dir,
      "http://127.0.0.1:5173",
      {
        start: async (cwd, { args }) => (
          expect(args).toEqual(["--url", "http://127.0.0.1:5173", "--proxy"]),
          { url: "http://127.0.0.1:9/", child: { pid: 1 } }
        ),
        stop,
        drive: async ({ appDir }) => {
          writeFileSync(join(appDir, "src/routes.tsx"), "broken\n");
          return { ...good(), undoneFiles: ["src/routes.tsx"] };
        },
      },
    );
    expect(r).toMatchObject({
      ok: false,
      error: "(d) one undo left src/routes.tsx changed",
    });
    expect(stop).toHaveBeenCalledOnce();
    expect(readFileSync(join(dir, "src/routes.tsx"), "utf8")).toBe(ROUTER);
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
    const infra = record(
      judgeMakeReal({ error: "inspa did not start: x", infra: true }),
    );
    expect(failureKind(infra)).toEqual({ kind: "infra", stage: "make-real" });
    expect(owningLane(failureKind(infra))).toBe("platform");
    const bugs = realWorldBugs([red]);
    expect(bugs[0]).toMatchObject({
      app: "demo",
      lane: "drafts",
      stage: "make-real",
      title: "compat real-world: demo failing on main",
    });
    expect(bugs[0].row).toContain("| Make it real |");
  });
  it("has a Make it real column for every app: pass, n/a (no router) or the red, and a total with its time", () => {
    const report = renderRealWorldReport([
      record(judgeMakeReal(good())),
      record(judgeMakeReal({ noRouter: true }), { name: "excalidraw" }),
      record(judgeMakeReal({ ...good(), newFiles: [] }), { name: "red" }),
    ]);
    expect(report).toContain("| Canvas | Prompts | Make it real | Outcome |");
    expect(report).toContain(
      "Make it real: 1/2 app(s) with a wireable router made a drawn screen a routed page (1 n/a: no router), in 36s in all.",
    );
    expect(report).toMatch(/\| demo \|.*\| pass \(12s\) \| pass \|/);
    expect(report).toMatch(
      /\| excalidraw \|.*\| n\/a \(no router\) \(12s\) \| pass \|/,
    );
    expect(report).toMatch(
      /\| red \|.*\| \*\*fail\*\*: \(a\) no page file was made \(12s\) \| \*\*fail\*\* \(product, make-real\)/,
    );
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
    const stdout = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
    const out = fresh();
    const code = await realWorldMain(
      parseArgs(["--real-world", "all", "--out", out, ...args]),
      d,
    ).finally(() => stdout.mockRestore());
    return {
      code,
      result: JSON.parse(
        readFileSync(join(out, "real-world", "plain", "result.json"), "utf8"),
      ),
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
  it("is skipped with --no-make-real", async () => {
    const makeReal = vi.fn();
    const { result } = await run(["--no-make-real"], deps(cfg(), makeReal));
    expect(makeReal).not.toHaveBeenCalled();
    expect(result.makeReal).toBeNull();
  });
});
