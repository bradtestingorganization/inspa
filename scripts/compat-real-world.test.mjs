// Unit tests of the real-world apps (#229): scripts/compat/real-world.json, lib/real-world.mjs and
// matrix.mjs --real-world. The checkout runs against a local git repository; nothing here reaches GitHub.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";
import { checkoutApp, checkoutDir, coverage, FRAMEWORKS, loadRealWorld, renderRealWorldPlan, selectApps, validateRealWorld } from "./compat/lib/real-world.mjs";
import { parseArgs, realWorldMain, UsageError } from "./compat/matrix.mjs";

const tmp = mkdtempSync(join(tmpdir(), "compat-real-world-test-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const fresh = () => {
  const dir = join(tmp, `d${n++}`);
  mkdirSync(dir, { recursive: true });
  return dir;
};

const app = (over = {}) => ({
  name: "demo",
  repo: "https://github.com/example/demo",
  sha: "a".repeat(40),
  licence: "MIT",
  framework: "vite-react",
  packageManager: "npm",
  lockfile: "package-lock.json",
  install: ["npm", "ci"],
  dev: ["npm", "run", "dev"],
  routes: ["/"],
  verified: false,
  ...over,
});
const cfg = (apps) => ({ schemaVersion: 1, apps });

describe("real-world.json", () => {
  const real = loadRealWorld();

  it("is valid, and every app is pinned to a full sha under an allowed licence", () => {
    expect(validateRealWorld(real)).toEqual([]);
    for (const a of real.apps) expect(a.sha).toMatch(/^[0-9a-f]{40}$/);
  });

  it("vendors nothing: no app's files are in the repo", () => {
    for (const a of real.apps) expect(existsSync(join(import.meta.dirname, "compat", a.name))).toBe(false);
  });

  it("has an app for every supported framework", () => {
    const { byFramework, missing } = coverage(real);
    expect(Object.keys(byFramework)).toEqual(FRAMEWORKS);
    // Every framework the master doc supports has a real app (#229); a new framework needs one too.
    expect(missing).toEqual([]);
    expect(byFramework["next-pages"]).toEqual(["react-hook-form-docs"]);
  });
});

describe("validateRealWorld", () => {
  it("accepts a minimal app", () => {
    expect(validateRealWorld(cfg([app()]))).toEqual([]);
  });

  it.each([
    [{ sha: "main" }, "sha must be a full 40-character commit SHA"],
    [{ licence: "GPL-3.0" }, "licence must be one of"],
    [{ framework: "svelte" }, "framework must be one of"],
    [{ repo: "git@github.com:example/demo.git" }, "repo must be https://github.com/"],
    [{ dir: "../escape" }, "dir must be a folder inside the repo"],
    [{ inspaApp: "/abs" }, "inspaApp must be a folder inside the checkout"],
    [{ install: "npm ci" }, "install must be a command as a list of arguments"],
    [{ routes: ["home"] }, "routes must list the paths"],
    [{ env: { lower: "x" } }, 'env["lower"]'],
    [{ verified: "yes" }, "verified must be true"],
    [{ extra: 1 }, 'unknown key "extra"'],
    [{ lockfile: undefined }, "lockfile must be the lockfile's path"],
  ])("rejects %j", (over, message) => {
    const errors = validateRealWorld(cfg([app(over)]));
    expect(errors.join("\n")).toContain(message);
  });

  it("rejects two apps with one name and a wrong schema version", () => {
    const errors = validateRealWorld({ schemaVersion: 2, apps: [app(), app()] });
    expect(errors).toContain("schemaVersion must be 1");
    expect(errors.join("\n")).toContain("name is used twice");
  });
});

describe("selectApps", () => {
  const c = cfg([
    app({ name: "next-blog", framework: "next-app" }),
    app({ name: "astro-react", framework: "astro-react" }),
    app({ name: "next-shop", framework: "next-app" }),
  ]);

  it("takes names, globs and all, in the file's order", () => {
    expect(selectApps(c, ["next-*"]).map((a) => a.name)).toEqual(["next-blog", "next-shop"]);
    expect(selectApps(c, ["next-shop", "astro-react"]).map((a) => a.name)).toEqual(["astro-react", "next-shop"]);
    expect(selectApps(c, ["all"])).toHaveLength(3);
  });

  it("refuses a name that matches nothing", () => {
    expect(() => selectApps(c, ["nope"])).toThrow(/no app matches "nope"/);
  });
});

describe("renderRealWorldPlan", () => {
  it("lists each app with its pin and the frameworks without one", () => {
    const text = renderRealWorldPlan([app({ dir: "examples/x", lockfile: null })]);
    expect(text).toContain(
      "| demo | vite-react | [example/demo](https://github.com/example/demo/tree/" +
        "a".repeat(40) +
        ") `examples/x` | `aaaaaaaaaaaa` | MIT | npm (unlocked) | / | not yet |",
    );
    expect(text).toContain("No app yet for: next-app, next-pages");
  });
});

/** A local repository with two commits; returns its file:// URL and both shas. */
function upstream() {
  const dir = fresh();
  const git = (...args) => {
    const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir, encoding: "utf8" });
    if (r.status !== 0) throw new Error(r.stderr);
    return r.stdout.trim();
  };
  git("init", "-q", "-b", "main");
  mkdirSync(join(dir, "examples", "app"), { recursive: true });
  writeFileSync(join(dir, "examples", "app", "package.json"), '{"name":"app"}\n');
  writeFileSync(join(dir, "README.md"), "one\n");
  git("add", ".");
  git("commit", "-q", "-m", "one");
  const first = git("rev-parse", "HEAD");
  writeFileSync(join(dir, "README.md"), "two\n");
  git("commit", "-q", "-am", "two");
  const second = git("rev-parse", "HEAD");
  // A server lets a client fetch a commit by its sha only with this set (GitHub does).
  git("config", "uploadpack.allowAnySHA1InWant", "true");
  return { url: pathToFileURL(dir).href, first, second };
}

