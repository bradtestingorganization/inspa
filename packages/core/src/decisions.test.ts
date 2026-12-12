import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DecisionSchema } from "@inspa/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { foldText, listDecisions, searchDecisions } from "./decisions.js";
import { parseIntent, formatIntent, readIntent, writeIntent } from "./draft-intent.js";
import { recordDraftAsked, recordDraftPick, recordDraftStage } from "./draft-record.js";
import { createExploreDraft, writePickIntent } from "./explore-drafts.js";

// Every git process listDecisions spawns, by its subcommand (#1304): the flow-level test proves "nothing moved, nothing
// re-read" by what ran (no `ls-tree`, no `cat-file`), not by comparing two millisecond timings on a shared runner.
// A `git` first on PATH that logs its subcommand, then runs the real one. Not vi.mock("node:child_process"): the
// `packages` project shares one module registry per worker (`isolate: false`), so when an earlier file in the same
// worker has loaded decisions.ts with the real spawn, the mock never reaches it (CI counted 0 ls-tree on #1316).
function gitSpy() {
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const dir = mkdtempSync(path.join(tmpdir(), "inspa-decisions-git-"));
  const log = path.join(dir, "log");
  writeFileSync(log, "");
  writeFileSync(path.join(dir, "git"), `#!/bin/sh\nprintf '%s\\n' "$1" >> '${log}'\nexec '${real}' "$@"\n`, { mode: 0o755 });
  return {
    /** Runs `work` with the logging git first on PATH (listDecisions spawns git with this process's env). */
    async run<T>(work: () => Promise<T>): Promise<T> {
      const before = process.env.PATH;
      process.env.PATH = `${dir}${path.delimiter}${before ?? ""}`;
      try {
        return await work();
      } finally {
        if (before === undefined) delete process.env.PATH;
        else process.env.PATH = before;
      }
    },
    /** The subcommands run since the last take, in order. */
    take(): string[] {
      const ran = readFileSync(log, "utf8").split("\n").filter(Boolean);
      writeFileSync(log, "");
      return ran;
    },
    dispose: () => rmSync(dir, { recursive: true, force: true }),
  };
}

type Timed = { result: Awaited<ReturnType<typeof listDecisions>>; cpu: number; wall: number };
/** Runs `work` and returns what it gave, the CPU time (user + system) and the wall time it took, in ms. */
async function timed(work: () => ReturnType<typeof listDecisions>): Promise<Timed> {
  const wall = performance.now();
  const cpu = process.cpuUsage();
  const result = await work();
  const used = process.cpuUsage(cpu);
  return { result, cpu: (used.user + used.system) / 1000, wall: performance.now() - wall };
}
const best = (runs: Timed[], key: "cpu" | "wall") => Math.round(Math.min(...runs.map((r) => r[key])) * 10) / 10;

const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();

let root: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-decisions-"));
  sh(root, "init", "-q", "-b", "main");
  sh(root, "config", "user.email", "dee@example.test");
  sh(root, "config", "user.name", "Dee Signer");
  writeFileSync(path.join(root, "README.md"), "app\n");
  sh(root, "add", "-A");
  sh(root, "commit", "-q", "-m", "init");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** A screen draft with takes A to C, picked, as `pickTake` leaves it. */
function draftPick(
  name: string,
  opts: {
    asked: string;
    letter: string;
    why?: string;
    rejected?: Record<string, string>;
    at?: string;
    criteria?: string[];
    votes?: { letter: string; who?: string; reason?: string }[];
    step?: { n: number; session?: string };
  },
) {
  recordDraftAsked(root, name, {
    prompt: opts.asked,
    by: "Maya, with Claude Code",
    takes: [
      { letter: "A", summary: "stat-first, two cards" },
      { letter: "B", summary: "big preview, one button" },
      { letter: "C", summary: "split layout" },
    ],
  });
  recordDraftPick(root, name, opts.letter, {
    ...(opts.why ? { why: opts.why } : {}),
    ...(opts.rejected ? { rejected: opts.rejected } : {}),
    ...(opts.at ? { at: opts.at } : {}),
    ...(opts.criteria ? { criteria: opts.criteria } : {}),
    ...(opts.votes ? { votes: opts.votes } : {}),
    ...(opts.step ? { step: opts.step } : {}),
  });
}

