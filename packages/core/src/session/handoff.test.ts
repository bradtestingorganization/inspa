import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { defaultRunner, HandoffError, type CommandRunner, type ScreenshotRequest, type Screenshotter } from "../handoff.js";
import {
  behaviourChangeLine,
  type FlowReportInput,
  flowReportSection,
  forcedRequestState,
  handoffSession,
  MAX_FLOW_REPORT_ROWS,
  reachedRemote,
  sessionDesignCheck,
  sessionPrBody,
  sessionShots,
  srcSelector,
  stepCreditLine,
  stepElement,
} from "./handoff.js";
import { checkpoint, createSession, loadSession, revertSteps, type Session } from "./session.js";
import { parseIntent, writeIntent } from "../draft-intent.js";
import { MAX_PR_BODY } from "../pr-body.js";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

interface Call {
  cmd: string;
  args: string[];
  body?: string;
}

/** Real git, mocked `gh` (records the PR body). */
function mockRunner(gh: "ok" | "missing" = "ok") {
  const calls: Call[] = [];
  const run: CommandRunner = async (cmd, args, opts) => {
    const call: Call = { cmd, args };
    calls.push(call);
    if (cmd === "gh") {
      if (gh === "missing") return { code: 127, stdout: "", stderr: "spawn gh ENOENT" };
      if (args[0] === "--version") return { code: 0, stdout: "gh version 2.0.0", stderr: "" };
      if (args[0] === "auth") return { code: 0, stdout: "", stderr: "Logged in" };
      if (args[0] === "repo") return { code: 0, stdout: "WRITE\n", stderr: "" };
      const bodyFile = args[args.indexOf("--body-file") + 1]!;
      call.body = readFileSync(bodyFile, "utf8");
      return { code: 0, stdout: "https://github.com/acme/app/pull/9\n", stderr: "" };
    }
    return defaultRunner(cmd, args, opts);
  };
  return { run, calls, prCreates: () => calls.filter((c) => c.cmd === "gh" && c.args[0] === "pr") };
}

let dir: string;
let root: string;
let bare: string;
let s: Session;

const read = (f: string) => readFileSync(path.join(root, f), "utf8");
const write = (f: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
  writeFileSync(path.join(root, f), text);
};
const onBranch = (branch: string, f: string) => sh(root, "show", `${branch}:${f}`);

/** Everything a session handoff must leave alone. */
function snapshot() {
  return {
    head: sh(root, "rev-parse", "HEAD"),
    symbolic: sh(root, "symbolic-ref", "HEAD"),
    status: sh(root, "status", "--porcelain"),
    index: sh(root, "ls-files", "-s"),
    files: ["src/Header.tsx", "src/Button.tsx", "src/tokens.css"].map(read),
    sessionRef: sh(root, "rev-parse", s.ref),
    sessionFile: readFileSync(path.join(root, ".inspa", "sessions", `${s.id}.json`), "utf8"),
  };
}

// The repo pair and the 3-step session cost ~25 git processes; build them once per file and give each test a
// fresh copy (files, .git, refs, the saved session), re-pointing only the remote and the session's root (#401, #511).
let template: string;
let sessionId: string;

beforeAll(async () => {
  template = mkdtempSync(path.join(tmpdir(), "inspa-session-handoff-tpl-"));
  bare = path.join(template, "remote.git");
  root = path.join(template, "work");
  execFileSync("git", ["init", "--quiet", "--bare", "-b", "main", bare]);
  execFileSync("git", ["init", "--quiet", "-b", "main", root]);
  sh(root, "config", "user.email", "designer@example.com");
  sh(root, "config", "user.name", "Dee Signer");
  sh(root, "config", "commit.gpgsign", "false");
  write(".gitignore", ".inspa/\n");
  write("src/Header.tsx", "export const Header = () => <h1>Invoices</h1>;\n");
  write("src/Button.tsx", "export const Button = () => <button>Pay</button>;\n");
  write("src/tokens.css", ":root { --space-2: 8px; }\n");
  sh(root, "add", ".");
  sh(root, "commit", "--quiet", "-m", "init");
  sh(root, "remote", "add", "origin", bare);
  sh(root, "push", "--quiet", "-u", "origin", "main");

  s = await createSession(root, { name: "Invoice polish" });
  sessionId = s.id;
  write("src/Header.tsx", "export const Header = () => <h1>All invoices</h1>;\n");
  await checkpoint(s, {
    kind: "prompt",
    prompt: "rename the header\nto All invoices",
    src: "src/Header.tsx:1:29",
    component: "Header",
    author: { agent: "claude", model: "sonnet" },
    usage: { provider: "claude", model: "sonnet", costUsd: 0.0412 },
  });
  write("src/Button.tsx", "export const Button = () => <button>Pay now</button>;\n");
  await checkpoint(s, { kind: "inspector", summary: "Button label: Pay now", src: "src/Button.tsx:1:29", component: "Button", direct: true });
  write("src/tokens.css", ":root { --space-2: 8px; --space-3: 12px; }\n");
  await checkpoint(s, {
    kind: "variant",
    prompt: "add a roomier spacing step (option b)",
    author: { agent: "fake", model: "fake" },
    vote: { votes: 3, of: 4 },
  });
}, 60_000);

