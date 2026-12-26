import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FakeAgent } from "./agent/fake.js";
import { slugify } from "./naming.js";
import type { AgentAdapter, EditTask } from "@inspa/agents";
import type { DevServerStarter } from "./devserver.js";
import { getFreePort, npmDevServer, waitForHttp } from "./devserver.js";
import { cleanupVariants, cleanupVariantsOnSignal, createVariants, liveVariantIds, variantBranch } from "./variants.js";

const FIXTURE = fileURLToPath(new URL("../test/fixtures/basic", import.meta.url));

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

const task: EditTask = {
  prompt: "Make the summary stand out",
  context: { target: { file: "src/App.tsx", line: 7, component: "App" } },
};

/** Mock dev server: records starts/stops, never spawns anything. */
function mockStarter() {
  const started: { cwd: string; port: number }[] = [];
  const stopped: number[] = [];
  const start: DevServerStarter = async ({ cwd, port }) => {
    started.push({ cwd, port });
    return { url: `http://localhost:${port}/`, stop: async () => void stopped.push(port) };
  };
  return { start, started, stopped };
}

let dir: string;
let repo: string;

let templateDir: string;
let template: string;

// Build the committed fixture repo once per file (`git init` + commit is ~6 git spawns) and copy it per test (#432).
beforeAll(async () => {
  templateDir = await mkdtemp(path.join(tmpdir(), "inspa-variants-tpl-"));
  template = path.join(templateDir, "repo");
  await cp(FIXTURE, template, { recursive: true });
  git(template, "init", "-q", "-b", "main");
  git(template, "config", "user.email", "test@example.com");
  git(template, "config", "user.name", "Test");
  git(template, "config", "commit.gpgsign", "false");
  git(template, "add", "-A");
  git(template, "commit", "-q", "-m", "init");
});

afterAll(async () => {
  await rm(templateDir, { recursive: true, force: true });
});

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-variants-"));
  repo = path.join(dir, "repo");
  // A plain copy of the committed template: each test still gets its own repo (#432).
  await cp(template, repo, { recursive: true });
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("slugify / variantBranch", () => {
  it("makes safe branch slugs", () => {
    expect(slugify("Make the Header *BLUE*!")).toBe("make-the-header-blue");
    expect(slugify("   ")).toBe("variant");
    expect(slugify("x".repeat(100))).toHaveLength(40);
    expect(variantBranch("blue", 0)).toBe("inspa/blue-a");
    expect(variantBranch("blue", 2)).toBe("inspa/blue-c");
  });
});

describe("createVariants with planned directions (#188)", () => {
  it("gives each run its own direction, reports diffs/findings, and flags files outside the selected component", async () => {
    const dev = mockStarter();
    const seen: EditTask[] = [];
    const fake = new FakeAgent();
    // Variant b also touches a file outside the selected component.
    const agent: AgentAdapter = {
      name: "spy",
      run: async (t, opts) => {
        seen.push(t);
        const r = await fake.run(t, opts);
        if (t.variant === 1) await writeFile(path.join(opts.cwd, "src/Button.tsx"), "export const Button = () => <button>Hi</button>;\n");
        return r;
      },
    };
    await mkdir(path.join(repo, ".inspa/context"), { recursive: true });
    await writeFile(path.join(repo, ".inspa/context/Brief.md"), "Keep it calm.");
    const directions = [
      { name: "Warm", changes: ["background --color-warm"] },
      { name: "Cool", changes: ["background --color-cool"] },
    ];
    const variants = await createVariants({ root: repo, n: 2, slug: "dirs", task, agent, directions, startDevServer: dev.start });
    try {
      expect(seen.map((t) => t.direction?.name).sort()).toEqual(["Cool", "Warm"]);
      // Each works in its own folder, and reads the project's saved context there.
      expect(seen.map((t) => t.contextFiles?.map((f) => f.path))).toEqual([[".inspa/context/Brief.md"], [".inspa/context/Brief.md"]]);
      const [a, b] = variants;
      expect(a!.direction).toEqual(directions[0]);
      expect(a!.outsideScope).toEqual([]);
      expect(a!.diffs.map((d) => d.file)).toEqual(["src/App.tsx"]);
      expect(a!.diffs[0]!.diff).toContain("+");
      expect(a!.findings).toBeDefined();
      expect(b!.changedFiles).toEqual(["src/App.tsx", "src/Button.tsx"]);
      expect(b!.outsideScope).toEqual(["src/Button.tsx"]);
      expect(b!.summary).toMatch(/^Cool: FakeAgent set/);
    } finally {
      await cleanupVariants({ root: repo, variants });
    }
  });

  it("rejects a directions list whose length isn't n", async () => {
    await expect(createVariants({ root: repo, n: 3, slug: "x", task, agent: new FakeAgent(), directions: [{ name: "A", changes: [] }] })).rejects.toThrow(
      /1 directions for 3 variants/,
    );
  });
});

