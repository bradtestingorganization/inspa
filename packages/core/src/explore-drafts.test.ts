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
  deleteExploreDrafts,
  EXPLORE_RECORD_FILE,
  exploreSetIds,
  restoreExploreDrafts,
  thrownRecordPath,
  ExploreDraftError,
  checkExploreDraft,
  exploreCopyDir,
  exploreDraftId,
  exploreRef,
  listAllExploreDrafts,
  listExploreDrafts,
  listExploreSessions,
  makeExploreDraftReal,
  reconcileMadeReal,
  materializeExploreDraft,
  readExploreDraft,
  pickExploreDraft,
  pickMetricNote,
  readExplorePickTrail,
  readPickIntent,
  rejectedOf,
  restoreExploreDraft,
  writeExploreDraftFiles,
} from "./explore-drafts.js";
import { keepRejectedOptions } from "./draft-options.js";
import { listDecisions, searchDecisions } from "./decisions.js";
import { defaultRunner, type CommandRunner } from "./handoff.js";
import { handoffSession } from "./session/handoff.js";
import { checkpoint, createSession, redo, stepDiff, undo, type Session } from "./session/session.js";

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

describe("losing options kept as explore drafts (#594)", () => {
  /** A ×3 on the Welcome screen as engine leaves it (one branch per option), then pick B. */
  async function pickB() {
    const base = sh(root, "rev-parse", "HEAD");
    const looks: Array<[string, string]> = [
      ["a", "Stat first"],
      ["b", "Big preview"],
      ["c", "Split layout"],
    ];
    for (const [l, look] of looks) {
      sh(root, "checkout", "-q", "-b", `inspa/opt-${l}`, base);
      write("src/pages/Welcome.tsx", welcome(look));
      sh(root, "commit", "-q", "-am", `option ${l}`);
      sh(root, "checkout", "-q", "main");
    }
    return keepRejectedOptions(root, {
      session: s.id,
      name: "welcome",
      prompt: "Calmer welcome",
      options: looks.map(([l, look]) => ({
        letter: l,
        direction: look,
        baseCommit: base,
        branch: `inspa/opt-${l}`,
        ...(l === "c" ? { why: "weak on phone" } : {}),
      })),
      picked: "b",
      why: "3 votes to 1",
      parent: { route: "/welcome", file: "src/pages/Welcome.tsx" },
    });
  }

  it("Make it real on loser C puts exactly C in inspa/drafts/, and its intent no longer says rejected", async () => {
    await pickB();
    expect(sh(root, "status", "--porcelain")).toBe("");
    expect(existsSync(path.join(root, "inspa"))).toBe(false);
    expect((await listExploreDrafts(root, s.id)).map((r) => [r.id, r.rejected?.pick, r.rejected?.won])).toEqual([
      ["welcome-a", "welcome", "B"],
      ["welcome-c", "welcome", "B"],
    ]);

    const made = await makeExploreDraftReal(s, "welcome-c");
    expect(made).toMatchObject({ id: "welcome-c", to: "draft", name: "welcome-c", cleared: true });
    expect(readdirSync(path.join(root, "inspa", "drafts"))).toEqual(["welcome-c"]);
    expect(made.files).toEqual(["inspa/drafts/welcome-c/intent.md", "inspa/drafts/welcome-c/src/pages/Welcome.tsx"]);
    expect(readFileSync(path.join(root, "inspa/drafts/welcome-c/src/pages/Welcome.tsx"), "utf8")).toContain("<h1>Split layout</h1>");

    const intent = readIntent(root, "welcome-c")!;
    expect(intent.status).toBe("draft");
    expect(intent.takes).toEqual([{ letter: "C", summary: expect.any(String), note: "lost to welcome (B won): weak on phone; made real" }]);
    expect(readFileSync(path.join(root, "inspa/drafts/welcome-c/intent.md"), "utf8")).not.toMatch(/rejected/i);

    // A stays a Rejected explore draft; the pick's record still says why C lost.
    expect((await rejectedOf(root, s.id, "welcome")).map((r) => r.id)).toEqual(["welcome-a"]);
    expect((await readPickIntent(root, s.id, "welcome"))!.takes.map((t) => [t.letter, t.note])).toEqual([
      ["A", "rejected · explore/welcome-a"],
      ["B", "picked, 3 votes to 1"],
      ["C", "rejected: weak on phone · explore/welcome-c"],
    ]);
  });

  it("a hand-off of the session holds none of the losers, and they are never pushed", async () => {
    await pickB();
    write("src/Button.tsx", "export const Button = () => <button>Get started</button>;\n");
    await checkpoint(s, { kind: "inspector", summary: "Button label: Get started", direct: true });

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

    // The hand-off's files are the session's own; Welcome is the app's, not a loser's.
    expect(sh(root, "ls-tree", "-r", "--name-only", res.branch).split("\n")).toEqual([".gitignore", "src/Button.tsx", "src/pages/Welcome.tsx"]);
    expect(sh(root, "diff", "--name-only", "main", res.branch)).toBe("src/Button.tsx");
    expect(sh(root, "show", `${res.branch}:src/pages/Welcome.tsx`)).toBe(welcome("Welcome").trim());
    expect(body).toContain("Get started");
    // The losers' code and places never are; the pick itself is, in the summary's Decisions section (#686, PN-10:
    // "the PR description gets a Decisions section from the picks it contains"), which names each loser in words.
    const decisions = body.slice(body.indexOf("## Decisions"), body.indexOf("## Design-system check"));
    expect(decisions).toContain("Not picked: A, Stat first");
    expect(decisions).toContain("(kept as an explore draft)");
    expect(body.replace(decisions, "")).not.toMatch(/welcome-a|welcome-c|_picks|explore|Split layout|Stat first|rejected/i);
    expect(body).not.toMatch(/welcome-a|welcome-c|_picks|refs\/inspa|rejected/i);
    expect(pushes.length).toBeGreaterThan(0);
    for (const args of pushes) expect(args.join(" ")).not.toContain("refs/inspa/explore");
    expect(sh(bare, "for-each-ref", "refs/inspa/explore/")).toBe("");
    expect(await listExploreDrafts(root, s.id)).toHaveLength(2);
  });

  it("old records without a rejected block still parse, and a bad block is refused", async () => {
    const [old] = await threeBesideWelcome();
    expect(old!.rejected).toBeUndefined();
    expect(ExploreDraftRecordSchema.parse({ ...old })).toEqual(old);
    await expect(createExploreDraft(root, s.id, { intent: { asked: "x" }, files: { "A.tsx": "x" }, rejected: { pick: "", reasons: [] } })).rejects.toThrow(
      /Not a rejected option/,
    );
    await expect(
      createExploreDraft(root, s.id, { intent: { asked: "x" }, files: { "A.tsx": "x" }, rejected: { pick: "p", reasons: [], votes: -1 } }),
    ).rejects.toThrow(/Not a rejected option/);
  });
});