afterAll(() => {
  rmSync(template, { recursive: true, force: true });
});

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "inspa-session-handoff-"));
  bare = path.join(dir, "remote.git");
  root = path.join(dir, "work");
  cpSync(template, dir, { recursive: true });
  sh(root, "remote", "set-url", "origin", bare);
  s = await loadSession(root, sessionId);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("handoffSession", () => {
  it("3 steps → one branch from the base, one draft PR whose body lists the 3 steps", async () => {
    const { run, prCreates } = mockRunner();
    const before = snapshot();
    const res = await handoffSession(s, { baseRef: "origin/main", notes: "Header copy per PM.", run, gh: true });

    expect(res.prUrl).toBe("https://github.com/acme/app/pull/9");
    expect(res.branch).toBe("inspa/invoice-polish");
    expect(prCreates()).toHaveLength(1);
    expect(prCreates()[0]!.args).toEqual(expect.arrayContaining(["--draft", "--base", "main", "--head", "inspa/invoice-polish"]));

    // One commit: the session's current tree on top of the base.
    expect(res.commits).toHaveLength(1);
    expect(sh(root, "rev-parse", "inspa/invoice-polish^")).toBe(s.base);
    expect(sh(root, "rev-parse", "inspa/invoice-polish^{tree}")).toBe(sh(root, "rev-parse", `${s.checkpoints[3]!.sha}^{tree}`));
    expect(sh(bare, "rev-parse", "inspa/invoice-polish")).toBe(res.commits[0]);
    expect(sh(root, "log", "-1", "--format=%an <%ae>", "inspa/invoice-polish")).toBe("Dee Signer <designer@example.com>");

    const body = prCreates()[0]!.body!;
    expect(body).toContain("**Session:** Invoice polish · 3 steps");
    // #141: a line per step naming the person (the host's user.name), the agent and model, and the cost when known.
    expect(body).toContain(
      "1. rename the header to All invoices\n   - Element: `Header · src/Header.tsx:1:29`\n   - By: Dee Signer · Claude Code · sonnet · $0.04\n   - Files: `src/Header.tsx`",
    );
    expect(body).toContain(
      "2. Button label: Pay now\n   - Element: `Button · src/Button.tsx:1:29`\n   - By: Dee Signer · Direct write\n   - Files: `src/Button.tsx`",
    );
    expect(body).toContain(
      "3. add a roomier spacing step (option b)\n   - By: Dee Signer · Fake agent · fake\n   - Vote: picked with 3 of 4 votes\n   - Files: `src/tokens.css`",
    );
    expect(res.steps.map((x) => x.author)).toEqual([
      { person: "Dee Signer", agent: "claude", model: "sonnet" },
      { person: "Dee Signer" },
      { person: "Dee Signer", agent: "fake", model: "fake" },
    ]);
    expect(body).toContain("Header copy per PM.");
    expect(body).toContain("## Design-system check");
    expect(body).toContain("Screenshots were skipped: no preview URLs were given.");
    expect(res.steps.map((x) => x.n)).toEqual([1, 2, 3]);

    // The working tree and the session are unchanged.
    expect(snapshot()).toEqual(before);
    const reloaded = await loadSession(root, s.id);
    expect(reloaded.checkpoints.map((c) => c.sha)).toEqual(s.checkpoints.map((c) => c.sha));
    expect(reloaded.cur).toBe(3);
  });

  it("unticking step 2 leaves its change out of the branch, but not out of the session or the working tree", async () => {
    const { run, prCreates } = mockRunner();
    const before = snapshot();
    const res = await handoffSession(s, { baseRef: "main", exclude: [2], run });

    expect(onBranch(res.branch, "src/Header.tsx")).toContain("All invoices");
    expect(onBranch(res.branch, "src/Button.tsx")).toContain("<button>Pay</button>"); // step 2 left out
    expect(onBranch(res.branch, "src/tokens.css")).toContain("--space-3");
    expect(res.excluded).toEqual([2]);
    expect(res.steps.map((x) => x.n)).toEqual([1, 3]);

    const body = prCreates()[0]!.body!;
    expect(body).toContain("2 steps (1 step left out by the designer)");
    expect(body).not.toContain("Pay now");
    expect(body).toContain("2. add a roomier spacing step");

    expect(snapshot()).toEqual(before);
    expect(read("src/Button.tsx")).toContain("Pay now");
    expect((await loadSession(root, s.id)).checkpoints).toHaveLength(4);
  });

  it("hands off the current checkpoint after an undo, not the redo tail", async () => {
    const { run } = mockRunner();
    s.cur = 2; // as if undone once (working-tree position isn't used: the branch is built from commits)
    const res = await handoffSession(s, { baseRef: "main", run });
    expect(res.steps).toHaveLength(2);
    expect(onBranch(res.branch, "src/tokens.css")).not.toContain("--space-3");
  });

  it("commitPerStep keeps one commit per step, in order, on top of the base", async () => {
    const { run } = mockRunner();
    const res = await handoffSession(s, { baseRef: "main", commitPerStep: true, run });
    expect(res.commits).toHaveLength(3);
    const log = sh(root, "log", "--format=%s", `${s.base}..${res.branch}`).split("\n");
    expect(log).toEqual(["Add a roomier spacing step (option b)", "Button label: Pay now", "Rename the header to All invoices"]);
    expect(sh(root, "rev-parse", `${res.branch}~3`)).toBe(s.base);
  });

  it("takes base/final screenshots per page and per element touched, without repeating the page shot", async () => {
    const { run, prCreates } = mockRunner();
    const seen: ScreenshotRequest[] = [];
    const shoot: Screenshotter = async (reqs) => {
      const out: string[] = [];
      for (const r of reqs) {
        seen.push(r);
        if (!r.elementOnly) {
          writeFileSync(r.pageFile, PNG);
          out.push(r.pageFile);
        }
        if (r.elementFile) {
          writeFileSync(r.elementFile, PNG);
          out.push(r.elementFile);
        }
      }
      return out;
    };
    const res = await handoffSession(s, {
      baseRef: "main",
      beforeUrl: "http://localhost:5173/",
      afterUrl: "http://localhost:5174/",
      run,
      screenshot: shoot,
    });
    expect(seen).toHaveLength(6); // page + 2 elements, before and after
    expect(seen.filter((r) => r.elementOnly)).toHaveLength(4);
    expect(res.screenshots).toEqual([
      "shot-1-before.png",
      "shot-1-after.png",
      "shot-2-before-element.png",
      "shot-2-after-element.png",
      "shot-3-before-element.png",
      "shot-3-after-element.png",
    ]);
    expect(res.screenshotsRef).toBe("refs/inspa/screenshots/invoice-polish");
    const body = prCreates()[0]!.body!;
    expect(body).toContain("### Page");
    expect(body).toContain("### Header · src/Header.tsx:1:29");
    // The element close-ups come first, then the screen (#1369).
    expect(body.indexOf("### Header · src/Header.tsx:1:29")).toBeLessThan(body.indexOf("### Page"));
    expect(body).toContain("| Before (base) | After |");
    expect(body).toContain("| `shot-1-before.png` | `shot-1-after.png` |"); // local remote: paths, not image links
    expect(body).toContain("git show FETCH_HEAD:shot-1-before.png");
    // Screenshots are not on the handoff branch.
    expect(sh(root, "ls-tree", "-r", "--name-only", res.branch)).not.toContain(".png");
  });

  it("without gh: builds the branch, pushes it with git and returns the steps to open the PR (#1454)", async () => {
    const { run } = mockRunner("missing");
    const res = await handoffSession(s, { baseRef: "main", run });
    expect(res.prUrl).toBeNull();
    expect(res.manualSteps).toMatch(/^1\. Open a draft PR/);
    expect(res.manualSteps).toContain("## Steps");
    expect(res.manualReason).toContain("pushed the branch with git");
    expect(sh(root, "rev-parse", "--verify", "inspa/invoice-polish")).toBe(res.commits[0]);
    expect(sh(bare, "rev-parse", "--verify", "refs/heads/inspa/invoice-polish")).toBe(res.commits[0]);
  });

  it("gh: false builds the branch locally and pushes nothing", async () => {
    const { run } = mockRunner("missing");
    const res = await handoffSession(s, { baseRef: "main", run, gh: false });
    expect(res.manualSteps).toContain("git push -u origin inspa/invoice-polish");
    expect(sh(bare, "for-each-ref", "--format=%(refname)")).toBe("refs/heads/main");
  });

  it("re-running replaces the local branch (it's Inspa's)", async () => {
    const { run } = mockRunner("missing");
    await handoffSession(s, { baseRef: "main", run, gh: false });
    const res = await handoffSession(s, { baseRef: "main", run, gh: false, exclude: [1] });
    expect(sh(root, "rev-parse", "inspa/invoice-polish")).toBe(res.commits[0]);
    expect(onBranch(res.branch, "src/Header.tsx")).toContain("<h1>Invoices</h1>");
  });

  it("refuses: no steps, every step unticked, out-of-range step, branch checked out", async () => {
    const { run } = mockRunner();
    const empty = await createSession(root, { name: "empty" });
    await expect(handoffSession(empty, { baseRef: "main", run })).rejects.toThrow(HandoffError);
    await expect(handoffSession(s, { baseRef: "main", run, exclude: [1, 2, 3] })).rejects.toThrow(/tick at least one/);
    await expect(handoffSession(s, { baseRef: "main", run, exclude: [7] })).rejects.toThrow(RangeError);
    sh(root, "branch", "inspa/invoice-polish");
    sh(root, "worktree", "add", "--quiet", path.join(dir, "wt"), "inspa/invoice-polish");
    await expect(handoffSession(s, { baseRef: "main", run })).rejects.toThrow(/checked out/);
  });
});

