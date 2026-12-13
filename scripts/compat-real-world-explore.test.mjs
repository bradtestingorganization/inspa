// Unit tests of the real-world apps' ×3 and Pick stage (CP-7, #1796): lib/real-world-explore.mjs. No browser and no
// inspa: the process and the browser driver are faked. The git parts run real git on a temp repository.
import { execFileSync } from "node:child_process";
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
import {
  failureKind,
  owningLane,
  realWorldBugs,
  renderRealWorldReport,
} from "./compat/lib/real-world-run.mjs";
import {
  dropExploreRefs,
  exploreCell,
  isTokenAsk,
  exploreTargets,
  gitChanged,
  gitState,
  judgeExplore,
  runExplore,
  statusPaths,
} from "./compat/lib/real-world-explore.mjs";
import { parseArgs, realWorldMain } from "./compat/matrix.mjs";

const tmp = mkdtempSync(join(tmpdir(), "compat-real-world-explore-test-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;

const FILES = {
  "examples/app/src/components/Counter.tsx":
    "export function Counter() { return <button>+</button>; }\n",
  "examples/app/src/pages/index.astro": "---\n---\n<h1>Hi</h1>\n",
  "README.md": "monorepo\n",
};
const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8" });
/** A repository with the app in a folder of it (astro's shape), committed, as the harness's checkout is. */
const repo = () => {
  const dir = join(tmp, `r${n++}`);
  for (const [file, text] of Object.entries(FILES)) {
    mkdirSync(join(dir, file, ".."), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  git(dir, "init", "-q");
  git(dir, "add", ".");
  git(
    dir,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@localhost",
    "commit",
    "-qm",
    "pin",
  );
  return { repoDir: dir, appDir: join(dir, "examples/app") };
};

const canvas = {
  route: "/",
  elements: [
    {
      id: "add",
      selector: 'button:text-is("+")',
      source: "src/components/Counter.tsx:20:5",
    },
  ],
  edit: { element: "add", text: "Add one", file: "src/components/Counter.tsx" },
  prompt: { page: "src/pages/index.astro" },
};
const app = { name: "demo", canvas };
const TARGETS = {
  route: "/",
  selector: 'button:text-is("+")',
  file: "src/components/Counter.tsx",
};
const good = () => ({
  error: null,
  options: 3,
  picked: "B",
  changedFiles: [TARGETS.file],
  gitFiles: [TARGETS.file],
  refsLeft: [],
});

describe("isTokenAsk", () => {
  it("is the server asking for the selection's token, which the editor answers by sending again", () => {
    expect(
      isTokenAsk({
        status: 409,
        body: {
          ok: false,
          reason: "stale-source",
          why: "no-token",
          at: "src/A.tsx:1:1",
        },
      }),
    ).toBe(true);
    expect(
      isTokenAsk({ status: 409, body: { reason: "stale-source", why: "rev" } }),
    ).toBe(false);
    expect(
      isTokenAsk({
        status: 500,
        body: { reason: "stale-source", why: "no-token" },
      }),
    ).toBe(false);
    expect(isTokenAsk({ status: 409, body: null })).toBe(false);
    expect(isTokenAsk(undefined)).toBe(false);
  });
});

describe("exploreTargets", () => {
  it("selects the canvas entry's edit element and expects the pick in that element's own source file", () => {
    expect(exploreTargets(app)).toEqual(TARGETS);
  });
});

describe("judgeExplore", () => {
  it("passes three options with B landed in the element's file only, by bytes and by git", () => {
    expect(judgeExplore(good(), TARGETS)).toEqual({ ok: true, error: null });
  });
  it.each([
    ["did not run", null, "did not run"],
    [
      "a driver error",
      { ...good(), error: "the pick failed: Agent stopped" },
      "the pick failed: Agent stopped",
    ],
    ["two option frames", { ...good(), options: 2 }, "2 option frames, not 3"],
    [
      "no file changed",
      { ...good(), changedFiles: [] },
      "the pick changed no file",
    ],
    [
      "the wrong file",
      { ...good(), changedFiles: ["src/App.tsx"] },
      "the pick landed in src/App.tsx, not src/components/Counter.tsx",
    ],
    [
      "a stray file",
      { ...good(), changedFiles: [TARGETS.file, "src/App.tsx"] },
      "the pick also changed src/App.tsx (expected only src/components/Counter.tsx)",
    ],
    [
      "git sees more",
      { ...good(), gitFiles: [TARGETS.file, "package.json"] },
      "git status shows package.json besides src/components/Counter.tsx",
    ],
    [
      "a ref left",
      { ...good(), refsLeft: ["refs/inspa/explore/s1"] },
      "explore refs left behind: refs/inspa/explore/s1",
    ],
  ])("fails on %s", (_, seen, error) => {
    expect(judgeExplore(seen, TARGETS)).toEqual({ ok: false, error });
  });
  it("cuts a long reason short in the report cell", () => {
    expect(exploreCell({ ok: true })).toBe("pass");
    expect(exploreCell(null)).toBe("–");
    expect(
      exploreCell({ ok: false, error: "x".repeat(200) }, { max: 10 }),
    ).toBe(`**fail**: ${"x".repeat(9)}…`);
  });
});

describe("git", () => {
  it("reads porcelain -z paths, new path of a rename", () => {
    expect(statusPaths(" M a.tsx\0?? b/c.tsx\0R  new.tsx\0old.tsx\0")).toEqual([
      "a.tsx",
      "b/c.tsx",
      "new.tsx",
    ]);
  });
  it("sees only the app folder's paths, relative to it, with what was already dirty left out", () => {
    const { repoDir, appDir } = repo();
    writeFileSync(join(repoDir, "README.md"), "dirty before\n");
    writeFileSync(join(appDir, "src/pages/index.astro"), "dirty before\n");
    const before = gitState(appDir);
    expect(before.status).toEqual(["src/pages/index.astro"]);
    writeFileSync(join(appDir, "src/components/Counter.tsx"), "picked B\n");
    writeFileSync(join(appDir, "src/New.tsx"), "x\n");
    mkdirSync(join(appDir, ".inspa"), { recursive: true });
    writeFileSync(join(appDir, ".inspa/state.json"), "{}");
    expect(gitChanged(appDir, before).paths).toEqual([
      "src/New.tsx",
      "src/components/Counter.tsx",
    ]);
  });
  it("counts a commit made on top of the starting HEAD", () => {
    const { appDir } = repo();
    const before = gitState(appDir);
    writeFileSync(join(appDir, "src/components/Counter.tsx"), "picked B\n");
    git(
      appDir,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@localhost",
      "commit",
      "-qam",
      "pick",
    );
    expect(gitChanged(appDir, before).paths).toEqual([
      "src/components/Counter.tsx",
    ]);
  });
  it("drops the explore refs the stage made and keeps the ones that were there", () => {
    const { appDir } = repo();
    git(appDir, "update-ref", "refs/inspa/explore/old", "HEAD");
    const before = gitState(appDir);
    git(appDir, "update-ref", "refs/inspa/explore/s1", "HEAD");
    git(appDir, "update-ref", "refs/inspa/explore/s1-b", "HEAD");
    git(appDir, "update-ref", "refs/inspa/runs/r1", "HEAD");
    expect(gitState(appDir).refs).toEqual([
      "refs/inspa/explore/old",
      "refs/inspa/explore/s1",
      "refs/inspa/explore/s1-b",
    ]);
    expect(dropExploreRefs(appDir, before.refs)).toEqual([]);
    expect(gitState(appDir).refs).toEqual(["refs/inspa/explore/old"]);
    expect(
      git(
        appDir,
        "for-each-ref",
        "--format=%(refname)",
        "refs/inspa/runs",
      ).trim(),
    ).toBe("refs/inspa/runs/r1");
  });
});

describe("runExplore", () => {
  const child = { pid: 1 };
  const start = vi.fn(async () => ({ url: "http://127.0.0.1:5000", child }));

  it("starts inspa on the dev server through the proxy, judges what the driver saw, stops it and puts the checkout back", async () => {
    const { appDir } = repo();
    const stop = vi.fn(async () => {});
    const drive = vi.fn(async ({ appDir: dir }) => {
      writeFileSync(join(dir, "src/components/Counter.tsx"), "picked B\n");
      return good();
    });
    const r = await runExplore(app, appDir, "http://localhost:4321", {
      start,
      stop,
      drive,
    });
    expect(start).toHaveBeenCalledWith(
      appDir,
      expect.objectContaining({
        args: ["--url", "http://localhost:4321", "--proxy"],
      }),
    );
    expect(drive.mock.calls[0][0]).toMatchObject({
      url: "http://127.0.0.1:5000",
      targets: TARGETS,
    });
    expect(stop).toHaveBeenCalledWith(child);
    expect(r.ok).toBe(true);
    expect(
      readFileSync(join(appDir, "src/components/Counter.tsx"), "utf8"),
    ).toBe(FILES["examples/app/src/components/Counter.tsx"]);
  });
  it("an inspa that does not start is a red stage, not a throw", async () => {
    const { appDir } = repo();
    const r = await runExplore(app, appDir, "http://localhost:4321", {
      start: async () => {
        throw new Error("no port");
      },
      stop: async () => {},
      drive: async () => good(),
    });
    expect(r).toMatchObject({ ok: false, error: "inspa: no port" });
  });
});

const record = (verdict, over = {}) => ({
  name: "demo",
  framework: "astro-react",
  sha: "0123456789abcdef",
  ok: verdict.ok,
  error: verdict.ok ? null : `explore: ${verdict.error}`,
  checkout: { ok: true },
  install: { ok: true, cached: true },
  dev: { ok: true, readyMs: 1200 },
  routes: [{ route: "/", ok: true, status: 200 }],
  canvas: { ok: true, sources: { exact: 1, total: 1 } },
  prompts: {
    ok: true,
    selected: { ok: true, error: null },
    open: { ok: true, error: null },
  },
  explore: verdict,
  ...over,
});

describe("a red ×3 in the nightly report and bugs", () => {
  it("is a product failure at stage explore (never retried), filed in the engine lane under the app's one title", () => {
    const r = record(judgeExplore({ ...good(), options: 1 }, TARGETS));
    expect(failureKind(r)).toEqual({ kind: "product", stage: "explore" });
    expect(owningLane(failureKind(r))).toBe("engine");
    const [bug] = realWorldBugs([r]);
    expect(bug).toMatchObject({
      app: "demo",
      lane: "engine",
      kind: "product",
      stage: "explore",
      title: "compat real-world: demo failing on main",
    });
    expect(bug.row).toContain(
      "| **fail**: 1 option frames, not 3 | **fail** (product, explore):",
    );
  });
  it("adds a ×3 Pick column and a total", () => {
    const report = renderRealWorldReport([
      record(judgeExplore(good(), TARGETS)),
      record(judgeExplore({ ...good(), changedFiles: [] }, TARGETS), {
        name: "red",
      }),
      record(
        { ok: true },
        { name: "no-canvas", canvas: null, prompts: null, explore: null },
      ),
    ]);
    expect(report).toContain("| Canvas | Prompts | ×3 Pick | Outcome |");
    expect(report).toContain(
      "×3 Pick: 1/2 app(s) drew three options and landed B in the selected element's file only.",
    );
    expect(report).toContain(
      "| selected pass; nothing selected pass | pass | pass |",
    );
    expect(report).toMatch(/\| no-canvas \|.*\| - \| - \| - \| pass \|/);
  });
});

describe("matrix.mjs", () => {
  it("--no-explore stops after the prompts, and only goes with --real-world", () => {
    expect(parseArgs(["--real-world", "all"]).explore).toBe(true);
    expect(parseArgs(["--real-world", "all", "--no-explore"]).explore).toBe(
      false,
    );
    expect(() => parseArgs(["--no-explore"])).toThrow(
      /--no-explore only goes with --real-world/,
    );
  });

  // One app through realWorldMain with every process faked: ×3 runs only after both prompts passed, and its red makes
  // the app red at stage explore.
  const deps = (over) => {
    const out = join(tmp, `out${n++}`);
    const { repoDir, appDir } = repo();
    const file = join(tmp, `rw${n++}.json`);
    writeFileSync(
      file,
      JSON.stringify({
        schemaVersion: 1,
        apps: [
          {
            name: "demo",
            repo: "https://github.com/example/demo",
            verified: true,
            sha: "0123456789abcdef0123456789abcdef01234567",
            licence: "MIT",
            framework: "astro-react",
            packageManager: "npm",
            lockfile: null,
            install: ["npm", "install"],
            dev: ["npm", "run", "dev"],
            routes: ["/"],
            canvas,
          },
        ],
      }),
    );
    return {
      out,
      deps: {
        log: () => {},
        file,
        checkout: () => ({ repoDir, appDir, cached: true, durationMs: 1 }),
        install: () => ({ ok: true, cached: true, ms: 1, steps: [] }),
        start: async () => ({
          url: "http://127.0.0.1:4321",
          readyMs: 10,
          child: { pid: 2 },
          log: () => "",
        }),
        stop: async () => {},
        probe: async () => [{ route: "/", ok: true, status: 200, ms: 1 }],
        canvas: async () => ({ ok: true, firstSelectableMs: 1 }),
        prompts: async () => ({
          ok: true,
          selected: { ok: true },
          open: { ok: true },
          seen: {},
        }),
        port: async () => 4321,
        lock: () => () => {},
        ...over,
      },
    };
  };

  it("runs ×3 after the prompts and records it; a red ×3 is the app's failure", async () => {
    const explore = vi.fn(async () => ({
      ok: false,
      error: "2 option frames, not 3",
      seen: { options: 2 },
    }));
    const { out, deps: d } = deps({ explore });
    const code = await realWorldMain(
      {
        realWorld: ["demo"],
        out,
        start: true,
        canvas: true,
        prompts: true,
        explore: true,
        cellTimeoutMs: 1000,
      },
      d,
    );
    expect(explore).toHaveBeenCalledTimes(1);
    expect(code).toBe(1);
    const result = JSON.parse(
      readFileSync(join(out, "real-world", "demo", "result.json"), "utf8"),
    );
    expect(result.explore).toMatchObject({
      ok: false,
      error: "2 option frames, not 3",
    });
    expect(result.error).toBe("explore: 2 option frames, not 3");
    const bugs = JSON.parse(
      readFileSync(join(out, "real-world", "bugs.json"), "utf8"),
    );
    expect(bugs[0]).toMatchObject({ lane: "engine", stage: "explore" });
  });
  it("runs ×3 after a red prompt too (a known prompt red must not hide ×3): the row stays red on the prompt", async () => {
    const explore = vi.fn(async () => ({
      ok: true,
      error: null,
      seen: { options: 3 },
    }));
    const red = deps({
      explore,
      prompts: async () => ({
        ok: false,
        selected: { ok: true },
        open: { ok: false, error: "landed in src/components/Counter.tsx" },
        seen: {},
      }),
    });
    const code = await realWorldMain(
      {
        realWorld: ["demo"],
        out: red.out,
        start: true,
        canvas: true,
        prompts: true,
        explore: true,
        cellTimeoutMs: 1000,
      },
      red.deps,
    );
    expect(explore).toHaveBeenCalledTimes(1);
    expect(code).toBe(1);
    const result = JSON.parse(
      readFileSync(join(red.out, "real-world", "demo", "result.json"), "utf8"),
    );
    expect(result.explore).toMatchObject({ ok: true });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/^prompt: /);
    expect(result.error).not.toMatch(/explore/);
    const bugs = JSON.parse(
      readFileSync(join(red.out, "real-world", "bugs.json"), "utf8"),
    );
    expect(bugs[0]).toMatchObject({ lane: "engine", stage: "prompt" });
    expect(
      readFileSync(join(red.out, "real-world", "report.md"), "utf8"),
    ).toMatch(/×3 Pick: 1\/1 app/);
  });
  it("a red prompt and a red ×3 both show in the row's error", async () => {
    const explore = vi.fn(async () => ({
      ok: false,
      error: "the pick changed no file",
      seen: {},
    }));
    const red = deps({
      explore,
      prompts: async () => ({
        ok: false,
        selected: { ok: false, error: "x" },
        open: { ok: true },
        seen: {},
      }),
    });
    await realWorldMain(
      {
        realWorld: ["demo"],
        out: red.out,
        start: true,
        canvas: true,
        prompts: true,
        explore: true,
        cellTimeoutMs: 1000,
      },
      red.deps,
    );
    const result = JSON.parse(
      readFileSync(join(red.out, "real-world", "demo", "result.json"), "utf8"),
    );
    expect(result.error).toMatch(
      /^prompt: .*; explore: the pick changed no file$/,
    );
  });
  it("a throw from ×3 after a red prompt keeps both", async () => {
    const explore = vi.fn(async () => {
      throw new Error("browser closed");
    });
    const red = deps({
      explore,
      prompts: async () => ({
        ok: false,
        selected: { ok: false, error: "x" },
        open: { ok: true },
        seen: {},
      }),
    });
    await realWorldMain(
      {
        realWorld: ["demo"],
        out: red.out,
        start: true,
        canvas: true,
        prompts: true,
        explore: true,
        cellTimeoutMs: 1000,
      },
      red.deps,
    );
    const result = JSON.parse(
      readFileSync(join(red.out, "real-world", "demo", "result.json"), "utf8"),
    );
    expect(result.explore).toMatchObject({
      ok: false,
      error: "inspa: browser closed",
    });
    expect(result.prompts.ok).toBe(false);
    expect(result.error).toMatch(
      /^prompt: .*; explore: inspa: browser closed$/,
    );
  });
  it("skips ×3 with --no-explore", async () => {
    const explore = vi.fn(async () => ({ ok: true, error: null, seen: {} }));
    const off = deps({ explore });
    const code = await realWorldMain(
      {
        realWorld: ["demo"],
        out: off.out,
        start: true,
        canvas: true,
        prompts: true,
        explore: false,
        cellTimeoutMs: 1000,
      },
      off.deps,
    );
    expect(code).toBe(0);
    expect(explore).not.toHaveBeenCalled();
  });
});