/** A flow-level pick on session `s1`: losers A and C kept as explore drafts beside /invoices, B won. */
async function flowPick(at: string) {
  const parent = { route: "/invoices", file: "src/pages/Invoices.tsx" };
  const a = await createExploreDraft(root, "s1", {
    name: "overdue-a",
    parent,
    fidelity: "real",
    intent: { asked: "Make overdue rows louder" },
    files: { "src/InvoiceTable.tsx": "export const A = 1;\n" },
    rejected: {
      pick: "overdue",
      option: "A",
      won: "B",
      reasons: ["pill only is too quiet"],
      votes: 1,
      criteria: ["scannability"],
      metrics: { onSystem: 0.94, contrastIssues: 1 },
    },
  });
  const c = await createExploreDraft(root, "s1", {
    name: "overdue-c",
    parent,
    fidelity: "real",
    intent: { asked: "Make overdue rows louder" },
    files: { "src/InvoiceTable.tsx": "export const C = 1;\n" },
    rejected: { pick: "overdue", option: "C", won: "B", reasons: ["grouping costs 2.8 KB"], votes: 0, criteria: ["scannability"] },
  });
  await writePickIntent(
    root,
    "s1",
    "overdue",
    parseIntent(
      [
        "---",
        "draft: overdue",
        "status: picked B",
        "by: Sam, with Codex",
        "criteria: [scannability, fewer clicks]",
        `picked-at: ${at}`,
        "---",
        "## Asked",
        '"Make overdue rows louder"',
        "## Takes",
        `A  pill only     # rejected: pill only is too quiet · explore/${a.id}`,
        "B  tinted row    # picked, scans fastest",
        `C  grouped       # rejected: grouping costs 2.8 KB · explore/${c.id}`,
        "## Votes",
        "B  Maya  # scans fastest at a glance",
        "B  Sam",
        "A  Priya  # calmer",
        "",
      ].join("\n"),
    ),
  );
}

describe("the intent format carries criteria, votes and when (#657)", () => {
  it("reads and writes them, keeping the rest of the file", () => {
    draftPick("welcome", {
      asked: "Calm first screen",
      letter: "B",
      why: "3 votes to 1",
      at: "2026-11-20T10:00:00.000Z",
      criteria: ["calm", "works on phone"],
      votes: [{ letter: "B", who: "Maya", reason: "one clear action" }, { letter: "A" }],
    });
    const r = readIntent(root, "welcome")!;
    expect(r.criteria).toEqual(["calm", "works on phone"]);
    expect(r.pickedAt).toBe("2026-11-20T10:00:00.000Z");
    expect(r.votes).toEqual([{ letter: "B", who: "Maya", reason: "one clear action" }, { letter: "A" }]);
    expect(r.source).toContain("criteria: [calm, works on phone]\npicked-at: 2026-11-20T10:00:00.000Z\n");
    expect(r.source).toContain("## Votes\nB  Maya  # one clear action\nA\n");
    // Round trip: nothing changes, byte for byte.
    expect(formatIntent(r)).toBe(r.source);
    // A hand-written comment in Votes survives another vote.
    const hand = parseIntent(r.source!.replace("## Votes\n", "## Votes\n<!-- from the review -->\n"));
    const more = formatIntent({ ...hand, votes: [...(hand.votes ?? []), { letter: "C", who: "Sam" }] });
    expect(more).toContain("## Votes\n<!-- from the review -->\nB  Maya  # one clear action\nA\nC  Sam\n");
  });

  it("reads and writes the pick's History step and design, keeping a hand-written comment", () => {
    draftPick("welcome", { asked: "Calm first screen", letter: "B", at: "2026-11-20T10:00:00.000Z", step: { n: 4, session: "invoices-polish-mi3k-a1b2c3" } });
    const r = readIntent(root, "welcome")!;
    expect(r.pickedStep).toBe(4);
    expect(r.pickedSession).toBe("invoices-polish-mi3k-a1b2c3");
    expect(r.source).toContain("picked-at: 2026-11-20T10:00:00.000Z\npicked-step: 4\npicked-session: invoices-polish-mi3k-a1b2c3\n");
    expect(formatIntent(r)).toBe(r.source);
    // A comment on the line is kept when the step changes; the rest of the file is byte for byte.
    const hand = parseIntent(r.source!.replace("picked-step: 4\n", "picked-step: 4   # the step in History\n"));
    expect(hand.pickedStep).toBe(4);
    expect(formatIntent(hand)).toBe(hand.source);
    expect(formatIntent({ ...hand, pickedStep: 7 })).toBe(hand.source!.replace("picked-step: 4   #", "picked-step: 7   #"));
    // A value that is not a step number is left out of the record and kept in the file.
    const odd = parseIntent(r.source!.replace("picked-step: 4", "picked-step: soon"));
    expect(odd.pickedStep).toBeUndefined();
    expect(formatIntent(odd)).toBe(odd.source);
    expect(() => recordDraftPick(root, "welcome", "B", { step: { n: -1 } })).toThrow(/step number/);
    expect(() => recordDraftPick(root, "welcome", "B", { step: { n: 2, session: "a b" } })).toThrow(/session id/);
  });

  it("leaves a record with none of them as it was", () => {
    const text = "---\ndraft: x\nstatus: picked A\n---\n## Takes\nA  one   # picked\n";
    const r = parseIntent(text);
    expect(r.criteria).toBeUndefined();
    expect(r.votes).toBeUndefined();
    expect(formatIntent(r)).toBe(text);
  });
});