describe("createVariants", () => {
  it("keeps dev-server output (node_modules/, .vite/) out of git status in a repo with no .gitignore (#158, #288)", async () => {
    expect(existsSync(path.join(repo, ".gitignore"))).toBe(false);
    // A dev server that writes what Vite writes on start.
    const start: DevServerStarter = async ({ cwd, port }) => {
      await mkdir(path.join(cwd, "node_modules", ".vite", "deps"), { recursive: true });
      await writeFile(path.join(cwd, "node_modules", ".vite", "deps", "_metadata.json"), "{}");
      await mkdir(path.join(cwd, ".vite"), { recursive: true });
      await writeFile(path.join(cwd, ".vite", "cache.json"), "{}");
      return { url: `http://localhost:${port}/`, stop: async () => {} };
    };
    const variants = await createVariants({ root: repo, n: 2, slug: "Exclude", task, agent: new FakeAgent(), startDevServer: start });
    for (const v of variants) {
      expect(existsSync(path.join(v.worktree, "node_modules", ".vite"))).toBe(true);
      // The exact check handoff makes before it will hand a branch off.
      expect(git(v.worktree, "status", "--porcelain", "--untracked-files=normal")).toBe("");
      expect(existsSync(path.join(v.worktree, ".gitignore"))).toBe(false);
    }
    // The user's .gitignore is never created or edited; the exclude is written once.
    expect(existsSync(path.join(repo, ".gitignore"))).toBe(false);
    const exclude = await readFile(path.join(repo, ".git", "info", "exclude"), "utf8");
    expect(exclude.match(/^node_modules\/$/gm)).toHaveLength(1);
    expect(exclude.match(/^\.vite\/$/gm)).toHaveLength(1);
    const again = await createVariants({ root: repo, n: 1, slug: "Exclude again", task, agent: new FakeAgent(), startDevServer: start });
    expect((await readFile(path.join(repo, ".git", "info", "exclude"), "utf8")).match(/^node_modules\/$/gm)).toHaveLength(1);
    await cleanupVariants({ root: repo, variants: [...variants, ...again] });
  });

  it("creates N worktrees on inspa/<slug>-a|b|c, edits each, starts a server per worktree", async () => {
    const dev = mockStarter();
    const variants = await createVariants({ root: repo, n: 3, slug: "Summary", task, agent: new FakeAgent(), startDevServer: dev.start });

    expect(variants.map((v) => v.branch)).toEqual(["inspa/summary-a", "inspa/summary-b", "inspa/summary-c"]);
    expect(variants.map((v) => v.id)).toEqual(["summary-a", "summary-b", "summary-c"]);
    const ports = new Set(dev.started.map((s) => s.port));
    expect(ports.size).toBe(3);
    for (const [i, v] of variants.entries()) {
      expect(v.worktree).toBe(path.join(repo, ".inspa", "worktrees", v.id));
      expect(v.url).toMatch(/^http:\/\/localhost:\d+\/$/);
      expect(v.baseRef).toBe("main");
      expect(dev.started.map((s) => s.cwd)).toContain(v.appDir);
      // Each variant got its own deterministic edit, committed on its branch.
      const src = await readFile(path.join(v.worktree, "src/App.tsx"), "utf8");
      expect(src).toContain(`data-inspa-edit="${"abc"[i]}"`);
      expect(git(v.worktree, "status", "--porcelain")).toBe("");
      expect(git(repo, "log", "-1", "--format=%s", v.branch)).toBe(`Make the summary stand out (Inspa option ${"ABC"[i]})`);
      expect(git(repo, "diff", "--name-only", "main", v.branch)).toBe("src/App.tsx");
    }
    // The main working tree is untouched and .inspa/ is ignored by its own .gitignore,
    // without editing the user's .gitignore or .git/info/exclude.
    expect(git(repo, "status", "--porcelain", "--untracked-files=all")).toBe("");
    expect(await readFile(path.join(repo, ".inspa", ".gitignore"), "utf8")).toContain("*");
    const exclude = await readFile(path.join(repo, ".git", "info", "exclude"), "utf8").catch(() => "");
    expect(exclude).not.toContain(".inspa");
    expect(await readFile(path.join(repo, "src/App.tsx"), "utf8")).not.toContain("data-inspa-edit");

    await cleanupVariants({ root: repo, variants });
  });

  it("runs the agents in parallel", async () => {
    let running = 0;
    let peak = 0;
    const agent: AgentAdapter = {
      name: "slow",
      async run() {
        running++;
        peak = Math.max(peak, running);
        await new Promise((r) => setTimeout(r, 50));
        running--;
        return { changedFiles: [], summary: "nothing" };
      },
    };
    const variants = await createVariants({ root: repo, n: 3, slug: "p", task, agent, startDevServer: mockStarter().start });
    expect(peak).toBe(3);
    await cleanupVariants({ root: repo, variants });
  });

  it("picks a fresh slug when the branches already exist", async () => {
    git(repo, "branch", "inspa/dup-b");
    const variants = await createVariants({ root: repo, n: 2, slug: "dup", task, agent: new FakeAgent(), startDevServer: mockStarter().start });
    expect(variants.map((v) => v.branch)).toEqual(["inspa/dup-2-a", "inspa/dup-2-b"]);
    await cleanupVariants({ root: repo, variants });
  });

  it("works when the app lives in a subdirectory of the repo", async () => {
    const outer = path.join(dir, "mono");
    await cp(repo, path.join(outer, "apps", "web"), { recursive: true });
    await rm(path.join(outer, "apps", "web", ".git"), { recursive: true, force: true });
    git(outer, "init", "-q", "-b", "main");
    git(outer, "config", "user.email", "t@example.com");
    git(outer, "config", "user.name", "T");
    git(outer, "add", "-A");
    git(outer, "commit", "-q", "-m", "init");
    const app = path.join(outer, "apps", "web");
    const dev = mockStarter();
    const [v] = await createVariants({ root: app, n: 1, slug: "sub", task, agent: new FakeAgent(), startDevServer: dev.start });
    expect(v!.appDir).toBe(path.join(v!.worktree, "apps", "web"));
    expect(await readFile(path.join(v!.appDir, "src/App.tsx"), "utf8")).toContain('data-inspa-edit="a"');
    expect(git(outer, "status", "--porcelain")).toBe("");
    await cleanupVariants({ root: app, variants: [v!] });
  });

  // Regression: git reports the real path while root may be an alias (symlink here; 8.3 short names on Windows).
  it.skipIf(process.platform === "win32")("works when root is reached through a path alias", async () => {
    const alias = path.join(dir, "alias");
    await symlink(repo, alias, "dir");
    const [v] = await createVariants({ root: alias, n: 1, slug: "alias", task, agent: new FakeAgent(), startDevServer: mockStarter().start });
    expect(v!.appDir).toBe(v!.worktree);
    expect(await readFile(path.join(v!.appDir, "src/App.tsx"), "utf8")).toContain('data-inspa-edit="a"');
    await cleanupVariants({ root: alias, variants: [v!] });
    expect(git(repo, "branch", "--list", "--format=%(refname:short)", "inspa/*")).toBe("");
  });

  it("drops a failed variant but keeps the others", async () => {
    const fake = new FakeAgent();
    const agent: AgentAdapter = {
      name: "flaky",
      run: (t, o) => (t.variant === 1 ? Promise.reject(new Error("boom")) : fake.run(t, o)),
    };
    const events: string[] = [];
    const variants = await createVariants({
      root: repo,
      n: 3,
      slug: "flaky",
      task,
      agent,
      startDevServer: mockStarter().start,
      onEvent: (id, e) => events.push(`${id}: ${e.message}`),
    });
    expect(variants.map((v) => v.id)).toEqual(["flaky-a", "flaky-c"]);
    expect(events).toContain("flaky-b: Variant failed: boom");
    expect(git(repo, "branch", "--list", "inspa/flaky-b")).toBe("");
    expect(existsSync(path.join(repo, ".inspa/worktrees/flaky-b"))).toBe(false);
    await cleanupVariants({ root: repo, variants });
  });

  it("cleans everything up and throws when every variant fails", async () => {
    const agent: AgentAdapter = { name: "bad", run: () => Promise.reject(new Error("nope")) };
    await expect(createVariants({ root: repo, n: 2, slug: "bad", task, agent, startDevServer: mockStarter().start })).rejects.toThrow(/All variants failed/);
    expect(git(repo, "branch", "--list", "--format=%(refname:short)", "inspa/*")).toBe("");
    expect(git(repo, "worktree", "list").split("\n")).toHaveLength(1);
  });

  it("validates n and the prompt", async () => {
    const base = { root: repo, slug: "x", task, agent: new FakeAgent(), startDevServer: mockStarter().start };
    await expect(createVariants({ ...base, n: 0 })).rejects.toThrow(/n must be/);
    await expect(createVariants({ ...base, n: 27 })).rejects.toThrow(/n must be/);
    await expect(createVariants({ ...base, n: 1, task: { ...task, prompt: " " } })).rejects.toThrow(/prompt/);
  });
});