describe("checkoutApp", () => {
  it("fetches exactly the pinned commit, reuses it, and drops an older pin", () => {
    const up = upstream();
    const root = fresh();
    const pinned = app({ repo: up.url, sha: up.first });
    const r = checkoutApp(pinned, { root });
    expect(r.cached).toBe(false);
    expect(r.repoDir).toBe(checkoutDir(pinned, root));
    expect(readFileSync(join(r.appDir, "README.md"), "utf8")).toBe("one\n");
    expect(checkoutApp(pinned, { root }).cached).toBe(true);

    const bumped = { ...pinned, sha: up.second };
    const r2 = checkoutApp(bumped, { root });
    expect(readFileSync(join(r2.appDir, "README.md"), "utf8")).toBe("two\n");
    expect(existsSync(r.repoDir)).toBe(false);
  });

  it("checks out only the app's folder of a monorepo, not the root's files", () => {
    const up = upstream();
    const r = checkoutApp(app({ repo: up.url, sha: up.second, dir: "examples/app" }), { root: fresh() });
    expect(r.appDir).toMatch(/examples[/\\]app$/);
    expect(existsSync(join(r.appDir, "package.json"))).toBe(true);
    // Bundlers look upwards: a root tsconfig.json or lockfile the example never ships with must not be there.
    expect(existsSync(join(r.repoDir, "README.md"))).toBe(false);
  });

  it("fails on a sha the repository does not have", () => {
    const up = upstream();
    expect(() => checkoutApp(app({ repo: up.url, sha: "b".repeat(40) }), { root: fresh() })).toThrow(/git fetch/);
  });

  it("fails when the app's folder is not at that commit", () => {
    const up = upstream();
    expect(() => checkoutApp(app({ repo: up.url, sha: up.first, dir: "examples/gone" }), { root: fresh() })).toThrow(/examples\/gone is not in/);
  });
});