describe("listDecisions (#657)", () => {
  it("lists drafts' picks and flow-level picks, each with its losers and where they live", async () => {
    draftPick("welcome", { asked: "Calm first screen", letter: "B", why: "one clear action", rejected: { A: "too busy", C: "weak on phone" }, at: ago(1) });
    draftPick("settings", { asked: "Settings page, grouped", letter: "A", why: "fewer clicks", at: ago(2) });
    recordDraftAsked(root, "unpicked", { prompt: "Not picked yet", takes: [{ letter: "A", summary: "one" }] });
    await flowPick(ago(3));

    const all = await listDecisions(root);
    expect(all.map((d) => d.id)).toEqual(["draft:welcome", "draft:settings", "pick:s1:overdue"]);
    for (const d of all) expect(() => DecisionSchema.parse(d)).not.toThrow();

    const welcome = all[0]!;
    expect(welcome).toMatchObject({
      kind: "draft",
      who: { person: "Maya", agent: "Claude Code" },
      about: { screen: "welcome" },
      asked: "Calm first screen",
      chosen: { letter: "B", summary: "big preview, one button", why: "one clear action" },
      links: { draft: "welcome" },
    });
    expect(welcome.losers).toEqual([
      { letter: "A", summary: "stat-first, two cards", reasons: ["too busy"], lives: { kind: "draft", draft: "welcome", letter: "A" } },
      { letter: "C", summary: "split layout", reasons: ["weak on phone"], lives: { kind: "draft", draft: "welcome", letter: "C" } },
    ]);

    const flow = all[2]!;
    expect(flow).toMatchObject({
      kind: "flow",
      name: "overdue",
      who: { person: "Sam", agent: "Codex" },
      about: { screen: "/invoices" },
      chosen: { letter: "B", summary: "tinted row", why: "scans fastest" },
      criteria: ["scannability", "fewer clicks"],
      votes: [
        { letter: "B", who: "Maya", reason: "scans fastest at a glance" },
        { letter: "B", who: "Sam" },
        { letter: "A", who: "Priya", reason: "calmer" },
      ],
    });
    expect(flow.losers).toEqual([
      {
        letter: "A",
        summary: "pill only",
        reasons: ["pill only is too quiet"],
        lives: { kind: "explore-draft", id: "overdue-a", session: "s1" },
        metrics: { onSystem: 0.94, contrastIssues: 1 },
      },
      { letter: "C", summary: "grouped", reasons: ["grouping costs 2.8 KB"], lives: { kind: "explore-draft", id: "overdue-c", session: "s1" } },
    ]);
  });

  it("builds the index without changing anything git sees", async () => {
    draftPick("welcome", { asked: "Calm first screen", letter: "B" });
    sh(root, "add", "-A");
    sh(root, "commit", "-q", "-m", "drafts");
    await flowPick(ago(1));
    const before = sh(root, "status", "--porcelain");
    const refs = sh(root, "for-each-ref");
    expect(before).toBe("");
    await listDecisions(root);
    await listDecisions(root, { session: "s1" });
    expect(sh(root, "status", "--porcelain")).toBe(before);
    expect(sh(root, "for-each-ref")).toBe(refs);
  });

  it("reads a mix whose takes all link to explore drafts (#1073): the why leaves the link out, the unused option loses", async () => {
    const files = { "src/InvoiceTable.tsx": "export const X = 1;\n" };
    const won = "header from A, table from C";
    for (const l of ["a", "b", "c"]) {
      await createExploreDraft(root, "s1", {
        name: `overdue-${l}`,
        fidelity: "real",
        intent: { asked: "Make overdue rows louder" },
        files,
        rejected: { pick: "overdue", option: l.toUpperCase(), won, reasons: l === "b" ? ["too loud"] : [] },
      });
    }
    await writePickIntent(
      root,
      "s1",
      "overdue",
      parseIntent(
        [
          "---",
          "draft: overdue",
          "status: picked mix",
          "---",
          "## Asked",
          '"Make overdue rows louder"',
          "## Takes",
          `A  pill only     # picked: ${won}, calmer · explore/overdue-a`,
          "B  tinted row    # rejected: too loud · explore/overdue-b",
          `C  grouped       # picked: ${won}, calmer · explore/overdue-c`,
          "",
        ].join("\n"),
      ),
    );
    const [mix] = await listDecisions(root, { session: "s1" });
    expect(() => DecisionSchema.parse(mix)).not.toThrow();
    expect(mix).toMatchObject({
      chosen: { letter: "mix", summary: "pill only + grouped", why: `${won}, calmer` },
      mixed: [
        { letter: "A", summary: "pill only" },
        { letter: "C", summary: "grouped" },
      ],
    });
    expect(mix!.losers).toEqual([
      { letter: "B", summary: "tinted row", reasons: ["too loud"], lives: { kind: "explore-draft", id: "overdue-b", session: "s1" } },
    ]);
  });

  it("narrows flow-level picks to one session", async () => {
    await flowPick(ago(1));
    expect((await listDecisions(root, { session: "s1" })).map((d) => d.id)).toEqual(["pick:s1:overdue"]);
    expect(await listDecisions(root, { session: "s2" })).toEqual([]);
  });

  it("refreshes when an intent.md changes or the explore ref moves", async () => {
    draftPick("welcome", { asked: "Calm first screen", letter: "B", at: ago(1) });
    expect((await listDecisions(root)).map((d) => d.chosen.letter)).toEqual(["B"]);
    recordDraftPick(root, "welcome", "C", { why: "works on phone", at: ago(0) });
    expect((await listDecisions(root)).map((d) => d.chosen.letter)).toEqual(["C"]);
    await flowPick(ago(2));
    expect((await listDecisions(root)).map((d) => d.id)).toEqual(["draft:welcome", "pick:s1:overdue"]);
    rmSync(path.join(root, "inspa", "drafts", "welcome"), { recursive: true });
    expect((await listDecisions(root)).map((d) => d.id)).toEqual(["pick:s1:overdue"]);
  });

  it("links each pick to the History step it made, in its design", async () => {
    draftPick("welcome", { asked: "Calm first screen", letter: "B", at: ago(1), step: { n: 3, session: "calm-mi3k-a1b2c3" } });
    draftPick("settings", { asked: "Settings, grouped", letter: "A", at: ago(2) });
    await flowPick(ago(3));
    // The flow pick's record on the explore ref, stamped as keepRejectedOptions stamps it: the design is the ref's.
    const kept = sh(root, "show", "refs/inspa/explore/s1:_picks/overdue/intent.md");
    await writePickIntent(root, "s1", "overdue", parseIntent(`${kept.replace(/^(picked-at: .*)$/m, "$1\npicked-step: 5")}\n`));
    const byId = new Map((await listDecisions(root)).map((d) => [d.id, d.links]));
    expect(byId.get("draft:welcome")).toEqual({ draft: "welcome", step: 3, session: "calm-mi3k-a1b2c3" });
    expect(byId.get("draft:settings")).toEqual({ draft: "settings" }); // picked with no design open: no step
    expect(byId.get("pick:s1:overdue")).toEqual({ step: 5, session: "s1" });
  });

  it("keeps a draft's pick once it is promoted and handed off (#564: the status moves past the pick)", async () => {
    draftPick("welcome", { asked: "Calm first screen", letter: "B", why: "one clear action", at: ago(1) });
    recordDraftStage(root, "welcome", "proposal");
    expect(readIntent(root, "welcome")!.status).toBe("proposal");
    const promoted = await listDecisions(root);
    expect(promoted.map((d) => d.id)).toEqual(["draft:welcome"]);
    expect(promoted[0]!.chosen).toEqual({ letter: "B", summary: "big preview, one button", why: "one clear action" });
    recordDraftStage(root, "welcome", "handed-off");
    expect((await listDecisions(root))[0]!.chosen).toEqual({ letter: "B", summary: "big preview, one button", why: "one clear action" });
    // A promoted draft that was never picked is still no decision.
    recordDraftAsked(root, "unpicked", { prompt: "Not picked yet", takes: [{ letter: "A", summary: "one" }] });
    recordDraftStage(root, "unpicked", "proposal");
    expect((await listDecisions(root)).map((d) => d.id)).toEqual(["draft:welcome"]);
  });

  it("a promoted pick keeps its losers, their reasons, the criteria and the votes (#857)", async () => {
    draftPick("welcome", {
      asked: "Calm first screen",
      letter: "B",
      why: "one clear action",
      rejected: { A: "too busy; weak on phone", C: "split feels cramped" },
      criteria: ["calm", "one action"],
      votes: [{ letter: "B", who: "Ana", reason: "clearer" }],
      at: ago(1),
    });
    const picked = await listDecisions(root);
    recordDraftStage(root, "welcome", "proposal");
    expect(readIntent(root, "welcome")!.status).toBe("proposal");
    const promoted = await listDecisions(root);
    // Nothing about the pick changes when the draft moves on: the same decision, losers and reasons included.
    expect(promoted).toEqual(picked);
    const [d] = promoted;
    expect(d!.losers.map((l) => [l.letter, l.reasons])).toEqual([
      ["A", ["too busy", "weak on phone"]],
      ["C", ["split feels cramped"]],
    ]);
    expect(d!.criteria).toEqual(["calm", "one action"]);
    expect(d!.votes).toEqual([{ letter: "B", who: "Ana", reason: "clearer" }]);
    expect(searchDecisions(promoted, { q: "cramped" }).map((x) => x.id)).toEqual(["draft:welcome"]);
    recordDraftStage(root, "welcome", "handed-off");
    expect(await listDecisions(root)).toEqual(picked);
  });

  it("a promoted mix keeps every take it used, and the rest as losers (#857)", async () => {
    writeIntent(root, "billing", {
      draft: "billing",
      status: "picked mix",
      asked: "Billing, calmer",
      references: [],
      takes: [
        { letter: "A", summary: "header strip", note: "picked: header from A, table from C, calmer" },
        { letter: "B", summary: "cards per plan", note: "rejected: too loud" },
        { letter: "C", summary: "plain table", note: "picked: header from A, table from C, calmer" },
      ],
      offSystem: [],
    });
    const picked = await listDecisions(root);
    expect(picked[0]!.chosen.letter).toBe("mix");
    recordDraftStage(root, "billing", "proposal");
    const [d] = await listDecisions(root);
    expect(d!.chosen).toEqual(picked[0]!.chosen);
    expect(d!.mixed).toEqual([
      { letter: "A", summary: "header strip" },
      { letter: "C", summary: "plain table" },
    ]);
    expect(d!.losers.map((l) => [l.letter, l.reasons])).toEqual([["B", ["too loud"]]]);
  });

  it("names the component a proposal's pick was about", async () => {
    draftPick("stat-card-dense", { asked: "Denser stat card", letter: "A" });
    writeFileSync(path.join(root, "inspa", "drafts", "stat-card-dense", "StatCardDense.json"), "{}\n");
    const [d] = await listDecisions(root);
    expect(d!.about).toEqual({ component: "StatCardDense" });
  });

  it("builds 200 picks in under 100 ms, and re-parses none when nothing changed", async () => {
    for (let i = 0; i < 200; i++) {
      const dir = path.join(root, "inspa", "drafts", `screen-${i}`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        path.join(dir, "intent.md"),
        `---\ndraft: screen-${i}\nstatus: picked B\nby: Maya, with Claude Code\ncriteria: [scannability]\npicked-at: ${ago(i % 30)}\n---\n## Asked\n"Screen ${i}, calmer"\n## Takes\nA  first   # rejected: too busy\nB  second  # picked, reason ${i}\nC  third   # rejected\n## Votes\nB  Maya  # scans fastest\n`,
      );
    }
    await listDecisions(root); // warm the module, not the cache: each of `roots` is a new root
    // Three copies, one root each: the cache is per root, so each is a cold build. CPU time, best of 3, as the
    // flow-level test below (#322, #755): one wall-time sample on a loaded runner measures the scheduler.
    const roots: string[] = [];
    try {
      for (let r = 0; r < 3; r++) {
        const fresh = mkdtempSync(path.join(tmpdir(), "inspa-decisions-200-"));
        roots.push(fresh);
        sh(fresh, "init", "-q");
        execFileSync("cp", ["-r", path.join(root, "inspa"), fresh]);
      }
      const cold: Timed[] = [];
      for (const fresh of roots) {
        const run = await timed(() => listDecisions(fresh));
        cold.push(run);
        expect(run.result).toHaveLength(200);
      }
      const index = cold[0]!.result;
      const warm: Timed[] = [];
      for (let r = 0; r < 3; r++) warm.push(await timed(() => listDecisions(roots[0]!)));
      console.log(
        `decisions, 200 draft picks: cold cpu ${best(cold, "cpu")} ms (wall ${best(cold, "wall")}), warm cpu ${best(warm, "cpu")} ms (wall ${best(warm, "wall")})`,
      );
      expect(best(cold, "cpu")).toBeLessThan(100);
      // Nothing changed, so nothing is parsed again: every pick is the very object the cold build made (a re-parse
      // makes new ones). Counted, not timed (#1304): "warm CPU under cold + 5 ms" read 65.4 against 63.2 on a hosted
      // runner, where the few ms a warm call still spends (two git spawns) are as noisy as the gap it measured.
      const built = new Set(index);
      expect(warm.every((w) => w.result.length === 200 && w.result.every((d) => built.has(d)))).toBe(true);
      // A search stays well under SY-6's 50 ms per key.
      const t = performance.now();
      expect(searchDecisions(index, { q: "reason 17" }).map((d) => d.name)).toContain("screen-17");
      expect(performance.now() - t).toBeLessThan(50);
    } finally {
      for (const fresh of roots) rmSync(fresh, { recursive: true, force: true });
    }
  });

  it("builds 200 flow-level picks from the explore ref in under 100 ms, and re-reads nothing when nothing moved", async () => {
    // One real loser, cloned 400 times (two per pick), so every record is what createExploreDraft writes.
    await flowPick(ago(1));
    const tip = sh(root, "rev-parse", "refs/inspa/explore/s1");
    const a = sh(root, "ls-tree", "--name-only", tip)
      .split("\n")
      .find((n) => n.startsWith("overdue-a"))!;
    const loser = JSON.parse(sh(root, "show", `${tip}:${a}/explore.json`)) as Record<string, unknown> & { rejected: Record<string, unknown> };
    const files: Array<[string, string]> = [];
    for (let i = 0; i < 200; i++) {
      const name = `flow-${i}`;
      for (const l of ["a", "c"]) {
        const id = `${name}-${l}`;
        const rec = { ...loser, id, rejected: { ...loser.rejected, pick: name, option: l.toUpperCase(), reasons: [`too loud ${i}`] } };
        files.push([`${id}/explore.json`, `${JSON.stringify(rec, null, 2)}\n`]);
        files.push([`${id}/src/InvoiceTable.tsx`, `export const T${i} = 1;\n`]);
      }
      files.push([
        `_picks/${name}/intent.md`,
        `---\ndraft: ${name}\nstatus: picked B\nby: Sam, with Codex\ncriteria: [scannability]\npicked-at: ${ago(i % 30)}\npicked-step: ${i + 1}\n---\n## Asked\n"Flow ${i}, louder"\n## Takes\nA  pill   # rejected: too loud ${i} · explore/${name}-a\nB  tint   # picked, reason ${i}\nC  group  # rejected · explore/${name}-c\n## Votes\nB  Maya  # scans fastest\n`,
      ]);
    }
    let stream = "commit refs/inspa/explore/s1\ncommitter Dee <dee@example.test> 1764400000 +0000\ndata 5\nkept\n";
    for (const [p, text] of files) stream += `M 100644 inline ${p}\ndata ${Buffer.byteLength(text)}\n${text}\n`;
    // Three copies of the ref, one root each: the cache is per root, so each is a cold build.
    const roots: string[] = [];
    const spy = gitSpy();
    try {
      for (let r = 0; r < 3; r++) {
        const fresh = mkdtempSync(path.join(tmpdir(), "inspa-decisions-flow-200-"));
        roots.push(fresh);
        sh(fresh, "init", "-q");
        execFileSync("git", ["fast-import", "--quiet"], { cwd: fresh, input: stream });
      }
      await listDecisions(root); // warm the module, not the cache: each of `roots` is a new root
      // CPU time, best of 3, not one wall-time sample (#322): on a loaded CI machine the cold build took 108 ms
      // against 100 in five merge checks in one hour (17:00 to 18:00, 29 Nov), while it takes 70 to 80 ms idle;
      // under 12 busy loops on 4 cores one wall-time sample read 318 and 460 ms. Wall time there measures the
      // scheduler. This guards against the build doing more work (a git process or a parse per pick, not one
      // ls-tree and one cat-file --batch for the whole ref). process.cpuUsage() is this process's (vitest's
      // default `forks` pool, as in runtime-source.test.ts); the few ms git itself spends in its own processes
      // are not counted.
      const cold: Timed[] = [];
      for (const fresh of roots) {
        const run = await timed(() => spy.run(() => listDecisions(fresh)));
        cold.push(run);
        expect(run.result).toHaveLength(200);
      }
      // A cold build reads the ref: one ls-tree and one cat-file --batch per root (and the spy is wired).
      const coldGit = spy.take();
      expect(coldGit.filter((c) => c === "ls-tree")).toHaveLength(3);
      expect(coldGit.filter((c) => c === "cat-file")).toHaveLength(3);
      const index = cold[0]!.result;
      expect(index.every((d) => d.kind === "flow" && d.losers.length === 2 && d.losers.every((l) => l.lives.kind === "explore-draft"))).toBe(true);
      expect(index.find((d) => d.name === "flow-17")?.links).toEqual({ step: 18, session: "s1" });
      const warm: Timed[] = [];
      for (let r = 0; r < 3; r++) warm.push(await timed(() => spy.run(() => listDecisions(roots[0]!))));
      const warmGit = spy.take();
      console.log(
        `decisions, 200 flow picks: cold cpu ${best(cold, "cpu")} ms (wall ${best(cold, "wall")}), warm cpu ${best(warm, "cpu")} ms (wall ${best(warm, "wall")})`,
      );
      expect(best(cold, "cpu")).toBeLessThan(100);
      // The tip didn't move, so the ref isn't read again: each warm call only asks where the ref points, and every
      // pick is the very object the cold build made. Counted, not timed (#1304): "warm CPU under cold + 5 ms" read
      // 65.4 against 63.2 on a hosted runner, where the warm call's two git spawns are as noisy as the gap it measured.
      expect(warmGit).toEqual(Array.from({ length: 3 }, () => ["rev-parse", "for-each-ref"]).flat());
      const built = new Set(index);
      expect(warm.every((w) => w.result.length === 200 && w.result.every((d) => built.has(d)))).toBe(true);
      const t = performance.now();
      expect(searchDecisions(index, { q: "loud 17" }).map((d) => d.name)).toContain("flow-17"); // "17" is a prefix of 170 to 179 too
      expect(performance.now() - t).toBeLessThan(50);
      for (const fresh of roots) expect(sh(fresh, "status", "--porcelain")).toBe("");
    } finally {
      for (const fresh of roots) rmSync(fresh, { recursive: true, force: true });
      spy.dispose();
    }
  });
});

