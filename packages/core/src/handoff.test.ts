import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  defaultRunner,
  behaviourChangeText,
  githubRepoUrl,
  handoff,
  HandoffError,
  handoffSlug,
  screenshotterWith,
  shootRequests,
  type ShotPage,
  prBody,
  prTitle,
  compareUrl,
  handoffProblem,
  remoteWebUrl,
  MAX_LISTED_FINDINGS,
  type CommandRunner,
  type Screenshotter,
  PR_FOOTER,
} from "./handoff.js";
import { ScreenshotsUnavailableError } from "./screenshot-browser.js";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

const fakeShots: Screenshotter = async (reqs) => {
  const out: string[] = [];
  for (const r of reqs) {
    writeFileSync(r.pageFile, PNG);
    out.push(r.pageFile);
    if (r.selector && r.elementFile) {
      writeFileSync(r.elementFile, PNG);
      out.push(r.elementFile);
    }
  }
  return out;
};

function sh(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

interface Call {
  cmd: string;
  args: string[];
}

/**
 * Real git; `gh` is mocked. Records every call.
 * `fail`: `gh pr create` fails; `unauthed`: `gh auth status` fails; `read`: only read access to the repo.
 */
function mockRunner(gh: "ok" | "missing" | "fail" | "unauthed" | "read" = "ok"): {
  run: CommandRunner;
  calls: Call[];
} {
  const calls: Call[] = [];
  const run: CommandRunner = async (cmd, args, opts) => {
    calls.push({ cmd, args });
    if (cmd === "gh") {
      if (gh === "missing") return { code: 127, stdout: "", stderr: "spawn gh ENOENT" };
      if (args[0] === "--version") return { code: 0, stdout: "gh version 2.0.0", stderr: "" };
      if (args[0] === "auth") {
        return gh === "unauthed"
          ? { code: 1, stdout: "", stderr: "You are not logged into any GitHub hosts. To log in, run: gh auth login" }
          : { code: 0, stdout: "", stderr: "Logged in to github.com account acme" };
      }
      if (args[0] === "repo") return { code: 0, stdout: gh === "read" ? "READ\n" : "WRITE\n", stderr: "" };
      if (gh === "fail") return { code: 1, stdout: "", stderr: "GraphQL: Resource not accessible by integration (createPullRequest)" };
      return { code: 0, stdout: "https://github.com/acme/app/pull/7\n", stderr: "" };
    }
    return defaultRunner(cmd, args, opts);
  };
  return { run, calls };
}

let dir: string;
let root: string;
let bare: string;

/** Every ref on the bare remote, one per line, sorted. */
const remoteRefs = () => sh(bare, "for-each-ref", "--format=%(refname)").split("\n").filter(Boolean).sort().join("\n");

// Building the repo pair costs ~11 git processes, which take seconds on a loaded CI box. Build it once per
// file and give each test a fresh copy: same files, refs and config, only the remote path is re-pointed (#401).
let template: string;

beforeAll(() => {
  template = mkdtempSync(path.join(tmpdir(), "inspa-handoff-template-"));
  const tBare = path.join(template, "remote.git");
  const tRoot = path.join(template, "work");
  execFileSync("git", ["init", "--quiet", "--bare", "-b", "main", tBare]);
  execFileSync("git", ["init", "--quiet", "-b", "main", tRoot]);
  sh(tRoot, "config", "user.email", "test@example.com");
  sh(tRoot, "config", "user.name", "Test");
  sh(tRoot, "config", "commit.gpgsign", "false");
  writeFileSync(path.join(tRoot, ".gitignore"), ".inspa/\n");
  writeFileSync(path.join(tRoot, "App.tsx"), "export const App = () => <h1>Hi</h1>;\n");
  sh(tRoot, "add", ".");
  sh(tRoot, "commit", "--quiet", "-m", "init");
  sh(tRoot, "remote", "add", "origin", tBare);
  sh(tRoot, "push", "--quiet", "-u", "origin", "main");
  sh(tRoot, "branch", "inspa/blue-header-a");
});

afterAll(() => {
  rmSync(template, { recursive: true, force: true });
});

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "inspa-handoff-test-"));
  bare = path.join(dir, "remote.git");
  root = path.join(dir, "work");
  cpSync(template, dir, { recursive: true });
  sh(root, "remote", "set-url", "origin", bare);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const base = () => ({
  root,
  branch: "inspa/blue-header-a",
  baseRef: "main",
  beforeUrl: "http://localhost:5173/",
  afterUrl: "http://localhost:5174/",
  selector: "h1",
  prompt: "make the header blue\nand bigger",
  notes: "Uses --color-primary.",
  source: { file: "src/App.tsx", line: 1, component: "App" },
  screenshot: fakeShots,
});

