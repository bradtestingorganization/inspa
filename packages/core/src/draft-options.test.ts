/** Flow-level options (#232, #594): the options that lost stay as explore drafts, Rejected, with their reasons and metrics. */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkDraftImports } from "./draft-imports.js";
import { parseIntent } from "./draft-intent.js";
import { keepRejectedOptions, type FlowOption } from "./draft-options.js";
import { listExploreDrafts, readExploreDraft, readPickIntent, rejectedOf } from "./explore-drafts.js";
import * as core from "./index.js";

let root: string;
const SESSION = "s-onboarding";

const SCREENS = ["src/flow/Welcome.tsx", "src/flow/Plan.tsx", "src/flow/Invite.tsx", "src/flow/Done.tsx"];

function git(...args: string[]): string {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
}

function write(rel: string, text: string): void {
  const file = path.join(root, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/** A screen of the flow: the app's Button and tokens, and (for Welcome) the next screen of the same flow. */
function screen(file: string, look: string): string {
  const name = path.basename(file, ".tsx");
  const next = name === "Welcome" ? 'import { Plan } from "./Plan";\n' : "";
  return `import "../tokens.css";\nimport { Button } from "../components/Button";\n${next}import { useState } from "react";\nexport function ${name}() {\n  const [n] = useState(0);\n  return <section data-look="${look}"><Button />{n}</section>;\n}\n`;
}

/** Commit every screen with `look`, on a new branch from `base`; returns to `main`. */
function option(branch: string, look: string, base = "main"): void {
  git("checkout", "-q", "-b", branch, base);
  for (const f of SCREENS) write(f, screen(f, look));
  git("add", "--", ...SCREENS);
  git("commit", "-q", "-m", `option ${look}`);
  git("checkout", "-q", "main");
}

function opts(): FlowOption[] {
  const base = git("rev-parse", "main");
  return [
    {
      letter: "a",
      direction: { name: "Stat-first", changes: ["two cards"] },
      baseCommit: base,
      branch: "inspa/onboarding-a",
      reasons: ["too busy"],
      votes: 1,
      metrics: { onSystem: 0.82, contrastIssues: 2, bundleDeltaKb: 3.5, lcpDeltaMs: 40 },
    },
    { letter: "b", direction: "Big preview, one button", baseCommit: base, branch: "inspa/onboarding-b" },
    { letter: "c", direction: "Split layout", baseCommit: base, branch: "inspa/onboarding-c", why: "weak on phone" },
  ];
}

/** Files under a folder, root-relative with `/`, sorted. */
function filesUnder(rel: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(path.join(root, dir))) {
      const r = `${dir}/${e}`;
      if (statSync(path.join(root, r)).isDirectory()) walk(r);
      else out.push(r);
    }
  };
  walk(rel);
  return out.sort();
}