describe("a session opened from a pull request (#1668)", () => {
  const pr = { url: "https://github.com/acme/app/pull/12", pushTo: "origin", branch: "feature/bolder" };

  it("pushes onto the PR's own branch as a fast-forward and opens no new PR", async () => {
    sh(root, "push", "--quiet", "origin", `${s.base}:refs/heads/feature/bolder`);
    const { run, prCreates } = mockRunner();
    const res = await handoffSession(s, { baseRef: "main", run, existingPr: pr, screenshot: async () => [] });
    expect(res.prUrl).toBe(pr.url);
    expect(res.addedToPr).toBe(pr.url);
    expect(prCreates()).toHaveLength(0);
    expect(sh(bare, "rev-parse", "refs/heads/feature/bolder")).toBe(sh(root, "rev-parse", res.branch));
    expect(sh(bare, "show", "feature/bolder:src/Header.tsx")).toContain("All invoices");
  });

  it("pushes nothing over commits the PR got since the session started, and says so", async () => {
    // Someone else pushed to the PR's branch: a commit the session's base does not have.
    const other = mkdtempSync(path.join(tmpdir(), "inspa-session-pr-"));
    sh(other, "clone", "--quiet", bare, ".");
    sh(other, "checkout", "--quiet", "-b", "feature/bolder");
    writeFileSync(path.join(other, "README.md"), "theirs\n");
    sh(other, "add", ".");
    sh(other, "-c", "user.name=O", "-c", "user.email=o@example.com", "commit", "--quiet", "-m", "theirs");
    sh(other, "push", "--quiet", "origin", "feature/bolder");
    const theirs = sh(other, "rev-parse", "HEAD");
    rmSync(other, { recursive: true, force: true });
    const { run, prCreates } = mockRunner();
    const res = await handoffSession(s, { baseRef: "main", run, existingPr: pr, screenshot: async () => [] });
    expect(res.prUrl).toBeNull();
    expect(res.manualReason).toMatch(/has new commits since this session started, so nothing was pushed/);
    expect(prCreates()).toHaveLength(0);
    expect(sh(bare, "rev-parse", "refs/heads/feature/bolder")).toBe(theirs);
  });
});