describe("handoff", () => {
  it("pushes the branch and a screenshots side ref, and opens a draft PR with gh (never merges)", async () => {
    const { run, calls } = mockRunner("ok");
    const branchBefore = sh(root, "rev-parse", "inspa/blue-header-a");
    const res = await handoff({ ...base(), run });

    expect(res.prUrl).toBe("https://github.com/acme/app/pull/7");
    expect(res.branch).toBe("inspa/blue-header-a");
    expect(res.manualSteps).toBeUndefined();
    expect(res.screenshotsRef).toBe("refs/inspa/screenshots/blue-header-a");
    expect(res.screenshots).toEqual(["before.png", "before-element.png", "after.png", "after-element.png"]);

    // The handoff branch gets NO screenshot commit: merging it adds no PNGs to history.
    expect(sh(root, "rev-parse", "inspa/blue-header-a")).toBe(branchBefore);
    expect(sh(bare, "rev-parse", "inspa/blue-header-a")).toBe(branchBefore);
    expect(sh(bare, "ls-tree", "-r", "--name-only", "inspa/blue-header-a")).not.toContain(".png");
    // The screenshots live in a parentless commit on the side ref, locally and on the remote.
    const ref = res.screenshotsRef!;
    const sha = sh(bare, "rev-parse", ref);
    expect(sh(root, "rev-parse", ref)).toBe(sha);
    expect(sh(bare, "ls-tree", "--name-only", ref).split("\n").sort()).toEqual(["after-element.png", "after.png", "before-element.png", "before.png"]);
    expect(sh(bare, "rev-list", "--count", ref)).toBe("1");
    // Not reachable from the branch (exit 1 → throws).
    expect(() => sh(bare, "merge-base", "--is-ancestor", ref, "inspa/blue-header-a")).toThrow();
    // Working tree untouched; we're still on main and git status is clean.
    expect(sh(root, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(sh(root, "status", "--porcelain", "--untracked-files=all")).toBe("");

    const create = calls.find((c) => c.cmd === "gh" && c.args[0] === "pr");
    expect(create?.args.slice(0, 3)).toEqual(["pr", "create", "--draft"]);
    expect(create?.args).toEqual(expect.arrayContaining(["--base", "main", "--head", "inspa/blue-header-a"]));
    expect(create?.args[create.args.indexOf("--title") + 1]).toBe("Make the header blue");

    // Nothing ever merges.
    for (const c of calls) {
      expect(c.args).not.toContain("merge");
      // `git merge-base` (read-only, for the design-system check) is the only "merge" allowed.
      expect(c.args.join(" ")).not.toMatch(/\bmerge\b(?!-base)/);
      expect(["merge", "pull", "rebase"]).not.toContain(c.args[0]);
    }
    expect(calls.filter((c) => c.args[0]?.startsWith("merge")).every((c) => c.args[0] === "merge-base")).toBe(true);
  });

  it("embeds the images from the screenshots commit in the PR body", async () => {
    sh(root, "remote", "set-url", "origin", "git@github.com:acme/app.git");
    sh(root, "remote", "set-url", "--push", "origin", bare);
    let body = "";
    const { run: inner } = mockRunner("ok");
    const run: CommandRunner = async (cmd, args, opts) => {
      if (cmd === "gh" && args[0] === "pr") body = readFileSync(args[args.indexOf("--body-file") + 1]!, "utf8");
      return inner(cmd, args, opts);
    };
    const res = await handoff({ ...base(), run });
    const sha = sh(root, "rev-parse", res.screenshotsRef!);
    expect(body).toContain(`![before](https://github.com/acme/app/blob/${sha}/before.png?raw=true)`);
    expect(body).toContain(`![after-element](https://github.com/acme/app/blob/${sha}/after-element.png?raw=true)`);
    expect(body).toContain("not on this branch");
    expect(body).toContain("git push origin :refs/inspa/screenshots/blue-header-a");
  });

  it("can be re-run with unchanged screenshots: keeps the same screenshots commit, still pushes and opens the PR", async () => {
    const first = await handoff({ ...base(), run: mockRunner("fail").run });
    expect(first.prUrl).toBeNull();
    const shots = sh(root, "rev-parse", first.screenshotsRef!);

    const { run } = mockRunner("ok");
    const res = await handoff({ ...base(), run });
    expect(res.prUrl).toBe("https://github.com/acme/app/pull/7");
    expect(res.screenshots).toEqual(first.screenshots);
    expect(sh(root, "rev-parse", res.screenshotsRef!)).toBe(shots);
    expect(sh(bare, "rev-parse", res.screenshotsRef!)).toBe(shots);
    expect(sh(root, "status", "--porcelain")).toBe("");
  });

  it("replaces the screenshots commit on re-run when the screenshots changed", async () => {
    const first = await handoff({ ...base(), run: mockRunner("fail").run });
    const shots = sh(root, "rev-parse", first.screenshotsRef!);
    const other = Buffer.concat([PNG, Buffer.from("changed")]);
    const changedShots: Screenshotter = async (reqs) => {
      const out = await fakeShots(reqs);
      writeFileSync(reqs[1]!.pageFile, other);
      return out;
    };
    await handoff({
      ...base(),
      screenshot: changedShots,
      run: mockRunner("ok").run,
    });
    const now = sh(root, "rev-parse", first.screenshotsRef!);
    expect(now).not.toBe(shots);
    expect(sh(bare, "rev-parse", first.screenshotsRef!)).toBe(now);
  });

  describe("commitScreenshots: true (legacy)", () => {
    const legacy = () => ({ ...base(), commitScreenshots: true });

    it("commits screenshots on the branch under .inspa/handoffs/<slug>/", async () => {
      const res = await handoff({ ...legacy(), run: mockRunner("ok").run });
      expect(res.screenshotsRef).toBeUndefined();
      expect(res.screenshots).toEqual([
        ".inspa/handoffs/blue-header-a/before.png",
        ".inspa/handoffs/blue-header-a/before-element.png",
        ".inspa/handoffs/blue-header-a/after.png",
        ".inspa/handoffs/blue-header-a/after-element.png",
      ]);
      const tree = sh(bare, "ls-tree", "-r", "--name-only", "inspa/blue-header-a");
      for (const s of res.screenshots) expect(tree).toContain(s);
      expect(sh(bare, "log", "-1", "--format=%s", "inspa/blue-header-a")).toBe("Inspa handoff: Make the header blue");
      expect(sh(bare, "ls-tree", "-r", "--name-only", "main")).not.toContain(".inspa");
      expect(sh(root, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
      expect(sh(root, "for-each-ref", "refs/inspa/")).toBe("");
    });

    it("skips the empty commit on re-run with unchanged screenshots", async () => {
      await handoff({ ...legacy(), run: mockRunner("fail").run });
      const head = sh(root, "rev-parse", "inspa/blue-header-a");
      const { run, calls } = mockRunner("ok");
      await handoff({ ...legacy(), run });
      expect(sh(root, "rev-parse", "inspa/blue-header-a")).toBe(head);
      expect(calls.some((c) => c.cmd === "git" && c.args[0] === "commit")).toBe(false);
    });

    it("works when the branch is already checked out, without a selector", async () => {
      sh(root, "switch", "--quiet", "inspa/blue-header-a");
      const { selector: _s, ...opts } = legacy();
      const res = await handoff({ ...opts, run: mockRunner("ok").run });
      expect(res.screenshots).toEqual([".inspa/handoffs/blue-header-a/before.png", ".inspa/handoffs/blue-header-a/after.png"]);
      expect(sh(root, "rev-parse", "--abbrev-ref", "HEAD")).toBe("inspa/blue-header-a");
      expect(existsSync(path.join(root, ".inspa", "handoffs", "blue-header-a", "after.png"))).toBe(true);
    });
  });

  it("gh not on PATH: the branch and the screenshots ref are still pushed, with git", async () => {
    const { run, calls } = mockRunner("missing");
    const res = await handoff({ ...base(), run });
    expect(res.prUrl).toBeNull();
    expect(res.manualReason).toContain("isn't installed");
    expect(res.manualReason).toContain("pushed the branch with git");
    expect(res.manualSteps).toContain("Make the header blue");
    // The branch is up: the steps start at opening the PR.
    expect(res.manualSteps).toMatch(/^1\. Open a draft PR/);
    expect(res.manualSteps).not.toContain("Push the branch");
    expect(calls.some((c) => c.cmd === "gh" && c.args[0] === "pr")).toBe(false);
    expect(remoteRefs()).toBe("refs/heads/inspa/blue-header-a\nrefs/heads/main\nrefs/inspa/screenshots/blue-header-a");
    expect(sh(bare, "rev-parse", "inspa/blue-header-a")).toBe(sh(root, "rev-parse", "inspa/blue-header-a"));
  });

  it("gh pr create fails after the push: deletes the pushed branch and screenshots ref", async () => {
    const { run } = mockRunner("fail");
    const res = await handoff({ ...base(), run });
    expect(res.prUrl).toBeNull();
    expect(res.warning).toBeUndefined();
    expect(res.manualReason).toContain("removed the branch it had pushed");
    expect(res.manualDetails).toContain("Resource not accessible");
    expect(res.manualSteps).not.toContain("Resource not accessible");
    expect(res.manualSteps).toMatch(/^1\. Push the branch/);
    expect(res.manualSteps).toContain("and its screenshots");
    // Nothing stray on the remote; the local branch and screenshots ref are kept.
    expect(remoteRefs()).toBe("refs/heads/main");
    expect(sh(root, "rev-parse", "--verify", res.screenshotsRef!)).toMatch(/^[0-9a-f]{40}$/);
  });

  it("includes the push command when there is no remote, and gh is never called", async () => {
    sh(root, "remote", "remove", "origin");
    const { run, calls } = mockRunner("ok");
    const res = await handoff({ ...base(), run });
    expect(res.prUrl).toBeNull();
    expect(res.manualSteps).toContain("git push -u origin inspa/blue-header-a");
    expect(calls.some((c) => c.cmd === "gh")).toBe(false);
  });

  it("does not call gh when gh: false", async () => {
    const { run, calls } = mockRunner("ok");
    const res = await handoff({ ...base(), gh: false, run });
    expect(res.prUrl).toBeNull();
    expect(calls.some((c) => c.cmd === "gh")).toBe(false);
  });

  it("works when the branch is already checked out, without a selector", async () => {
    sh(root, "switch", "--quiet", "inspa/blue-header-a");
    const { run } = mockRunner("ok");
    const { selector: _s, ...opts } = base();
    const res = await handoff({ ...opts, run });
    expect(res.screenshots).toEqual(["before.png", "after.png"]);
    expect(sh(root, "rev-parse", "--abbrev-ref", "HEAD")).toBe("inspa/blue-header-a");
    expect(sh(root, "status", "--porcelain", "--untracked-files=all")).toBe("");
  });

  it("no remote: manual steps push both the branch and the screenshots ref", async () => {
    sh(root, "remote", "remove", "origin");
    const res = await handoff({ ...base(), run: mockRunner("ok").run });
    expect(res.manualSteps).toContain("git push origin +refs/inspa/screenshots/blue-header-a:refs/inspa/screenshots/blue-header-a");
  });

  it("errors clearly when the branch does not exist", async () => {
    const { run } = mockRunner();
    await expect(handoff({ ...base(), branch: "inspa/nope", run })).rejects.toThrow(/Branch "inspa\/nope" does not exist/);
  });

  it("errors clearly when the working tree is dirty", async () => {
    writeFileSync(path.join(root, "App.tsx"), "changed\n");
    const { run, calls } = mockRunner();
    const err = await handoff({ ...base(), run }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HandoffError);
    expect(String(err)).toMatch(/uncommitted changes/);
    expect(calls.some((c) => c.args[0] === "push")).toBe(false);
  });
});

describe("handoff without screenshots (#184)", () => {
  const offline: Screenshotter = async () => {
    throw new ScreenshotsUnavailableError(
      "no Edge or Chrome was found, and downloading the screenshot browser failed (getaddrinfo ENOTFOUND cdn.playwright.dev)",
    );
  };

  it("still pushes the branch and opens the draft PR, saying why the screenshots were skipped", async () => {
    let body = "";
    const { run: inner, calls } = mockRunner("ok");
    const run: CommandRunner = async (cmd, args, opts) => {
      if (cmd === "gh" && args[0] === "pr") body = readFileSync(args[args.indexOf("--body-file") + 1]!, "utf8");
      return inner(cmd, args, opts);
    };
    const res = await handoff({ ...base(), screenshot: offline, run });
    expect(res.prUrl).toBe("https://github.com/acme/app/pull/7");
    expect(res.screenshots).toEqual([]);
    expect(res.screenshotsRef).toBeUndefined();
    expect(res.screenshotsSkipped).toContain("downloading the screenshot browser failed");
    expect(sh(bare, "rev-parse", "inspa/blue-header-a")).toBe(sh(root, "rev-parse", "inspa/blue-header-a"));
    // No screenshots ref is created or pushed.
    expect(() => sh(root, "rev-parse", "--verify", "--quiet", "refs/inspa/screenshots/blue-header-a")).toThrow();
    expect(calls.some((c) => c.args.some((a) => a.includes("refs/inspa/screenshots")))).toBe(false);
    expect(body).toContain("Screenshots were skipped: no Edge or Chrome was found");
    expect(body).not.toContain("| Before | After |");
    expect(body).toContain("Inspa never merges");
  });

  it("turns any other screenshot error into a one-line reason (no raw Playwright box)", async () => {
    const broken: Screenshotter = async () => {
      throw new Error("browserType.launch: Executable doesn't exist at /x\n╔═══╗\n║ npx playwright install ║\n╚═══╝");
    };
    const res = await handoff({ ...base(), screenshot: broken, gh: false, run: mockRunner("ok").run });
    expect(res.screenshotsSkipped).toBe("the browser couldn't take them");
    expect(res.screenshotsSkippedDetails).toBe("browserType.launch: Executable doesn't exist at /x");
    expect(res.manualSteps).toContain("Screenshots were skipped: the browser couldn't take them.");
    expect(res.manualSteps).not.toContain("browserType.launch");
    expect(res.manualSteps).not.toContain("and its screenshots");
  });
});

describe("handoff helpers", () => {
  it("prTitle uses the first prompt line, capitalized and truncated", () => {
    expect(prTitle("  make it pop\nmore")).toBe("Make it pop");
    expect(prTitle("")).toBe("Inspa design handoff");
    const long = prTitle("x".repeat(100));
    expect(long.length).toBe(72);
    expect(long.endsWith("…")).toBe(true);
  });

  it("handoffSlug strips the inspa/ prefix", () => {
    expect(handoffSlug("inspa/Blue Header-a")).toBe("blue-header-a");
    expect(handoffSlug("feature/x")).toBe("feature-x");
  });

  it("githubRepoUrl parses https and ssh remotes", () => {
    expect(githubRepoUrl("git@github.com:acme/app.git")).toBe("https://github.com/acme/app");
    expect(githubRepoUrl("https://github.com/acme/app")).toBe("https://github.com/acme/app");
    expect(githubRepoUrl("/tmp/remote.git")).toBeNull();
  });

  it("prBody contains prompt, notes, source and screenshot links", () => {
    const body = prBody({
      prompt: "make the header blue",
      notes: "Uses tokens",
      source: { file: "src/App.tsx", line: 3, component: "App" },
      branch: "inspa/x-a",
      screenshots: [".inspa/handoffs/x-a/before.png", ".inspa/handoffs/x-a/after.png"],
      repoUrl: "https://github.com/acme/app",
    });
    expect(body).toContain("> make the header blue");
    expect(body).toContain("Uses tokens");
    expect(body).toContain("`<App> src/App.tsx:3`");
    expect(body).toContain("![before](https://github.com/acme/app/blob/inspa/x-a/.inspa/handoffs/x-a/before.png?raw=true)");
    expect(body).toContain("- `.inspa/handoffs/x-a/after.png`");
  });

  it("prBody says Behaviour change first for an option that changes logic, and nothing for a visual one (#239)", () => {
    const base = { prompt: "overdue rows first", branch: "inspa/x-a", screenshots: [] };
    expect(prBody(base)).not.toContain("Behaviour change");
    const body = prBody({
      ...base,
      behaviourChange: {
        reasons: ['src/InvoiceTable.tsx: sorting/logic: "const rows = sortBy(invoices, (i) => !i.overdue)"', "package.json: new dependency\n `lodash`"],
      },
    });
    expect(
      body.startsWith(
        '## Design handoff from Inspa\n\n**Behaviour change**: src/InvoiceTable.tsx: sorting/logic: "const rows = sortBy(invoices, (i) => !i.overdue)"; package.json: new dependency \\`lodash\\`. Review it as code, not only how it looks.\n\n**Prompt**',
      ),
    ).toBe(true);
    expect(behaviourChangeText({ reasons: [] })).toBe("**Behaviour change**: changes logic, not only how it looks");
    expect(behaviourChangeText({ reasons: ["x".repeat(2000)] }).length).toBeLessThan(700);
  });
});

describe("handoff polish (#193)", () => {
  it("title names the option without the ask; body has What changed, a repo-relative Source and the review guide", async () => {
    mkdirSync(path.join(root, "apps", "web", "src"), { recursive: true });
    const { run } = mockRunner("ok");
    const res = await handoff({
      ...base(),
      run,
      gh: false,
      prompt: "Make the table denser, give me 3 options",
      option: "b",
      summary: "Cut the row padding to --space-2 and the font to 13px.",
      sourceRoot: path.join(root, "apps", "web"),
      source: { file: "src/InvoiceTable.tsx", line: 42, component: "InvoiceTable" },
    });
    const steps = res.manualSteps!;
    expect(steps).toContain("   Title: Make the table denser (Inspa handoff, option B)");
    expect(steps).toContain("## What changed\n\nCut the row padding to --space-2 and the font to 13px.");
    expect(steps).toContain("**Source:** `<InvoiceTable> apps/web/src/InvoiceTable.tsx:42`");
    // No public docs site yet (#1641): the footer names no link, and nothing points at the private repo.
    expect(steps).toContain(PR_FOOTER);
    expect(steps).not.toContain("github.com/kaiserarg");
    // The designer's full prompt is still quoted as they wrote it.
    expect(steps).toContain("> Make the table denser, give me 3 options");
  });

  it("the source stays as given when it is already at the git root", async () => {
    const { run } = mockRunner("ok");
    const res = await handoff({ ...base(), run, gh: false });
    expect(res.manualSteps).toContain("**Source:** `<App> src/App.tsx:1`");
    expect(res.manualSteps).not.toContain("## What changed");
  });
});

describe("handoff design-system check", () => {
  const tokensCss = ":root {\n  --color-primary: #2b59ff;\n  --space-3: 12px;\n}\n";

  function commitOnBranch(files: Record<string, string>) {
    sh(root, "switch", "--quiet", "inspa/blue-header-a");
    for (const [f, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
      writeFileSync(path.join(root, f), text);
    }
    sh(root, "add", ".");
    sh(root, "commit", "--quiet", "-m", "variant edit");
    sh(root, "switch", "--quiet", "main");
  }

  function prBodyFrom(calls: Call[]): string {
    const create = calls.find((c) => c.cmd === "gh" && c.args[0] === "pr")!;
    return create.args[create.args.indexOf("--body-file") + 1]!;
  }

  it("lists off-system values the picked branch added, with suggested tokens", async () => {
    // Tokens live on main (discovered from the working tree), the edit only on the branch.
    writeFileSync(path.join(root, "tokens.css"), tokensCss);
    sh(root, "add", ".");
    sh(root, "commit", "--quiet", "-m", "tokens");
    sh(root, "branch", "-f", "inspa/blue-header-a", "main");
    commitOnBranch({
      "App.tsx": 'export const App = () => (\n  <h1 style={{ color: "#3b82f6", padding: "12px", margin: "13px" }}>Hi</h1>\n);\n',
      "README.md": "color: #ff0000\n", // not a checked file
    });
    const bodies: string[] = [];
    const { run: inner, calls } = mockRunner("ok");
    const run: CommandRunner = async (cmd, args, o) => {
      if (cmd === "gh" && args[0] === "pr") bodies.push(readFileSync(args[args.indexOf("--body-file") + 1]!, "utf8"));
      return inner(cmd, args, o);
    };
    const res = await handoff({ ...base(), run });
    expect(prBodyFrom(calls)).toMatch(/pr-body\.md$/);
    expect(res.designCheck).toEqual({
      findings: [
        { file: "App.tsx", line: 2, kind: "color", value: "#3b82f6", suggestion: "--color-primary" },
        { file: "App.tsx", line: 2, kind: "spacing", value: "12px", suggestion: "--space-3" },
        { file: "App.tsx", line: 2, kind: "spacing", value: "13px" },
      ],
    });
    const body = bodies[0]!;
    expect(body).toContain("## Design-system check");
    expect(body).toContain("- `App.tsx:2` color `#3b82f6` → use `--color-primary`");
    expect(body).toContain("- `App.tsx:2` spacing `13px` (no matching token)");
    expect(body).not.toContain("README.md");
    // The screenshots commit sha depends on the clock; normalise it for the snapshot.
    expect(body.replace(/commit `[0-9a-f]{12}`/g, "commit `<sha>`")).toMatchSnapshot();
    // The design-system check comes before the screenshots.
    expect(body.indexOf("## Design-system check")).toBeLessThan(body.indexOf("## Before / after"));
  });

  it("says no off-system values were found for a clean change", async () => {
    commitOnBranch({ "App.tsx": 'export const App = () => <h1 style={{ color: "var(--color-primary)" }}>Hi</h1>;\n' });
    const res = await handoff({ ...base(), tokens: { "color-primary": "#2b59ff" }, run: mockRunner("missing").run });
    expect(res.designCheck).toEqual({ findings: [] });
    expect(res.manualSteps).toContain("## Design-system check\n\nNo off-system values found.");
  });

  it("lists text/background pairs below WCAG AA, resolving tokens from the tokens file (#466)", async () => {
    writeFileSync(path.join(root, "tokens.css"), ":root {\n  --color-text: #1a1a1a;\n  --color-faint: #b0b0b0;\n  --color-surface: #ffffff;\n}\n");
    sh(root, "add", ".");
    sh(root, "commit", "--quiet", "-m", "tokens");
    sh(root, "branch", "-f", "inspa/blue-header-a", "main");
    commitOnBranch({
      "src/note.css": ".note {\n  color: var(--color-faint);\n  background-color: var(--color-surface);\n}\n",
    });
    const res = await handoff({ ...base(), run: mockRunner("missing").run });
    expect(res.designCheck).toEqual({
      findings: [],
      contrast: [
        {
          file: "src/note.css",
          line: 2,
          foreground: "var(--color-faint)",
          background: "var(--color-surface)",
          ratio: 2.17,
          required: 4.5,
          large: false,
          suggestion: { property: "color", token: "--color-text", ratio: 17.4 },
        },
      ],
    });
    expect(res.manualSteps).toContain(
      "## Design-system check\n\nNo off-system values found.\n\n1 text/background pair below WCAG AA contrast:\n\n" +
        "- `src/note.css:2` `var(--color-faint)` on `var(--color-surface)` is 2.17:1, needs 4.5:1 → use `--color-text` for color (17.4:1)",
    );
    expect(res.manualSteps).toContain("Accessibility and Audit");
  });

  it("lists Next Server Components the branch gave client-only code, read from the branch (#1174)", async () => {
    writeFileSync(path.join(root, "next.config.mjs"), "export default {};\n");
    sh(root, "add", ".");
    sh(root, "commit", "--quiet", "-m", "next");
    sh(root, "branch", "-f", "inspa/blue-header-a", "main");
    commitOnBranch({
      "app/page.tsx": "export default function Page() {\n  return <button onClick={() => {}}>Go</button>;\n}\n",
    });
    const res = await handoff({ ...base(), tokens: {}, run: mockRunner("missing").run });
    expect(res.designCheck).toEqual({
      findings: [],
      clientBoundary: [expect.objectContaining({ file: "app/page.tsx", line: 2, kind: "client-boundary", value: "onClick" })],
    });
    expect(res.manualSteps).toContain(
      "1 Next.js Server Component using client-only code:\n\n" +
        '- `app/page.tsx:2` This file is a Server Component; `onClick` needs "use client" at the top of the file (or move it into a client component).',
    );
  });

  it("only flags values the branch added, not ones already on the base", async () => {
    writeFileSync(path.join(root, "App.tsx"), 'export const App = () => <h1 style={{ color: "#123456" }}>Hi</h1>;\n');
    sh(root, "commit", "--quiet", "-am", "old raw colour");
    sh(root, "branch", "-f", "inspa/blue-header-a", "main");
    commitOnBranch({
      "App.tsx": 'export const App = () => <h1 style={{ color: "#123456" }}>Hi</h1>;\nexport const X = 1;\n',
    });
    const res = await handoff({ ...base(), tokens: {}, run: mockRunner("missing").run });
    expect(res.designCheck).toEqual({ findings: [] });
  });

  it("reports when the check can't run, without failing the handoff", async () => {
    const res = await handoff({ ...base(), baseRef: "no-such-base", run: mockRunner("missing").run });
    expect(res.designCheck).toHaveProperty("error");
    expect(res.manualSteps).toContain("_The check could not run:");
  });

  it("prBody snapshot: clean change", () => {
    const body = prBody({
      prompt: "make the header blue",
      notes: "Uses tokens",
      source: { file: "src/App.tsx", line: 3, component: "App" },
      branch: "inspa/x-a",
      screenshots: [".inspa/handoffs/x-a/before.png", ".inspa/handoffs/x-a/after.png"],
      repoUrl: "https://github.com/acme/app",
      designCheck: { findings: [] },
    });
    expect(body).toContain("## Design-system check\n\nNo off-system values found.");
    expect(body).toMatchSnapshot();
  });

  it("prBody caps a long findings list", () => {
    const findings = Array.from({ length: MAX_LISTED_FINDINGS + 3 }, (_, i) => ({
      file: "a.css",
      line: i + 1,
      kind: "spacing" as const,
      value: "7px",
    }));
    const body = prBody({ prompt: "p", branch: "b", screenshots: [], designCheck: { findings } });
    expect(body).toContain(`${MAX_LISTED_FINDINGS + 3} hard-coded values added instead of design tokens:`);
    expect(body).toContain("- …and 3 more");
    expect(body).not.toContain(`a.css:${MAX_LISTED_FINDINGS + 1}\``);
  });
});

// Real Playwright against a tiny local static page.
const chromiumAvailable = await (async () => {
  try {
    const { chromium } = await import("playwright");
    return existsSync(chromium.executablePath());
  } catch {
    return false;
  }
})();

describe.skipIf(!chromiumAvailable)("screenshotterWith (playwrightScreenshotter on a given browser)", () => {
  let server: Server;
  let url: string;
  let out: string;

  beforeEach(async () => {
    out = mkdtempSync(path.join(tmpdir(), "inspa-shots-"));
    server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end('<!doctype html><body><h1 id="title" style="color:blue">Invoices</h1></body>');
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  });

  afterEach(async () => {
    await new Promise((r) => server.close(r));
    rmSync(out, { recursive: true, force: true });
  });

  it("writes whole-page and element PNGs, skipping a missing element", async () => {
    // Playwright's Chromium, the browser the skipIf above checks for, not whichever system browser
    // sharedScreenshotBrowser() finds first: a runner's Edge took 38 s to over 60 s here (#1185).
    const { chromium } = await import("playwright");
    const shoot = screenshotterWith(() => chromium.launch({ headless: true }));
    const written = await shoot([
      { url, pageFile: path.join(out, "a.png"), selector: "#title", elementFile: path.join(out, "a-el.png") },
      { url, pageFile: path.join(out, "b.png"), selector: "#missing", elementFile: path.join(out, "b-el.png") },
    ]);
    expect(written).toEqual([path.join(out, "a.png"), path.join(out, "a-el.png"), path.join(out, "b.png")]);
    for (const f of written) expect(readFileSync(f).subarray(1, 4).toString()).toBe("PNG");
  }, 60_000);
});

describe("all-or-nothing handoff (#192)", () => {
  /** Point `origin` at GitHub for fetches/URLs, but push to the local bare repo. */
  const githubRemote = () => {
    sh(root, "remote", "set-url", "origin", "git@github.com:acme/app.git");
    sh(root, "remote", "set-url", "--push", "origin", bare);
  };
  /** Wrap a runner: capture the PR body and fail chosen git pushes. */
  const wrap = (inner: CommandRunner, failPush: (args: string[]) => string | null) => {
    const state = { body: "" };
    const run: CommandRunner = async (cmd, args, opts) => {
      if (cmd === "gh" && args[0] === "pr") state.body = readFileSync(args[args.indexOf("--body-file") + 1]!, "utf8");
      if (cmd === "git" && args[0] === "push") {
        const err = failPush(args);
        if (err !== null) return { code: 1, stdout: "", stderr: err };
      }
      return inner(cmd, args, opts);
    };
    return { run, state };
  };

  it("gh missing or signed out on a GitHub project: nothing is pushed, and the result says GitHub isn't connected", async () => {
    githubRemote();
    for (const [state, needs, details] of [
      ["unauthed", "sign-in", "You are not logged into any GitHub hosts"],
      ["missing", "install", "spawn gh ENOENT"],
    ] as const) {
      const { run, calls } = mockRunner(state);
      const res = await handoff({ ...base(), run });
      expect(res).toMatchObject({ prUrl: null, needsGithub: needs, manualReason: "GitHub isn't connected, so nothing was pushed." });
      expect(res.manualDetails).toContain(details);
      expect(res.compareUrl).toBeUndefined();
      expect(calls.some((c) => c.cmd === "gh" && c.args[0] === "pr")).toBe(false);
      expect(remoteRefs()).toBe("refs/heads/main");
    }
  });

  it("read-only access to the repo: no push", async () => {
    githubRemote();
    const { run, calls } = mockRunner("read");
    const res = await handoff({ ...base(), run });
    expect(res.prUrl).toBeNull();
    expect(res.manualReason).toContain("can't push to acme/app (access: read)");
    expect(calls.some((c) => c.cmd === "git" && c.args[0] === "push")).toBe(false);
    expect(remoteRefs()).toBe("refs/heads/main");
  });

  it("gh: false pushes nothing", async () => {
    const res = await handoff({ ...base(), gh: false, run: mockRunner("ok").run });
    expect(res.manualReason).toContain("nothing was pushed");
    expect(remoteRefs()).toBe("refs/heads/main");
  });

  it("push ok, PR fails, and deleting the branch fails: a loud warning with the delete command", async () => {
    const { run } = wrap(mockRunner("fail").run, (args) =>
      args.includes("--delete") && args.includes("inspa/blue-header-a") ? "remote: deletion of protected branch denied" : null,
    );
    const res = await handoff({ ...base(), run });
    expect(res.prUrl).toBeNull();
    expect(res.warning).toBe(
      "Branch `inspa/blue-header-a` was pushed but NO PR was opened. " +
        "Delete it with `git push origin --delete inspa/blue-header-a`, or open the PR by hand below.",
    );
    // The branch is still up, so the steps don't ask to push it again.
    expect(res.manualSteps).not.toContain("Push the branch");
    expect(res.manualSteps!.split("\n")[0]).toMatch(/^1\. Open a draft PR/);
    // The screenshots ref was cleaned up.
    expect(remoteRefs()).toBe("refs/heads/inspa/blue-header-a\nrefs/heads/main");
  });

  it("branch push fails: the already-pushed screenshots ref is deleted, steps lead, error in details", async () => {
    const mock = mockRunner("ok");
    const calls = mock.calls;
    const { run } = wrap(mock.run, (args) => (args[1] === "-u" ? "! [remote rejected] inspa/blue-header-a (pre-receive hook declined)" : null));
    const res = await handoff({ ...base(), run });
    expect(res.prUrl).toBeNull();
    expect(res.manualReason).toBe("Pushing the branch failed, so no PR was opened.");
    expect(res.manualDetails).toContain("pre-receive hook declined");
    expect(res.manualSteps).not.toContain("pre-receive");
    expect(calls.some((c) => c.cmd === "gh" && c.args[0] === "pr")).toBe(false);
    expect(remoteRefs()).toBe("refs/heads/main");
  });

  it("screenshot upload fails: the PR body has no broken image links and no git stderr", async () => {
    githubRemote();
    const stderr = "fatal: unable to access 'https://github.com/acme/app.git/': The requested URL returned error: 413";
    const { run, state } = wrap(mockRunner("ok").run, (args) =>
      args.some((a) => a.includes("refs/inspa/screenshots")) && !args.includes("--delete") ? stderr : null,
    );
    const res = await handoff({ ...base(), run });
    expect(res.prUrl).toBe("https://github.com/acme/app/pull/7");
    const body = state.body;
    expect(body).not.toContain("![");
    expect(body).not.toContain("| Before | After |");
    expect(body).not.toContain("?raw=true"); // no image links (the footer links the review guide)
    expect(body).not.toContain("fatal");
    expect(body).not.toContain("413");
    expect(body).toContain("Screenshots are on the designer's machine in `refs/inspa/screenshots/blue-header-a`; re-run the handoff to attach them.");
    expect(body).toContain("Inspa never merges");
  });

  it("happy path still runs the preflight and pushes both refs", async () => {
    githubRemote();
    const { run, calls } = mockRunner("ok");
    const res = await handoff({ ...base(), run });
    expect(res.prUrl).toBe("https://github.com/acme/app/pull/7");
    expect(calls.find((c) => c.cmd === "gh" && c.args[0] === "repo")?.args).toEqual([
      "repo",
      "view",
      "acme/app",
      "--json",
      "viewerPermission",
      "--jq",
      ".viewerPermission",
    ]);
    expect(remoteRefs()).toBe("refs/heads/inspa/blue-header-a\nrefs/heads/main\nrefs/inspa/screenshots/blue-header-a");
  });
});

it("reads why a push was refused from what git printed", () => {
  const failed = "error: failed to push some refs to 'https://github.com/acme/app.git'";
  expect(handoffProblem(` ! [rejected] a -> a (non-fast-forward)\n${failed}`)).toBe("behind");
  expect(handoffProblem(` ! [remote rejected] a -> a (protected branch hook declined)\n${failed}`)).toBe("refused");
  expect(handoffProblem("remote: Permission to acme/app.git denied to dee.\nfatal: The requested URL returned error: 403")).toBe("no-access");
  expect(handoffProblem("fatal: could not read Username for 'https://github.com': terminal prompts disabled")).toBe("sign-in");
  expect(handoffProblem("fatal: unable to access 'https://github.com/': Could not resolve host: github.com")).toBe("offline");
  expect(handoffProblem(`3 tests failed\n${failed}`)).toBe("own-checks");
  expect(handoffProblem("fatal: something new")).toBe("failed");
});

describe("hand-off without gh (#1454)", () => {
  /** `origin` looks like `url` to Inspa, but pushes go to the local bare repo. */
  const remoteAt = (url: string) => {
    sh(root, "remote", "set-url", "origin", url);
    sh(root, "remote", "set-url", "--push", "origin", bare);
  };
  const upRefs = "refs/heads/inspa/blue-header-a\nrefs/heads/main\nrefs/inspa/screenshots/blue-header-a";
  /** Fail the chosen git pushes with `err`. */
  const failing = (inner: CommandRunner, failPush: (args: string[]) => boolean, err: string): CommandRunner => {
    return async (cmd, args, opts) => (cmd === "git" && args[0] === "push" && failPush(args) ? { code: 128, stdout: "", stderr: err } : inner(cmd, args, opts));
  };

  it("gh signed out, push rejected (no credentials): nothing is left on the remote and the manual steps come back with the reason", async () => {
    remoteAt("https://gitlab.com/acme/app.git");
    const mock = mockRunner("unauthed");
    const run = failing(mock.run, (args) => args[1] === "-u", "fatal: could not read Username for 'https://github.com': terminal prompts disabled");
    const res = await handoff({ ...base(), run });
    expect(res.prUrl).toBeNull();
    expect(res.compareUrl).toBeUndefined();
    expect(res.prBody).toBeUndefined();
    expect(res.manualReason).toBe(
      "gh isn't signed in, and pushing the branch with git failed, so nothing was pushed. Run `gh auth login` to get PRs opened for you.",
    );
    expect(res.manualDetails).toContain("could not read Username");
    expect(res.manualDetails).toContain("You are not logged into any GitHub hosts");
    const steps = res.manualSteps!;
    expect(steps.split("\n")[0]).toBe("1. Push the branch:  git push -u origin inspa/blue-header-a");
    expect(steps).toContain("   and its screenshots:  git push origin +refs/inspa/screenshots/blue-header-a:refs/inspa/screenshots/blue-header-a");
    expect(steps).toContain("2. Open a draft PR:  https://gitlab.com/acme/app/-/merge_requests/new");
    expect(steps).not.toContain("could not read Username");
    // The screenshots ref went up first and was taken back.
    expect(remoteRefs()).toBe("refs/heads/main");
  });

  it("no gh, push rejected (no permission): manual steps, nothing pushed", async () => {
    remoteAt("https://gitlab.com/acme/app.git");
    const run = failing(mockRunner("missing").run, () => true, "remote: Permission to acme/app.git denied to mallory.");
    const res = await handoff({ ...base(), run });
    expect(res.compareUrl).toBeUndefined();
    expect(res.manualReason).toContain("isn't installed, and pushing the branch with git failed, so nothing was pushed");
    expect(res.manualDetails).toContain("Permission to acme/app.git denied");
    expect(res.manualSteps).toMatch(/^1\. Push the branch/);
    expect(remoteRefs()).toBe("refs/heads/main");
  });

  it("GitLab remote: pushed, with a new-merge-request URL carrying the branches, title and description", async () => {
    remoteAt("git@gitlab.com:acme/design/app.git");
    const res = await handoff({ ...base(), run: mockRunner("missing").run });
    expect(remoteRefs()).toBe(upRefs);
    const url = new URL(res.compareUrl!);
    expect(url.origin + url.pathname).toBe("https://gitlab.com/acme/design/app/-/merge_requests/new");
    expect(url.searchParams.get("merge_request[source_branch]")).toBe("inspa/blue-header-a");
    expect(url.searchParams.get("merge_request[target_branch]")).toBe("main");
    expect(url.searchParams.get("merge_request[title]")).toBe("Make the header blue");
    expect(url.searchParams.get("merge_request[description]")).toBe(res.prBody);
    // No GitHub image links for another host: the screenshots are named, not embedded.
    expect(res.prBody).not.toContain("github.com/acme");
  });

  it("Bitbucket remote: pushed, with a new-pull-request URL for the two branches", async () => {
    remoteAt("https://bitbucket.org/acme/app.git");
    const res = await handoff({ ...base(), run: mockRunner("unauthed").run });
    expect(remoteRefs()).toBe(upRefs);
    expect(res.compareUrl).toBe("https://bitbucket.org/acme/app/pull-requests/new?source=inspa%2Fblue-header-a&dest=main");
    expect(res.prTitle).toBe("Make the header blue");
    expect(res.manualSteps!.split("\n")[0]).toBe(`1. Open a draft PR:  ${res.compareUrl}`);
  });

  it("a host Inspa has no page for: still pushed, no compareUrl, the steps say where to go", async () => {
    remoteAt("ssh://git@git.acme.internal/acme/app.git");
    const res = await handoff({ ...base(), run: mockRunner("missing").run });
    expect(remoteRefs()).toBe(upRefs);
    expect(res.compareUrl).toBeUndefined();
    expect(res.manualReason).toContain("Open the pull request on your Git host");
    expect(res.manualSteps).toContain(`your Git host's "new pull request" page for inspa/blue-header-a → main`);
  });

  it("with gh present nothing changes: the PR is opened and there is no compareUrl", async () => {
    remoteAt("https://github.com/acme/app.git");
    const res = await handoff({ ...base(), run: mockRunner("ok").run });
    expect(res.prUrl).toBe("https://github.com/acme/app/pull/7");
    expect(res.compareUrl).toBeUndefined();
    expect(res.prBody).toBeUndefined();
    expect(res.manualSteps).toBeUndefined();
  });

  it("gh: false and no remote still push nothing", async () => {
    const off = await handoff({ ...base(), gh: false, run: mockRunner("missing").run });
    expect(off.compareUrl).toBeUndefined();
    expect(remoteRefs()).toBe("refs/heads/main");
  });

  it("compareUrl / remoteWebUrl: hosts, encoding and the length cap", () => {
    expect(remoteWebUrl("git@github.com:acme/app.git")).toEqual({ host: "github", url: "https://github.com/acme/app" });
    expect(remoteWebUrl("https://gitlab.com/acme/app")).toEqual({ host: "gitlab", url: "https://gitlab.com/acme/app" });
    expect(remoteWebUrl("git@bitbucket.org:acme/app.git")).toEqual({ host: "bitbucket", url: "https://bitbucket.org/acme/app" });
    expect(remoteWebUrl("/srv/git/app.git")).toBeNull();
    expect(remoteWebUrl("https://notgitlab.com.evil.test/acme/app.git")).toBeNull();
    expect(compareUrl({ remoteUrl: "/srv/git/app.git", base: "main", branch: "x" })).toBeNull();
    expect(compareUrl({ remoteUrl: "git@github.com:acme/app.git", base: "main", branch: "inspa/x", title: "A & B #1", body: "a\nb" })).toBe(
      "https://github.com/acme/app/compare/main...inspa/x?expand=1&title=A%20%26%20B%20%231&body=a%0Ab",
    );
    const long = compareUrl({ remoteUrl: "git@github.com:acme/app.git", base: "main", branch: "x", title: "T", body: "é".repeat(4000) })!;
    expect(long).toBe("https://github.com/acme/app/compare/main...x?expand=1&title=T");
  });
});

describe("shootRequests", () => {
  /** A page whose elements are `present` (visible) or `hidden`; anything else is missing. `answers`: what each address answers with, in turn. */
  function stubPage(elements: Record<string, "present" | "hidden">, answers: Record<string, Array<number | Error>> = {}) {
    const elementShots: Array<{ selector: string; timeout: number }> = [];
    const opened: string[] = [];
    const page: ShotPage = {
      goto: async (url) => {
        opened.push(url);
        const next = answers[url]?.shift() ?? 200;
        if (next instanceof Error) throw next;
        return { status: () => next };
      },
      waitForLoadState: async () => undefined,
      screenshot: async () => undefined,
      locator: (selector) => ({
        first: () => ({
          count: async () => (elements[selector] ? 1 : 0),
          isVisible: async () => elements[selector] === "present",
          // Like Playwright: a missing or hidden element waits out the whole timeout, then throws.
          screenshot: async ({ timeout }) => {
            elementShots.push({ selector, timeout });
            if (elements[selector] !== "present") {
              await new Promise((r) => setTimeout(r, timeout));
              throw new Error("Timeout");
            }
          },
        }),
      }),
    };
    return { page, elementShots, opened };
  }
  const req = (selector: string, n: number, url = "http://x/") => ({
    url,
    pageFile: `/p${n}.png`,
    selector,
    elementFile: `/e${n}.png`,
    elementOnly: n > 1,
  });

  const waits = { named: 5000, error: 100, retry: 40 };

  it("skips a hidden element at once, waits once per page for missing ones, and still shoots the visible one (#915)", async () => {
    const { page, elementShots, opened } = stubPage({ "#here": "present", "#hidden": "hidden" });
    const started = Date.now();
    const written = await shootRequests(page, [req("#hidden", 1), req("#missing", 2), req("#gone", 3), req("#here", 4)], undefined, { ...waits, named: 300 });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(written).toEqual(["/p1.png", "/e4.png"]);
    expect(elementShots).toEqual([{ selector: "#here", timeout: 5000 }]);
    expect(opened).toEqual(["http://x/"]);
  });

  it("waits for an element that gets its name after the page has loaded", async () => {
    const elements: Record<string, "present" | "hidden"> = {};
    setTimeout(() => (elements["#late"] = "present"), 250);
    expect(await shootRequests(stubPage(elements).page, [req("#late", 1)])).toEqual(["/p1.png", "/e1.png"]);
  });

  it("asks again for a page that answers with errors, and never keeps a picture of one", async () => {
    const { page, opened } = stubPage({ "#a": "present" }, { "http://twice/": [500, 500], "http://broken/": Array(99).fill(500) });
    const seen: number[] = [];
    const written = await shootRequests(page, [req("#a", 1, "http://twice/"), req("#a", 2, "http://broken/")], (n) => seen.push(n), { ...waits, error: 500 });
    expect(written).toEqual(["/p1.png", "/e1.png"]);
    expect(opened.slice(0, 4)).toEqual(["http://twice/", "http://twice/", "http://twice/", "http://broken/"]);
    expect(opened.length).toBeLessThan(20);
    expect(seen).toEqual([1, 2]);
  });

  it("a page that can't be opened loses its own pictures only; with none at all it says why", async () => {
    const down = () => ({ "http://slow/": [new Error("page.goto: Timeout")] });
    expect(await shootRequests(stubPage({ "#a": "present" }, down()).page, [req("#a", 1, "http://slow/"), req("#a", 2)])).toEqual(["/e2.png"]);
    await expect(shootRequests(stubPage({}, down()).page, [req("#a", 1, "http://slow/")])).rejects.toThrow("page.goto: Timeout");
  });
});
