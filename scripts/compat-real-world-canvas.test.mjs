// Unit tests of the real-world apps' canvas stage (#229): lib/real-world-canvas.mjs and how
// matrix.mjs --real-world runs it. No browser, no inspa and no network: `measure` and the process are faked.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { canvasManifest, INSPA_OWN, inspaLaunch, judgeCanvas, packageManagerEnv, runCanvas, validateCanvas } from "./compat/lib/real-world-canvas.mjs";
import { loadRealWorld, validateRealWorld } from "./compat/lib/real-world.mjs";
import { parseArgs, realWorldMain, UsageError } from "./compat/matrix.mjs";

const tmp = mkdtempSync(join(tmpdir(), "compat-real-world-canvas-test-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const fresh = () => {
  const dir = join(tmp, `d${n++}`);
  mkdirSync(dir, { recursive: true });
  return dir;
};

const canvas = (over = {}) => ({
  route: "/",
  elements: [
    { id: "add", selector: 'button:text-is("+")', source: "src/Counter.tsx:20:5" },
    { id: "title", selector: "h1", source: "src/pages/index.astro:34:5", optional: true },
  ],
  edit: { element: "add", text: "Add one", file: "src/Counter.tsx" },
  ...over,
});
const app = (over = {}) => ({
  name: "demo",
  repo: "https://github.com/example/demo",
  sha: "a".repeat(40),
  licence: "MIT",
  framework: "astro-react",
  packageManager: "npm",
  lockfile: "package-lock.json",
  install: ["npm", "ci"],
  dev: ["npm", "run", "dev"],
  routes: ["/"],
  verified: false,
  ...over,
});
/** What `measure` returns when everything worked. */
const seen = (over = {}) => ({
  firstSelectableMs: 2400,
  resolutionMs: 250,
  sources: { total: 2, exact: 1, entries: [] },
  edit: {
    attempted: true,
    element: "add",
    text: "Add one",
    file: "src/Counter.tsx",
    fileChanged: true,
    pageChanged: true,
    pageChangedVia: "hot-update",
    changedFiles: ["src/Counter.tsx"],
    success: true,
  },
  hydration: [],
  error: null,
  ...over,
});

describe("validateCanvas", () => {
  it("accepts the fixtures' manifest shape", () => {
    expect(validateCanvas(canvas(), 'apps["demo"]')).toEqual([]);
    expect(validateRealWorld({ schemaVersion: 1, apps: [app({ canvas: canvas() })] })).toEqual([]);
  });

  it.each([
    [{ elements: [] }, "elements must list at least one element"],
    [{ route: "home" }, 'route must start with "/"'],
    [{ extra: 1 }, 'unknown key "extra"'],
    [{ elements: [{ id: "a", selector: "h1", source: "src/A.tsx" }] }, "source must be file:line:col"],
    [{ elements: [{ id: "a", selector: "h1", source: "../A.tsx:1:1" }] }, "source must be file:line:col"],
    [{ edit: { element: "nope", text: "x", file: "src/Counter.tsx" } }, "edit.element must be the id of one of the elements"],
    [{ edit: { element: "add", text: "two\nlines", file: "src/Counter.tsx" } }, "edit.text must be one line"],
    [{ edit: { element: "add", text: "x", file: "/abs/Counter.tsx" } }, "edit.file must be the edited file's path"],
    [{ edit: undefined }, "edit must name the element to edit"],
  ])("refuses %j", (over, message) => {
    expect(validateCanvas(canvas(over), 'apps["demo"]').join("\n")).toContain(message);
  });

  it("refuses a canvas that is not an object, through validateRealWorld", () => {
    expect(validateRealWorld({ schemaVersion: 1, apps: [app({ canvas: [] })] }).join("\n")).toContain('apps["demo"].canvas must be an object');
  });

  it("every canvas entry in real-world.json is valid and names one of its own elements", () => {
    const withCanvas = loadRealWorld().apps.filter((a) => a.canvas);
    expect(withCanvas.length).toBeGreaterThan(0);
    for (const a of withCanvas) expect(validateCanvas(a.canvas, a.name)).toEqual([]);
  });
});

describe("judgeCanvas", () => {
  it("passes a selectable app whose edit changed only its file; Inspa's own files do not count", () => {
    const c = canvas();
    const r = judgeCanvas(seen({ edit: { ...seen().edit, changedFiles: ["inspa/canvas.json", ".inspa/lock", "src/Counter.tsx"] } }), c);
    expect(r).toEqual({ ok: true, error: null, changedFiles: ["src/Counter.tsx"] });
    expect(INSPA_OWN("inspa")).toBe(true);
    expect(INSPA_OWN("src/inspa/x.ts")).toBe(false);
  });

  it("fails when the edit touched another app file", () => {
    const r = judgeCanvas(seen({ edit: { ...seen().edit, changedFiles: ["src/Counter.tsx", "src/App.tsx"] } }), canvas());
    expect(r.ok).toBe(false);
    expect(r.error).toBe("the edit also changed src/App.tsx (expected only src/Counter.tsx)");
  });

  it("fails when nothing was selectable, or the edit did not land", () => {
    expect(judgeCanvas(seen({ firstSelectableMs: null }), canvas()).error).toBe("nothing in the canvas frame was selectable");
    expect(judgeCanvas(seen({ edit: { ...seen().edit, success: false, error: "no source file got the new text" } }), canvas()).error).toBe(
      "direct edit: no source file got the new text",
    );
    expect(judgeCanvas(seen({ error: "none of the manifest's 2 elements showed up in the app frame" }), canvas()).error).toMatch(/none of the manifest/);
  });
});

describe("runCanvas", () => {
  const appDir = () => {
    const dir = fresh();
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src", "Counter.tsx"), "<button>+</button>\n");
    return dir;
  };

  it("starts inspa on the dev server through the proxy, drives the canvas, stops inspa and puts the file back", async () => {
    const dir = appDir();
    const calls = [];
    const a = app({ canvas: canvas() });
    const r = await runCanvas(a, dir, "http://localhost:4321", {
      start: async (cwd, opts) => {
        calls.push(["start", cwd, opts.args]);
        return { child: { pid: 7 }, url: "http://127.0.0.1:9000", t0: 1, readyMs: 800, log: () => "inspa log" };
      },
      drive: async (input) => {
        calls.push(["drive", input.url, input.via, input.workDir, input.manifest]);
        writeFileSync(join(dir, "src", "Counter.tsx"), "<button>Add one</button>\n"); // the edit
        return seen();
      },
      look: async (input) => (calls.push(["look", input.url]), [{ route: "/", ok: true, error: null }]),
      stop: async (child) => calls.push(["stop", child.pid]),
    });
    expect(r).toMatchObject({ ok: true, error: null, readyMs: 800, firstSelectableMs: 2400, changedFiles: ["src/Counter.tsx"], log: "inspa log" });
    expect(calls).toEqual([
      ["start", dir, ["--url", "http://localhost:4321", "--proxy"]],
      ["drive", "http://127.0.0.1:9000", "proxy", dir, canvasManifest(a)],
      ["look", "http://127.0.0.1:9000"],
      ["stop", 7],
    ]);
    expect(readFileSync(join(dir, "src", "Counter.tsx"), "utf8")).toBe("<button>+</button>\n");
  });

  it("opens an html-css app the way a designer does: inspa in its folder with no --url, so Inspa serves and stamps it (#1523)", async () => {
    const dir = fresh();
    writeFileSync(join(dir, "index.html"), "<h1>Hello</h1>\n");
    const calls = [];
    const a = app({
      framework: "html-css",
      canvas: canvas({
        elements: [{ id: "hero", selector: "h1", source: "index.html:1:1" }],
        edit: { element: "hero", text: "Hi", file: "index.html" },
      }),
    });
    const r = await runCanvas(a, dir, "http://127.0.0.1:8080", {
      start: async (cwd, opts) => {
        calls.push(["start", cwd, opts.args]);
        return { child: { pid: 5 }, url: "http://127.0.0.1:9001", t0: 1, readyMs: 300 };
      },
      drive: async (input) => {
        calls.push(["drive", input.via]);
        writeFileSync(join(dir, "index.html"), "<h1>Hi</h1>\n");
        return seen({ edit: { ...seen().edit, element: "hero", text: "Hi", file: "index.html", changedFiles: ["index.html"] } });
      },
      look: async () => [],
      stop: async () => {},
    });
    expect(r).toMatchObject({ ok: true, changedFiles: ["index.html"] });
    expect(calls).toEqual([
      ["start", dir, []],
      ["drive", "static"],
    ]);
    expect(readFileSync(join(dir, "index.html"), "utf8")).toBe("<h1>Hello</h1>\n");
  });

  it("a file the app's own dev server writes is no part of the edit, when the entry names it", () => {
    const measured = seen();
    measured.edit.changedFiles = ["src/Counter.tsx", "app/tags.json"];
    expect(judgeCanvas(measured, canvas()).ok).toBe(false);
    expect(judgeCanvas(measured, { ...canvas(), generated: ["app/tags.json"] }).ok).toBe(true);
    expect(validateCanvas({ ...canvas(), generated: ["../out.json"] }, "app")).toHaveLength(1);
  });

  it("inspaLaunch: the proxy on the dev server for every framework but html-css", () => {
    expect(inspaLaunch(app({ framework: "html-css" }), "http://x")).toEqual({ args: [], via: "static" });
    for (const framework of ["next-app", "next-pages", "vite-react", "react-router7", "tanstack-start", "astro-react"])
      expect(inspaLaunch(app({ framework }), "http://x")).toEqual({ args: ["--url", "http://x", "--proxy"], via: "proxy" });
    // An app Inspa must start itself is not handed the server the harness ran.
    expect(inspaLaunch(app({ framework: "webpack-react", canvas: { ...canvas(), startedByInspa: true } }), "http://x")).toEqual({
      args: ["--proxy"],
      via: "proxy",
    });
    expect(validateCanvas({ ...canvas(), startedByInspa: "yes" }, "app")).toEqual(["app.canvas.startedByInspa must be true or false"]);
  });

  it.skipIf(process.platform === "win32")("an app's own package manager is on the PATH only where the machine has none", () => {
    const pnpm = app({ install: ["npx", "--yes", "pnpm@9.15.0", "install"] });
    const bin = fresh();
    const { PATH } = packageManagerEnv(pnpm, { PATH: bin });
    expect(PATH.endsWith(`:${bin}`)).toBe(true);
    expect(readFileSync(join(PATH.split(":")[0], "pnpm"), "utf8")).toContain('exec npx --yes pnpm@9.15.0 "$@"');
    writeFileSync(join(bin, "pnpm"), "");
    expect(packageManagerEnv(pnpm, { PATH: bin })).toEqual({});
    expect(packageManagerEnv(app({ install: ["npm", "ci"] }), { PATH: bin })).toEqual({});
  });

  it("every html-css app in real-world.json has a canvas entry that edits an .html file in place (C07)", () => {
    const apps = loadRealWorld().apps.filter((x) => x.framework === "html-css");
    expect(apps.length).toBeGreaterThan(0);
    for (const x of apps) {
      expect(x.canvas, x.name).toBeDefined();
      expect(x.canvas.edit.file, x.name).toMatch(/\.html$/);
    }
  });

  it("reports an inspa that never started, and still puts the file back", async () => {
    const dir = appDir();
    const stop = vi.fn(async () => {});
    const r = await runCanvas(app({ canvas: canvas() }), dir, "http://localhost:4321", {
      start: async () => {
        throw Object.assign(new Error("inspa exited (code 1) before starting\nstack"), { child: { pid: 8 } });
      },
      drive: async () => {
        throw new Error("never driven");
      },
      stop,
    });
    expect(r).toMatchObject({ ok: false, error: "inspa: inspa exited (code 1) before starting" });
    expect(stop).toHaveBeenCalledWith({ pid: 8 });
    expect(readFileSync(join(dir, "src", "Counter.tsx"), "utf8")).toBe("<button>+</button>\n");
  });

  it("removes the edit file again when it did not exist before, and fails for a page that shows nothing", async () => {
    const dir = fresh();
    const r = await runCanvas(app({ canvas: canvas() }), dir, "http://localhost:1", {
      start: async () => ({ child: { pid: 9 }, url: "http://x", t0: 0, readyMs: 1 }),
      drive: async () => {
        mkdirSync(join(dir, "src"), { recursive: true });
        writeFileSync(join(dir, "src", "Counter.tsx"), "new");
        return seen();
      },
      look: async () => [
        { route: "/", ok: true, error: null },
        { route: "/tasks", ok: false, error: "blank" },
      ],
      stop: async () => {},
    });
    expect(r).toMatchObject({ ok: false, error: "page /tasks: blank" });
    expect(existsSync(join(dir, "src", "Counter.tsx"))).toBe(false);
  });
});

describe("matrix.mjs --real-world with a canvas entry", () => {
  const setup = () => {
    const root = fresh();
    mkdirSync(join(root, "scripts", "compat"), { recursive: true });
    const file = join(root, "scripts", "compat", "real-world.json");
    writeFileSync(
      file,
      JSON.stringify({ schemaVersion: 1, apps: [app({ name: "plain" }), app({ name: "drawn", canvas: canvas() }), app({ name: "stray", canvas: canvas() })] }),
    );
    const ran = [];
    const deps = {
      log: () => {},
      root,
      file,
      env: { INSPA_COMPAT_CACHE: fresh() },
      handleSignals: false,
      checkout: (a) => ({ repoDir: `/cache/${a.name}`, appDir: `/cache/${a.name}`, cached: true, durationMs: 0 }),
      install: () => ({ ok: true, cached: true, ms: 1, steps: [], error: null }),
      port: async () => 4321,
      start: async (a, dir, { port, onSpawn }) => {
        const child = { pid: a.name };
        onSpawn(child);
        return { child, url: `http://localhost:${port}`, readyMs: 1000, log: () => "" };
      },
      stop: async () => {},
      probe: async (url, routes) => routes.map((route) => ({ route, status: 200, ok: true, ms: 5, error: null })),
      canvas: async (a, appDirArg, url) => {
        ran.push([a.name, appDirArg, url]);
        return a.name === "stray"
          ? {
              ok: false,
              error: "the edit also changed src/App.tsx (expected only src/Counter.tsx)",
              firstSelectableMs: 2000,
              sources: { exact: 1, total: 2 },
              log: "inspa stray",
            }
          : { ok: true, error: null, firstSelectableMs: 2000, sources: { exact: 1, total: 2 }, changedFiles: ["src/Counter.tsx"], log: "inspa drawn" };
      },
      // The prompt stage (#1610): both prompts pass unless a test plants a failure.
      prompts: async (a, appDirArg, url) => {
        ran.push([`${a.name}:prompts`, appDirArg, url]);
        return { ok: true, selected: { ok: true, error: null }, open: { ok: true, error: null }, seen: {} };
      },
      lock: async () => () => {},
    };
    return { deps, ran };
  };

  it("stops the harness's own dev server before the canvas of an app that Inspa starts", async () => {
    const { deps } = setup();
    const apps = [app({ name: "drawn", canvas: canvas() }), app({ name: "own", canvas: { ...canvas(), startedByInspa: true } })];
    writeFileSync(deps.file, JSON.stringify({ schemaVersion: 1, apps }));
    const order = [];
    deps.stop = async (child) => void order.push(`stop ${child.pid}`);
    const canvasOk = deps.canvas;
    deps.canvas = (a, ...rest) => (order.push(`canvas ${a.name}`), canvasOk(a, ...rest));
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    await realWorldMain(parseArgs(["--real-world", "all", "--out", fresh()]), deps).finally(() => stdout.mockRestore());
    expect(order.slice(0, 4)).toEqual(["canvas drawn", "stop drawn", "stop own", "canvas own"]);
  });

  it("never retries a canvas that throws once the dev server is up: a product failure in the engine lane", async () => {
    const { deps, ran } = setup();
    const canvasOk = deps.canvas;
    deps.canvas = async (a, ...rest) => {
      if (a.name !== "stray") return canvasOk(a, ...rest);
      ran.push([a.name]);
      throw new Error("page.click: Target closed\nstack");
    };
    const out = fresh();
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const code = await realWorldMain(parseArgs(["--real-world", "all", "--out", out]), deps).finally(() => stdout.mockRestore());
    expect(code).toBe(1);
    expect(ran.filter(([name]) => name === "stray")).toHaveLength(1);
    expect(ran.filter(([name]) => name === "stray:prompts")).toHaveLength(0);
    const stray = JSON.parse(readFileSync(join(out, "real-world", "stray", "result.json"), "utf8"));
    expect(stray).toMatchObject({ ok: false, error: "canvas: page.click: Target closed", dev: { ok: true }, canvas: { ok: false } });
    expect(stray.retried).toBeUndefined();
    const bugs = JSON.parse(readFileSync(join(out, "real-world", "bugs.json"), "utf8"));
    expect(bugs.map((b) => [b.app, b.lane, b.kind])).toEqual([["stray", "engine", "product"]]);
  });

  it("opens the canvas only on apps with an entry, after their routes, and puts it in the result and the table", async () => {
    const { deps, ran } = setup();
    const out = fresh();
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const code = await realWorldMain(parseArgs(["--real-world", "all", "--out", out]), deps).finally(() => stdout.mockRestore());
    expect(code).toBe(1);
    // The prompts run only after a canvas whose direct edit landed.
    expect(ran).toEqual([
      ["drawn", "/cache/drawn", "http://localhost:4321"],
      ["drawn:prompts", "/cache/drawn", "http://localhost:4321"],
      ["stray", "/cache/stray", "http://localhost:4321"],
    ]);
    const read = (name) => JSON.parse(readFileSync(join(out, "real-world", name, "result.json"), "utf8"));
    expect(read("plain")).toMatchObject({ ok: true, canvas: null });
    expect(read("drawn")).toMatchObject({ ok: true, canvas: { ok: true, changedFiles: ["src/Counter.tsx"] } });
    expect(read("drawn").canvas.log).toBeUndefined();
    expect(read("stray")).toMatchObject({ ok: false, error: "canvas: the edit also changed src/App.tsx (expected only src/Counter.tsx)" });
    expect(readFileSync(join(out, "real-world", "drawn", "inspa.log"), "utf8")).toBe("inspa drawn");
    const report = readFileSync(join(out, "real-world", "report.md"), "utf8");
    expect(report).toContain("Real-world apps: 2/3 passed");
    expect(report).toContain("| plain | astro-react | `aaaaaaaaaaaa` | cached | 1.0s | / ok | - | - | pass |");
    expect(report).toContain(
      "| drawn | astro-react | `aaaaaaaaaaaa` | cached | 1.0s | / ok | pass (1/2 exact) | selected pass; nothing selected pass | pass |",
    );
    expect(report).toContain(
      "| stray | astro-react | `aaaaaaaaaaaa` | cached | 1.0s | / ok | failed (1/2 exact) | - | **fail** (product, canvas): canvas: the edit also changed src/App.tsx",
    );
    expect(report).toContain("Exact selection: 2/4 elements across 2 app(s)");
    // A canvas or edit failure is never retried, and its bug goes to the engine lane.
    const bugs = JSON.parse(readFileSync(join(out, "real-world", "bugs.json"), "utf8"));
    expect(bugs).toEqual([
      expect.objectContaining({ app: "stray", lane: "engine", kind: "product", stage: "canvas", title: "compat real-world: stray failing on main" }),
    ]);
    expect(report).toContain("Canvas not run (no canvas entry yet, or the run stopped before it): plain.");
  });

  it("a planted wrong-file prompt turns the app red, is never retried, and files one engine bug for the app", async () => {
    const { deps, ran } = setup();
    deps.prompts = async (a, ...rest) => {
      ran.push([`${a.name}:prompts`, ...rest.slice(0, 2)]);
      const open = { ok: false, error: "landed in src/layouts/Layout.astro, not src/pages/index.astro" };
      return { ok: false, selected: { ok: true, error: null }, open, seen: {} };
    };
    const out = fresh();
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const code = await realWorldMain(parseArgs(["--real-world", "drawn", "--out", out]), deps).finally(() => stdout.mockRestore());
    expect(code).toBe(1);
    expect(ran.filter(([name]) => name === "drawn:prompts")).toHaveLength(1);
    const drawn = JSON.parse(readFileSync(join(out, "real-world", "drawn", "result.json"), "utf8"));
    expect(drawn).toMatchObject({
      ok: false,
      error: "prompt: selected pass; nothing selected **fail**: landed in src/layouts/Layout.astro, not src/pages/index.astro",
      canvas: { ok: true },
      prompts: { ok: false, open: { ok: false } },
    });
    expect(drawn.retried).toBeUndefined();
    const bugs = JSON.parse(readFileSync(join(out, "real-world", "bugs.json"), "utf8"));
    expect(bugs).toEqual([
      expect.objectContaining({ app: "drawn", lane: "engine", kind: "product", stage: "prompt", title: "compat real-world: drawn failing on main" }),
    ]);
    const report = readFileSync(join(out, "real-world", "report.md"), "utf8");
    expect(report).toContain("Prompts: 1/2 landed in the expected file across 1 app(s)");
    expect(report).toContain("| **fail** (product, prompt): prompt: selected pass; nothing selected **fail**");
  });

  it("a prompt stage that throws is a red prompt row, never a retry or a canvas failure", async () => {
    const { deps } = setup();
    deps.prompts = async () => {
      throw new Error("browser crashed\nstack");
    };
    const out = fresh();
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    await realWorldMain(parseArgs(["--real-world", "drawn", "--out", out]), deps).finally(() => stdout.mockRestore());
    const drawn = JSON.parse(readFileSync(join(out, "real-world", "drawn", "result.json"), "utf8"));
    expect(drawn).toMatchObject({ ok: false, error: "prompt: inspa: browser crashed", canvas: { ok: true }, prompts: { ok: false } });
    expect(drawn.retried).toBeUndefined();
    const bugs = JSON.parse(readFileSync(join(out, "real-world", "bugs.json"), "utf8"));
    expect(bugs.map((b) => [b.app, b.lane, b.stage])).toEqual([["drawn", "engine", "prompt"]]);
  });

  it("--no-prompts stops after the canvas's direct edit, and goes only with --real-world", async () => {
    const { deps, ran } = setup();
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const code = await realWorldMain(parseArgs(["--real-world", "drawn", "--no-prompts", "--out", fresh()]), deps).finally(() => stdout.mockRestore());
    expect(code).toBe(0);
    expect(ran).toEqual([["drawn", "/cache/drawn", "http://localhost:4321"]]);
    expect(() => parseArgs(["--no-prompts"])).toThrow(UsageError);
  });

  it("--no-canvas stops after the routes, and goes only with --real-world", async () => {
    const { deps, ran } = setup();
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const code = await realWorldMain(parseArgs(["--real-world", "all", "--no-canvas", "--out", fresh()]), deps).finally(() => stdout.mockRestore());
    expect(code).toBe(0);
    expect(ran).toEqual([]);
    expect(() => parseArgs(["--no-canvas"])).toThrow(UsageError);
  });
});