describe("searchDecisions (#657)", () => {
  it("finds a pick by a word from its reason, first, and narrows by screen or component", async () => {
    draftPick("welcome", { asked: "Calm first screen", letter: "B", why: "one clear action", rejected: { A: "too busy" }, at: ago(1) });
    draftPick("settings", { asked: "Settings page, grouped", letter: "A", why: "fewer clicks", at: ago(2) });
    await flowPick(ago(3));
    const index = await listDecisions(root);
    expect(searchDecisions(index, { q: "busy" }).map((d) => d.id)).toEqual(["draft:welcome"]);
    expect(searchDecisions(index, { q: "fewer clicks" }).map((d) => d.id)).toEqual(["draft:settings", "pick:s1:overdue"]);
    expect(searchDecisions(index, { q: "glance" }).map((d) => d.id)).toEqual(["pick:s1:overdue"]); // a vote's reason
    expect(searchDecisions(index, { q: "scannab" }).map((d) => d.id)).toEqual(["pick:s1:overdue"]); // a criterion
    expect(searchDecisions(index, { q: "quiet" }).map((d) => d.id)).toEqual(["pick:s1:overdue"]); // a loser's reason
    expect(searchDecisions(index, { screen: "/invoices" }).map((d) => d.id)).toEqual(["pick:s1:overdue"]);
    expect(searchDecisions(index, { screen: "welcome", q: "clicks" })).toEqual([]);
    expect(searchDecisions(index, { component: "StatusPill" })).toEqual([]);
    expect(searchDecisions(index).map((d) => d.id)).toEqual(["draft:welcome", "draft:settings", "pick:s1:overdue"]);
  });

  it("ignores case and accents", async () => {
    draftPick("cafe", { asked: "Café menu", letter: "A", why: "Élégant and quiet", at: ago(1) });
    const index = await listDecisions(root);
    expect(foldText("Élégant Café")).toBe("elegant cafe");
    expect(searchDecisions(index, { q: "ELEGANT" }).map((d) => d.id)).toEqual(["draft:cafe"]);
    expect(searchDecisions(index, { q: "café" }).map((d) => d.id)).toEqual(["draft:cafe"]);
    expect(searchDecisions(index, { q: "cafe" }).map((d) => d.id)).toEqual(["draft:cafe"]);
  });

  it("finds a pick made 8 days ago by a word from its reason (gate 7)", async () => {
    draftPick("invoices", { asked: "Overdue invoices louder", letter: "B", why: "the tint reads at arm's length", at: ago(8) });
    for (let i = 0; i < 5; i++) draftPick(`recent-${i}`, { asked: `Recent ${i}`, letter: "A", why: "fine", at: ago(0) });
    const index = await listDecisions(root);
    const [hit] = searchDecisions(index, { q: "tint" });
    expect(hit?.id).toBe("draft:invoices");
    expect(Date.now() - Date.parse(hit!.when!)).toBeGreaterThan(8 * DAY - 60_000);
  });
});