describe("rendering explore drafts from the ref (#721, FR-19, FR-18)", () => {
  /** No `.inspa/` line in the project's own .gitignore: the copy must keep git status clean by itself. */
  beforeEach(() => {
    write(".gitignore", "");
    sh(root, "add", ".gitignore");
    sh(root, "commit", "--quiet", "-m", "no ignore");
  });
  const clean = () => sh(root, "status", "--porcelain", "--untracked-files=all");

  it("copies a draft out of the ref into a git-ignored folder as deep as inspa/drafts/<id>/, git status clean", async () => {
    const made = await createExploreDraft(root, s.id, {
      name: "Plans",
      intent: { asked: "make this" },
      files: { "A.tsx": welcome("Plans"), "parts/card.css": ".card {}\n" },
    });
    expect(clean()).toBe("");
    const copy = await materializeExploreDraft(root, s.id, made.id);
    expect(copy).toMatchObject({ files: ["A.tsx", "parts/card.css"], takes: ["A"], refreshed: true });
    expect(copy!.tree).toBe(sh(root, "rev-parse", `${exploreRef(s.id)}:plans`));
    expect(copy!.dir).toBe(`.inspa/explore/${s.id}--plans--${copy!.tree.slice(0, 12)}`);
    expect(copy!.record.fidelity).toBe("lo-fi");
    expect(copy!.dir).toBe(exploreCopyDir(s.id, made.id, copy!.tree));
    const abs = path.join(root, copy!.dir);
    expect(readFileSync(path.join(abs, "A.tsx"), "utf8")).toBe(welcome("Plans"));
    expect(readFileSync(path.join(abs, "parts/card.css"), "utf8")).toBe(".card {}\n");
    expect(existsSync(path.join(abs, EXPLORE_RECORD_FILE))).toBe(false);
    // The take's `../../../src/Button` lands on the same file from the copy as from inspa/drafts/<id>/.
    const from = (d: string) => path.resolve(root, d, "../../../src/Button.tsx");
    expect(from(copy!.dir)).toBe(from("inspa/drafts/plans"));
    expect(existsSync(from(copy!.dir))).toBe(true);
    expect(clean()).toBe("");
    // Unchanged on the ref: not rewritten.
    expect((await materializeExploreDraft(root, s.id, made.id))!.refreshed).toBe(false);
  });

  it("refreshes when the ref moves, and the copy goes when the draft is thrown away", async () => {
    const made = await createExploreDraft(root, s.id, { name: "Plans", fidelity: "mid", intent: { asked: "make this" }, files: { "A.tsx": welcome("A") } });
    const first = await materializeExploreDraft(root, s.id, made.id);
    // Another draft on the same ref leaves this one's copy alone.
    await createExploreDraft(root, s.id, { name: "Other", intent: { asked: "x" }, files: { "A.tsx": welcome("Other") } });
    expect((await materializeExploreDraft(root, s.id, made.id))!.refreshed).toBe(false);

    const changed = await writeExploreDraftFiles(root, s.id, made.id, { "B.tsx": welcome("B"), "A.tsx": welcome("A2") });
    expect(changed!.files).toEqual(["A.tsx", "B.tsx"]);
    const second = await materializeExploreDraft(root, s.id, made.id);
    expect(second).toMatchObject({ refreshed: true, takes: ["A", "B"], files: ["A.tsx", "B.tsx"] });
    expect(second!.record.fidelity).toBe("mid");
    expect(second!.tree).not.toBe(first!.tree);
    const abs = path.join(root, second!.dir);
    expect(readFileSync(path.join(abs, "A.tsx"), "utf8")).toBe(welcome("A2"));
    expect(readFileSync(path.join(abs, "B.tsx"), "utf8")).toBe(welcome("B"));
    // A new folder for the new version; the old copy is gone, nothing half-written is left.
    expect(second!.dir).not.toBe(first!.dir);
    expect(existsSync(path.join(root, first!.dir))).toBe(false);
    expect(readdirSync(path.dirname(abs)).filter((n) => n.startsWith(`${s.id}--plans--`))).toEqual([path.basename(abs)]);
    expect(clean()).toBe("");

    expect(await deleteExploreDraft(root, s.id, made.id)).toBe(true);
    expect(existsSync(abs)).toBe(false);
    expect(readdirSync(path.dirname(abs)).filter((n) => n.startsWith(`${s.id}--plans`))).toEqual([]);
    expect(await materializeExploreDraft(root, s.id, made.id)).toBeUndefined();
    expect(clean()).toBe("");
  });

  it("the check pass reports a draft's off-token values as proposals, with its kit's tokens counted (RN-11)", async () => {
    write("src/tokens.css", ":root {\n  --space-4: 16px;\n}\n");
    const onSystem = await createExploreDraft(root, s.id, {
      name: "Kit",
      intent: { asked: "make this" },
      files: { "A.tsx": welcome("Kit"), "A.css": ".a { padding: var(--space-4); }\n", "kit/tokens.css": ":root {\n  --kit-gap: 12px;\n}\n" },
    });
    expect(await checkExploreDraft(root, s.id, onSystem.id)).toEqual({ offToken: 0, proposals: [], score: { tokens: 1, components: 0, raw: 0, share: 1 } });
    const off = await createExploreDraft(root, s.id, { name: "Off", intent: { asked: "make this" }, files: { "A.css": ".a {\n  color: #3a5bff;\n}\n" } });
    const found = await checkExploreDraft(root, s.id, off.id);
    expect(found!.offToken).toBe(1);
    expect(found!.proposals[0]).toMatchObject({ file: "A.css", line: 2, kind: "color", value: "#3a5bff" });
    expect(await checkExploreDraft(root, s.id, "nope")).toBeUndefined();
    expect(clean()).toBe("?? src/tokens.css");
  });

  it("a stale copy of a draft the ref no longer holds is removed; bad ids and files are refused", async () => {
    const made = await createExploreDraft(root, s.id, { name: "Plans", intent: { asked: "make this" }, files: { "A.tsx": welcome("A") } });
    const copy = await materializeExploreDraft(root, s.id, made.id);
    // Thrown away by another writer: the ref moves to an empty tree without this copy being told.
    const empty = sh(root, "hash-object", "-t", "tree", "-w", "/dev/null");
    sh(root, "update-ref", exploreRef(s.id), sh(root, "commit-tree", empty, "-m", "x"));
    expect(await materializeExploreDraft(root, s.id, made.id)).toBeUndefined();
    expect(existsSync(path.join(root, copy!.dir))).toBe(false);
    const tree = "0123456789abcdef0123";
    expect(() => exploreCopyDir(s.id, "../x", tree)).toThrow(ExploreDraftError);
    expect(() => exploreCopyDir("bad/session", "plans", tree)).toThrow(ExploreDraftError);
    expect(() => exploreCopyDir(s.id, "plans", "../..")).toThrow(ExploreDraftError);
    expect(await writeExploreDraftFiles(root, s.id, "nope", { "B.tsx": "x" })).toBeUndefined();
    await expect(writeExploreDraftFiles(root, s.id, made.id, { "../B.tsx": "x" })).rejects.toThrow(ExploreDraftError);
    expect(clean()).toBe("");
  });
});

