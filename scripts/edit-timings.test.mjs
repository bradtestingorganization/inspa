// The pure parts of scripts/edit-timings.mjs (#1701): the command line, the env of a condition, the
// statistics and the report. Running it for real needs a built CLI and an app; see https://inspa.app/docs/agents.html.
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import * as core from "@inspa/core";
import { checkApp, conditionEnv, DEFAULT_PROMPTS, formatReport, main, parseArgs, restoreNotes, sessionSummary, spread, UsageError } from "./edit-timings.mjs";
import { appPath, dirtyState, Ledger } from "./edit-timings-ledger.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const SCRIPT = join(HERE, "edit-timings.mjs");
const STAND_IN = join(HERE, "fixtures", "edit-timings-stand-in.mjs");
/** The script reads the timings with the built core, so the runs below need a build (the PR tier builds first). */
const BUILT = existsSync(join(HERE, "..", "packages", "core", "dist", "index.js"));
const HERO = "export const Hero = () => <h1>Welcome</h1>;\n";
const APP = "export const App = () => <main />;\n";
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" });

const made = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
/** A small app in a git repo of its own, with one commit. */
function app() {
  const dir = mkdtempSync(join(tmpdir(), "edit-timings-"));
  made.push(dir);
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "Hero.tsx"), HERO);
  writeFileSync(join(dir, "src", "App.tsx"), APP);
  writeFileSync(join(dir, ".gitignore"), ".inspa/\n.stand-in/\n");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "-c", "user.name=T", "-c", "user.email=t@example.com", "add", "-A");
  git(dir, "-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
  return dir;
}

const BASE = ["--app", "demo", "--src", "src/Hero.tsx:29:9"];

describe("edit-timings: the command line", () => {
  it("defaults: the fake agent, 10 edits, the four requests of #1701, both conditions", () => {
    expect(parseArgs(BASE)).toMatchObject({ app: "demo", src: "src/Hero.tsx:29:9", agent: "fake", edits: 10, prompts: DEFAULT_PROMPTS, conditions: ["cold", "warm"], thinkMs: 3000, inspaArgs: [] });
  });

  it("takes an agent, a model, the requests, one condition, and passes what follows -- on to inspa", () => {
    const o = parseArgs([...BASE, "--component", "Hero", "--agent", "claude", "--model", "haiku", "--edits", "3", "--prompts", "bolder | lighter", "--conditions", "warm", "--think", "0", "--", "--url", "http://localhost:5173"]);
    expect(o).toMatchObject({ component: "Hero", agent: "claude", model: "haiku", edits: 3, prompts: ["bolder", "lighter"], conditions: ["warm"], thinkMs: 0, inspaArgs: ["--url", "http://localhost:5173"] });
  });

  it.each([
    [["--src", "a.tsx:1:1"], /--app is required/],
    [["--app", "demo"], /--src is required/],
    [["--app", "demo", "--src", "src/Hero.tsx"], /--src is required/],
    [[...BASE, "--agent", "gpt"], /--agent must be one of/],
    [[...BASE, "--edits", "0"], /--edits must be a whole number/],
    [[...BASE, "--edits"], /--edits needs a value/],
    [[...BASE, "--conditions", "hot"], /--conditions takes cold,warm; not hot/],
    [[...BASE, "--agent", "claude", "--fake-delay", "100"], /only applies to --agent fake/],
    [[...BASE, "--frobnicate"], /Unknown option --frobnicate/],
  ])("refuses %j with a message that says what to fix", (argv, message) => {
    expect(() => parseArgs(argv)).toThrow(UsageError);
    expect(() => parseArgs(argv)).toThrow(message);
  });

  it("main prints the usage and exits 2 on a bad command line, 0 on --help, without starting anything", async () => {
    const said = { out: "", err: "" };
    const io = { out: (s) => (said.out += s), err: (s) => (said.err += s) };
    expect(await main(["--app", "demo"], io)).toBe(2);
    expect(said.err).toMatch(/--src is required[\s\S]*Usage: node scripts\/edit-timings\.mjs/);
    expect(await main(["--help"], io)).toBe(0);
    expect(said.out).toContain("--conditions <list>");
  });

  it("a condition always sets INSPA_WARM_AGENT, so the caller's own value never decides", () => {
    const o = parseArgs([...BASE, "--agent", "claude", "--model", "haiku"]);
    expect(conditionEnv("cold", o)).toEqual({ INSPA_AGENT: "claude", INSPA_WARM_AGENT: "0", INSPA_MODEL: "haiku" });
    expect(conditionEnv("warm", o)).toEqual({ INSPA_AGENT: "claude", INSPA_WARM_AGENT: "1", INSPA_MODEL: "haiku" });
    expect(conditionEnv("cold", parseArgs([...BASE, "--fake-delay", "250"]))).toEqual({ INSPA_AGENT: "fake", INSPA_WARM_AGENT: "0", INSPA_FAKE_DELAY_MS: "250" });
  });
});