describe("matrix.mjs --real-world", () => {
  it("parses the list and refuses fixture options beside it", () => {
    expect(parseArgs(["--real-world", "excalidraw,astro-*"]).realWorld).toEqual(["excalidraw", "astro-*"]);
    expect(() => parseArgs(["--real-world", "Bad Name"])).toThrow(UsageError);
    expect(() => parseArgs(["--real-world", "all", "--fixtures", "vite-react19"])).toThrow(/does not go with/);
  });

  it("--no-start writes one result.json per app and exits 1 when one could not be fetched", async () => {
    const root = fresh();
    mkdirSync(join(root, "scripts", "compat"), { recursive: true });
    const file = join(root, "scripts", "compat", "real-world.json");
    writeFileSync(file, JSON.stringify(cfg([app({ name: "good" }), app({ name: "bad" })])));
    const out = fresh();
    const checkout = vi.fn((a) => {
      if (a.name === "bad") throw new Error("git fetch failed");
      return { repoDir: "/cache/good", appDir: "/cache/good", cached: false, durationMs: 5 };
    });
    const lock = vi.fn();
    const lines = [];
    const code = await realWorldMain(parseArgs(["--real-world", "all", "--no-start", "--out", out]), {
      log: (l) => lines.push(l),
      root,
      file,
      checkout,
      lock,
      env: { INSPA_COMPAT_CACHE: fresh() },
    });
    expect(code).toBe(1);
    expect(lock).not.toHaveBeenCalled();
    const good = JSON.parse(readFileSync(join(out, "real-world", "good", "result.json"), "utf8"));
    const bad = JSON.parse(readFileSync(join(out, "real-world", "bad", "result.json"), "utf8"));
    expect(good).toMatchObject({ ok: true, sha: "a".repeat(40), checkout: { ok: true, appDir: "/cache/good" }, install: null });
    expect(bad).toMatchObject({ ok: false, error: "checkout: git fetch failed" });
    expect(lines.join("\n")).toContain("1/2 app(s) checked out");
  });

  it("installs, starts and opens every route of each app under the lock, retries only infrastructure failures once, and writes the table and the bugs", async () => {
    const root = fresh();
    mkdirSync(join(root, "scripts", "compat"), { recursive: true });
    const file = join(root, "scripts", "compat", "real-world.json");
    writeFileSync(
      file,
      JSON.stringify(
        cfg([
          app({ name: "fine", routes: ["/", "/about"] }),
          app({ name: "noinstall" }),
          app({ name: "nostart" }),
          app({ name: "badroute", routes: ["/", "/gone"] }),
          app({ name: "flaky" }),
        ]),
      ),
    );
    const out = fresh();
    const events = [];
    const installs = {};
    const deps = {
      log: () => {},
      root,
      file,
      env: { INSPA_COMPAT_CACHE: fresh() },
      handleSignals: false,
      // Make it real (CP-6): the product's no-router answer, so these rows stay about their own stage.
      makeReal: async () => ({ ok: true, na: true, infra: false, error: null, seen: { noRouter: true }, ms: 0 }),
      checkout: (a) => ({ repoDir: `/cache/${a.name}`, appDir: `/cache/${a.name}`, cached: true, durationMs: 0 }),
      install: (a) =>
        (installs[a.name] = (installs[a.name] ?? 0) + 1) && (a.name === "noinstall" || (a.name === "flaky" && installs.flaky === 1))
          ? { ok: false, cached: false, ms: 10, steps: [], error: "install `npm ci` exited 1" }
          : { ok: true, cached: false, ms: 1500, steps: [], error: null },
      port: async () => 4321,
      start: async (a, dir, { port, onSpawn }) => {
        const child = { pid: a.name };
        onSpawn(child);
        if (a.name === "nostart") throw Object.assign(new Error("`npm run dev` exited (code 1) before its server answered\nboom"), { child });
        return { child, url: `http://localhost:${port}`, readyMs: 2000, log: () => `${a.name} log` };
      },
      stop: async (child) => events.push(`stop ${child.pid}`),
      probe: async (url, routes) =>
        routes.map((route) => ({ route, status: route === "/gone" ? 404 : 200, ok: route !== "/gone", ms: 5, error: route === "/gone" ? "HTTP 404" : null })),
      lock: async () => {
        events.push("lock");
        return () => events.push("release");
      },
    };
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const code = await realWorldMain(parseArgs(["--real-world", "all", "--out", out]), deps).finally(() => stdout.mockRestore());
    expect(code).toBe(1);
    // nostart's dev server and noinstall's install are infrastructure: tried twice. badroute is not retried.
    expect(events).toEqual(["lock", "stop fine", "stop nostart", "stop nostart", "stop badroute", "stop flaky", "release"]);
    expect(installs).toEqual({ fine: 1, noinstall: 2, nostart: 2, badroute: 1, flaky: 2 });
    const read = (name) => JSON.parse(readFileSync(join(out, "real-world", name, "result.json"), "utf8"));
    expect(read("fine")).toMatchObject({
      ok: true,
      dev: { ok: true, port: 4321, url: "http://localhost:4321", readyMs: 2000 },
      routes: [
        { route: "/", ok: true },
        { route: "/about", ok: true },
      ],
    });
    expect(read("noinstall")).toMatchObject({ ok: false, error: "install `npm ci` exited 1", dev: null, retried: { stage: "install" } });
    expect(read("flaky")).toMatchObject({ ok: true, retried: { stage: "install", error: "install `npm ci` exited 1" } });
    expect(read("badroute").retried).toBeUndefined();
    expect(read("nostart")).toMatchObject({ ok: false, error: "dev: `npm run dev` exited (code 1) before its server answered", dev: { ok: false } });
    expect(read("badroute")).toMatchObject({ ok: false, error: "route /gone: HTTP 404" });
    expect(readFileSync(join(out, "real-world", "fine", "dev.log"), "utf8")).toBe("fine log");
    const report = readFileSync(join(out, "real-world", "report.md"), "utf8");
    expect(report).toContain("Real-world apps: 2/5 passed");
    expect(report).toContain("| fine | vite-react | `aaaaaaaaaaaa` | 1.5s | 2.0s | / ok, /about ok | - | - | n/a (no router) | pass |");
    expect(report).toContain(
      "| noinstall | vite-react | `aaaaaaaaaaaa` | failed | - | - | - | - | - | **fail** (infra, install): install `npm ci` exited 1; retried once (first attempt: install: install `npm ci` exited 1) |",
    );
    expect(report).toContain(
      "| badroute | vite-react | `aaaaaaaaaaaa` | 1.5s | 2.0s | / ok, /gone 404 | - | - | - | **fail** (product, routes): route /gone: HTTP 404 |",
    );
    expect(report).toContain(
      "| flaky | vite-react | `aaaaaaaaaaaa` | 1.5s | 2.0s | / ok | - | - | n/a (no router) | pass after a retry (first attempt: install: install `npm ci` exited 1) |",
    );
    expect(report).toContain(
      "Retried once for an infrastructure failure (checkout, install, setup or the dev server's start): noinstall (install), nostart (dev), flaky (install).",
    );
    const bugs = JSON.parse(readFileSync(join(out, "real-world", "bugs.json"), "utf8"));
    expect(bugs.map((b) => [b.app, b.lane, b.kind, b.stage, b.title])).toEqual([
      ["noinstall", "platform", "infra", "install", "compat real-world: noinstall failing on main"],
      ["nostart", "platform", "infra", "dev", "compat real-world: nostart failing on main"],
      ["badroute", "platform", "product", "routes", "compat real-world: badroute failing on main"],
    ]);
    expect(bugs[2].row).toContain("| badroute | vite-react |");
    expect(report).toContain("No app yet for: next-app, next-pages");
  });

  it("--no-start goes only with --real-world", () => {
    expect(parseArgs(["--real-world", "all", "--no-start"]).start).toBe(false);
    expect(() => parseArgs(["--no-start"])).toThrow(/only goes with --real-world/);
  });

  it("refuses an unknown app as a usage error", async () => {
    await expect(realWorldMain(parseArgs(["--real-world", "nope", "--dry-run"]), { log: () => {} })).rejects.toThrow(UsageError);
  });
});