describe("an explore pick leaves a trail (#1196, PF-Explore › It remembers, DX-2)", () => {
  const clean = () => sh(root, "status", "--porcelain", "--untracked-files=all");
  it("keeps the criteria, the winner's why, each loser's reasons and every option's metrics, with no file or branch touched", async () => {
    const [a, b, c] = await threeBesideWelcome();
    const before = { status: clean(), head: sh(root, "rev-parse", "HEAD"), branches: sh(root, "for-each-ref", "refs/heads") };
    const picked = await pickExploreDraft(root, s.id, {
      name: "welcome",
      winner: b!.id,
      losers: [a!.id, c!.id],
      why: "the preview sells it",
      criteria: ["calm", " works on phone "],
      reasons: { [a!.id]: ["too dense"], [c!.id]: ["split breaks on phone"] },
      step: { n: 4, session: s.id },
    });
    expect({ status: clean(), head: sh(root, "rev-parse", "HEAD"), branches: sh(root, "for-each-ref", "refs/heads") }).toEqual(before);
    expect(picked.trail).toMatchObject({
      name: "welcome",
      winner: b!.id,
      why: "the preview sells it",
      criteria: ["calm", "works on phone"],
      losers: [
        { id: a!.id, reasons: ["too dense"] },
        { id: c!.id, reasons: ["split breaks on phone"] },
      ],
      step: 4,
    });
    // Every option was checked at pick time, the winner first; each loser keeps its metrics and the criteria.
    expect(picked.metrics.map((m) => m.id)).toEqual([b!.id, a!.id, c!.id]);
    for (const m of picked.metrics) expect(m.offToken).toBeGreaterThanOrEqual(0);
    for (const r of picked.rejected) {
      expect(r.rejected?.criteria).toEqual(["calm", "works on phone"]);
      expect(r.rejected?.metrics?.score).toBeDefined();
    }
    expect(await readExplorePickTrail(root, s.id, "welcome")).toEqual(picked.trail);
    const intent = (await readPickIntent(root, s.id, "welcome"))!;
    expect(intent).toMatchObject({ criteria: ["calm", "works on phone"], pickedStep: 4, pickedSession: s.id });
    expect(intent.pickedAt).toBeTruthy();
  });

  it("says each option's metrics in a few words", () => {
    expect(pickMetricNote({ onSystem: 0.923, offToken: 1 })).toBe("92% on-system · 1 off-token");
    expect(pickMetricNote({ offToken: 0 })).toBe("nothing to score · 0 off-tokens");
  });

  it("with no criteria and no step, the pick still keeps its trail", async () => {
    const [a, b] = await threeBesideWelcome();
    const picked = await pickExploreDraft(root, s.id, { name: "welcome", winner: a!.id, losers: [b!.id] });
    expect(picked.trail.criteria).toEqual([]);
    expect(picked.trail.step).toBeUndefined();
    expect((await readPickIntent(root, s.id, "welcome"))!.criteria).toBeUndefined();
    expect(await readExplorePickTrail(root, s.id, "nope")).toBeUndefined();
  });
});

