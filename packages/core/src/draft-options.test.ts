/** Flow-level options (#232): the options that lost stay as draft takes, with intent.md. */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkDraftImports } from "./draft-imports.js";
import { readIntent } from "./draft-intent.js";
import { keepRejectedOptions, type FlowOption } from "./draft-options.js";
import { draftTakes, nextTakeLetter } from "./draft-takes.js";
import * as core from "./index.js";

let root: string;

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
  // Only the screens: a kept draft sits untracked in the same checkout.
  git("add", "--", ...SCREENS);
  git("commit", "-q", "-m", `option ${look}`);
  git("checkout", "-q", "main");
}

function opts(): FlowOption[] {
  const base = git("rev-parse", "main");
  return [
    { letter: "a", direction: { name: "Stat-first", changes: ["two cards"] }, baseCommit: base, branch: "inspa/onboarding-a" },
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
  it("pick B keeps A and C, four screens each, and records the run in intent.md", async () => {
    const heads = ["a", "b", "c"].map((l) => git("rev-parse", `inspa/onboarding-${l}`));
    const res = await keepRejectedOptions(root, { name: "onboarding", prompt: "Make onboarding calmer", options: opts(), picked: "b", why: "3 votes to 1" });

    expect(res.dir).toBe("inspa/drafts/onboarding");
    expect(res.takes.map((t) => [t.letter, t.verdict, t.files.length])).toEqual([["A", "rejected", 4], ["B", "picked", 0], ["C", "rejected", 4]]);
    expect(filesUnder("inspa/drafts/onboarding/A")).toEqual(SCREENS.map((f) => `inspa/drafts/onboarding/A/${f}`).sort());
    expect(filesUnder("inspa/drafts/onboarding/C")).toEqual(SCREENS.map((f) => `inspa/drafts/onboarding/C/${f}`).sort());
    expect(existsSync(path.join(root, "inspa/drafts/onboarding/B"))).toBe(false);
    expect(readFileSync(path.join(root, "inspa/drafts/onboarding/A/src/flow/Done.tsx"), "utf8")).toContain('data-look="stat-first"');
    expect(readFileSync(path.join(root, "inspa/drafts/onboarding/C/src/flow/Done.tsx"), "utf8")).toContain('data-look="split"');

    const intent = readIntent(root, "onboarding")!;
    expect(intent.status).toBe("picked B");
    expect(intent.asked).toBe("Make onboarding calmer");
    expect(intent.takes).toEqual([
      { letter: "A", summary: "Stat-first, two cards", note: "rejected" },
      { letter: "B", summary: "Big preview, one button", note: "picked, 3 votes to 1" },
      { letter: "C", summary: "Split layout", note: "rejected: weak on phone" },
    ]);
    const text = readFileSync(path.join(root, "inspa/drafts/onboarding/intent.md"), "utf8");
    expect(text).toContain("status: picked B\n");
    expect(text).toContain('## Asked\n"Make onboarding calmer"\n');

    // The option branches, the session and the app's files are left alone.
    expect(["a", "b", "c"].map((l) => git("rev-parse", `inspa/onboarding-${l}`))).toEqual(heads);
    expect(git("rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(readFileSync(path.join(root, "src/flow/Done.tsx"), "utf8")).toContain('data-look="original"');
    expect(git("status", "--porcelain", "--", "src")).toBe("");
  });

  it("a mix of header from A and table from B keeps only C", async () => {
    const res = await keepRejectedOptions(root, {
      name: "onboarding",
      prompt: "Make onboarding calmer",
      options: opts(),
      picked: { mixed: [{ letter: "a", section: "header" }, { letter: "B", section: "table" }] },
    });
    expect(res.takes.map((t) => [t.letter, t.verdict, t.files.length])).toEqual([["A", "picked", 0], ["B", "picked", 0], ["C", "rejected", 4]]);
    expect(readdirSync(path.join(root, "inspa/drafts/onboarding")).sort()).toEqual(["C", "intent.md"]);
    const intent = readIntent(root, "onboarding")!;
    expect(intent.status).toBe("picked mix");
    expect(intent.takes).toEqual([
      { letter: "A", summary: "Stat-first, two cards", note: "picked: header from A, table from B" },
      { letter: "B", summary: "Big preview, one button", note: "picked: header from A, table from B" },
      { letter: "C", summary: "Split layout", note: "rejected: weak on phone" },
    ]);
  });

  it("a second call adds takes and never drops earlier ones", async () => {
    await keepRejectedOptions(root, { name: "onboarding", prompt: "Make onboarding calmer", options: opts(), picked: "b" });
    // Three more like B, from B's result: engine letters them a, b, c again.
    const base = git("rev-parse", "inspa/onboarding-b");
    option("inspa/more-a", "preview-dense", "inspa/onboarding-b");
    option("inspa/more-b", "preview-airy", "inspa/onboarding-b");
    option("inspa/more-c", "preview-dark", "inspa/onboarding-b");
    const more: FlowOption[] = ["a", "b", "c"].map((l) => ({ letter: l, direction: `More like B, ${l}`, baseCommit: base, branch: `inspa/more-${l}` }));
    const res = await keepRejectedOptions(root, { name: "onboarding", prompt: "Three more like B", options: more, picked: "c", why: "airy wins on phone" });

    expect(res.takes.map((t) => [t.option, t.letter, t.verdict])).toEqual([["a", "D", "rejected"], ["b", "E", "rejected"], ["c", "F", "picked"]]);
    expect(readdirSync(path.join(root, "inspa/drafts/onboarding")).sort()).toEqual(["A", "C", "D", "E", "intent.md"]);
    expect(filesUnder("inspa/drafts/onboarding/A")).toHaveLength(4);
    expect(filesUnder("inspa/drafts/onboarding/D")).toHaveLength(4);
    expect(readFileSync(path.join(root, "inspa/drafts/onboarding/E/src/flow/Plan.tsx"), "utf8")).toContain('data-look="preview-airy"');
    const intent = readIntent(root, "onboarding")!;
    expect(intent.status).toBe("picked F");
    expect(intent.asked).toBe("Three more like B");
    expect(intent.takes.map((t) => [t.letter, t.note])).toEqual([
      ["A", "rejected"],
      ["B", undefined],
      ["C", "rejected: weak on phone"],
      ["D", "rejected"],
      ["E", "rejected"],
      ["F", "picked, airy wins on phone"],
    ]);
  });

  it("shares draft-takes.ts's take letters: screen takes on disk are taken even with no intent line (#138)", async () => {
    // A screen draft with takes A.tsx B.tsx C.tsx and an intent.md that lists only B.
    for (const l of ["A", "B", "C"]) write(`inspa/drafts/onboarding/${l}.tsx`, `export default function Take${l}() { return null; }\n`);
    write("inspa/drafts/onboarding/intent.md", "---\ndraft: onboarding\n---\n## Takes\nB  big preview\n");
    const res = await keepRejectedOptions(root, { name: "onboarding", prompt: "Make onboarding calmer", options: opts(), picked: "b" });
    expect(res.takes.map((t) => [t.option, t.letter])).toEqual([["a", "D"], ["b", "E"], ["c", "F"]]);
    expect(readdirSync(path.join(root, "inspa/drafts/onboarding")).sort()).toEqual(["A.tsx", "B.tsx", "C.tsx", "D", "F", "intent.md"]);
    expect(draftTakes(root, "onboarding")).toEqual(["A", "B", "C", "D", "E", "F"]);
    expect(nextTakeLetter(root, "onboarding")).toBe("G");
  });

  it("kept files' imports resolve from their new folder and pass checkDraftImports", async () => {
    await keepRejectedOptions(root, { name: "onboarding", prompt: "Make onboarding calmer", options: opts(), picked: "b" });
    expect(checkDraftImports(root)).toEqual([]);
    for (const f of [...filesUnder("inspa/drafts/onboarding/A"), ...filesUnder("inspa/drafts/onboarding/C")]) resolvedImports(f);
    // The app's Button and tokens are the app's; the next screen of the flow is the take's own copy.
    expect(resolvedImports("inspa/drafts/onboarding/A/src/flow/Welcome.tsx")).toEqual([
      "src/tokens.css",
      "src/components/Button.tsx",
      "inspa/drafts/onboarding/A/src/flow/Plan.tsx",
    ]);
    const welcome = readFileSync(path.join(root, "inspa/drafts/onboarding/A/src/flow/Welcome.tsx"), "utf8");
    expect(welcome).toContain('from "../../../../../../src/components/Button"');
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
      name: "sub",
      prompt: "x3",
      options: [
        { letter: "a", baseCommit: base, branch: "inspa/sub-a" },
        { letter: "b", baseCommit: base, branch: "main" },
      ],
      picked: "b",
    });
    expect(res.takes[0]!.files).toEqual(SCREENS.map((f) => `inspa/drafts/sub/A/${f}`).sort());
    expect(existsSync(path.join(app, "inspa/drafts/sub/A/src/flow/Plan.tsx"))).toBe(true);
    expect(readIntent(app, "sub")!.takes[0]).toEqual({ letter: "A", summary: "option A", note: "rejected" });
  });

  it("refuses bad input and writes nothing when a branch is missing", async () => {
    await expect(keepRejectedOptions(root, { name: "Bad Name", prompt: "x", options: opts(), picked: "b" })).rejects.toThrow(/Not a draft name/);
    await expect(keepRejectedOptions(root, { name: "onboarding", prompt: "x", options: opts(), picked: "d" })).rejects.toThrow(/not one of the options/);
    await expect(
      keepRejectedOptions(root, { name: "onboarding", prompt: "x", options: opts(), picked: { mixed: [{ letter: "z", section: "header" }] } }),
    ).rejects.toThrow(/not one of the options/);
    await expect(keepRejectedOptions(root, { name: "onboarding", prompt: "x", options: [...opts(), { ...opts()[0]! }], picked: "b" })).rejects.toThrow(/share a letter/);
    const broken = opts().map((o) => (o.letter === "c" ? { ...o, branch: "inspa/gone" } : o));
    await expect(keepRejectedOptions(root, { name: "onboarding", prompt: "x", options: broken, picked: "b" })).rejects.toThrow(/No such branch/);
    expect(existsSync(path.join(root, "inspa"))).toBe(false);
  });

  it("is public from @inspa/core", () => {
    expect(typeof (core as Record<string, unknown>).keepRejectedOptions).toBe("function");
    expect((core as Record<string, unknown>).PICKED_MIX).toBe("picked mix");
  });
});