describe("edit-timings: the statistics", () => {
  it("spread: median, lowest and highest of what was measured; nothing measured is undefined, not 0", () => {
    expect(spread([3, 1, 2])).toEqual({ n: 3, median: 2, min: 1, max: 3 });
    expect(spread([4, 1, undefined, 3, 2, Number.NaN])).toEqual({ n: 4, median: 2.5, min: 1, max: 4 });
    expect(spread([undefined])).toBeUndefined();
    expect(spread([])).toBeUndefined();
  });

  const timing = (n, start) => ({
    queuedAt: `2026-11-16T10:00:0${n}.000Z`,
    mode: "scoped",
    agentStartedMs: 100,
    agentReadyMs: 100 + n * 100,
    firstOutputMs: 2000,
    firstToolMs: 2500,
    firstWriteMs: 4000,
    agentFinishedMs: 5000,
    doneMs: 5200,
    ...(start ? { start } : {}),
  });

  it("sessionSummary: one session with rising turns is one kept-alive agent", () => {
    const warm = [1, 2, 3].map((n) => ({ ...timing(n, { session: "0f3a9c2e", turn: n }), warm: true }));
    expect(sessionSummary(warm)).toMatchObject({ sessions: 1, marked: 3 });
    expect(sessionSummary(warm).text).toMatch(/^one agent session served every edit; 3 of 3 marked warm\. Sessions: 0f3a9c2e \(turn 1, 2, 3\)$/);
  });

  it("sessionSummary: a new session per edit, a mix, one session that never counts up, and an agent that tells nothing", () => {
    const cold = [1, 2, 3].map((n) => timing(n, { session: `c${n}000000`, turn: 1 }));
    expect(sessionSummary(cold).text).toMatch(/^every edit ran on a new agent session; 0 of 3 marked warm/);
    const mixed = [timing(1, { session: "c1000000", turn: 1 }), { ...timing(2, { session: "aa100000", turn: 1 }), warm: true }, { ...timing(3, { session: "aa100000", turn: 2 }), warm: true }];
    expect(sessionSummary(mixed).text).toMatch(/^2 agent sessions for 3 of 3 edits; 2 of 3 marked warm/);
    const stuck = [1, 2].map((n) => timing(n, { session: "same0000", turn: 1 }));
    expect(sessionSummary(stuck).text).toMatch(/^1 agent session for 2 of 2 edits/); // not "served every edit": the turn does not rise
    expect(sessionSummary([timing(1), timing(2)])).toMatchObject({ sessions: undefined, text: "the agent reported no session; 0 of 2 edits are marked warm" });
  });

  it("formatReport: one column per condition, the Start parts under Start, and - where nothing was reported", () => {
    const cold = [1, 2, 3].map((n) => timing(n, { session: `c${n}000000`, turn: 1, promptChars: 3000, contextTokens: 21_000, cacheReadTokens: 0 }));
    const warm = [1, 2, 3].map((n) => ({ ...timing(n, { session: "0f3a9c2e", turn: n, promptChars: n === 1 ? 3000 : 600 }), agentReadyMs: 110, warm: true }));
    const edits = (ok) => [1, 2, 3].map((n) => ({ n, prompt: "bolder", ok: ok || n !== 2, files: n === 3 ? 0 : 1, ...(ok || n !== 2 ? {} : { error: "The agent failed" }) }));
    const text = formatReport([{ condition: "cold", timings: cold, edits: edits(true) }, { condition: "warm", timings: warm, edits: edits(false) }], core);
    const row = (label) => text.split("\n").find((l) => l.startsWith(label));
    expect(text.split("\n")[0]).toMatch(/^\s+cold \(3 edits\)\s+warm \(3 edits\)$/);
    expect(row("Start")).toMatch(/2\.5 s \(2\.5 s to 2\.5 s, n=3\)\s+2\.5 s/);
    expect(row("  Agent start")).toMatch(/0\.2 s \(0\.1 s to 0\.3 s, n=3\)\s+10 ms \(10 ms to 10 ms, n=3\)/);
    expect(row("Prompt (characters)")).toMatch(/3000 \(3000 to 3000, n=3\)\s+600 \(600 to 3000, n=3\)/);
    expect(row("Context of first model call")).toMatch(/21000 \(21000 to 21000, n=3\)\s+-$/);
    expect(row("Agent says: first token")).toMatch(/-\s+-$/);
    expect(text).toContain("cold: every edit ran on a new agent session");
    expect(text).toContain("warm: one agent session served every edit");
    expect(text).toContain("cold: 1 of 3 edits changed no file");
    expect(text).toContain('warm: edit 2 ("bolder") failed: The agent failed');
  });
});