describe("cleanupVariants", () => {
  it("stops servers, removes unpicked worktrees and branches, keeps the picked branch", async () => {
    const dev = mockStarter();
    const variants = await createVariants({ root: repo, n: 3, slug: "pick", task, agent: new FakeAgent(), startDevServer: dev.start });
    expect(liveVariantIds()).toEqual(expect.arrayContaining(["pick-a", "pick-b", "pick-c"]));

    await cleanupVariants({ root: repo, variants, keep: "pick-b" });

    expect(dev.stopped.sort()).toEqual(dev.started.map((s) => s.port).sort());
    expect(git(repo, "branch", "--list", "--format=%(refname:short)", "inspa/*").replace(/\s+/g, " ").trim()).toBe("inspa/pick-b");
    for (const v of variants) expect(existsSync(v.worktree)).toBe(false);
    expect(git(repo, "worktree", "list").split("\n")).toHaveLength(1);
    expect(liveVariantIds()).not.toContain("pick-a");
    // Safe to call twice.
    await cleanupVariants({ root: repo, variants, keep: "pick-b" });
  });

  it("cleans up all live variants on Ctrl+C (SIGINT)", async () => {
    const dev = mockStarter();
    const variants = await createVariants({ root: repo, n: 2, slug: "sig", task, agent: new FakeAgent(), startDevServer: dev.start });
    const proc = new EventEmitter();
    let exitCode: number | undefined;
    const exited = new Promise<void>((resolve) => {
      cleanupVariantsOnSignal(proc as never, (code) => {
        exitCode = code;
        resolve();
      });
    });
    proc.emit("SIGINT");
    await exited;
    expect(exitCode).toBe(130);
    expect(dev.stopped).toHaveLength(2);
    expect(git(repo, "branch", "--list", "--format=%(refname:short)", "inspa/*")).toBe("");
    for (const v of variants) expect(existsSync(v.worktree)).toBe(false);
    expect(proc.listenerCount("SIGTERM")).toBe(0);
  });
});