describe("only the session's changes", () => {
  it.each(["fetched before", "never fetched"])(
    "leaves out commits the user has not pushed and work that was unsaved when the session started (base %s)",
    async (fetched) => {
      if (fetched === "never fetched") sh(root, "update-ref", "-d", "refs/remotes/origin/main");
      sh(root, "checkout", "--quiet", "--", "src"); // the template session's own changes
      write("src/mine.ts", "export const mine = 1;\n");
      sh(root, "add", "src/mine.ts");
      sh(root, "commit", "--quiet", "-m", "my own commit");
      write("src/Button.tsx", "export const Button = () => <button>My unsaved words</button>;\n");
      const own = await createSession(root, { name: "Own work" });
      write("src/Header.tsx", "export const Header = () => <h1>Every invoice</h1>;\n");
      await checkpoint(own, { kind: "inspector", summary: "Header text", src: "src/Header.tsx:1:29" });
      const { run } = mockRunner();
      const progress: unknown[] = [];
      const res = await handoffSession(own, { baseRef: "main", run, onProgress: (p) => progress.push(p) });
      expect(sh(bare, "log", "--format=%s", `main..${res.branch}`)).toBe("Own work");
      expect(sh(bare, "diff", "--name-only", "main", res.branch)).toBe("src/Header.tsx");
      expect(read("src/Button.tsx")).toContain("My unsaved words");
      expect(sh(root, "log", "-1", "--format=%s")).toBe("my own commit");
      expect(progress).toContainEqual({ step: "check", lines: 1 });
      expect(progress.at(-1)).toEqual({ step: "open" });
    },
  );

  it("refuses when the design builds on work the remote does not have", async () => {
    write("src/Header.tsx", "export const Header = () => <h1>My draft</h1>;\n");
    const own = await createSession(root, { name: "On top" });
    write("src/Header.tsx", "export const Header = () => <h1>My draft, bolder</h1>;\n");
    await checkpoint(own, { kind: "inspector", summary: "Header text" });
    await expect(handoffSession(own, { baseRef: "main", run: mockRunner().run })).rejects.toThrow(/src\/Header.tsx, which isn't on GitHub yet/);
    expect(sh(bare, "for-each-ref", "--format=%(refname)")).toBe("refs/heads/main");
  });

  it("a branch that was pushed before is added to, and a PR that can't be opened leaves it there", async () => {
    const { run } = mockRunner();
    const first = await handoffSession(s, { baseRef: "main", run, push: true, exclude: [3] });
    const failing: CommandRunner = async (cmd, args, opts) => (args[1] === "create" ? { code: 1, stdout: "", stderr: "no" } : run(cmd, args, opts));
    const res = await handoffSession(s, { baseRef: "main", run: failing });
    expect(res.prUrl).toBeNull();
    expect(sh(bare, "rev-parse", `${res.branch}^`)).toBe(first.commits[0]);
  });

  it("a branch the remote does not have is said before anything is sent", async () => {
    await expect(handoffSession(s, { baseRef: "my-feature", run: mockRunner().run })).rejects.toThrow(/my-feature isn't on GitHub yet/);
    expect(sh(bare, "for-each-ref", "--format=%(refname)")).toBe("refs/heads/main");
  });

  it("a change undone after it was sent comes out of the branch and off the list; with all undone there is nothing to send", async () => {
    const { run } = mockRunner();
    await handoffSession(s, { baseRef: "main", run, push: true });
    await revertSteps(s, [2], { kind: "revert", summary: "Undid it", reverts: [2] });
    const res = await handoffSession(s, { baseRef: "main", run, push: true });
    expect(res.steps.map((x) => x.n)).toEqual([1, 3]);
    expect(sh(bare, "diff", "--name-only", "main", res.branch)).toBe("src/Header.tsx\nsrc/tokens.css");
    await revertSteps(s, [1, 3], { kind: "revert", summary: "Undid them", reverts: [1, 3] });
    await expect(handoffSession(s, { baseRef: "main", run, push: true })).rejects.toThrow(/nothing to send/);
  });

  it("a pull request that is open already is the answer; no drafts on the plan opens it without", async () => {
    const { run } = mockRunner();
    const says =
      (stderr: string): CommandRunner =>
      async (cmd, args, opts) =>
        args[1] === "create" && args.includes("--draft") ? { code: 1, stdout: "", stderr } : run(cmd, args, opts);
    const url = "https://github.com/acme/app/pull/4";
    const again = await handoffSession(s, { baseRef: "main", run: says(`a pull request for branch "inspa/invoice-polish" already exists:\n${url}`) });
    expect(again).toMatchObject({ prUrl: url, addedToPr: url });
    const plain = await handoffSession(s, { baseRef: "main", run: says("GraphQL: Draft pull requests are not supported in this repository.") });
    expect(plain.prUrl).toBe("https://github.com/acme/app/pull/9");
  });

  it("draft: false opens it ready for review; pictures: false takes none", async () => {
    const { run, prCreates } = mockRunner();
    const shoot = async () => {
      throw new Error("no pictures were asked for");
    };
    await handoffSession(s, { baseRef: "main", run, draft: false, pictures: false, beforeUrl: "http://b/", afterUrl: "http://a/", screenshot: shoot });
    expect(prCreates()[0]!.args).not.toContain("--draft");
    expect(prCreates()[0]!.body).toContain("Screenshots were skipped: the designer left them out.");
  });
});

describe("push only (#1067)", () => {
  const ghCalls = (calls: Call[]) => calls.filter((c) => c.cmd === "gh");
  const remoteTip = () => sh(bare, "rev-parse", "refs/heads/inspa/invoice-polish");

  it("pushes the branch with git, opens no PR, never asks gh, and hands back the PR's title, body and page", async () => {
    // The fetch URL is GitHub's (for the PR page); pushes go to the local bare repo.
    sh(root, "remote", "set-url", "origin", "https://github.com/acme/app.git");
    sh(root, "remote", "set-url", "--push", "origin", bare);
    const { run, calls } = mockRunner();
    const res = await handoffSession(s, { baseRef: "main", run, push: true, screenshot: async () => [] });
    expect(res.pushed).toBe(true);
    expect(res.prUrl).toBeNull();
    expect(res.manualReason).toBeUndefined();
    expect(ghCalls(calls)).toHaveLength(0);
    expect(remoteTip()).toBe(res.commits[0]);
    expect(res.prTitle).toBe("Invoice polish");
    expect(res.prBody).toContain("## Steps");
    expect(res.compareUrl).toMatch(/^https:\/\/github\.com\/acme\/app\/compare\/main\.\.\.inspa\/invoice-polish\?/);
    expect(reachedRemote(res)).toBe(true);
  });

  it("a branch pushed before gets one new commit on top: a fast-forward its open PR picks up", async () => {
    const { run } = mockRunner();
    const first = await handoffSession(s, { baseRef: "main", run, push: true, exclude: [3], screenshot: async () => [] });
    expect(first.pushed).toBe(true);
    const res = await handoffSession(s, { baseRef: "main", run, push: true, screenshot: async () => [] });
    expect(res.pushed).toBe(true);
    expect(res.commits).toHaveLength(1);
    expect(sh(root, "rev-parse", `${res.commits[0]}^`)).toBe(first.commits[0]);
    expect(remoteTip()).toBe(res.commits[0]);
    expect(sh(bare, "show", "inspa/invoice-polish:src/tokens.css")).toContain("--space-3");
    expect(sh(bare, "log", "--format=%s", "-1", "inspa/invoice-polish")).toBe("Invoice polish");
    // Nothing new: the push changes nothing and makes no empty commit.
    const again = await handoffSession(s, { baseRef: "main", run, push: true, screenshot: async () => [] });
    expect(again.pushed).toBe(true);
    expect(again.commits).toEqual([res.commits[0]]);
    expect(remoteTip()).toBe(res.commits[0]);
  });

  it("pushes nothing over commits someone else put on the branch, and says so", async () => {
    const { run } = mockRunner();
    await handoffSession(s, { baseRef: "main", run, push: true, exclude: [3], screenshot: async () => [] });
    const other = mkdtempSync(path.join(tmpdir(), "inspa-session-push-"));
    sh(other, "clone", "--quiet", "--branch", "inspa/invoice-polish", bare, ".");
    writeFileSync(path.join(other, "README.md"), "theirs\n");
    sh(other, "add", ".");
    sh(other, "-c", "user.name=O", "-c", "user.email=o@example.com", "commit", "--quiet", "-m", "theirs");
    sh(other, "push", "--quiet", "origin", "inspa/invoice-polish");
    const theirs = sh(other, "rev-parse", "HEAD");
    rmSync(other, { recursive: true, force: true });
    const res = await handoffSession(s, { baseRef: "main", run, push: true, screenshot: async () => [] });
    expect(res.pushed).toBeUndefined();
    expect(res.manualReason).toMatch(/has commits Inspa didn't make since it last pushed it, so nothing was pushed/);
    expect(res.manualSteps).toContain("git push -u origin inspa/invoice-polish");
    expect(reachedRemote(res)).toBe(false);
    expect(remoteTip()).toBe(theirs);
  });

  it("a failed push is a plain error with the manual steps", async () => {
    sh(root, "remote", "set-url", "origin", path.join(dir, "nowhere.git"));
    const { run } = mockRunner();
    const res = await handoffSession(s, { baseRef: "main", run, push: true, screenshot: async () => [] });
    expect(res.pushed).toBeUndefined();
    expect(res.prUrl).toBeNull();
    expect(res.manualReason).toBe("Pushing the branch failed, so nothing was pushed.");
    expect(res.manualSteps).toMatch(/^1\. Push the branch: {2}git push -u origin inspa\/invoice-polish/);
    expect(res.manualDetails).toBeTruthy();
  });
});

describe("sessionDesignCheck (#452)", () => {
  const tokens = { "--color-accent": "#3a5bff", "--space-2": "8px" };
  const addStep = async (f: string, text: string, prompt: string) => {
    write(f, text);
    await checkpoint(s, { kind: "prompt", prompt });
  };

  it("finds exactly what the handoff's PR body lists, and changes nothing", async () => {
    await addStep("src/Card.tsx", 'export const Card = () => <div style={{ color: "#3a5bfe", padding: "8px" }} />;\n', "card");
    const before = snapshot();
    const branchesBefore = sh(root, "for-each-ref", "--format=%(refname)");
    const check = await sessionDesignCheck(s, { baseRef: "main", tokens });
    expect(check).toEqual({
      findings: [
        { file: "src/Card.tsx", line: 1, kind: "color", value: "#3a5bfe", suggestion: "--color-accent" },
        { file: "src/Card.tsx", line: 1, kind: "spacing", value: "8px", suggestion: "--space-2" },
      ],
    });
    expect(snapshot()).toEqual(before);
    expect(sh(root, "for-each-ref", "--format=%(refname)")).toBe(branchesBefore);

    const { run } = mockRunner();
    const res = await handoffSession(s, { baseRef: "main", run, tokens });
    expect(res.designCheck).toEqual(check);
  });

  it("unticked steps are left out of the check; a clean session has no findings", async () => {
    await addStep("src/Card.tsx", 'export const Card = () => <div style={{ color: "#123456" }} />;\n', "card");
    expect(await sessionDesignCheck(s, { baseRef: "origin/main", tokens })).toMatchObject({ findings: [{ value: "#123456" }] });
    expect(await sessionDesignCheck(s, { baseRef: "origin/main", tokens, exclude: [4] })).toEqual({ findings: [] });
  });

  it("refuses like the handoff: no steps, every step unticked", async () => {
    const empty = await createSession(root, { name: "empty" });
    await expect(sessionDesignCheck(empty, { baseRef: "main" })).rejects.toThrow(HandoffError);
    await expect(sessionDesignCheck(s, { baseRef: "main", exclude: [1, 2, 3] })).rejects.toThrow(/tick at least one/);
  });
});

describe("session handoff helpers", () => {
  it("stepElement, srcSelector and sessionShots", () => {
    expect(stepElement({ component: "Header", src: "src/H.tsx:3:5" })).toBe("Header · src/H.tsx:3:5");
    expect(stepElement({ src: "src/H.tsx:3" })).toBe("src/H.tsx:3");
    expect(stepElement({})).toBeUndefined();
    expect(srcSelector("src/H.tsx:3:5")).toBe('[data-inspa-src="src/H.tsx:3:5"]');
    expect(srcSelector("src/H.tsx:3")).toBe('[data-inspa-src^="src/H.tsx:3:"]');
    const shots = sessionShots([{ src: "a.tsx:1:1" }, { src: "a.tsx:1:1" }, {}, { src: "b.tsx:2:1", component: "B" }], "http://b/", "http://a/");
    expect(shots.map((x) => x.label)).toEqual(["Page", "a.tsx:1:1", "B · b.tsx:2:1"]);
    // Each page the steps were made on, and each element on its own page.
    const paged = sessionShots(
      [{ src: "a.tsx:1:1", route: "/invoices?state=empty" }, { route: "/settings" }, { src: "b.tsx:2:1", route: "/invoices" }],
      "http://b/",
      "http://a/",
    );
    expect(paged.map((x) => [x.label, x.beforeUrl, x.afterUrl])).toEqual([
      ["Page `/invoices`", "http://b/invoices", "http://a/invoices"],
      ["Page `/settings`", "http://b/settings", "http://a/settings"],
      ["a.tsx:1:1", "http://b/invoices", "http://a/invoices"],
      ["b.tsx:2:1", "http://b/invoices", "http://a/invoices"],
    ]);
  });

  it("shoots prototype steps at their prototype route, after only (#915)", () => {
    const src = "inspa/drafts/billing-overview/A.tsx:6:5";
    const steps = [
      { src },
      { src: "inspa/drafts/billing-overview/A.tsx:9:7" },
      // A component proposal's element (#28) is on no page: no shot. Nor is another file of a draft.
      { src: "inspa/drafts/status-cell/StatusCell.tsx:3:5" },
      { src: "inspa/drafts/billing-overview/B.tsx:2:1" },
      { src: "src/A.tsx:1:1" },
    ];
    const shots = sessionShots(steps, "http://base:1/", "http://app:2/");
    expect(shots).toEqual([
      { label: "Page", beforeUrl: "http://base:1/", afterUrl: "http://app:2/" },
      { label: "Prototype screen `billing-overview`", afterUrl: "http://app:2/__inspa/proto/billing-overview" },
      { label: src, afterUrl: "http://app:2/__inspa/proto/billing-overview", selector: `[data-inspa-src="${src}"]` },
      {
        label: "inspa/drafts/billing-overview/A.tsx:9:7",
        afterUrl: "http://app:2/__inspa/proto/billing-overview",
        selector: '[data-inspa-src="inspa/drafts/billing-overview/A.tsx:9:7"]',
      },
      { label: "src/A.tsx:1:1", beforeUrl: "http://base:1/", afterUrl: "http://app:2/", selector: '[data-inspa-src="src/A.tsx:1:1"]' },
    ]);
    const body = sessionPrBody({
      name: "S",
      excluded: [],
      steps: [],
      branch: "inspa/s",
      shots: shots.slice(1, 2),
      screenshots: ["shot-1-after.png"],
      designCheck: { error: "n/a" },
    } as unknown as Parameters<typeof sessionPrBody>[0]);
    expect(body).toContain("| _new screen_ | `shot-1-after.png` |");
  });
});

describe("credit on every step in the PR body (#141)", () => {
  const base = {
    name: "S",
    excluded: [],
    shots: [],
    branch: "inspa/s",
    screenshots: [],
    screenshotsSkipped: "none",
    designCheck: { error: "n/a" },
  } as unknown as Parameters<typeof sessionPrBody>[0];

  it("names the person, the agent and model, the prompt and the cost of each step", () => {
    const body = sessionPrBody({
      ...base,
      steps: [
        { n: 1, kind: "prompt", text: "denser rows", files: ["src/A.tsx"], author: { person: "Bea", agent: "claude", model: "claude-sonnet" }, costUsd: 0.04 },
        { n: 2, kind: "prompt", text: "calmer header", files: ["src/A.tsx"], author: { person: "Maya", agent: "openai", model: "default" } },
        { n: 3, kind: "inspector", text: "padding 16px", files: ["src/A.tsx"], author: { person: "Bea" }, direct: true },
        { n: 4, kind: "variant", text: "option B", files: ["src/A.tsx"], author: { person: "Bea", agent: "fake" }, costUsd: 0.001, vote: { votes: 1, of: 1 } },
        { n: 5, kind: "manual", text: "edits from the terminal", files: ["src/A.tsx"], author: { person: "Bea", agent: "my-mcp-client" } },
      ],
    });
    expect(body).toContain("1. denser rows\n   - By: Bea · Claude Code · claude-sonnet · $0.04\n");
    expect(body).toContain("2. calmer header\n   - By: Maya · Codex · default model\n");
    expect(body).toContain("3. padding 16px\n   - By: Bea · Direct write\n");
    expect(body).toContain("4. option B\n   - By: Bea · Fake agent · <$0.01\n   - Vote: picked with 1 of 1 vote\n");
    expect(body).toContain("5. edits from the terminal\n   - By: Bea · my-mcp-client\n");
  });

  it("leaves the line out of a step that names nobody, and keeps names from breaking the markdown", () => {
    expect(stepCreditLine({})).toBeUndefined();
    expect(stepCreditLine({ author: {} })).toBeUndefined();
    // A step saved before #141 that recorded only its model still says it.
    expect(stepCreditLine({ author: { model: "opus" } })).toBe("opus");
    expect(stepCreditLine({ author: { person: "@octocat `x`\nhi" } })).toBe("@‍octocat \\`x\\` hi");
  });
});

describe("behaviour change in the PR body (#239)", () => {
  const base = {
    name: "S",
    excluded: [],
    shots: [],
    branch: "inspa/s",
    screenshots: [],
    screenshotsSkipped: "none",
    designCheck: { error: "n/a" },
  } as unknown as Parameters<typeof sessionPrBody>[0];
  const sort = 'src/InvoiceTable.tsx: sorting/logic: "const rows = sortBy(invoices, (i) => !i.overdue)"';

  it("marks each flagged step and says so at the top; a visual session says nothing", () => {
    const body = sessionPrBody({
      ...base,
      steps: [
        { n: 1, kind: "prompt", text: "tint overdue rows", files: ["src/InvoiceTable.tsx"] },
        {
          n: 2,
          kind: "prompt",
          text: "sort overdue first",
          files: ["src/InvoiceTable.tsx"],
          behaviourChange: { reasons: [sort, "src/InvoiceTable.tsx: new event handler onClick"] },
        },
      ],
    });
    expect(body).toContain("**Behaviour change** in 1 of 2 steps: it changes logic, not only how things look. Each is marked below; review it as code.");
    expect(body.indexOf("**Behaviour change** in 1 of 2 steps")).toBeLessThan(body.indexOf("## Steps"));
    expect(body).toContain(
      `2. sort overdue first\n   - **Behaviour change**: ${sort.replace("<", "&lt;")}; src/InvoiceTable.tsx: new event handler onClick\n   - Files: \`src/InvoiceTable.tsx\``,
    );
    expect(body).toContain("1. tint overdue rows\n   - Files: `src/InvoiceTable.tsx`");
    expect(body.match(/\*\*Behaviour change\*\*/g)).toHaveLength(2);

    const visual = sessionPrBody({ ...base, steps: [{ n: 1, kind: "prompt", text: "tint overdue rows", files: ["src/InvoiceTable.tsx"] }] });
    expect(visual).not.toContain("Behaviour change");
  });

  it("keeps agent-written code from breaking the markdown or pinging anyone", () => {
    expect(behaviourChangeLine({})).toBeUndefined();
    expect(behaviourChangeLine({ behaviourChange: { reasons: ['a.tsx: logic: "`@octocat` <b>"'] } })).toBe(
      '**Behaviour change**: a.tsx: logic: "\\`@‍octocat\\` &lt;b>"',
    );
    expect(behaviourChangeLine({ behaviourChange: { reasons: [] } })).toBe("**Behaviour change**: changes logic, not only how it looks");
  });
});

describe("forced request states in the PR body (#307)", () => {
  it("reads the state from a step's route", () => {
    expect(forcedRequestState("/invoices?__inspa_requests=loading")).toBe("loading");
    expect(forcedRequestState("/invoices?state=empty&__inspa_requests=network")).toBe("request error");
    expect(forcedRequestState("/invoices?__inspa_requests=error&__inspa_requests_match=%2Fapi%2F*")).toBe("request error");
    expect(forcedRequestState("/invoices")).toBeUndefined();
    expect(forcedRequestState(undefined)).toBeUndefined();
  });

  it("says which state a step designed", () => {
    const base = {
      name: "S",
      excluded: [],
      shots: [],
      branch: "inspa/s",
      screenshots: [],
      screenshotsSkipped: "none",
      designCheck: { error: "n/a" },
    } as unknown as Parameters<typeof sessionPrBody>[0];
    const body = sessionPrBody({
      ...base,
      steps: [
        { n: 1, kind: "prompt", text: "a calmer spinner", files: ["src/A.tsx"], forced: "loading" },
        { n: 2, kind: "prompt", text: "plain step", files: ["src/A.tsx"] },
      ],
    });
    expect(body).toContain("1. a calmer spinner\n   - Designed the loading state");
    expect(body.match(/Designed the/g)).toHaveLength(1);
  });
});

describe("intent section in the PR body (#564)", () => {
  const base = {
    name: "S",
    excluded: [],
    steps: [],
    shots: [],
    branch: "inspa/s",
    screenshots: [],
    screenshotsSkipped: "none",
    designCheck: { error: "n/a" },
  } as unknown as Parameters<typeof sessionPrBody>[0];
  const section = (n: number) => [
    "## Why these pages look this way",
    "",
    "From each promoted draft's intent record.",
    "",
    ...Array.from({ length: n }, (_, i) => [`### \`draft-${i}\``, "", `- **Asked:** “${"x".repeat(480)}”`, ""]).flat(),
  ];

  it("is left out without records, and kept whole when it fits", () => {
    expect(sessionPrBody(base)).not.toContain("Why these pages");
    const body = sessionPrBody({ ...base, intentSection: section(2) });
    expect(body).toContain("## Why these pages look this way\n\nFrom each promoted draft's intent record.\n\n### `draft-0`");
    expect(body).toContain("### `draft-1`");
    expect(body).not.toContain("more draft");
  });

  it("cuts whole drafts from the end of a long hand-off and keeps its header", () => {
    const body = sessionPrBody({ ...base, intentSection: section(200) });
    expect(body.length).toBeLessThanOrEqual(MAX_PR_BODY);
    expect(body).toContain("## Why these pages look this way");
    expect(body).toContain("### `draft-0`");
    expect(body).not.toContain("### `draft-199`");
    expect(body).toMatch(/_…and the records of \d+ more drafts \(see `inspa\/drafts\/<name>\/intent\.md` in the project\)_/);
    expect(body).toContain("## Before / after");
  });

  it("reachedRemote: only a delivery that put the branch on the remote", () => {
    expect(reachedRemote({ prUrl: "https://github.com/acme/app/pull/9" })).toBe(true);
    expect(reachedRemote({ prUrl: null, addedToPr: "https://github.com/acme/app/pull/9" })).toBe(true);
    expect(reachedRemote({ prUrl: null, compareUrl: "https://github.com/acme/app/compare/main...inspa/s?expand=1" })).toBe(true);
    expect(reachedRemote({ prUrl: null, warning: "Branch `inspa/s` was pushed but NO PR was opened." })).toBe(true);
    expect(reachedRemote({ prUrl: null })).toBe(false);
  });
});

describe("flow reports in the PR body (#1379)", () => {
  const base = {
    name: "S",
    excluded: [],
    steps: [],
    shots: [],
    branch: "inspa/s",
    screenshots: [],
    screenshotsSkipped: "none",
    designCheck: { error: "n/a" },
  } as unknown as Parameters<typeof sessionPrBody>[0];
  const report: FlowReportInput = {
    name: "Pay an invoice",
    summary: { steps: 2, branches: 1, deadEnds: 1 },
    rows: [
      { step: "/invoices", live: "shown", loading: "missing", empty: "shown", error: "shown", offSystem: 2, changed: "in this session", deadEnd: true },
      { step: "Receipt | <b>@someone", live: "shown", loading: "not checked", empty: "n/a", error: "missing", offSystem: null, changed: "—" },
    ],
  };

  it("adds a Flow report section with one row per step, before the screenshots", () => {
    const body = sessionPrBody({ ...base, flowReports: [report] });
    expect(body).toContain("## Flow report");
    expect(body).toContain("**Pay an invoice** · 2 steps · 1 branch · 1 dead end");
    expect(body).toContain("| 1. /invoices (dead end) | shown | missing | shown | shown | 2 | in this session |");
    // Designer text can't break the table, open a tag or ping anyone.
    expect(body).toContain("| 2. Receipt \\| &lt;b>@‍someone | shown | not checked | n/a | missing | not checked | — |");
    expect(body.indexOf("## Flow report")).toBeLessThan(body.indexOf("## Before / after"));
  });

  it("leaves the section out without reports, and caps long ones", () => {
    expect(sessionPrBody(base)).not.toContain("Flow report");
    expect(flowReportSection([])).toEqual([]);
    const long = { ...report, rows: Array.from({ length: MAX_FLOW_REPORT_ROWS + 3 }, () => report.rows[0]!) };
    const lines = flowReportSection([long]);
    expect(lines.filter((l) => /^\| \d+\. /.test(l))).toHaveLength(MAX_FLOW_REPORT_ROWS);
    expect(lines).toContain("_…and 3 more steps_");
  });
});

describe("prototype screens at handoff (#437)", () => {
  const proto = (slug: string, body: string) =>
    write(
      `inspa/drafts/${slug}/A.tsx`,
      `// Prototype screen made with Inspa. It is served at /__inspa/proto/<slug> in dev only.\n// Build the page from the app's own components, layout and design tokens.\nimport { Button } from "../../../src/Button.js";\n\nexport default function Prototype() {\n  return <main>${body}<Button /></main>;\n}\n`,
    );

  beforeEach(async () => {
    proto("billing", `<a href="/__inspa/proto/settings">Settings</a>`);
    await checkpoint(s, { kind: "prompt", prompt: "New screen: billing", src: "inspa/drafts/billing/A.tsx:6:10", component: "Prototype" });
    proto("settings", `<a href="/__inspa/proto/billing">Back</a>`);
    await checkpoint(s, { kind: "prompt", prompt: "New screen: settings" });
  });

  it("unpromoted prototypes stay out: no inspa/drafts file on the branch", async () => {
    const { run } = mockRunner("missing");
    const res = await handoffSession(s, { baseRef: "main", run });
    expect(sh(root, "ls-tree", "-r", "--name-only", res.branch)).not.toContain("inspa/drafts/");
    expect(res.promoted).toEqual([]);
    expect(res.steps.map((x) => x.n)).toEqual([1, 2, 3]);
  });

  it("a promoted prototype becomes a page file with re-pointed imports and its links to other promoted pages", async () => {
    const { run, prCreates } = mockRunner();
    const before = snapshot();
    const res = await handoffSession(s, {
      baseRef: "main",
      run,
      gh: true,
      prototypes: [{ slug: "billing", file: "src/pages/Billing.tsx", route: "/billing" }],
    });
    const files = sh(root, "ls-tree", "-r", "--name-only", res.branch).split("\n");
    expect(files).toContain("src/pages/Billing.tsx");
    expect(files.some((f) => f.startsWith("inspa/drafts/"))).toBe(false);
    const page = onBranch(res.branch, "src/pages/Billing.tsx");
    expect(page).toContain(`import { Button } from "../Button.js";`);
    expect(page).toContain(`href="/__inspa/proto/settings"`); // settings stays local, so its link is reported
    expect(page).not.toContain("served at /__inspa/proto");
    expect(res.promoted).toEqual([
      { slug: "billing", file: "src/pages/Billing.tsx", route: "/billing", from: "inspa/drafts/billing/A.tsx", unresolvedLinks: ["settings"] },
    ]);
    expect(res.steps[3]!.files).toEqual(["src/pages/Billing.tsx"]);
    const body = prCreates()[0]!.body!;
    expect(body).toContain("## New pages");
    expect(body).toContain("- `src/pages/Billing.tsx` → route `/billing` (from prototype `billing`)");
    expect(body).toContain("`/__inspa/proto/settings`");
    expect(snapshot()).toEqual(before);
  });

  it("links between two promoted prototypes become real routes; commitPerStep too", async () => {
    const { run } = mockRunner("missing");
    const res = await handoffSession(s, {
      baseRef: "main",
      run,
      commitPerStep: true,
      prototypes: [
        { slug: "billing", file: "src/pages/Billing.tsx", route: "/billing" },
        { slug: "settings", file: "src/pages/Settings.tsx", route: "/settings" },
      ],
    });
    expect(onBranch(res.branch, "src/pages/Billing.tsx")).toContain(`href="/settings"`);
    expect(onBranch(res.branch, "src/pages/Settings.tsx")).toContain(`href="/billing"`);
    for (const c of res.commits) expect(sh(root, "ls-tree", "-r", "--name-only", c)).not.toContain("inspa/drafts/");
  });

  describe("intent records (#564)", () => {
    const status = (slug: string) => parseIntent(read(`inspa/drafts/${slug}/intent.md`)).status;
    const billing = [{ slug: "billing", file: "src/pages/Billing.tsx", route: "/billing" }];
    beforeEach(() => {
      writeIntent(root, "billing", {
        draft: "billing",
        status: "picked B",
        asked: "A billing page that feels calm, @someone",
        by: "Dana",
        references: [],
        takes: [
          { letter: "A", summary: "a dense table" },
          { letter: "B", summary: "cards per plan", note: "picked, calmer" },
        ],
        offSystem: [],
      });
    });

    it("puts the promoted draft's record in the PR body after New pages, and marks it handed-off once the PR is open", async () => {
      const { run, prCreates } = mockRunner();
      const res = await handoffSession(s, { baseRef: "main", run, gh: true, prototypes: billing });
      expect(res.prUrl).toBe("https://github.com/acme/app/pull/9");
      const body = prCreates()[0]!.body!;
      expect(body).toContain("## Why these pages look this way");
      expect(body).toContain("### `billing`");
      expect(body).toContain("- **Asked:** “A billing page that feels calm, @‍someone”");
      expect(body).toContain("- **Picked:** B, cards per plan (picked, calmer)");
      expect(body.indexOf("## New pages")).toBeLessThan(body.indexOf("## Why these pages look this way"));
      expect(body.indexOf("## Why these pages look this way")).toBeLessThan(body.indexOf("**Designer's notes**"));
      expect(status("billing")).toBe("handed-off");
      // Promoting moved the status past the pick; the Decisions section still has it, from the take note.
      expect(res.decisions.map((d) => d.id)).toEqual(["draft:billing"]);
      expect(body).toContain("## Decisions");
      // The section names the promoted screen's pick and its loser (#857), not only its heading.
      const decisions = body.slice(body.indexOf("## Decisions"));
      expect(decisions).toContain("  - Chose B, cards per plan. Why: “calmer”");
      expect(decisions).toContain("  - Not picked: A, a dense table (kept in the draft)");
      // The record stays out of the branch: only the page file lands.
      expect(sh(root, "ls-tree", "-r", "--name-only", res.branch)).not.toContain("inspa/drafts/");
    });

    it("a hand-off whose push fails leaves the record at proposal", async () => {
      const mock = mockRunner();
      const run: CommandRunner = async (cmd, args, opts) =>
        cmd === "git" && args[0] === "push" ? { code: 1, stdout: "", stderr: "remote: Permission denied" } : mock.run(cmd, args, opts);
      const res = await handoffSession(s, { baseRef: "main", run, gh: true, prototypes: billing });
      expect(res.prUrl).toBeNull();
      expect(res.manualReason).toMatch(/Pushing the branch failed/);
      expect(res.manualSteps).toContain("## Why these pages look this way");
      expect(status("billing")).toBe("proposal");
    });

    it("an unpromoted draft is neither listed nor marked", async () => {
      const { run, prCreates } = mockRunner();
      await handoffSession(s, { baseRef: "main", run, gh: true });
      expect(prCreates()[0]!.body!).not.toContain("Why these pages look this way");
      expect(status("billing")).toBe("picked B");
    });
  });

  it("refuses a target that already exists or a prototype that isn't in the steps", async () => {
    const { run } = mockRunner("missing");
    await expect(handoffSession(s, { baseRef: "main", run, prototypes: [{ slug: "billing", file: "src/Button.tsx", route: "/billing" }] })).rejects.toThrow(
      /already exists/,
    );
    await expect(handoffSession(s, { baseRef: "main", run, prototypes: [{ slug: "nope", file: "src/pages/Nope.tsx", route: "/nope" }] })).rejects.toThrow(
      HandoffError,
    );
  });
});