describe("edit-timings: what is checked before anything starts", () => {
  const refuses = (o, message) => {
    expect(() => checkApp(o)).toThrow(UsageError);
    expect(() => checkApp(o)).toThrow(message);
  };

  it("a folder that is not there, a file, a folder outside git, a file --src does not name, a tree with changes: each named in one sentence", () => {
    const dir = app();
    const outside = mkdtempSync(join(tmpdir(), "edit-timings-plain-"));
    made.push(outside);
    mkdirSync(join(outside, "src"));
    writeFileSync(join(outside, "src", "Hero.tsx"), HERO);
    refuses({ app: join(dir, "nowhere"), src: "src/Hero.tsx:1:27" }, /^--app .*nowhere: there is no such folder/);
    refuses({ app: join(dir, "src", "Hero.tsx"), src: "src/Hero.tsx:1:27" }, /^--app .*: that is a file, not the app's folder/);
    refuses({ app: outside, src: "src/Hero.tsx:1:27" }, /^--app .* is not inside a git repo/);
    refuses({ app: dir, src: "src/Missing.tsx:1:1" }, /^--src src\/Missing\.tsx:1:1: there is no file src\/Missing\.tsx in /);
    refuses({ app: dir, src: "src/Hero.tsx:1:27", inspa: join(dir, "no-such.js") }, /^--inspa .*no-such\.js: there is no such file/);
    expect(checkApp({ app: dir, src: "src/Hero.tsx:1:27" })).toBe(dir);
    writeFileSync(join(dir, "src", "Hero.tsx"), `${HERO}// mine\n`);
    writeFileSync(join(dir, "notes.txt"), "mine\n");
    refuses({ app: dir, src: "src/Hero.tsx:1:27" }, /^--app .*: it has uncommitted changes \(.*, and 1 more\)\. Commit or stash them first/);
  });

  it("main says it and exits 2, with no stack trace and nothing started", async () => {
    const said = { out: "", err: "" };
    const io = { out: (s) => (said.out += s), err: (s) => (said.err += s) };
    expect(await main(["--app", "/nonexistent/dir", "--src", "x.tsx:1:1"], io)).toBe(2);
    expect(said.err).toMatch(/^--app \/nonexistent\/dir: there is no such folder \(\/nonexistent\/dir\)\./);
    expect(said.err).not.toMatch(/Cannot read|at .*\.mjs:\d+/);
  });

  it("--json is checked before the run, not after it: a folder that is not there, a file that exists, a file inside the app", async () => {
    const dir = app();
    const out = mkdtempSync(join(tmpdir(), "edit-timings-out-"));
    made.push(out);
    writeFileSync(join(out, "old.json"), "{}");
    const base = { app: dir, src: "src/Hero.tsx:1:27" };
    refuses({ ...base, json: join(out, "missing", "t.json") }, /^--json .*t\.json: its folder .*missing does not exist or cannot be written to/);
    refuses({ ...base, json: join(out, "old.json") }, /^--json .*old\.json: that file exists already/);
    refuses({ ...base, json: join(dir, "t.json") }, /^--json .*t\.json: that is inside --app/);
    expect(checkApp({ ...base, json: join(out, "new.json") })).toBe(dir);
    const said = { out: "", err: "" };
    expect(await main(["--app", dir, "--src", "src/Hero.tsx:1:27", "--json", join(out, "missing", "t.json")], { out: (s) => (said.out += s), err: (s) => (said.err += s) })).toBe(2);
    expect(said.err).toMatch(/^--json /);
  });
});

describe("edit-timings: the ledger of what a run may put back", () => {
  const read = (dir, f) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), "utf8") : null);
  const status = (dir) => git(dir, "status", "--porcelain").trim();
  /** One edit of the run: the agent appends to `file` and may create `created`; the product reports `files`. */
  const edit = (ledger, dir, { file = "src/Hero.tsx", created, files, during } = {}) => {
    ledger.begin([file]);
    appendFileSync(join(dir, file), "// by the agent\n");
    if (created) writeFileSync(join(dir, created), "made by the agent\n");
    during?.();
    ledger.record(files ?? [file, ...(created ? [created] : [])]);
  };

  it("puts back the file the run's edits changed and removes the file they created, and nothing else exists to touch", () => {
    const dir = app();
    const ledger = new Ledger(dir);
    edit(ledger, dir, { created: "src/Added.tsx" });
    edit(ledger, dir); // a second edit of the same file: still one entry, before = the committed content
    expect(ledger.restore()).toEqual({ restored: ["src/Hero.tsx"], removed: ["src/Added.tsx"], left: [], commands: [] });
    expect(read(dir, "src/Hero.tsx")).toBe(HERO);
    expect(status(dir)).toBe("");
    expect(ledger.restore()).toEqual({ restored: [], removed: [], left: [], commands: [] }); // again: nothing to do
  });

  it("QA's case: two files the person saved and a line they added to another file during the run are all still there", () => {
    const dir = app();
    const ledger = new Ledger(dir);
    edit(ledger, dir);
    writeFileSync(join(dir, "notes.md"), "mine\n");
    writeFileSync(join(dir, "src", "Draft.tsx"), "mine too\n");
    appendFileSync(join(dir, "src", "App.tsx"), "// my line\n");
    edit(ledger, dir); // the run goes on; these are in the state before its next edit, and not in what that edit reports
    const done = ledger.restore();
    expect(done).toMatchObject({ restored: ["src/Hero.tsx"], removed: [], left: [] });
    expect(read(dir, "notes.md")).toBe("mine\n");
    expect(read(dir, "src/Draft.tsx")).toBe("mine too\n");
    expect(read(dir, "src/App.tsx")).toBe(`${APP}// my line\n`);
    expect(read(dir, "src/Hero.tsx")).toBe(HERO);
    expect(ledger.others()).toEqual(["notes.md", "src/App.tsx", "src/Draft.tsx"]);
    expect(restoreNotes(dir, done, ledger.others()).join("\n")).toMatch(/Not touched, not this run's as far as it can tell: notes\.md, src\/App\.tsx, src\/Draft\.tsx/);
  });

  it("the person edited the same file the agent edited: it is left exactly as it is, named, with the commands to undo it by hand", () => {
    const dir = app();
    const ledger = new Ledger(dir);
    edit(ledger, dir);
    appendFileSync(join(dir, "src", "Hero.tsx"), "// my own line, after the edit\n");
    const now = read(dir, "src/Hero.tsx");
    const done = ledger.restore();
    expect(done.restored).toEqual([]);
    expect(done.left).toEqual([{ file: "src/Hero.tsx", why: "it changed after this run's edit, so it may hold your own work" }]);
    expect(done.commands).toEqual([`git -C ${dir} diff -- src/Hero.tsx`, `git -C ${dir} checkout HEAD -- src/Hero.tsx`]);
    expect(read(dir, "src/Hero.tsx")).toBe(now);
    expect(restoreNotes(dir, done, []).join("\n")).toMatch(/LEFT AS IT IS: src\/Hero\.tsx: it changed after this run's edit[\s\S]*To look at what was left and undo it yourself:\n {2}git -C /);
  });

  it("the person changed the file between two of the run's edits: no longer the run's to put back, even though the run edited it last", () => {
    const dir = app();
    const ledger = new Ledger(dir);
    edit(ledger, dir);
    appendFileSync(join(dir, "src", "Hero.tsx"), "// my own line, between two edits\n");
    edit(ledger, dir);
    const now = read(dir, "src/Hero.tsx");
    expect(ledger.restore()).toMatchObject({ restored: [], left: [{ file: "src/Hero.tsx" }] });
    expect(read(dir, "src/Hero.tsx")).toBe(now);
  });

  it("a file that changed while an edit ran but that the edit does not report is not the run's: a person's save in those seconds stays", () => {
    const dir = app();
    const ledger = new Ledger(dir);
    edit(ledger, dir, { during: () => (appendFileSync(join(dir, "src", "App.tsx"), "// saved meanwhile\n"), writeFileSync(join(dir, "scratch.txt"), "mine\n")) });
    expect(ledger.restore()).toMatchObject({ restored: ["src/Hero.tsx"], removed: [], left: [] });
    expect(read(dir, "src/App.tsx")).toBe(`${APP}// saved meanwhile\n`);
    expect(read(dir, "scratch.txt")).toBe("mine\n");
  });

  it("a file the agent created that the person then wrote in is left, with rm as the command; one the person created is never the run's", () => {
    const dir = app();
    const ledger = new Ledger(dir);
    writeFileSync(join(dir, "mine.txt"), "mine\n"); // there before the edit: in the state `begin` notes
    edit(ledger, dir, { created: "src/Added.tsx", files: ["src/Hero.tsx", "src/Added.tsx", "mine.txt"] }); // even if the product named it
    appendFileSync(join(dir, "src", "Added.tsx"), "my addition\n");
    const done = ledger.restore();
    expect(done).toMatchObject({ restored: ["src/Hero.tsx"], removed: [], left: [{ file: "src/Added.tsx" }] });
    expect(done.commands.at(-1)).toBe(`rm ${join(dir, "src", "Added.tsx")}`);
    expect(read(dir, "src/Added.tsx")).toBe("made by the agent\nmy addition\n");
    expect(read(dir, "mine.txt")).toBe("mine\n");
  });

  it("an edit that never answered (interrupted between the write and the record): its file is left and named, nothing is deleted", () => {
    const dir = app();
    const ledger = new Ledger(dir);
    edit(ledger, dir, { file: "src/App.tsx" }); // an earlier edit that did answer
    ledger.begin(["src/Hero.tsx"]);
    appendFileSync(join(dir, "src", "Hero.tsx"), "// written by the edit that never answered, or by the person: unknown\n");
    writeFileSync(join(dir, "src", "Unknown.tsx"), "who made this?\n");
    const now = read(dir, "src/Hero.tsx");
    const done = ledger.restore(); // no record() came
    expect(done.restored).toEqual(["src/App.tsx"]);
    expect(done.left).toEqual([{ file: "src/Hero.tsx", why: "an edit was running on it and never answered, so what that edit wrote cannot be told from your own changes" }]);
    expect(done.commands).toEqual([`git -C ${dir} diff -- src/Hero.tsx`, `git -C ${dir} checkout HEAD -- src/Hero.tsx`]);
    expect(read(dir, "src/Hero.tsx")).toBe(now);
    expect(read(dir, "src/Unknown.tsx")).toBe("who made this?\n");
    expect(read(dir, "src/App.tsx")).toBe(APP);
  });

  it("an edit that was stopped or failed half way is not trusted: the file it wrote is left, also when the run had edited it before", () => {
    const dir = app();
    const ledger = new Ledger(dir);
    edit(ledger, dir, { created: "src/Added.tsx" });
    ledger.begin(["src/Hero.tsx"]);
    appendFileSync(join(dir, "src", "Hero.tsx"), "// half an edit, and perhaps a save of the person's\n");
    ledger.record(["src/Hero.tsx"], { finished: false });
    const now = read(dir, "src/Hero.tsx");
    const done = ledger.restore();
    expect(done.removed).toEqual(["src/Added.tsx"]);
    expect(done.left).toEqual([{ file: "src/Hero.tsx", why: "an edit that did not finish wrote to it, and what that edit wrote cannot be told from a save of your own in those seconds" }]);
    expect(read(dir, "src/Hero.tsx")).toBe(now);
    // One that was stopped before it wrote anything leaves nothing behind and nothing to say.
    const early = new Ledger(app());
    early.begin(["src/Hero.tsx"]);
    early.record([], { finished: false });
    expect(early.restore()).toEqual({ restored: [], removed: [], left: [], commands: [] });
  });

  it("a save the product recorded as someone else's makes the file theirs, also when the run's edit was the last to write it", () => {
    const dir = app();
    const ledger = new Ledger(dir);
    edit(ledger, dir, { during: () => appendFileSync(join(dir, "src", "Hero.tsx"), "// saved while the edit ran\n") });
    ledger.byOthers(["src/Hero.tsx", "src/App.tsx"]); // what the product's step of that save names
    edit(ledger, dir);
    const now = read(dir, "src/Hero.tsx");
    expect(ledger.restore().left).toEqual([{ file: "src/Hero.tsx", why: "someone else saved it during the run (Inspa recorded that save)" }]);
    expect(read(dir, "src/Hero.tsx")).toBe(now);
    // Once a file is back as it was, a later edit of it starts afresh.
    const again = new Ledger(app());
    edit(again, again.app);
    expect(again.restore().restored).toEqual(["src/Hero.tsx"]);
    edit(again, again.app);
    expect(again.restore()).toMatchObject({ restored: ["src/Hero.tsx"], left: [] });
  });

  it("an edit that never answered and wrote nothing leaves nothing to say; one the product already undid needs nothing", () => {
    const dir = app();
    const ledger = new Ledger(dir);
    ledger.begin(["src/Hero.tsx"]);
    expect(ledger.restore()).toEqual({ restored: [], removed: [], left: [], commands: [] });
    const undone = new Ledger(dir);
    edit(undone, dir);
    writeFileSync(join(dir, "src", "Hero.tsx"), HERO); // the product's own undo
    expect(undone.restore()).toEqual({ restored: [], removed: [], left: [], commands: [] });
  });

  it("a file the edit deleted comes back; a file it reports without having changed it is not in the ledger", () => {
    const dir = app();
    const ledger = new Ledger(dir);
    ledger.begin(["src/Hero.tsx"]);
    rmSync(join(dir, "src", "App.tsx"));
    ledger.record(["src/App.tsx", "src/Hero.tsx"]);
    expect(ledger.restore()).toMatchObject({ restored: ["src/App.tsx"], left: [] });
    expect(read(dir, "src/App.tsx")).toBe(APP);
    expect(status(dir)).toBe("");
  });

  it("works in an app that is a folder inside a larger repo, with the path forms a product may report, and never touches paths outside the app (they are named)", () => {
    const repo = app();
    const inner = join(repo, "apps", "web");
    mkdirSync(join(inner, "src"), { recursive: true });
    writeFileSync(join(inner, "src", "Page.tsx"), HERO);
    git(repo, "-c", "user.name=T", "-c", "user.email=t@example.com", "add", "-A");
    git(repo, "-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-q", "-m", "web");
    expect(appPath(inner, join(inner, "src", "Page.tsx"))).toBe("src/Page.tsx");
    expect(appPath(inner, "./src/Page.tsx")).toBe("src/Page.tsx");
    expect(appPath(inner, "../../src/Hero.tsx")).toBeUndefined();
    expect(appPath(inner, join(repo, "src", "Hero.tsx"))).toBeUndefined();
    const ledger = new Ledger(inner);
    ledger.begin(["src/Page.tsx"]);
    appendFileSync(join(inner, "src", "Page.tsx"), "// by the agent\n");
    appendFileSync(join(repo, "src", "Hero.tsx"), "// outside the app\n");
    ledger.record([join(inner, "src", "Page.tsx"), "../../src/Hero.tsx"]);
    expect([...dirtyState(inner).keys()]).toEqual(["src/Page.tsx"]);
    expect(ledger.restore()).toMatchObject({ restored: ["src/Page.tsx"], left: [{ file: "../../src/Hero.tsx", why: expect.stringMatching(/outside the app/) }], commands: [] });
    expect(read(inner, "src/Page.tsx")).toBe(HERO);
    expect(read(repo, "src/Hero.tsx")).toBe(`${HERO}// outside the app\n`);
  });

  it("the product's own state folder is never listed, judged or touched", () => {
    const dir = app();
    rmSync(join(dir, ".gitignore"));
    git(dir, "-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-q", "-am", "no ignore file");
    mkdirSync(join(dir, ".inspa", "sessions"), { recursive: true });
    writeFileSync(join(dir, ".inspa", "sessions", "s.json"), "{}");
    expect([...dirtyState(dir).keys()]).toEqual([]);
    const ledger = new Ledger(dir);
    ledger.begin(["src/Hero.tsx"]);
    writeFileSync(join(dir, ".inspa", "sessions", "s.json"), '{"cur":1}');
    ledger.record([".inspa/sessions/s.json"]);
    expect(ledger.restore()).toEqual({ restored: [], removed: [], left: [], commands: [] });
    expect(read(dir, ".inspa/sessions/s.json")).toBe('{"cur":1}');
  });
});

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ARGS = (dir, extra) => [SCRIPT, "--app", dir, "--src", "src/Hero.tsx:1:27", "--conditions", "cold", "--think", "50", "--inspa", STAND_IN, ...extra];