/** Every relative import in `rel` resolves to a file that exists. Returns the resolved targets. */
function resolvedImports(rel: string): string[] {
  const text = readFileSync(path.join(root, rel), "utf8");
  const out: string[] = [];
  for (const { fileName } of ts.preProcessFile(text, true, true).importedFiles) {
    if (!fileName.startsWith(".")) continue;
    const target = path.posix.normalize(path.posix.join(path.posix.dirname(rel), fileName));
    const hit = ["", ".ts", ".tsx"].map((e) => `${target}${e}`).find((p) => existsSync(path.join(root, p)));
    expect(hit, `${rel} imports ${fileName}, which does not resolve`).toBeDefined();
    out.push(hit!);
  }
  return out;
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-draft-options-"));
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  git("config", "commit.gpgsign", "false");
  write("package.json", JSON.stringify({ name: "app", dependencies: { react: "^19.0.0" } }));
  write("src/components/Button.tsx", "export function Button() { return null; }\n");
  write("src/tokens.css", ":root { --space-4: 16px; }\n");
  for (const f of SCREENS) write(f, screen(f, "original"));
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  option("inspa/onboarding-a", "stat-first");
  option("inspa/onboarding-b", "big-preview");
  option("inspa/onboarding-c", "split");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("keepRejectedOptions", () => {
  it("pick B keeps A and C as explore drafts with their reasons and metrics; nothing on disk changes", async () => {
    const heads = ["a", "b", "c"].map((l) => git("rev-parse", `inspa/onboarding-${l}`));
    const res = await keepRejectedOptions(root, {
      session: SESSION,
      name: "onboarding",
      prompt: "Make onboarding calmer",
      options: opts(),
      picked: "b",
      why: "3 votes to 1",
      criteria: ["calm", "works on phone"],
      parent: { route: "/welcome", file: "src/flow/Welcome.tsx" },
    });

    // AC1: the working tree, inspa/drafts/ and the index are untouched.
    expect(git("status", "--porcelain")).toBe("");
    expect(existsSync(path.join(root, "inspa"))).toBe(false);
    expect(res.ref).toBe(`refs/inspa/explore/${SESSION}`);
    expect(git("for-each-ref", "--format=%(refname)", "refs/inspa/explore/")).toBe(`refs/inspa/explore/${SESSION}`);
    expect(res.takes.map((t) => [t.letter, t.verdict, t.explore, t.files.length])).toEqual([
      ["A", "rejected", "onboarding-a", 4],
      ["B", "picked", undefined, 0],
      ["C", "rejected", "onboarding-c", 4],
    ]);

    const listed = await listExploreDrafts(root, SESSION);
    expect(listed.map((r) => r.id)).toEqual(["onboarding-a", "onboarding-c"]);
    expect(listed[0]!.rejected).toEqual({
      pick: "onboarding",
      option: "A",
      won: "B",
      reasons: ["too busy"],
      votes: 1,
      criteria: ["calm", "works on phone"],
      metrics: { onSystem: 0.82, contrastIssues: 2, bundleDeltaKb: 3.5, lcpDeltaMs: 40 },
    });
    expect(listed[1]!.rejected).toEqual({ pick: "onboarding", option: "C", won: "B", reasons: ["weak on phone"], criteria: ["calm", "works on phone"] });
    expect(listed[0]).toMatchObject({
      parent: { route: "/welcome", file: "src/flow/Welcome.tsx" },
      intent: { asked: "Make onboarding calmer" },
      fidelity: "real",
    });
    expect(listed[0]!.files).toEqual([...SCREENS].sort());
    expect((await rejectedOf(root, SESSION, "onboarding")).map((r) => r.id)).toEqual(["onboarding-a", "onboarding-c"]);
    expect(await rejectedOf(root, SESSION, "checkout")).toEqual([]);
    const a = (await readExploreDraft(root, SESSION, "onboarding-a"))!;
    expect(a.files.get("src/flow/Done.tsx")!.toString("utf8")).toContain('data-look="stat-first"');
    expect((await readExploreDraft(root, SESSION, "onboarding-c"))!.files.get("src/flow/Done.tsx")!.toString("utf8")).toContain('data-look="split"');

    // AC2: the pick's intent lists A, B, C, the winner, and each loser's reason and explore id.
    const intent = (await readPickIntent(root, SESSION, "onboarding"))!;
    expect(res.intent).toEqual(intent);
    expect(intent.status).toBe("picked B");
    expect(intent.asked).toBe("Make onboarding calmer");
    expect(intent.takes).toEqual([
      { letter: "A", summary: "Stat-first, two cards", note: "rejected: too busy · explore/onboarding-a" },
      { letter: "B", summary: "Big preview, one button", note: "picked, 3 votes to 1" },
      { letter: "C", summary: "Split layout", note: "rejected: weak on phone · explore/onboarding-c" },
    ]);
    const text = git("show", `${res.ref}:_picks/onboarding/intent.md`);
    expect(text).toContain("status: picked B");
    expect(text).toContain('## Asked\n"Make onboarding calmer"\n');
    expect(parseIntent(text).takes).toEqual(intent.takes);

    // The option branches, the session and the app's files are left alone.
    expect(["a", "b", "c"].map((l) => git("rev-parse", `inspa/onboarding-${l}`))).toEqual(heads);
    expect(git("rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(readFileSync(path.join(root, "src/flow/Done.tsx"), "utf8")).toContain('data-look="original"');
  });

  it("a mix of header from A and table from B keeps every option, A and B included, as a Rejected explore draft (C06)", async () => {
    const res = await keepRejectedOptions(root, {
      session: SESSION,
      name: "onboarding",
      prompt: "Make onboarding calmer",
      options: opts(),
      picked: {
        mixed: [
          { letter: "a", section: "header" },
          { letter: "B", section: "table" },
        ],
      },
    });
    expect(res.takes.map((t) => [t.letter, t.verdict, t.explore, t.files.length])).toEqual([
      ["A", "picked", "onboarding-a", 4],
      ["B", "picked", "onboarding-b", 4],
      ["C", "rejected", "onboarding-c", 4],
    ]);
    expect(git("status", "--porcelain")).toBe("");
    const listed = await listExploreDrafts(root, SESSION);
    const won = "header from A, table from B";
    expect(listed.map((r) => [r.id, r.rejected?.pick, r.rejected?.option, r.rejected?.won])).toEqual([
      ["onboarding-a", "onboarding", "A", won],
      ["onboarding-b", "onboarding", "B", won],
      ["onboarding-c", "onboarding", "C", won],
    ]);
    expect((await rejectedOf(root, SESSION, "onboarding")).map((r) => r.id)).toEqual(["onboarding-a", "onboarding-b", "onboarding-c"]);
    // Each kept option is its own files, read from its branch, with its reasons and metrics.
    const a = (await readExploreDraft(root, SESSION, "onboarding-a"))!;
    expect(a.files.get("src/flow/Done.tsx")!.toString("utf8")).toContain('data-look="stat-first"');
    expect(a.record.rejected?.reasons).toEqual(["too busy"]);
    expect(a.record.rejected?.metrics).toEqual({ onSystem: 0.82, contrastIssues: 2, bundleDeltaKb: 3.5, lcpDeltaMs: 40 });
    expect((await readExploreDraft(root, SESSION, "onboarding-b"))!.files.get("src/flow/Done.tsx")!.toString("utf8")).toContain('data-look="big-preview"');
    const intent = (await readPickIntent(root, SESSION, "onboarding"))!;
    expect(intent.status).toBe("picked mix");
    expect(intent.takes).toEqual([
      { letter: "A", summary: "Stat-first, two cards", note: "picked: header from A, table from B · explore/onboarding-a" },
      { letter: "B", summary: "Big preview, one button", note: "picked: header from A, table from B · explore/onboarding-b" },
      { letter: "C", summary: "Split layout", note: "rejected: weak on phone · explore/onboarding-c" },
    ]);
  });

  it("a mix of every option still keeps them all, and the why goes before the link", async () => {
    const res = await keepRejectedOptions(root, {
      session: SESSION,
      name: "onboarding",
      prompt: "Make onboarding calmer",
      options: opts().slice(0, 2),
      picked: {
        mixed: [
          { letter: "a", section: "header" },
          { letter: "b", section: "table" },
        ],
      },
      why: "calmer",
    });
    expect(res.takes.map((t) => [t.letter, t.verdict, t.explore])).toEqual([
      ["A", "picked", "onboarding-a"],
      ["B", "picked", "onboarding-b"],
    ]);
    const intent = (await readPickIntent(root, SESSION, "onboarding"))!;
    expect(intent.takes.map((t) => t.note)).toEqual([
      "picked: header from A, table from B, calmer · explore/onboarding-a",
      "picked: header from A, table from B, calmer · explore/onboarding-b",
    ]);
  });

  it("a second call adds takes and never drops earlier ones", async () => {
    await keepRejectedOptions(root, { session: SESSION, name: "onboarding", prompt: "Make onboarding calmer", options: opts(), picked: "b" });
    // Three more like B, from B's result: engine letters them a, b, c again.
    const base = git("rev-parse", "inspa/onboarding-b");
    option("inspa/more-a", "preview-dense", "inspa/onboarding-b");
    option("inspa/more-b", "preview-airy", "inspa/onboarding-b");
    option("inspa/more-c", "preview-dark", "inspa/onboarding-b");
    const more: FlowOption[] = ["a", "b", "c"].map((l) => ({ letter: l, direction: `More like B, ${l}`, baseCommit: base, branch: `inspa/more-${l}` }));
    const res = await keepRejectedOptions(root, {
      session: SESSION,
      name: "onboarding",
      prompt: "Three more like B",
      options: more,
      picked: "c",
      why: "airy wins on phone",
    });

    expect(res.takes.map((t) => [t.option, t.letter, t.verdict, t.explore])).toEqual([
      ["a", "D", "rejected", "onboarding-d"],
      ["b", "E", "rejected", "onboarding-e"],
      ["c", "F", "picked", undefined],
    ]);
    expect((await listExploreDrafts(root, SESSION)).map((r) => r.id)).toEqual(["onboarding-a", "onboarding-c", "onboarding-d", "onboarding-e"]);
    expect((await readExploreDraft(root, SESSION, "onboarding-e"))!.files.get("src/flow/Plan.tsx")!.toString("utf8")).toContain('data-look="preview-airy"');
    const intent = (await readPickIntent(root, SESSION, "onboarding"))!;
    expect(intent.status).toBe("picked F");
    expect(intent.asked).toBe("Three more like B");
    expect(intent.takes.map((t) => [t.letter, t.note])).toEqual([
      ["A", "rejected: too busy · explore/onboarding-a"],
      ["B", undefined],
      ["C", "rejected: weak on phone · explore/onboarding-c"],
      ["D", "rejected · explore/onboarding-d"],
      ["E", "rejected · explore/onboarding-e"],
      ["F", "picked, airy wins on phone"],
    ]);
    expect(git("status", "--porcelain")).toBe("");
  });

  it("an option that changed nothing to keep is noted, not kept", async () => {
    const base = git("rev-parse", "main");
    const res = await keepRejectedOptions(root, {
      session: SESSION,
      name: "onboarding",
      prompt: "x3",
      options: [...opts().slice(0, 2), { letter: "c", direction: "Nothing", baseCommit: base, branch: "main" }],
      picked: "b",
    });
    expect(res.takes[2]).toEqual({ option: "c", letter: "C", verdict: "rejected", files: [] });
    expect((await readPickIntent(root, SESSION, "onboarding"))!.takes[2]).toEqual({ letter: "C", summary: "Nothing", note: "rejected · no changes to keep" });
    expect((await listExploreDrafts(root, SESSION)).map((r) => r.id)).toEqual(["onboarding-a"]);
  });

  it("kept files' imports resolve once made real in inspa/drafts/<id>/ and pass checkDraftImports", async () => {
    await keepRejectedOptions(root, { session: SESSION, name: "onboarding", prompt: "Make onboarding calmer", options: opts(), picked: "b" });
    // Written as if the explore draft lived in inspa/drafts/<id>/: lay it out there, as Make it real does.
    for (const id of ["onboarding-a", "onboarding-c"]) {
      for (const [file, data] of (await readExploreDraft(root, SESSION, id))!.files) write(`inspa/drafts/${id}/${file}`, data.toString("utf8"));
    }
    expect(checkDraftImports(root)).toEqual([]);
    for (const f of [...filesUnder("inspa/drafts/onboarding-a"), ...filesUnder("inspa/drafts/onboarding-c")]) resolvedImports(f);
    // The app's Button and tokens are the app's; the next screen of the flow is the option's own copy.
    expect(resolvedImports("inspa/drafts/onboarding-a/src/flow/Welcome.tsx")).toEqual([
      "src/tokens.css",
      "src/components/Button.tsx",
      "inspa/drafts/onboarding-a/src/flow/Plan.tsx",
    ]);
    const welcome = readFileSync(path.join(root, "inspa/drafts/onboarding-a/src/flow/Welcome.tsx"), "utf8");
    expect(welcome).toContain('from "../../../../../src/components/Button"');
    expect(welcome).toContain('from "./Plan"');
  });

  it("works from an app folder below the repository's top", async () => {
    // Move the whole app into web/ on every branch.
    const move = (branch: string) => {
      git("checkout", "-q", branch);
      mkdirSync(path.join(root, "web"), { recursive: true });
      git("mv", "src", "web/src");
      git("mv", "package.json", "web/package.json");
      git("commit", "-q", "-m", "move");
    };
    move("main");
    const base = git("rev-parse", "main");
    git("checkout", "-q", "-b", "inspa/sub-a", "main");
    for (const f of SCREENS) write(`web/${f}`, screen(f, "sub"));
    git("commit", "-qam", "sub option");
    git("checkout", "-q", "main");
    const app = path.join(root, "web");
    const res = await keepRejectedOptions(app, {
      session: SESSION,
      name: "sub",
      prompt: "x3",
      options: [
        { letter: "a", baseCommit: base, branch: "inspa/sub-a" },
        { letter: "b", baseCommit: base, branch: "main" },
      ],
      picked: "b",
    });
    expect(res.takes[0]!.files).toEqual([...SCREENS].sort());
    expect((await readExploreDraft(app, SESSION, "sub-a"))!.files.get("src/flow/Plan.tsx")!.toString("utf8")).toContain('data-look="sub"');
    expect((await readPickIntent(app, SESSION, "sub"))!.takes[0]).toEqual({ letter: "A", summary: "option A", note: "rejected · explore/sub-a" });
    expect(git("status", "--porcelain")).toBe("");
  });

  it("refuses bad input and writes nothing when a branch is missing", async () => {
    const base = { session: SESSION, prompt: "x", options: opts() };
    await expect(keepRejectedOptions(root, { ...base, session: "bad session", name: "onboarding", picked: "b" })).rejects.toThrow(/Not a session/);
    await expect(keepRejectedOptions(root, { ...base, name: "Bad Name", picked: "b" })).rejects.toThrow(/Not a draft name/);
    await expect(keepRejectedOptions(root, { ...base, name: "onboarding", picked: "d" })).rejects.toThrow(/not one of the options/);
    await expect(keepRejectedOptions(root, { ...base, name: "onboarding", picked: { mixed: [{ letter: "z", section: "header" }] } })).rejects.toThrow(
      /not one of the options/,
    );
    await expect(keepRejectedOptions(root, { ...base, name: "onboarding", options: [...opts(), { ...opts()[0]! }], picked: "b" })).rejects.toThrow(
      /share a letter/,
    );
    await expect(
      keepRejectedOptions(root, { ...base, name: "onboarding", options: opts().map((o) => ({ ...o, reasons: ["two\nlines"] })), picked: "b" }),
    ).rejects.toThrow(/one line/);
    const broken = opts().map((o) => (o.letter === "c" ? { ...o, branch: "inspa/gone" } : o));
    await expect(keepRejectedOptions(root, { ...base, name: "onboarding", options: broken, picked: "b" })).rejects.toThrow(/No such branch/);
    expect(existsSync(path.join(root, "inspa"))).toBe(false);
    expect(git("for-each-ref", "refs/inspa/explore/")).toBe("");
  });

  it("is public from @inspa/core", () => {
    for (const f of ["keepRejectedOptions", "rejectedOf", "readPickIntent", "writePickIntent"])
      expect(typeof (core as Record<string, unknown>)[f]).toBe("function");
    expect((core as Record<string, unknown>).PICKED_MIX).toBe("picked mix");
  });
});