describe("dev server helpers", () => {
  let server: Server | undefined;
  afterEach(() => new Promise<void>((r) => (server ? server.close(() => r()) : r())));

  it("getFreePort returns distinct usable ports and waitForHttp waits for a server", async () => {
    const port = await getFreePort();
    expect(port).toBeGreaterThan(0);
    setTimeout(() => {
      server = createServer((_q, s) => s.end("ok")).listen(port, "127.0.0.1");
    }, 300);
    await waitForHttp(`http://127.0.0.1:${port}/`, 5000);
  });

  it("waitForHttp times out", async () => {
    const port = await getFreePort();
    await expect(waitForHttp(`http://127.0.0.1:${port}/`, 300)).rejects.toThrow(/Timed out/);
  });

  it("npmDevServer runs the npm script with the port and stops it", async () => {
    const app = path.join(dir, "app");
    await cp(FIXTURE, app, { recursive: true });
    await writeFile(
      path.join(app, "server.mjs"),
      `import { createServer } from "node:http";
const i = process.argv.indexOf("--port");
createServer((q, s) => s.end("hi")).listen(Number(process.argv[i + 1]), "localhost");`,
    );
    await writeFile(path.join(app, "package.json"), JSON.stringify({ name: "app", private: true, scripts: { dev: "node server.mjs" } }));
    const port = await getFreePort();
    const srv = await npmDevServer({ timeoutMs: 20_000 })({ cwd: app, port });
    expect(srv.url).toBe(`http://localhost:${port}/`);
    const res = await fetch(srv.url);
    expect(await res.text()).toBe("hi");
    await srv.stop();
    await expect(waitForHttp(srv.url, 300)).rejects.toThrow();
  }, 30_000);

  it("npmDevServer reports a script that exits early", async () => {
    const app = path.join(dir, "app2");
    await cp(FIXTURE, app, { recursive: true });
    await writeFile(
      path.join(app, "package.json"),
      JSON.stringify({ name: "app2", private: true, scripts: { dev: "node -e \"console.log('broken'); process.exit(3)\"" } }),
    );
    await expect(npmDevServer({ timeoutMs: 20_000 })({ cwd: app, port: await getFreePort() })).rejects.toThrow(/exited/);
  }, 30_000);
});