/** What a finished run left: the processes of the stand-in still alive, `git status`, and the files. */
async function after(dir, err = "") {
  // The process group of every CLI the script started (it names each one's pid), and the two processes the
  // stand-in wrote down, when it got as far as writing them (a signal during start-up can come first).
  const groups = [...err.matchAll(/, process (\d+)/g)].map((m) => -Number(m[1]));
  const file = join(dir, ".stand-in", "pids.json");
  const pids = [...groups, ...(existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [])];
  for (let i = 0; i < 60 && pids.some(alive); i++) await sleep(50);
  const read = (f) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), "utf8") : null);
  return { known: pids.length, left: pids.filter(alive), status: git(dir, "status", "--porcelain").trim(), hero: read("src/Hero.tsx"), read };
}

/**
 * Run the script for real against the stand-in. `when(stderrSoFar)` returning a signal sends it once, `delayMs`
 * later; `meanwhile(dir)` runs at that moment first (what a person does in the app while the run goes on), and
 * the signal follows `killAfterMs` after that. With `duringEdit` all of that happens once the stand-in's slow or
 * held edit is running, instead of after `delayMs`.
 */
async function runScript(dir, extra, when, { delayMs = 150, meanwhile, killAfterMs = 0, duringEdit = false } = {}) {
  const child = spawn(process.execPath, ARGS(dir, extra), { stdio: ["ignore", "pipe", "pipe"] });
  let err = "";
  let out = "";
  let sent = false;
  child.stdout.on("data", (b) => (out += b));
  child.stderr.on("data", (b) => {
    err += b;
    const signal = !sent && when?.(err);
    if (signal) {
      sent = true;
      const act = () => {
        meanwhile?.(dir);
        if (killAfterMs) setTimeout(() => child.kill(signal), killAfterMs);
        else child.kill(signal);
      };
      // `duringEdit`: once the stand-in says its slow or held edit is running, not after a guessed delay.
      const waitForEdit = () => (existsSync(join(dir, ".stand-in", "edit-running")) ? setTimeout(act, 30) : setTimeout(waitForEdit, 20));
      if (duringEdit) waitForEdit();
      else setTimeout(act, delayMs);
    }
  });
  const started = Date.now();
  const [code, signal] = await new Promise((r) => child.once("exit", (c, s) => r([c, s])));
  const state = await after(dir, err);
  expect(state.known).toBeGreaterThan(0);
  return { code, signal, out, err, ms: Date.now() - started, ...state };
}