describe("explore drafts are free to throw away: one or a whole set, one undo, decisions kept (DX-6, #1257)", () => {
  const clean = () => sh(root, "status", "--porcelain", "--untracked-files=all");
  const tree = () => sh(root, "ls-tree", "-r", "--name-only", exploreRef(s.id)).split("\n");
  /** Make this \u00d73 over Welcome: three takes of one ask, `plans-a`, `plans-b`, `plans-c`, and one loose draft. */
  async function threeTakes() {
    const parent = { route: "/welcome", file: "src/pages/Welcome.tsx" };
    const takes = [];
    for (const l of ["a", "b", "c"])
      takes.push(
        await createExploreDraft(root, s.id, {
          name: `plans-${l}`,
          parent,
          intent: { asked: `Plans (take ${l.toUpperCase()})` },
          files: { "A.tsx": welcome(`Plans ${l}`) },
        }),
      );
    await createExploreDraft(root, s.id, { name: "loose", intent: { asked: "loose" }, files: { "A.tsx": welcome("Loose") } });
    return takes;
  }

  it("a set is the takes of one ask, or the options that lost its pick", async () => {
    await threeTakes();
    const all = await listExploreDrafts(root, s.id);
    expect(exploreSetIds(all, "plans")).toEqual(["plans-a", "plans-b", "plans-c"]);
    expect(exploreSetIds(all, "loose")).toEqual(["loose"]);
    expect(exploreSetIds(all, "plan")).toEqual([]);
    expect(exploreSetIds(all, "Not a name")).toEqual([]);
  });

  it("throws option C away in one change and Undo brings back the same draft, nothing else touched (AC1, AC2)", async () => {
    await threeTakes();
    const before = {
      status: clean(),
      head: sh(root, "rev-parse", "HEAD"),
      branches: sh(root, "for-each-ref", "refs/heads"),
      session: sh(root, "rev-parse", s.ref),
    };
    const c = await readExploreDraft(root, s.id, "plans-c");
    const tip = sh(root, "rev-parse", exploreRef(s.id));

    expect(await deleteExploreDrafts(root, s.id, ["plans-c"])).toEqual(["plans-c"]);
    expect(sh(root, "rev-list", "--count", `${tip}..${exploreRef(s.id)}`)).toBe("1");
    expect(tree().some((f) => f.startsWith("plans-c/"))).toBe(false);
    expect((await listExploreDrafts(root, s.id)).map((r) => r.id)).toEqual(["plans-a", "plans-b", "loose"]);
    expect({
      status: clean(),
      head: sh(root, "rev-parse", "HEAD"),
      branches: sh(root, "for-each-ref", "refs/heads"),
      session: sh(root, "rev-parse", s.ref),
    }).toEqual(before);

    const back = await restoreExploreDrafts(root, s.id, ["plans-c"]);
    expect(back.map((r) => r.id)).toEqual(["plans-c"]);
    expect(await readExploreDraft(root, s.id, "plans-c")).toEqual(c);
    // The ref holds exactly what it held before the throw-away.
    expect(sh(root, "rev-parse", `${exploreRef(s.id)}^{tree}`)).toBe(sh(root, "rev-parse", `${tip}^{tree}`));
    expect(clean()).toBe(before.status);
  });

  it("throws a whole set away in one change, and one Undo brings all of it back", async () => {
    await threeTakes();
    const tip = sh(root, "rev-parse", exploreRef(s.id));
    const ids = exploreSetIds(await listExploreDrafts(root, s.id), "plans");
    expect(await deleteExploreDrafts(root, s.id, [...ids, "never-was"])).toEqual(ids);
    expect(sh(root, "rev-list", "--count", `${tip}..${exploreRef(s.id)}`)).toBe("1");
    expect(tree()).toEqual(["loose/A.tsx", `loose/${EXPLORE_RECORD_FILE}`]);
    expect(await deleteExploreDrafts(root, s.id, ids)).toEqual([]);

    expect((await restoreExploreDrafts(root, s.id, ids)).map((r) => r.id)).toEqual(ids);
    expect(sh(root, "rev-parse", `${exploreRef(s.id)}^{tree}`)).toBe(sh(root, "rev-parse", `${tip}^{tree}`));
    // Nothing left to undo.
    expect(await restoreExploreDrafts(root, s.id, ids)).toEqual([]);
    expect(clean()).toBe("");
  });

  it("throwing away a pick's losers keeps the decision: Decisions still finds the pick, its reasons and metrics (AC3)", async () => {
    const [a, b, c] = await threeTakes();
    await pickExploreDraft(root, s.id, {
      name: "plans",
      winner: b!.id,
      losers: [a!.id, c!.id],
      why: "clearest prices",
      criteria: ["calm"],
      reasons: { [a!.id]: ["too dense"], [c!.id]: ["breaks on phone"] },
    });
    const ids = exploreSetIds(await listExploreDrafts(root, s.id), "plans");
    expect(ids).toEqual(["plans-a", "plans-b", "plans-c"]);
    expect(await deleteExploreDrafts(root, s.id, ids)).toEqual(ids);
    expect(clean()).toBe("");
    // The losers' records are kept beside the pick; their files are gone.
    expect(tree()).toEqual(expect.arrayContaining([thrownRecordPath("plans", "plans-a"), thrownRecordPath("plans", "plans-c")]));
    expect(tree().some((f) => /^plans-[abc]\//.test(f))).toBe(false);

    const found = searchDecisions(await listDecisions(root, { session: s.id }), { q: "phone" });
    expect(found).toHaveLength(1);
    const d = found[0]!;
    expect(d.criteria).toEqual(["calm"]);
    expect(d.chosen.why).toBe("clearest prices");
    expect(d.losers.map((l) => [l.letter, l.reasons, l.lives.kind])).toEqual([
      ["A", ["too dense"], "thrown-away"],
      ["C", ["breaks on phone"], "thrown-away"],
    ]);
    for (const l of d.losers) expect(l.metrics?.score).toBeDefined();

    // Undo brings the losers back as explore drafts, and the kept copies go.
    await restoreExploreDrafts(root, s.id, ids);
    expect(tree().some((f) => f.includes("/thrown/"))).toBe(false);
    const again = searchDecisions(await listDecisions(root, { session: s.id }), { q: "phone" });
    expect(again[0]!.losers.map((l) => l.lives.kind)).toEqual(["explore-draft", "explore-draft"]);
  });
});

describe("explore drafts outlive the session: listed across every session's ref (DX-12, #1598)", () => {
  const clean = () => sh(root, "status", "--porcelain", "--untracked-files=all");
  const draft = (sid: string, name: string) =>
    createExploreDraft(root, sid, { name, intent: { asked: `Welcome: ${name}` }, files: { "A.tsx": welcome(name) } });

  it("lists two sessions' drafts, the most recently changed session first, each tagged with its session", async () => {
    await draft("earlier", "plans-a");
    await draft("earlier", "plans-b");
    await new Promise((r) => setTimeout(r, 1100)); // committer dates are to the second
    await draft("later", "hero");
    const branch = sh(root, "rev-parse", "HEAD");
    expect((await listExploreSessions(root)).map((x) => x.session)).toEqual(["later", "earlier"]);
    const all = await listAllExploreDrafts(root);
    expect(all.map((r) => [r.session, r.id])).toEqual([
      ["later", "hero"],
      ["earlier", "plans-a"],
      ["earlier", "plans-b"],
    ]);
    // Each is still a plain record next to its session.
    const { session, ...record } = all[0]!;
    expect(session).toBe("later");
    expect(ExploreDraftRecordSchema.parse(record)).toEqual(record);
    expect(clean()).toBe("");
    expect(sh(root, "rev-parse", "HEAD")).toBe(branch);
  });

  it("leaves out a thrown-away draft, and a session whose ref holds none", async () => {
    await draft("earlier", "plans-a");
    await draft("earlier", "plans-b");
    await deleteExploreDraft(root, "earlier", "plans-a");
    await draft("emptied", "gone");
    await deleteExploreDraft(root, "emptied", "gone");
    const all = await listAllExploreDrafts(root);
    expect(all.map((r) => [r.session, r.id])).toEqual([["earlier", "plans-b"]]);
    // The emptied session's ref is still there; it just lists nothing.
    expect((await listExploreSessions(root)).map((x) => x.session).sort()).toEqual(["earlier", "emptied"]);
  });

  it("lists nothing with no explore ref, and nothing in a folder with no history", async () => {
    expect(await listExploreSessions(root)).toEqual([]);
    expect(await listAllExploreDrafts(root)).toEqual([]);
    const bareFolder = path.join(dir, "no-history");
    mkdirSync(bareFolder);
    expect(await listAllExploreDrafts(bareFolder)).toEqual([]);
  });

  it("makes an earlier session's draft real as a step of this session, clearing it from its own ref; Undo puts it back there", async () => {
    await draft("earlier", "plans-a");
    await draft("earlier", "plans-b");
    const made = await makeExploreDraftReal(s, "plans-b", { to: "draft" }, { from: "earlier" });
    expect(made.cleared).toBe(true);
    expect(existsSync(path.join(root, "inspa/drafts/plans-b/A.tsx"))).toBe(true);
    expect((await listExploreDrafts(root, "earlier")).map((r) => r.id)).toEqual(["plans-a"]);
    expect(await listExploreDrafts(root, s.id)).toEqual([]);
    // The note sits on the earlier ref and names this session's step.
    const note = JSON.parse(sh(root, "show", `${exploreRef("earlier")}:_made/plans-b.json`)) as { session?: string };
    expect(note.session).toBe(s.id);

    await undo(s);
    expect(existsSync(path.join(root, "inspa/drafts/plans-b/A.tsx"))).toBe(false);
    expect((await reconcileMadeReal(s)).restored).toEqual(["plans-b"]);
    expect((await listExploreDrafts(root, "earlier")).map((r) => r.id)).toEqual(["plans-a", "plans-b"]);
    await redo(s);
    expect((await reconcileMadeReal(s)).cleared).toEqual(["plans-b"]);
    expect((await listExploreDrafts(root, "earlier")).map((r) => r.id)).toEqual(["plans-a"]);
  });

  it("never reconciles an earlier session's own Make it real against this session's steps", async () => {
    const first = s;
    await draft(first.id, "plans-a");
    await makeExploreDraftReal(first, "plans-a");
    const second = await createSession(root, { name: "Second look" });
    await reconcileMadeReal(second);
    expect(await listExploreDrafts(root, first.id)).toEqual([]);
  });
});
