/** Ask first (#142): the decision, its inputs, and the edit runner holding a step on its own ref until approve/reject. */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  addedDependencies,
  askFirst,
  DEFAULT_ASK_FIRST,
  dropHeldRun,
  landHeldRun,
  listHeldRuns,
  lockedSpan,
  oldSideChanges,
  runEdit,
  touchedLocks,
  writeAgentControls,
  type AgentAdapter,
} from "../index.js";
import { askFirstNote } from "./ask-first.js";

const FIXTURE = fileURLToPath(new URL("../../test/fixtures/basic", import.meta.url));

describe("askFirstNote", () => {
  it("says file for one and files for more", () => {
    const rules = { ...DEFAULT_ASK_FIRST, maxFiles: 0 };
    const one = askFirstNote({ needsApproval: true, reasons: ["files"] }, { files: ["src/a.tsx"] }, rules);
    expect(one).toContain("it changes 1 file (more than 0)");
    const two = askFirstNote({ needsApproval: true, reasons: ["files"] }, { files: ["src/a.tsx", "src/b.tsx"] }, rules);
    expect(two).toContain("it changes 2 files (more than 0)");
  });
});

describe("askFirst", () => {
  const files = (n: number) => Array.from({ length: n }, (_, i) => `src/f${i}.tsx`);

  it("6 files changed with maxFiles 5 needs approval for files", () => {
    expect(askFirst({ ...DEFAULT_ASK_FIRST, maxFiles: 5 }, { files: files(6) })).toEqual({ needsApproval: true, reasons: ["files"] });
    expect(askFirst({ ...DEFAULT_ASK_FIRST, maxFiles: 5 }, { files: files(5) })).toEqual({ needsApproval: false, reasons: [] });
  });

  it("a new dependency needs approval when the rule is on", () => {
    const change = { files: ["package.json"], dependencies: ["left-pad"] };
    expect(askFirst({ ...DEFAULT_ASK_FIRST, newDependencies: true }, change)).toEqual({ needsApproval: true, reasons: ["dependency"] });
    expect(askFirst(DEFAULT_ASK_FIRST, change).needsApproval).toBe(false);
  });

  it("a change to a locked element needs approval, unless the rule is off", () => {
    const change = { files: ["src/App.tsx"], locked: ["src/App.tsx:7"] };
    expect(askFirst(DEFAULT_ASK_FIRST, change)).toEqual({ needsApproval: true, reasons: ["locked"] });
    expect(askFirst({ ...DEFAULT_ASK_FIRST, lockedElements: false }, change).needsApproval).toBe(false);
  });

  it("a small edit lands with no approval; every reason is listed in order", () => {
    expect(askFirst(DEFAULT_ASK_FIRST, { files: ["src/App.tsx"], dependencies: [], locked: [] })).toEqual({ needsApproval: false, reasons: [] });
    expect(
      askFirst({ ...DEFAULT_ASK_FIRST, newDependencies: true, maxFiles: 0 }, { files: ["package.json"], dependencies: ["x"], locked: ["src/a.tsx:1"] }).reasons,
    ).toEqual(["files", "dependency", "locked"]);
    const all = { files: ["package.json"], dependencies: ["x"], locked: ["src/a.tsx:1"], behaviour: ["package.json: new dependency x"] };
    expect(askFirst({ ...DEFAULT_ASK_FIRST, newDependencies: true, maxFiles: 0 }, all, { visualOnly: true }).reasons).toEqual([
      "files",
      "dependency",
      "locked",
      "behaviour",
    ]);
  });

  it("Visual only (#239): a change to behaviour needs approval while visualOnly is on, not when it is off", () => {
    const change = { files: ["src/InvoiceTable.tsx"], behaviour: ['src/InvoiceTable.tsx: sorting/logic: "const rows = sortBy(invoices, (i) => !i.overdue)"'] };
    expect(askFirst(DEFAULT_ASK_FIRST, change, { visualOnly: true })).toEqual({ needsApproval: true, reasons: ["behaviour"] });
    expect(askFirst(DEFAULT_ASK_FIRST, change, { visualOnly: false })).toEqual({ needsApproval: false, reasons: [] });
    expect(askFirst(DEFAULT_ASK_FIRST, change)).toEqual({ needsApproval: false, reasons: [] });
    // A visual step (no behaviour reasons) lands.
    expect(askFirst(DEFAULT_ASK_FIRST, { files: ["src/InvoiceTable.tsx"], behaviour: [] }, { visualOnly: true }).needsApproval).toBe(false);
  });

  it("Visual only (#239): the note names the behaviour reasons, at most three", () => {
    const reasons = ["a.tsx: sorting/logic", "a.tsx: hook useEffect", "a.tsx: data fetching", "b.tsx: condition", "b.tsx: new prop id"];
    const one = askFirstNote({ needsApproval: true, reasons: ["behaviour"] }, { files: ["a.tsx"], behaviour: reasons.slice(0, 1) }, DEFAULT_ASK_FIRST);
    expect(one).toBe(
      "Held for your approval before it lands: it changes how the app behaves, and Visual only is on: a.tsx: sorting/logic. Approve to keep it, or reject to drop it.",
    );
    const many = askFirstNote({ needsApproval: true, reasons: ["behaviour"] }, { files: ["a.tsx", "b.tsx"], behaviour: reasons }, DEFAULT_ASK_FIRST);
    expect(many).toContain("a.tsx: sorting/logic; a.tsx: hook useEffect; a.tsx: data fetching (and 2 more)");
    expect(many).not.toContain("b.tsx: condition");
  });
});

