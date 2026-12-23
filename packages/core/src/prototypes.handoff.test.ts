// Hand-offs with drafts committed in the base (#28, PR #118): drafts are committed with the project,
// so a hand-off keeps the base's inspa/drafts as it was and leaves out only the session's own draft changes.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultRunner, type CommandRunner } from "./handoff.js";
import { handoffSession } from "./session/handoff.js";
import { checkpoint, createSession } from "./session/session.js";

const sh = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** Real git; no gh, so nothing is opened or pushed anywhere but the local bare remote. */
const run: CommandRunner = async (cmd, args, opts) =>
  cmd === "gh" ? { code: 127, stdout: "", stderr: "spawn gh ENOENT" } : defaultRunner(cmd, args, opts);

const WELCOME = `// Prototype screen made with Inspa. It is served at /__inspa/proto/<slug> in dev only.
// Build the page from the app's own components, layout and design tokens.
import { Header } from "../../../src/Header.js";

export default function Prototype() {
  return <main><Header /></main>;
}
`;

let dir: string;
let root: string;

const write = (f: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
  writeFileSync(path.join(root, f), text);
};
/** `git diff --name-status main <branch>` as lines like `M\tsrc/Header.tsx`. */
const branchDiff = (branch: string) => sh(root, "diff", "--name-status", "main", branch).split("\n").filter(Boolean);
const baseDrafts = ["inspa/drafts/stat-card-dense/StatCardDense.tsx", "inspa/drafts/welcome/A.tsx", "inspa/drafts/welcome/intent.md"];

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "inspa-drafts-handoff-"));
  root = path.join(dir, "work");
  const bare = path.join(dir, "remote.git");
  execFileSync("git", ["init", "--quiet", "--bare", "-b", "main", bare]);
  execFileSync("git", ["init", "--quiet", "-b", "main", root]);
  sh(root, "config", "user.email", "designer@example.com");
  sh(root, "config", "user.name", "Dee Signer");
  sh(root, "config", "commit.gpgsign", "false");
  write(".gitignore", ".inspa/\n");
  write("src/Header.tsx", "export const Header = () => <h1>Invoices</h1>;\n");
  write("inspa/drafts/welcome/A.tsx", WELCOME);
  write("inspa/drafts/welcome/intent.md", "A first-run welcome screen.\n");
  write("inspa/drafts/stat-card-dense/StatCardDense.tsx", "export const StatCardDense = () => <div>12</div>;\n");
  sh(root, "add", ".");
  sh(root, "commit", "--quiet", "-m", "init");
  sh(root, "remote", "add", "origin", bare);
  sh(root, "push", "--quiet", "-u", "origin", "main");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("hand-off with drafts committed in the base (#28)", () => {
  it("a src edit: the branch changes only the src file and keeps every committed draft", async () => {
    const s = await createSession(root, { name: "Header copy" });
    write("src/Header.tsx", "export const Header = () => <h1>All invoices</h1>;\n");
    // The session also edits a committed draft and adds a new one: neither goes into the branch.
    write("inspa/drafts/welcome/intent.md", "A first-run welcome screen, with a tour.\n");
    write("inspa/drafts/billing/A.tsx", WELCOME);
    await checkpoint(s, { kind: "prompt", prompt: "rename the header", src: "src/Header.tsx:1:29", component: "Header" });

    const res = await handoffSession(s, { baseRef: "main", run, gh: false });
    expect(branchDiff(res.branch)).toEqual(["M\tsrc/Header.tsx"]);
    const files = sh(root, "ls-tree", "-r", "--name-only", res.branch).split("\n");
    for (const f of baseDrafts) expect(files).toContain(f);
    expect(sh(root, "show", `${res.branch}:inspa/drafts/welcome/intent.md`)).toBe("A first-run welcome screen.");
    expect(res.steps.map((st) => st.files)).toEqual([["src/Header.tsx"]]);
  });

  it("a prototype made in a design's own folder, with nothing committed for it, stays out of the branch", async () => {
    // The worktree of a design has an index of its own, and new files in it differ from its last commit.
    const s = await createSession(root, { name: "With a prototype" });
    write("inspa/README.md", "# inspa\n");
    write("inspa/drafts/billing/A.tsx", WELCOME);
    await checkpoint(s, { kind: "prompt", prompt: "The whole prompt of a prototype" });
    write("inspa/drafts/billing/A.tsx", WELCOME.replace("<Header />", "<Header /><p>Hi</p>"));
    write("src/Header.tsx", "export const Header = () => <h1>All</h1>;\n");
    await checkpoint(s, { kind: "text", summary: "Header text" });
    const res = await handoffSession(s, { baseRef: "main", run, gh: false });
    expect(branchDiff(res.branch)).toEqual(["M\tsrc/Header.tsx"]);
    expect(res.steps.map((x) => x.text)).toEqual(["Header text"]);
    expect(res.manualSteps).not.toContain("whole prompt");
  });

  it("a session that only edits a committed draft has nothing to hand off", async () => {
    const s = await createSession(root, { name: "Welcome tweak" });
    write("inspa/drafts/welcome/A.tsx", WELCOME.replace("<Header />", "<Header /><p>Hi</p>"));
    await checkpoint(s, { kind: "prompt", prompt: "add a greeting", src: "inspa/drafts/welcome/A.tsx:6:10", component: "Prototype" });

    await expect(handoffSession(s, { baseRef: "main", run, gh: false })).rejects.toThrow(/nothing to send/);
    expect(sh(root, "branch", "--list", "inspa/*")).toBe("");
  });

  it("promoting a screen committed in the base adds the page and keeps the draft", async () => {
    const s = await createSession(root, { name: "Welcome page" });
    write("src/Header.tsx", "export const Header = () => <h1>Welcome</h1>;\n");
    await checkpoint(s, { kind: "prompt", prompt: "header says Welcome", src: "src/Header.tsx:1:29", component: "Header" });

    const res = await handoffSession(s, {
      baseRef: "main",
      run,
      gh: false,
      prototypes: [{ slug: "welcome", file: "src/pages/Welcome.tsx", route: "/welcome" }],
    });
    expect(branchDiff(res.branch)).toEqual(["M\tsrc/Header.tsx", "A\tsrc/pages/Welcome.tsx"]);
    expect(sh(root, "show", `${res.branch}:src/pages/Welcome.tsx`)).toContain(`import { Header } from "../Header.js";`);
    expect(sh(root, "show", `${res.branch}:inspa/drafts/welcome/A.tsx`)).toBe(WELCOME.trim());
    expect(res.promoted).toEqual([
      { slug: "welcome", file: "src/pages/Welcome.tsx", route: "/welcome", from: "inspa/drafts/welcome/A.tsx", unresolvedLinks: [] },
    ]);
  });
});
