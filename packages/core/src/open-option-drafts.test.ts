/** Open ×3 option sets (#1309, OP-3): each option is an explore draft set across the screens it changed. */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listExploreDrafts, readExploreDraft, readPickIntent } from "./explore-drafts.js";
import * as core from "./index.js";
import { keepAllOpenOptions, keepOpenOptions, optionScreens, pickOpenOption, readOptionSet, type OpenOptionInput } from "./open-option-drafts.js";

let root: string;
const SESSION = "s-overdue";
const FILES = ["src/pages/Invoices.tsx", "src/pages/Dashboard.tsx", "src/components/StatusPill.tsx"];

function git(...args: string[]): string {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
}

function write(rel: string, text: string): void {
  const file = path.join(root, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/** An option branch changing `files` with `look`. */
function option(branch: string, look: string, files: string[]): void {
  git("checkout", "-q", "-b", branch, "main");
  for (const f of files) write(f, `export const look = "${look}";\n`);
  git("add", "--", ...files);
  git("commit", "-q", "-m", `option ${look}`);
  git("checkout", "-q", "main");
}

function plan(items: Array<{ file: string; screen?: string }>): NonNullable<OpenOptionInput["openPlan"]> {
  return {
    screens: [...new Set(items.map((i) => i.screen ?? "*"))],
    files: items.map((i) => i.file),
    items,
  };
}

function options(): OpenOptionInput[] {
  const base = git("rev-parse", "main");
  return [
    {
      letter: "a",
      baseCommit: base,
      branch: "inspa/overdue-a",
      openPlan: plan([{ file: "src/pages/Invoices.tsx", screen: "/invoices" }]),
      direction: { name: "Option A" },
      metrics: { onSystem: 1 },
    },
    {
      letter: "b",
      baseCommit: base,
      branch: "inspa/overdue-b",
      openPlan: plan([
        { file: "src/pages/Invoices.tsx", screen: "/invoices" },
        { file: "src/pages/Dashboard.tsx", screen: "/" },
        { file: "src/components/StatusPill.tsx" },
      ]),
      direction: { name: "Option B" },
      metrics: { onSystem: 0.9, contrastIssues: 0 },
    },
    {
      letter: "c",
      baseCommit: base,
      branch: "inspa/overdue-c",
      openPlan: plan([
        { file: "src/pages/Invoices.tsx", screen: "/invoices" },
        { file: "src/pages/Dashboard.tsx", screen: "/" },
      ]),
      direction: { name: "Option C" },
    },
  ];
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-open-options-"));
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  for (const f of FILES) write(f, 'export const look = "base";\n');
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  option("inspa/overdue-a", "a", ["src/pages/Invoices.tsx"]);
  option("inspa/overdue-b", "b", FILES);
  option("inspa/overdue-c", "c", ["src/pages/Invoices.tsx", "src/pages/Dashboard.tsx"]);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("optionScreens", () => {
  it("keys one take per changed screen by route, files every screen shows under *", () => {
    expect(optionScreens(FILES, options()[1]!.openPlan)).toEqual([
      { route: "/invoices", files: ["src/pages/Invoices.tsx"] },
      { route: "/", files: ["src/pages/Dashboard.tsx"] },
      { route: "*", files: ["src/components/StatusPill.tsx"] },
    ]);
  });

  it("puts a changed file the plan doesn't list under *", () => {
    expect(optionScreens(["src/x.ts"], plan([{ file: "src/y.ts", screen: "/y" }]))).toEqual([{ route: "*", files: ["src/x.ts"] }]);
  });
});

describe("keepOpenOptions", () => {
  it("keeps each option as an explore draft set with its screens, files, plan and metrics, and git status stays clean", async () => {
    const set = await keepOpenOptions(root, { session: SESSION, name: "make-overdue-louder", prompt: "Make overdue louder everywhere", options: options() });
    expect(set.options.map((o) => o.label)).toEqual(["A", "B", "C"]);
    const b = set.options[1]!;
    expect(b.draft).toBe("make-overdue-louder-b");
    expect(b.files).toEqual([...FILES].sort());
    expect(b.screens.map((s) => s.route)).toEqual(["/invoices", "/", "*"]);
    expect(b.plan.files).toEqual(FILES);
    expect(b.metrics).toEqual({ onSystem: 0.9, contrastIssues: 0 });
    expect(set.options[0]!.screens).toEqual([{ route: "/invoices", files: ["src/pages/Invoices.tsx"] }]);

    // B's version of every screen it changed is on the ref.
    const draft = await readExploreDraft(root, SESSION, "make-overdue-louder-b");
    expect([...draft!.files.keys()].sort()).toEqual([...FILES].sort());
    expect(draft!.files.get("src/pages/Dashboard.tsx")!.toString()).toContain('"b"');

    expect((await listExploreDrafts(root, SESSION)).map((d) => d.id)).toEqual(["make-overdue-louder-a", "make-overdue-louder-b", "make-overdue-louder-c"]);
    expect(await readOptionSet(root, SESSION, "make-overdue-louder")).toEqual(set);
    expect(git("status", "--porcelain")).toBe("");
    expect(git("rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
  });

  it("refuses two options with one letter and a bad name", async () => {
    const o = options();
    await expect(keepOpenOptions(root, { session: SESSION, name: "x", prompt: "p", options: [o[0]!, { ...o[1]!, letter: "A" }] })).rejects.toThrow(
      /share a letter/,
    );
    await expect(keepOpenOptions(root, { session: SESSION, name: "Bad Name", prompt: "p", options: o })).rejects.toThrow(/draft name/);
  });
});

describe("pickOpenOption", () => {
  it("removes the pick's draft, marks the others Rejected with the criteria and reasons, and records the trail", async () => {
    await keepOpenOptions(root, {
      session: SESSION,
      name: "overdue",
      prompt: "Make overdue louder everywhere",
      options: options(),
      criteria: ["reads at a glance"],
    });
    const set = await pickOpenOption(root, SESSION, "overdue", {
      picked: "b",
      why: "loud but calm",
      rejected: { A: "only one screen", c: "too red" },
      step: 3,
    });
    expect(set.decided).toMatchObject({ picked: "B", why: "loud but calm", step: 3 });
    expect(set.options.map((o) => o.verdict)).toEqual(["rejected", "picked", "rejected"]);
    expect(set.options[1]!.draft).toBeUndefined();

    const drafts = await listExploreDrafts(root, SESSION);
    expect(drafts.map((d) => d.id)).toEqual(["overdue-a", "overdue-c"]);
    expect(drafts[0]!.rejected).toMatchObject({
      pick: "overdue",
      option: "A",
      won: "B",
      reasons: ["only one screen"],
      criteria: ["reads at a glance"],
      metrics: { onSystem: 1 },
    });
    expect(drafts[1]!.rejected).toMatchObject({ option: "C", reasons: ["too red"] });

    const intent = await readPickIntent(root, SESSION, "overdue");
    expect(intent!.status).toBe("picked B");
    expect(intent!.takes.map((t) => t.letter)).toEqual(["A", "B", "C"]);
    expect(intent!.takes[0]!.note).toContain("explore/overdue-a");
    expect(intent!.takes[1]!.summary).toContain("screens /invoices, /, *");
    expect(git("status", "--porcelain")).toBe("");
  });

  it("refuses an unknown set or option", async () => {
    await expect(pickOpenOption(root, SESSION, "nope", { picked: "a" })).rejects.toThrow(/No option set/);
    await keepOpenOptions(root, { session: SESSION, name: "overdue", prompt: "p", options: options() });
    await expect(pickOpenOption(root, SESSION, "overdue", { picked: "d" })).rejects.toThrow(/not one of/);
  });
});

describe("keepAllOpenOptions", () => {
  it("keeps every option as an explore draft set and picks none", async () => {
    await keepOpenOptions(root, { session: SESSION, name: "overdue", prompt: "p", options: options() });
    const set = await keepAllOpenOptions(root, SESSION, "overdue");
    expect(set.decided?.keptAll).toBe(true);
    expect(set.options.every((o) => o.verdict === "kept")).toBe(true);
    expect((await listExploreDrafts(root, SESSION)).map((d) => d.id)).toEqual(["overdue-a", "overdue-b", "overdue-c"]);
    expect((await listExploreDrafts(root, SESSION)).every((d) => !d.rejected)).toBe(true);
  });
});

it("is public from @inspa/core", () => {
  expect(typeof core.keepOpenOptions).toBe("function");
  expect(typeof core.pickOpenOption).toBe("function");
});