describe.skipIf(!BUILT || process.platform === "win32")("edit-timings: whatever ends a run, no process of it is left and only its own edits are put back (run for real against a stand-in CLI)", () => {
  const clean = (r) => {
    expect(r.left).toEqual([]); // the stand-in and the process it started
    expect(r.status).toBe("");
    expect(r.hero).toBe(HERO);
  };
  const afterEdit1 = (err) => /edit 1\/6/.test(err);

  it.each([
    ["SIGINT", 130],
    ["SIGTERM", 143],
    ["SIGHUP", 129],
  ])("%s between edits: both processes stopped, the changed file put back and the created one removed, exit %i", async (signal, code) => {
    const r = await runScript(app(), ["--edits", "6"], (err) => afterEdit1(err) && signal);
    expect(r.err).toContain(`Interrupted (${signal})`);
    expect(r.err).toMatch(/Put back as it was before this run's edits: src\/Hero\.tsx/);
    expect(r.err).toMatch(/Removed \(this run's edits created it\): added-by-an-edit\.txt/);
    expect(r.code).toBe(code);
    clean(r);
  });

  it("QA's case for real: two files saved and a line added to another file while the run goes on, then Ctrl+C: all three are still there", async () => {
    const r = await runScript(app(), ["--edits", "6"], (err) => afterEdit1(err) && "SIGINT", {
      meanwhile: (dir) => {
        writeFileSync(join(dir, "notes.md"), "mine\n");
        writeFileSync(join(dir, "src", "Draft.tsx"), "mine too\n");
        appendFileSync(join(dir, "src", "App.tsx"), "// my line\n");
      },
    });
    expect(r.code).toBe(130);
    expect(r.left).toEqual([]);
    expect(r.read("notes.md")).toBe("mine\n");
    expect(r.read("src/Draft.tsx")).toBe("mine too\n");
    expect(r.read("src/App.tsx")).toBe(`${APP}// my line\n`);
    expect(r.hero).toBe(HERO); // the run's own edit is put back
    expect(r.read("added-by-an-edit.txt")).toBeNull();
    expect(r.status.split("\n").map((l) => l.trim()).sort()).toEqual(["?? notes.md", "?? src/Draft.tsx", "M src/App.tsx"]);
    expect(r.err).toMatch(/Not touched, not this run's as far as it can tell: notes\.md, src\/App\.tsx, src\/Draft\.tsx/);
  });

  it("the person saved the same file the run edited, between two edits, then Ctrl+C: the file is left as it is, with the commands to undo it", async () => {
    const r = await runScript(app(), ["--edits", "6", "--think", "3000"], (err) => afterEdit1(err) && "SIGINT", {
      meanwhile: (dir) => appendFileSync(join(dir, "src", "Hero.tsx"), "// my own line\n"),
    });
    expect(r.code).toBe(130);
    expect(r.left).toEqual([]);
    expect(r.hero).toBe(`${HERO}// slightly larger\n// my own line\n`);
    expect(r.err).toMatch(/LEFT AS IT IS: src\/Hero\.tsx: it changed after this run's edit/);
    expect(r.err).toMatch(/git -C \S+ checkout HEAD -- src\/Hero\.tsx/);
    expect(r.err).toContain("see above for what was left in the app");
    expect(r.read("added-by-an-edit.txt")).toBeNull(); // what is still only the run's goes all the same
  });

  it("the person saved the same file WHILE an edit ran, and the edit finished: the product recorded their save, so the file is left with their line in it", async () => {
    const r = await runScript(app(), ["--edits", "6", "--prompts", "larger|slow"], (err) => afterEdit1(err) && "SIGINT", {
      duringEdit: true, // edit 2, the slow one, is running
      meanwhile: (dir) => appendFileSync(join(dir, "src", "Hero.tsx"), "// my own line\n"),
      killAfterMs: 2500, // it has answered, and the run went on
    });
    expect(r.code).toBe(130);
    expect(r.left).toEqual([]);
    expect(r.hero).toContain("// my own line\n");
    expect(r.err).toMatch(/LEFT AS IT IS: src\/Hero\.tsx: someone else saved it during the run \(Inspa recorded that save\)/);
  });

  it("the person saved the same file while an edit ran, then Ctrl+C stopped that edit: an edit that did not finish is not trusted, the file is left", async () => {
    const r = await runScript(app(), ["--edits", "6", "--prompts", "larger|hold"], (err) => afterEdit1(err) && "SIGINT", {
      duringEdit: true, // edit 2 has written and is held
      meanwhile: (dir) => appendFileSync(join(dir, "src", "Hero.tsx"), "// my own line\n"),
    });
    expect(r.code).toBe(130);
    expect(r.ms).toBeLessThan(15_000);
    expect(r.left).toEqual([]);
    expect(r.hero).toBe(`${HERO}// larger\n// hold\n// my own line\n`);
    expect(r.err).toMatch(/LEFT AS IT IS: src\/Hero\.tsx: an edit that did not finish wrote to it/);
  });

  it("SIGINT while an edit is running that has written nothing yet: the product is asked to stop it, and everything is as it was", async () => {
    const r = await runScript(app(), ["--edits", "6", "--prompts", "larger|wait"], (err) => afterEdit1(err) && "SIGINT", { duringEdit: true });
    expect(r.code).toBe(130);
    expect(r.ms).toBeLessThan(15_000);
    expect(r.err).not.toContain("LEFT AS IT IS");
    clean(r);
  });

  it("SIGINT while an edit is running that has already written: the product is asked to stop it, and the file it wrote is left and named", async () => {
    const r = await runScript(app(), ["--edits", "6", "--prompts", "larger|hold"], (err) => afterEdit1(err) && "SIGINT", { duringEdit: true });
    expect(r.code).toBe(130);
    expect(r.ms).toBeLessThan(15_000);
    expect(r.left).toEqual([]);
    expect(r.hero).toBe(`${HERO}// larger\n// hold\n`);
    expect(r.err).toMatch(/LEFT AS IT IS: src\/Hero\.tsx: an edit that did not finish wrote to it/);
    expect(r.err).toMatch(/git -C \S+ checkout HEAD -- src\/Hero\.tsx/);
  });

  it("SIGINT while an edit is running in a product that answers nothing any more: not waited for, and what that edit wrote is left and named", async () => {
    const r = await runScript(app(), ["--edits", "6", "--prompts", "larger|stuck"], (err) => afterEdit1(err) && "SIGINT");
    expect(r.code).toBe(130);
    expect(r.ms).toBeLessThan(25_000);
    expect(r.left).toEqual([]);
    expect(r.hero).toBe(`${HERO}// larger\n// stuck\n`); // nothing of it was guessed at
    expect(r.err).toMatch(/LEFT AS IT IS: src\/Hero\.tsx/);
    expect(r.err).toMatch(/git -C \S+ diff -- src\/Hero\.tsx/);
  });

  it.each([150, 0])("SIGINT while the CLI is still starting (%i ms after it was spawned): it is stopped too", async (delayMs) => {
    const r = await runScript(app(), ["--edits", "2"], (err) => /starting inspa/.test(err) && "SIGINT", { delayMs });
    expect(r.code).toBe(130);
    clean(r);
  });

  it("the output is closed (`2>&1 | head -1`): everything is stopped and put back without a word, exit 1", async () => {
    const dir = app();
    const codeFile = join(dir, ".stand-in-code");
    const line = `${[process.execPath, ...ARGS(dir, ["--edits", "6"])].map((a) => `'${a}'`).join(" ")} 2>&1 | head -1; echo "\${PIPESTATUS[0]}" > '${codeFile}'`;
    const shell = spawn("bash", ["-c", line], { stdio: "ignore" });
    await new Promise((r) => shell.once("exit", r));
    expect(readFileSync(codeFile, "utf8").trim()).toBe("1");
    rmSync(codeFile);
    const state = await after(dir);
    expect(state.known).toBe(2); // the stand-in got as far as its first edit
    clean(state);
  });

  it("the CLI dies in the middle of an edit: exit 1, the process it left behind stopped, and the file it was writing left and named", async () => {
    const r = await runScript(app(), ["--edits", "4", "--prompts", "larger|crash"]);
    expect(r.code).toBe(1);
    expect(r.left).toEqual([]);
    expect(r.err).toMatch(/LEFT AS IT IS: src\/Hero\.tsx/);
    expect(r.err).toMatch(/Removed \(this run's edits created it\): added-by-an-edit\.txt/); // the edit that did answer
    expect(r.hero).toBe(`${HERO}// larger\n// crash\n`);
  });

  it("a run that ends by itself: the report, exit 0, the edits put back although the CLI undid none, a file the product never reported left alone, and --json written once", async () => {
    const out = mkdtempSync(join(tmpdir(), "edit-timings-out-"));
    made.push(out);
    const dir = app();
    const r = await runScript(dir, ["--edits", "3", "--prompts", "larger|secret", "--json", join(out, "t.json")]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("cold (0 edits)"); // the stand-in records no timings; the real CLI does
    expect(r.left).toEqual([]);
    expect(r.hero).toBe(HERO);
    expect(r.status).toBe("?? not-reported.txt");
    expect(r.err).toMatch(/Not touched, not this run's as far as it can tell: not-reported\.txt/);
    expect(JSON.parse(readFileSync(join(out, "t.json"), "utf8"))).toMatchObject({ agent: "fake", results: [{ condition: "cold" }] });
  });
});

// Follow-ups from the third review of #1708 (#1728). Each of these failed on #1708's head.
describe("edit-timings: follow-ups (#1728)", () => {
  const read = (dir, f) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), "utf8") : null);
  const commit = (dir, message) => {
    git(dir, "-c", "user.name=T", "-c", "user.email=t@example.com", "add", "-A");
    git(dir, "-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-q", "-m", message);
  };
  /** A finished edit of the run: the agent appends to `file`; the product reports `files`. */
  const finished = (ledger, dir, file = "src/Hero.tsx", files = [file]) => {
    ledger.begin([file]);
    appendFileSync(join(dir, file), "// by the agent\n");
    ledger.record(files);
  };

  it("1. an edit that never answered and wrote nothing: the file the run put back is reported once, as put back, also on a second call", () => {
    const dir = app();
    const ledger = new Ledger(dir);
    finished(ledger, dir);
    ledger.begin(["src/Hero.tsx"]); // the CLI died before this edit wrote anything
    const done = ledger.restore();
    expect(done).toEqual({ restored: ["src/Hero.tsx"], removed: [], left: [], commands: [] });
    expect(read(dir, "src/Hero.tsx")).toBe(HERO);
    expect(ledger.restore()).toEqual({ restored: [], removed: [], left: [], commands: [] }); // the clean-up runs more than once
    // When that edit did write, the file is left, once, with the reason that is true.
    const two = app();
    const other = new Ledger(two);
    finished(other, two);
    other.begin(["src/Hero.tsx"]);
    appendFileSync(join(two, "src", "Hero.tsx"), "// written by the edit that never answered\n");
    const left = other.restore();
    expect(left.restored).toEqual([]);
    expect(left.left).toEqual([{ file: "src/Hero.tsx", why: "an edit was running on it and never answered, so what that edit wrote cannot be told from your own changes" }]);
  });

  it("2. a git-ignored file an edit reports changing is named and left as it is, never put back or deleted", () => {
    const dir = app();
    writeFileSync(join(dir, ".gitignore"), ".inspa/\n.stand-in/\nbuild/\n");
    commit(dir, "ignore build");
    mkdirSync(join(dir, "build"));
    writeFileSync(join(dir, "build", "out.css"), "/* the person's build */\n");
    const ledger = new Ledger(dir);
    ledger.begin(["src/Hero.tsx"]);
    appendFileSync(join(dir, "src", "Hero.tsx"), "// by the agent\n");
    writeFileSync(join(dir, "build", "out.css"), "/* written by the agent */\n");
    writeFileSync(join(dir, "build", "new.css"), "/* made by the agent */\n");
    ledger.record(["src/Hero.tsx", "build/out.css", "build/new.css"]);
    const done = ledger.restore();
    expect(done.restored).toEqual(["src/Hero.tsx"]);
    expect(done.removed).toEqual([]);
    expect(done.left.map((l) => l.file)).toEqual(["build/new.css", "build/out.css"]);
    for (const l of done.left) expect(l.why).toMatch(/git ignores it/);
    expect(done.commands).toEqual([]); // git has nothing to show or put back for an ignored file, and nothing is offered to delete
    expect(read(dir, "build/out.css")).toBe("/* written by the agent */\n");
    expect(read(dir, "build/new.css")).toBe("/* made by the agent */\n");
    expect(restoreNotes(dir, done, []).join("\n")).toMatch(/LEFT AS IT IS: build\/new\.css: git ignores it/);
    // An ignored file the edit was asked to change and did not: nothing to say about it.
    const quiet = new Ledger(dir);
    quiet.begin(["build/out.css"]);
    quiet.record(["build/out.css"]);
    expect(quiet.restore()).toEqual({ restored: [], removed: [], left: [], commands: [] });
  });

  it("2b. an ignored file an unanswered edit was asked to change, and that existed before it, is named without a command to delete it", () => {
    const dir = app();
    writeFileSync(join(dir, ".gitignore"), ".inspa/\n.stand-in/\nbuild/\n");
    commit(dir, "ignore build");
    mkdirSync(join(dir, "build"));
    writeFileSync(join(dir, "build", "out.css"), "/* the person's build */\n");
    const ledger = new Ledger(dir);
    ledger.begin(["build/out.css"]);
    expect(ledger.restore()).toEqual({ restored: [], removed: [], left: [], commands: [] }); // it wrote nothing there
    appendFileSync(join(dir, "build", "out.css"), "/* written while the edit ran */\n");
    const done = ledger.restore();
    expect(done.left.map((l) => l.file)).toEqual(["build/out.css"]);
    expect(done.commands.join("\n")).not.toMatch(/\brm\b/);
  });

  it("3. a symlink the agent replaced with a file comes back as the same symlink, and a file it replaced with a link comes back as a file", () => {
    const dir = app();
    symlinkSync("Hero.tsx", join(dir, "src", "Link.tsx"));
    writeFileSync(join(dir, "outside.txt"), "not the app's file\n");
    commit(dir, "a link");
    const ledger = new Ledger(dir);
    ledger.begin(["src/Link.tsx"]);
    rmSync(join(dir, "src", "Link.tsx"));
    writeFileSync(join(dir, "src", "Link.tsx"), `${HERO}// the agent wrote a file over the link\n`);
    // and replaced a file with a link to somewhere else
    rmSync(join(dir, "src", "App.tsx"));
    symlinkSync("../outside.txt", join(dir, "src", "App.tsx"));
    ledger.record(["src/Link.tsx", "src/App.tsx"]);
    expect(ledger.restore()).toMatchObject({ restored: ["src/App.tsx", "src/Link.tsx"], left: [] });
    expect(lstatSync(join(dir, "src", "Link.tsx")).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(dir, "src", "Link.tsx"))).toBe("Hero.tsx");
    expect(lstatSync(join(dir, "src", "App.tsx")).isFile()).toBe(true);
    expect(read(dir, "src/App.tsx")).toBe(APP);
    expect(read(dir, "outside.txt")).toBe("not the app's file\n"); // never written through the agent's link
    expect(git(dir, "status", "--porcelain").trim()).toBe("");
  });

  it("3b. a link the agent pointed elsewhere comes back pointing where it did; one the person re-pointed afterwards is left", () => {
    const dir = app();
    symlinkSync("Hero.tsx", join(dir, "src", "Link.tsx"));
    commit(dir, "a link");
    const ledger = new Ledger(dir);
    ledger.begin(["src/Link.tsx"]);
    rmSync(join(dir, "src", "Link.tsx"));
    symlinkSync("App.tsx", join(dir, "src", "Link.tsx"));
    ledger.record(["src/Link.tsx"]);
    expect(ledger.restore().restored).toEqual(["src/Link.tsx"]);
    expect(readlinkSync(join(dir, "src", "Link.tsx"))).toBe("Hero.tsx");
    const again = new Ledger(dir);
    again.begin(["src/Link.tsx"]);
    rmSync(join(dir, "src", "Link.tsx"));
    symlinkSync("App.tsx", join(dir, "src", "Link.tsx"));
    again.record(["src/Link.tsx"]);
    rmSync(join(dir, "src", "Link.tsx"));
    symlinkSync("Mine.tsx", join(dir, "src", "Link.tsx")); // the person's own change, after the edit
    expect(again.restore().left.map((l) => l.file)).toEqual(["src/Link.tsx"]);
    expect(readlinkSync(join(dir, "src", "Link.tsx"))).toBe("Mine.tsx");
  });

  it("4. a dangling symlink given as --json is refused before the run, with the other argument checks", () => {
    const dir = app();
    const out = mkdtempSync(join(tmpdir(), "edit-timings-out-"));
    made.push(out);
    symlinkSync(join(out, "nowhere", "t.json"), join(out, "dangling.json"));
    const o = { app: dir, src: "src/Hero.tsx:1:27", json: join(out, "dangling.json") };
    expect(() => checkApp(o)).toThrow(UsageError);
    expect(() => checkApp(o)).toThrow(/^--json .*dangling\.json: /);
  });
});

describe.skipIf(!BUILT || process.platform === "win32")("edit-timings: follow-ups, run for real against a stand-in CLI (#1728)", () => {
  it("1. the CLI dies before its edit wrote anything: the run's earlier edit is put back and reported once, nothing is LEFT, exit 1", async () => {
    const dir = app();
    const r = await runScript(dir, ["--edits", "4", "--prompts", "larger|die"]);
    expect(r.code).toBe(1);
    expect(r.left).toEqual([]);
    expect(r.hero).toBe(HERO);
    expect(r.status).toBe("");
    expect(r.err).not.toContain("LEFT AS IT IS");
    expect(r.err.match(/Put back as it was before this run's edits: src\/Hero\.tsx/g)).toHaveLength(1);
  });
});

// QA of #1769: a symbolic link to a FOLDER on the way to a ledger path. The run must never read the
// file it would write through such a link as the app's, and never write, remove or create anything beyond one.
describe("edit-timings: never through a linked folder (#1728, QA of #1769)", () => {
  const read = (p) => (existsSync(p) ? readFileSync(p, "utf8") : null);
  const CSS = "th { font-weight: 600; }\n";
  /** An app with a tracked folder src/billing holding InvoiceTable.css, and a folder outside it. */
  function setup() {
    const dir = app();
    mkdirSync(join(dir, "src", "billing"));
    writeFileSync(join(dir, "src", "billing", "InvoiceTable.css"), CSS);
    git(dir, "-c", "user.name=T", "-c", "user.email=t@example.com", "add", "-A");
    git(dir, "-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-q", "-m", "billing");
    const outside = mkdtempSync(join(tmpdir(), "edit-timings-outside-"));
    made.push(outside);
    mkdirSync(join(outside, "billing"));
    writeFileSync(join(outside, "billing", "InvoiceTable.css"), "OUTSIDE CSS\n");
    return { dir, outside };
  }
  const linkFolder = (dir, target) => {
    rmSync(join(dir, "src", "billing"), { recursive: true, force: true });
    symlinkSync(target, join(dir, "src", "billing"));
  };

  it("QA's repro: the agent turns src/billing into a link to an outside folder and reports a file in it: named, the outside file untouched", () => {
    const { dir, outside } = setup();
    const ledger = new Ledger(dir);
    ledger.begin(["src/billing/InvoiceTable.css"]);
    linkFolder(dir, join(outside, "billing"));
    ledger.record(["src/billing/InvoiceTable.css"]);
    const done = ledger.restore();
    expect(done.restored).toEqual([]);
    expect(done.removed).toEqual([]);
    expect(done.left).toEqual([{ file: "src/billing/InvoiceTable.css", why: expect.stringMatching(/its folder src\/billing is a symbolic link/) }]);
    expect(done.commands).toEqual([]);
    expect(read(join(outside, "billing", "InvoiceTable.css"))).toBe("OUTSIDE CSS\n");
    expect(lstatSync(join(dir, "src", "billing")).isSymbolicLink()).toBe(true); // the link itself is not the run's to undo either
  });

  it("a linked folder that points inside the app is refused the same way: nothing is written through it", () => {
    const { dir } = setup();
    mkdirSync(join(dir, "src", "other"));
    writeFileSync(join(dir, "src", "other", "InvoiceTable.css"), "the other folder's file\n");
    git(dir, "-c", "user.name=T", "-c", "user.email=t@example.com", "add", "-A");
    git(dir, "-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-q", "-m", "other");
    const ledger = new Ledger(dir);
    ledger.begin(["src/billing/InvoiceTable.css"]);
    linkFolder(dir, "other");
    ledger.record(["src/billing/InvoiceTable.css"]);
    const done = ledger.restore();
    expect(done.restored).toEqual([]);
    expect(done.left.map((l) => l.file)).toEqual(["src/billing/InvoiceTable.css"]);
    expect(read(join(dir, "src", "other", "InvoiceTable.css"))).toBe("the other folder's file\n");
  });

  it("a link swapped in after the edit was recorded (checked again right before writing): named, the outside file untouched", () => {
    const { dir, outside } = setup();
    const ledger = new Ledger(dir);
    ledger.begin(["src/billing/InvoiceTable.css"]);
    appendFileSync(join(dir, "src", "billing", "InvoiceTable.css"), "/* by the agent */\n");
    ledger.record(["src/billing/InvoiceTable.css"]);
    // The outside file holds exactly what the run's edit left, so a check of the content alone would write.
    writeFileSync(join(outside, "billing", "InvoiceTable.css"), `${CSS}/* by the agent */\n`);
    linkFolder(dir, join(outside, "billing"));
    const done = ledger.restore();
    expect(done.restored).toEqual([]);
    expect(done.left.map((l) => l.file)).toEqual(["src/billing/InvoiceTable.css"]);
    expect(read(join(outside, "billing", "InvoiceTable.css"))).toBe(`${CSS}/* by the agent */\n`);
  });

  it("a file the edit created under a linked folder is not removed through it, and an unanswered edit's file there is not read as the app's", () => {
    const { dir, outside } = setup();
    const ledger = new Ledger(dir);
    ledger.begin(["src/billing/InvoiceTable.css"]);
    writeFileSync(join(dir, "src", "billing", "New.css"), "made by the agent\n");
    ledger.record(["src/billing/New.css"]);
    writeFileSync(join(outside, "billing", "New.css"), "made by the agent\n"); // same content outside
    linkFolder(dir, join(outside, "billing"));
    ledger.begin(["src/billing/InvoiceTable.css"]); // and an edit that never answers
    const done = ledger.restore();
    expect(done.removed).toEqual([]);
    expect(done.left.map((l) => l.file).sort()).toEqual(["src/billing/InvoiceTable.css", "src/billing/New.css"]);
    expect(read(join(outside, "billing", "New.css"))).toBe("made by the agent\n");
    expect(read(join(outside, "billing", "InvoiceTable.css"))).toBe("OUTSIDE CSS\n");
  });

  it("a path with .. reported by the agent is named and never touched", () => {
    const { dir, outside } = setup();
    const target = join(outside, "billing", "InvoiceTable.css");
    const ledger = new Ledger(dir);
    ledger.begin(["src/Hero.tsx"]);
    writeFileSync(target, "changed by the agent\n");
    ledger.record([relative(dir, target), `src/../${relative(dir, target)}`]);
    const done = ledger.restore();
    expect(done.restored).toEqual([]);
    expect(done.left.map((l) => l.file)).toEqual([relative(dir, target), `src/../${relative(dir, target)}`]);
    for (const l of done.left) expect(l.why).toMatch(/outside the app/);
    expect(read(target)).toBe("changed by the agent\n");
  });

  it("a folder the edit deleted is made again, one level at a time, to put its file back; never through a link that appears in its place", () => {
    const { dir, outside } = setup();
    const ledger = new Ledger(dir);
    ledger.begin(["src/billing/InvoiceTable.css"]);
    rmSync(join(dir, "src", "billing"), { recursive: true });
    ledger.record(["src/billing/InvoiceTable.css"]);
    expect(ledger.restore().restored).toEqual(["src/billing/InvoiceTable.css"]);
    expect(read(join(dir, "src", "billing", "InvoiceTable.css"))).toBe(CSS);
    expect(git(dir, "status", "--porcelain").trim()).toBe("");
    const again = new Ledger(dir);
    again.begin(["src/billing/InvoiceTable.css"]);
    rmSync(join(dir, "src", "billing"), { recursive: true });
    again.record(["src/billing/InvoiceTable.css"]);
    symlinkSync(join(outside, "billing"), join(dir, "src", "billing")); // where the folder was, before the restore
    expect(again.restore().left.map((l) => l.file)).toEqual(["src/billing/InvoiceTable.css"]);
    expect(read(join(outside, "billing", "InvoiceTable.css"))).toBe("OUTSIDE CSS\n");
  });
});

describe.skipIf(!BUILT || process.platform === "win32")("edit-timings: never through a linked folder, run for real (#1728)", () => {
  it("QA's repro end to end: the stand-in turns src into a link to an outside folder; exit 0, the outside file untouched, the file named", async () => {
    const dir = app();
    const outside = mkdtempSync(join(tmpdir(), "edit-timings-outside-"));
    made.push(outside);
    writeFileSync(join(outside, "Hero.tsx"), "OUTSIDE\n");
    const r = await runScript(dir, ["--edits", "1", "--prompts", `link:${outside}`]);
    expect(r.code).toBe(0);
    expect(r.left).toEqual([]);
    expect(readFileSync(join(outside, "Hero.tsx"), "utf8")).toBe("OUTSIDE\n");
    expect(r.err).toMatch(/LEFT AS IT IS: src\/Hero\.tsx: its folder src is a symbolic link/);
    expect(r.err).not.toContain("Put back");
  });
});