describe("addedDependencies", () => {
  const pkg = (deps: object, dev: object = {}) => JSON.stringify({ name: "app", dependencies: deps, devDependencies: dev });

  it("lists a new entry in dependencies or devDependencies, not a version bump or a removal", () => {
    expect(addedDependencies(pkg({ react: "^18" }), pkg({ react: "^18", "left-pad": "1.0.0" }))).toEqual(["left-pad"]);
    expect(addedDependencies(pkg({ react: "^18" }), pkg({ react: "^19" }, { vitest: "^2" }))).toEqual(["vitest"]);
    expect(addedDependencies(pkg({ react: "^18", a: "1" }), pkg({ react: "^19" }))).toEqual([]);
  });

  it("a new package.json lists all of its dependencies; one that is not JSON is never waved through", () => {
    expect(addedDependencies(null, pkg({ b: "1", a: "1" }))).toEqual(["a", "b"]);
    expect(addedDependencies(pkg({}), "{ nope")).toEqual(["(package.json is not valid JSON)"]);
    expect(addedDependencies(pkg({ a: "1" }), null)).toEqual([]);
  });
});

describe("touchedLocks", () => {
  const before = readFileSync(path.join(FIXTURE, "src/App.tsx"), "utf8");

  it("spans the JSX element that starts on the locked line", () => {
    expect(lockedSpan("src/App.tsx", before, 7)).toEqual([7, 16]); // <section … </section>
    expect(lockedSpan("src/App.tsx", before, 12)).toEqual([12, 12]); // <p>3 invoices due</p>
    expect(lockedSpan("src/tokens.css", ":root {}\n", 1)).toEqual([1, 1]);
  });

  it("reads the old side of a diff: removed lines and where lines were inserted", () => {
    expect(oldSideChanges("@@ -10,3 +10,4 @@\n a\n-b\n+B\n+B2\n c")).toEqual({ removed: [11], insertedBefore: [12] });
    expect(oldSideChanges("@@ -4,0 +5,2 @@\n+x\n+y")).toEqual({ removed: [], insertedBefore: [5] });
  });

  it("an edit inside a locked element touches it; one outside does not", () => {
    // Line 12 (<p>, inside the locked <section> at 7) replaced.
    const inside = new Map([
      ["src/App.tsx", { before, hunks: "@@ -11,3 +11,3 @@\n       >\n-        <p>3 invoices due</p>\n+        <p>4 invoices due</p>\n         <Button" }],
    ]);
    expect(touchedLocks(["src/App.tsx:7", "src/App.tsx:6", "src/Other.tsx:1"], inside)).toEqual(["src/App.tsx:7"]);
    // Line 6 (<h1>) replaced: the <section> at 7 is untouched.
    const outside = new Map([
      ["src/App.tsx", { before, hunks: '@@ -5,3 +5,3 @@\n     <main className="app">\n-      <h1>Invoices</h1>\n+      <h1>Bills</h1>\n       <section' }],
    ]);
    expect(touchedLocks(["src/App.tsx:7"], outside)).toEqual([]);
    expect(touchedLocks(["src/App.tsx:6"], outside)).toEqual(["src/App.tsx:6"]);
  });

  it("a file with no usable diff counts every lock in it as touched", () => {
    expect(touchedLocks(["src/App.tsx:7"], new Map([["src/App.tsx", { before, hunks: null }]]))).toEqual(["src/App.tsx:7"]);
  });
});

