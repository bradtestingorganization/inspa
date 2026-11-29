import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ExploreDraftRecordSchema } from "@inspa/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readIntent } from "./draft-intent.js";
import { setDraftsLocation } from "./draft-location.js";
import {
  createExploreDraft,
  deleteExploreDraft,
  EXPLORE_RECORD_FILE,
  ExploreDraftError,
  exploreDraftId,
  exploreRef,
  listExploreDrafts,
  makeExploreDraftReal,
  readExploreDraft,
  restoreExploreDraft,
} from "./explore-drafts.js";
import { defaultRunner, type CommandRunner } from "./handoff.js";
import { handoffSession } from "./session/handoff.js";
import { checkpoint, createSession, stepDiff, type Session } from "./session/session.js";

const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

let dir: string;
let root: string;
let bare: string;
let s: Session;

const write = (f: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
  writeFileSync(path.join(root, f), text);
};

const welcome = (label: string) =>
  `import { Button } from "../../../src/Button";\n\nexport default function Welcome() {\n  return <main><h1>${label}</h1><Button /></main>;\n}\n`;

/** Three explore drafts beside the Welcome screen, as three takes on one ask would leave them. */
async function threeBesideWelcome() {
  const parent = { route: "/welcome", file: "src/pages/Welcome.tsx" };
  const by = "Dee Signer, with Fake agent";
  return [
    await createExploreDraft(root, s.id, {
      name: "Stat first",
      parent,
      intent: { asked: "Calmer welcome: stat first", by },
      files: { "A.tsx": welcome("Stat first") },
    }),
    await createExploreDraft(root, s.id, {
      name: "Big preview",
      parent,
      intent: { asked: "Calmer welcome: big preview", by },
      files: { "A.tsx": welcome("Big preview") },
    }),
    await createExploreDraft(root, s.id, {
      name: "Split layout",
      parent,
      intent: { asked: "Calmer welcome: split layout https://linear.app/welcome", by, references: ["sketch.png"] },
      fidelity: "mid",
      files: { "A.tsx": welcome("Split layout"), "split.css": ".split { display: grid; }\n" },
    }),
  ];
}

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "inspa-explore-"));
  bare = path.join(dir, "remote.git");
  root = path.join(dir, "work");
  execFileSync("git", ["init", "--quiet", "--bare", "-b", "main", bare]);
  execFileSync("git", ["init", "--quiet", "-b", "main", root]);
  sh(root, "config", "user.email", "designer@example.com");
  sh(root, "config", "user.name", "Dee Signer");
  sh(root, "config", "commit.gpgsign", "false");
  write(".gitignore", ".inspa/\n");
  write("src/Button.tsx", "export const Button = () => <button>Start</button>;\n");
  write("src/pages/Welcome.tsx", welcome("Welcome"));
  sh(root, "add", ".");
  sh(root, "commit", "--quiet", "-m", "init");
  sh(root, "remote", "add", "origin", bare);
  sh(root, "push", "--quiet", "-u", "origin", "main");
  s = await createSession(root, { name: "Calmer welcome" });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("explore drafts (#446, FR-19)", () => {
  it("three made beside a screen leave git status, HEAD, the index and the session untouched", async () => {
    const before = {
      status: sh(root, "status", "--porcelain"),
      head: sh(root, "rev-parse", "HEAD"),
      index: sh(root, "ls-files", "-s"),
      session: sh(root, "rev-parse", s.ref),
    };
    const made = await threeBesideWelcome();

    expect(made.map((r) => r.id)).toEqual(["stat-first", "big-preview", "split-layout"]);
    expect(sh(root, "status", "--porcelain")).toBe("");
    expect({
      status: sh(root, "status", "--porcelain"),
      head: sh(root, "rev-parse", "HEAD"),
      index: sh(root, "ls-files", "-s"),
      session: sh(root, "rev-parse", s.ref),
    }).toEqual(before);
    expect(existsSync(path.join(root, "inspa"))).toBe(false);
    expect(s.checkpoints).toHaveLength(1);

    // Kept on refs/inspa/explore/<session>: one folder per draft, its record beside its files.
    const ref = exploreRef(s.id);
    expect(ref).toBe(`refs/inspa/explore/${s.id}`);
    expect(sh(root, "ls-tree", "-r", "--name-only", ref).split("\n")).toEqual([
      "big-preview/A.tsx",
      `big-preview/${EXPLORE_RECORD_FILE}`,
      "split-layout/A.tsx",
      `split-layout/${EXPLORE_RECORD_FILE}`,
      "split-layout/split.css",
      "stat-first/A.tsx",
      `stat-first/${EXPLORE_RECORD_FILE}`,
    ]);
    const record = JSON.parse(sh(root, "show", `${ref}:split-layout/${EXPLORE_RECORD_FILE}`));
    expect(ExploreDraftRecordSchema.parse(record)).toEqual(record);
    expect(record).toMatchObject({
      id: "split-layout",
      parent: { route: "/welcome", file: "src/pages/Welcome.tsx" },
      intent: { asked: "Calmer welcome: split layout https://linear.app/welcome", by: "Dee Signer, with Fake agent", references: ["sketch.png"] },
      fidelity: "mid",
      files: ["A.tsx", "split.css"],
    });

    const listed = await listExploreDrafts(root, s.id);
    expect(listed.map((r) => [r.id, r.fidelity])).toEqual([
      ["stat-first", "lo-fi"],
      ["big-preview", "lo-fi"],
      ["split-layout", "mid"],
    ]);
    const read = await readExploreDraft(root, s.id, "split-layout");
    expect([...read!.files.keys()]).toEqual(["A.tsx", "split.css"]);
    expect(read!.files.get("A.tsx")!.toString("utf8")).toBe(welcome("Split layout"));
  });

  it("no hand-off includes them, and they are never pushed", async () => {
    write("src/Button.tsx", "export const Button = () => <button>Get started</button>;\n");
    await checkpoint(s, { kind: "inspector", summary: "Button label: Get started", direct: true });
    await threeBesideWelcome();

    // Real git, a mocked gh that records the PR body.
    const pushes: string[][] = [];
    let body = "";
    const run: CommandRunner = async (cmd, args, opts) => {
      if (cmd === "gh") {
        if (args[0] === "--version") return { code: 0, stdout: "gh version 2.0.0", stderr: "" };
        if (args[0] === "auth") return { code: 0, stdout: "", stderr: "Logged in" };
        if (args[0] === "repo") return { code: 0, stdout: "WRITE\n", stderr: "" };
        body = readFileSync(args[args.indexOf("--body-file") + 1]!, "utf8");
        return { code: 0, stdout: "https://github.com/acme/app/pull/9\n", stderr: "" };
      }
      if (cmd === "git" && args[0] === "push") pushes.push(args);
      return defaultRunner(cmd, args, opts);
    };
    const res = await handoffSession(s, { baseRef: "main", run, gh: true });
    expect(res.prUrl).toBe("https://github.com/acme/app/pull/9");

    const onBranch = sh(root, "ls-tree", "-r", "--name-only", res.branch).split("\n");
    expect(onBranch).toEqual([".gitignore", "src/Button.tsx", "src/pages/Welcome.tsx"]);
    expect(sh(root, "show", `${res.branch}:src/pages/Welcome.tsx`)).toBe(welcome("Welcome").trim());
    expect(body).toContain("Get started");
    expect(body).not.toMatch(/stat-first|big-preview|split-layout|explore/i);
    expect(pushes.length).toBeGreaterThan(0);
    for (const args of pushes) expect(args.join(" ")).not.toContain("refs/inspa/explore");
    expect(sh(bare, "for-each-ref", "refs/inspa/explore/")).toBe("");
    // Still there to pick from after the hand-off.
    expect(await listExploreDrafts(root, s.id)).toHaveLength(3);
  });

  it("Make it real puts exactly that one in inspa/drafts/, as one step with its intent; the others stay", async () => {
    await threeBesideWelcome();
    const made = await makeExploreDraftReal(s, "split-layout");

    expect(made).toMatchObject({ id: "split-layout", to: "draft", name: "split-layout", cleared: true });
    expect(readdirSync(path.join(root, "inspa", "drafts"))).toEqual(["split-layout"]);
    expect(readdirSync(path.join(root, "inspa", "drafts", "split-layout")).sort()).toEqual(["A.tsx", "intent.md", "split.css"]);
    expect(readFileSync(path.join(root, "inspa/drafts/split-layout/A.tsx"), "utf8")).toBe(welcome("Split layout"));

    // One step, and it holds that draft (and the workspace README written on first use), nothing else.
    expect(s.checkpoints).toHaveLength(2);
    expect(made.step).toMatchObject({
      kind: "manual",
      direct: true,
      summary: "Make it real: split-layout",
      prompt: "Calmer welcome: split layout https://linear.app/welcome",
      route: "/welcome",
    });
    const files = (await stepDiff(s, 1)).map((d) => d.file).sort();
    expect(files).toEqual(["inspa/README.md", "inspa/drafts/split-layout/A.tsx", "inspa/drafts/split-layout/intent.md", "inspa/drafts/split-layout/split.css"]);
    expect(made.files).toEqual(["inspa/drafts/split-layout/A.tsx", "inspa/drafts/split-layout/intent.md", "inspa/drafts/split-layout/split.css"]);

    // Its intent, in the draft's intent.md.
    const intent = readIntent(root, "split-layout")!;
    expect(intent).toMatchObject({
      draft: "split-layout",
      status: "draft",
      by: "Dee Signer, with Fake agent",
      asked: "Calmer welcome: split layout https://linear.app/welcome",
    });
    expect(intent.references).toEqual(["sketch.png", "https://linear.app/welcome"]);
    expect(intent.takes.map((t) => t.letter)).toEqual(["A"]);

    // Cleared from the explore ref; the other two are still explore drafts.
    expect((await listExploreDrafts(root, s.id)).map((r) => r.id)).toEqual(["stat-first", "big-preview"]);
  });

  it("Make it real refuses a taken name and writes nothing; with no name it takes the next free one", async () => {
    await threeBesideWelcome();
    write("inspa/drafts/stat-first/A.tsx", "export default () => null;\n");
    await expect(makeExploreDraftReal(s, "stat-first", { to: "draft", name: "stat-first" })).rejects.toMatchObject({ code: "taken" });
    await expect(makeExploreDraftReal(s, "stat-first", { to: "draft", name: "Bad Name" })).rejects.toBeInstanceOf(ExploreDraftError);
    await expect(makeExploreDraftReal(s, "nope")).rejects.toMatchObject({ code: "not-found" });
    expect(s.checkpoints).toHaveLength(1);
    expect(await listExploreDrafts(root, s.id)).toHaveLength(3);

    const made = await makeExploreDraftReal(s, "stat-first");
    expect(made.name).toBe("stat-first-2");
    expect(readdirSync(path.join(root, "inspa", "drafts")).sort()).toEqual(["stat-first", "stat-first-2"]);
    expect(readFileSync(path.join(root, "inspa/drafts/stat-first/A.tsx"), "utf8")).toBe("export default () => null;\n");
  });

  it("Make it real onto a route writes its take as a page, imports re-pointed, as one step", async () => {
    await threeBesideWelcome();
    const made = await makeExploreDraftReal(s, "big-preview", { to: "route" });

    expect(made).toMatchObject({
      to: "route",
      page: { file: "src/pages/BigPreview.tsx", route: "/big-preview" },
      files: ["src/pages/BigPreview.tsx"],
      cleared: true,
    });
    expect(readFileSync(path.join(root, "src/pages/BigPreview.tsx"), "utf8")).toContain(`import { Button } from "../Button";`);
    expect(existsSync(path.join(root, "inspa"))).toBe(false);
    expect((await stepDiff(s, 1)).map((d) => d.file)).toEqual(["src/pages/BigPreview.tsx"]);
    expect(made.step).toMatchObject({ summary: "Make it real: big-preview at /big-preview", prompt: "Calmer welcome: big preview" });

    // A page file that is there already is never overwritten; a draft with more than its takes goes as a draft.
    await expect(makeExploreDraftReal(s, "stat-first", { to: "route", file: "src/pages/Welcome.tsx" })).rejects.toMatchObject({ code: "taken" });
    await expect(makeExploreDraftReal(s, "split-layout", { to: "route" })).rejects.toMatchObject({ code: "bad-input" });
    expect(s.checkpoints).toHaveLength(2);
  });

  it("with drafts kept on this computer only, Make it real still writes the draft and records the step", async () => {
    await setDraftsLocation(root, "local");
    await threeBesideWelcome();
    const made = await makeExploreDraftReal(s, "stat-first");
    expect(existsSync(path.join(root, "inspa/drafts/stat-first/A.tsx"))).toBe(true);
    expect(made.step.kind).toBe("manual");
    expect(sh(root, "status", "--porcelain")).not.toContain("inspa/drafts");
  });

  it("throwing one away is one call, and undoable", async () => {
    await threeBesideWelcome();
    const statusBefore = sh(root, "status", "--porcelain");
    expect(await deleteExploreDraft(root, s.id, "big-preview")).toBe(true);
    expect((await listExploreDrafts(root, s.id)).map((r) => r.id)).toEqual(["stat-first", "split-layout"]);
    expect(await deleteExploreDraft(root, s.id, "big-preview")).toBe(false);

    const back = await restoreExploreDraft(root, s.id, "big-preview");
    expect(back?.id).toBe("big-preview");
    expect((await listExploreDrafts(root, s.id)).map((r) => r.id)).toEqual(["stat-first", "big-preview", "split-layout"]);
    expect((await readExploreDraft(root, s.id, "big-preview"))!.files.get("A.tsx")!.toString("utf8")).toBe(welcome("Big preview"));
    // Nothing to undo: it is there, or it never was.
    expect(await restoreExploreDraft(root, s.id, "big-preview")).toBeUndefined();
    expect(await restoreExploreDraft(root, s.id, "never-was")).toBeUndefined();
    expect(sh(root, "status", "--porcelain")).toBe(statusBefore);
  });

  it("is unlimited and cheap: many with one name each get their own id, and two writers at once lose nothing", async () => {
    const parallel = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        createExploreDraft(root, s.id, { name: "Option", intent: { asked: `option ${i}` }, files: { "A.tsx": `export default () => ${i};\n` } }),
      ),
    );
    expect(new Set(parallel.map((r) => r.id)).size).toBe(8);
    expect(parallel.map((r) => r.id).sort()).toEqual(["option", "option-2", "option-3", "option-4", "option-5", "option-6", "option-7", "option-8"]);
    expect(await listExploreDrafts(root, s.id)).toHaveLength(8);
    expect(sh(root, "status", "--porcelain")).toBe("");
  });

  it("refuses files outside the draft, an empty ask, no files and a bad session", async () => {
    const intent = { asked: "x" };
    for (const file of ["../escape.tsx", "/abs.tsx", "a/../b.tsx", ".git/config", EXPLORE_RECORD_FILE, "a\\b.tsx"]) {
      await expect(createExploreDraft(root, s.id, { intent, files: { [file]: "x" } }), file).rejects.toMatchObject({ code: "bad-input" });
    }
    await expect(createExploreDraft(root, s.id, { intent: { asked: "  " }, files: { "A.tsx": "x" } })).rejects.toMatchObject({ code: "bad-input" });
    await expect(createExploreDraft(root, s.id, { intent, files: {} })).rejects.toMatchObject({ code: "bad-input" });
    await expect(createExploreDraft(root, "../x", { intent, files: { "A.tsx": "x" } })).rejects.toMatchObject({ code: "bad-input" });
    expect(await listExploreDrafts(root, s.id)).toEqual([]);
  });

  it("a folder with no history says so plainly", async () => {
    const plain = mkdtempSync(path.join(tmpdir(), "inspa-explore-plain-"));
    try {
      await expect(createExploreDraft(plain, "s1", { intent: { asked: "x" }, files: { "A.tsx": "x" } })).rejects.toMatchObject({ code: "no-history" });
      expect(await listExploreDrafts(plain, "s1")).toEqual([]);
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });

  it("makes ids from names and asks", () => {
    expect(exploreDraftId("Calmer Welcome — big preview!")).toBe("calmer-welcome-big-preview");
    expect(exploreDraftId("Café crème")).toBe("cafe-creme");
    expect(exploreDraftId("!!!")).toBe("explore");
    expect(exploreDraftId("one two three four five six seven eight")).toBe("one-two-three-four-five-six");
  });
});