describe("the edit runner holds a step that needs approval (runEdit, askFirst)", () => {
  let dir = "";
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" }).toString().trim();
  const status = () => git("status", "--porcelain", "--untracked-files=all");
  const selection = { src: "src/App.tsx:12:9", component: "App" };
  /** An agent that writes `files` (root-relative) with `content`. */
  const writer = (files: Record<string, string>): AgentAdapter => ({
    name: "writer",
    run: async () => {
      for (const [f, text] of Object.entries(files)) {
        mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
        writeFileSync(path.join(dir, f), text);
      }
      return { changedFiles: Object.keys(files), summary: `wrote ${Object.keys(files).length}` };
    },
  });
  const six = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`src/gen/F${i}.tsx`, `export const F${i} = ${i};\n`]));

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "inspa-ask-first-"));
    cpSync(FIXTURE, dir, { recursive: true });
    writeFileSync(path.join(dir, ".gitignore"), ".inspa/\n");
    git("init", "-q");
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
    writeAgentControls(dir, { visualOnly: true, approval: { maxFiles: 5, newDependencies: true } });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("6 files: held on refs/inspa/runs/<id>, the files go back; approve writes them, reject would have left them", async () => {
    const headBefore = git("rev-parse", "HEAD");
    const done = await runEdit({
      root: dir,
      selection,
      prompt: "make six files",
      agent: writer(six),
      askFirst: { step: { kind: "prompt", prompt: "make six files" } },
    }).result;
    expect(done.type).toBe("done");
    if (done.type !== "done") return;
    expect(done.files).toHaveLength(6);
    // Six new code files: over maxFiles, and new logic too (Visual only, #239, is on).
    expect(done.needsApproval).toMatchObject({ id: done.jobId, ref: `refs/inspa/runs/${done.jobId}`, reasons: ["files", "behaviour"], maxFiles: 5 });
    expect(done.summary).toContain("Held for your approval");
    expect(status()).toBe(""); // the working tree is as before
    expect(git("rev-parse", "HEAD")).toBe(headBefore);
    expect(git("rev-parse", `refs/inspa/runs/${done.jobId}`)).toMatch(/^[0-9a-f]{40}$/);
    const [held] = await listHeldRuns(dir);
    expect(held).toMatchObject({
      id: done.jobId,
      reasons: ["files", "behaviour"],
      files: Object.keys(six).sort(),
      step: { kind: "prompt", prompt: "make six files", author: { agent: "writer" } },
    });

    const landed = await landHeldRun(dir, done.jobId);
    expect(landed.files).toEqual(Object.keys(six).sort());
    for (const [f, text] of Object.entries(six)) expect(readFileSync(path.join(dir, f), "utf8")).toBe(text);
    expect(await listHeldRuns(dir)).toEqual([]);
    await expect(landHeldRun(dir, done.jobId)).rejects.toMatchObject({ reason: "not-found" });
  });

  it("reject drops the held step and leaves the working tree as before", async () => {
    const done = await runEdit({ root: dir, selection, prompt: "six", agent: writer(six), askFirst: {} }).result;
    if (done.type !== "done") throw new Error(JSON.stringify(done));
    await dropHeldRun(dir, done.needsApproval!.id);
    expect(status()).toBe("");
    expect(await listHeldRuns(dir)).toEqual([]);
    for (const f of Object.keys(six)) expect(existsSync(path.join(dir, f))).toBe(false);
  });

  it("approve refuses, writing nothing, when a held file was changed since", async () => {
    const edited = { "src/App.tsx": readFileSync(path.join(dir, "src/App.tsx"), "utf8").replace("Invoices", "Bills"), ...six };
    const done = await runEdit({ root: dir, selection, prompt: "seven", agent: writer(edited), askFirst: {} }).result;
    if (done.type !== "done") throw new Error(JSON.stringify(done));
    writeFileSync(path.join(dir, "src/App.tsx"), "// by hand\n");
    await expect(landHeldRun(dir, done.jobId)).rejects.toMatchObject({ reason: "conflict", files: ["src/App.tsx"] });
    expect(readFileSync(path.join(dir, "src/App.tsx"), "utf8")).toBe("// by hand\n");
    expect(existsSync(path.join(dir, "src/gen/F0.tsx"))).toBe(false);
    expect(await listHeldRuns(dir)).toHaveLength(1);
  });

  it("a new dependency and a locked element are reported; a small edit lands with no approval", async () => {
    const pkg = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as Record<string, unknown>;
    const withDep = JSON.stringify({ ...pkg, dependencies: { "left-pad": "1.3.0" } }, null, 2) + "\n";
    const dep = await runEdit({ root: dir, selection, prompt: "add a dep", agent: writer({ "package.json": withDep }), askFirst: {} }).result;
    // A package.json change is behaviour too (Visual only, #239).
    expect(dep).toMatchObject({ type: "done", needsApproval: { reasons: ["dependency", "behaviour"], dependencies: ["left-pad"] } });
    expect(readFileSync(path.join(dir, "package.json"), "utf8")).not.toContain("left-pad");

    writeAgentControls(dir, { lock: "src/App.tsx:7:7" }); // the <section>
    const heading = { src: "src/App.tsx:6:7", component: "App" }; // beside it: one inside is refused before it runs
    const app = readFileSync(path.join(dir, "src/App.tsx"), "utf8");
    const locked = await runEdit({
      root: dir,
      selection: heading,
      prompt: "four",
      agent: writer({ "src/App.tsx": app.replace("3 invoices due", "4 invoices due") }),
      askFirst: {},
    }).result;
    expect(locked).toMatchObject({ type: "done", needsApproval: { reasons: ["locked"], locked: ["src/App.tsx:7"] } });
    expect(readFileSync(path.join(dir, "src/App.tsx"), "utf8")).toBe(app);

    const small = await runEdit({
      root: dir,
      selection: heading,
      prompt: "title",
      agent: writer({ "src/App.tsx": app.replace("<h1>Invoices", "<h1>Bills") }),
      askFirst: {},
    }).result;
    expect(small.type).toBe("done");
    expect(small.type === "done" && small.needsApproval).toBeFalsy();
    expect(readFileSync(path.join(dir, "src/App.tsx"), "utf8")).toContain("<h1>Bills");
    expect((await listHeldRuns(dir)).map((r) => r.reasons)).toEqual([["dependency", "behaviour"], ["locked"]]);
  });

  it("Visual only (#239): a step that changes behaviour is held, with its flag on the held step; with visualOnly off it lands flagged", async () => {
    const app = readFileSync(path.join(dir, "src/App.tsx"), "utf8");
    const sorted = app.replace(/(export (?:default )?function \w+\([^)]*\)\s*\{)/, "$1\n  const rows = [3, 1, 2].sort();");
    expect(sorted).not.toBe(app);
    const held = await runEdit({
      root: dir,
      selection,
      prompt: "sort",
      agent: writer({ "src/App.tsx": sorted }),
      askFirst: { step: { kind: "prompt", prompt: "sort" } },
    }).result;
    if (held.type !== "done") throw new Error(JSON.stringify(held));
    expect(held.needsApproval).toMatchObject({ reasons: ["behaviour"] });
    expect(held.behaviourChange!.reasons).toEqual([expect.stringMatching(/^src\/App\.tsx: sorting\/logic: "const rows = \[3, 1, 2\]\.sort\(\);"$/)]);
    expect(held.summary).toContain("it changes how the app behaves, and Visual only is on: src/App.tsx: sorting/logic");
    expect(readFileSync(path.join(dir, "src/App.tsx"), "utf8")).toBe(app);
    const [info] = await listHeldRuns(dir);
    expect(info).toMatchObject({ reasons: ["behaviour"], step: { behaviourChange: held.behaviourChange } });
    await dropHeldRun(dir, held.jobId);

    writeAgentControls(dir, { visualOnly: false });
    const landed = await runEdit({ root: dir, selection, prompt: "sort", agent: writer({ "src/App.tsx": sorted }), askFirst: {} }).result;
    if (landed.type !== "done") throw new Error(JSON.stringify(landed));
    expect(landed.needsApproval).toBeUndefined();
    expect(landed.behaviourChange).toEqual(held.behaviourChange);
    expect(readFileSync(path.join(dir, "src/App.tsx"), "utf8")).toBe(sorted);
  });

  it("without askFirst the runner does not check (options and other callers land as before)", async () => {
    const done = await runEdit({ root: dir, selection, prompt: "six", agent: writer(six) }).result;
    expect(done.type === "done" && done.needsApproval).toBeFalsy();
    expect(existsSync(path.join(dir, "src/gen/F5.tsx"))).toBe(true);
  });
});
