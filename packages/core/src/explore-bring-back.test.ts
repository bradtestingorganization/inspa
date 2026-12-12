// DX-9 (#1537): bring back an option you didn't pick, pick it instead, and undo each in one step (Decisions › Losing
// options; PF-Explore Decide). Over a real git repo: the explore ref changes, the working tree never does.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listDecisions } from "./decisions.js";
import {
  applyExploreStep,
  createExploreDraft,
  deleteExploreDraft,
  listExploreDrafts,
  pickExploreDraft,
  planBringBack,
  planPickInstead,
  readExplorePickTrail,
  readPickIntent,
  reconcileExploreSteps,
} from "./explore-drafts.js";
import { checkpoint, createSession, redo, undo, type Session } from "./session/session.js";

const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

let dir: string;
let root: string;
let s: Session;

const write = (f: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
  writeFileSync(path.join(root, f), text);
};
const clean = () => ({ status: sh(root, "status", "--porcelain", "--untracked-files=all"), head: sh(root, "rev-parse", "HEAD") });

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "inspa-bring-back-"));
  root = path.join(dir, "work");
  execFileSync("git", ["init", "--quiet", "-b", "main", root]);
  sh(root, "config", "user.email", "designer@example.com");
  sh(root, "config", "user.name", "Dee Signer");
  sh(root, "config", "commit.gpgsign", "false");
  write(".gitignore", ".inspa/\n");
  write("src/pages/Plans.tsx", "export default function Plans() { return <main>Plans</main>; }\n");
  sh(root, "add", ".");
  sh(root, "commit", "--quiet", "-m", "init");
  s = await createSession(root, { name: "Plans" });
  const parent = { route: "/plans", file: "src/pages/Plans.tsx" };
  for (const [name, take] of [
    ["plans-a", "A"],
    ["plans-b", "B"],
    ["plans-c", "C"],
  ] as const)
    await createExploreDraft(root, s.id, {
      name,
      parent,
      intent: { asked: `Plans: take ${take}` },
      files: { [`${take}.tsx`]: `export default function P() { return <main>${take}</main>; }\n` },
    });
  await pickExploreDraft(root, s.id, {
    name: "plans",
    winner: "plans-a",
    losers: ["plans-b", "plans-c"],
    why: "calmest",
    reasons: { "plans-b": ["too busy"] },
  });
  await checkpoint(s, { kind: "pick", prompt: "Picked A · plans" });
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Do a planned step as the API does: the History step first, then the explore ref change noted against it. */
async function step(plan: { files: Record<string, string> }, prompt: string) {
  const cp = await checkpoint(s, { kind: "pick", prompt });
  await applyExploreStep(root, s.id, cp.at, plan.files);
}
const state = async () =>
  Object.fromEntries((await listExploreDrafts(root, s.id)).map((r) => [r.id, r.rejected ? `rejected (${r.rejected.won ?? "?"} won)` : "candidate"]));

describe("bring back, pick instead, one undo each (DX-9)", () => {
  it("brings B back as a candidate, its reasons kept in the decision as brought back", async () => {
    const before = clean();
    const plan = await planBringBack(root, s.id, "plans-b");
    expect(plan).toMatchObject({ name: "plans", option: "B" });
    await step(plan, "Brought back B · plans");
    expect(await state()).toEqual({ "plans-a": "candidate", "plans-b": "candidate", "plans-c": "rejected (A won)" });
    const trail = (await readExplorePickTrail(root, s.id, "plans"))!;
    expect(trail.losers.find((l) => l.id === "plans-b")).toMatchObject({ reasons: ["too busy"], broughtBack: true });
    expect((await readPickIntent(root, s.id, "plans"))!.takes.find((t) => t.letter === "B")?.note).toBe("rejected: too busy; brought back");
    expect(clean()).toEqual(before);
    // Only a rejected option can be brought back.
    await expect(planBringBack(root, s.id, "plans-b")).rejects.toThrow(/nothing to bring back/);
    await expect(planBringBack(root, s.id, "nope")).rejects.toThrow(/no explore draft/);
  });

  it("picks B instead of A as one step; ⌘Z twice puts A back as the pick, ⌘⇧Z twice redoes both", async () => {
    const before = clean();
    await expect(planPickInstead(root, s.id, "plans-b")).rejects.toThrow(/Bring that option back/);
    await step(await planBringBack(root, s.id, "plans-b"), "Brought back B · plans");
    const plan = await planPickInstead(root, s.id, "plans-b", { reasons: ["too plain"] });
    expect(plan).toMatchObject({ name: "plans", option: "B", instead: "A" });
    await step(plan, "Picked B instead of A · plans");
    const picked = { "plans-a": "rejected (B won)", "plans-b": "candidate", "plans-c": "rejected (B won)" };
    expect(await state()).toEqual(picked);
    const trail = (await readExplorePickTrail(root, s.id, "plans"))!;
    expect(trail).toMatchObject({ winner: "plans-b", option: "B" });
    expect(trail.losers.map((l) => [l.id, l.reasons])).toEqual([
      ["plans-a", ["too plain"]],
      ["plans-c", []],
    ]);
    const intent = (await readPickIntent(root, s.id, "plans"))!;
    expect(intent.status).toBe("picked B");
    expect(intent.takes.find((t) => t.letter === "A")?.note).toBe("rejected: too plain; picked B instead");

    await undo(s);
    await reconcileExploreSteps(s);
    expect(await state()).toEqual({ "plans-a": "candidate", "plans-b": "candidate", "plans-c": "rejected (A won)" });
    await undo(s);
    await reconcileExploreSteps(s);
    expect(await state()).toEqual({ "plans-a": "candidate", "plans-b": "rejected (A won)", "plans-c": "rejected (A won)" });
    expect((await readExplorePickTrail(root, s.id, "plans"))!).toMatchObject({ winner: "plans-a", option: "A" });
    expect((await readPickIntent(root, s.id, "plans"))!.status).toBe("picked A");
    expect(clean()).toEqual(before);

    await redo(s);
    await redo(s);
    await reconcileExploreSteps(s);
    expect(await state()).toEqual(picked);
    // Nothing left to change: a second pass writes nothing.
    expect(await reconcileExploreSteps(s)).toBe(false);
  });

  it("an undone step dropped by a new one stays undone; a draft thrown away since is left alone", async () => {
    await step(await planBringBack(root, s.id, "plans-b"), "Brought back B · plans");
    await undo(s);
    await checkpoint(s, { kind: "manual", summary: "a direct edit" });
    await reconcileExploreSteps(s);
    expect((await state())["plans-b"]).toBe("rejected (A won)");
    await step(await planBringBack(root, s.id, "plans-c"), "Brought back C · plans");
    await deleteExploreDraft(root, s.id, "plans-c");
    await undo(s);
    await reconcileExploreSteps(s);
    expect(Object.keys(await state())).toEqual(["plans-a", "plans-b"]);
  });

  it("History's Why: B brought back stays a loser with its reasons; after Pick it instead the Why is on that step", async () => {
    const why = async () => {
      const d = (await listDecisions(root, { session: s.id })).find((x) => x.name === "plans")!;
      return { won: d.chosen.letter, step: d.links.step, losers: d.losers.map((l) => [l.letter, l.reasons, l.lives.kind]) };
    };
    await step(await planBringBack(root, s.id, "plans-b"), "Brought back B · plans");
    expect(await why()).toEqual({
      won: "A",
      step: undefined,
      losers: [
        ["B", ["too busy", "brought back"], "explore-draft"],
        ["C", [], "explore-draft"],
      ],
    });
    const at = s.cur + 1;
    await step(await planPickInstead(root, s.id, "plans-b", { reasons: ["too plain"], step: { n: at, session: s.id } }), "Picked B instead of A · plans");
    expect(s.cur).toBe(at);
    expect(await why()).toEqual({
      won: "B",
      step: at,
      losers: [
        ["A", ["too plain"], "explore-draft"],
        ["C", [], "explore-draft"],
      ],
    });
    await undo(s);
    await undo(s);
    await reconcileExploreSteps(s);
    expect((await why()).won).toBe("A");
  });

  it("Pick on A, still picked after B came back: B set aside again with its reasons, C kept, one undo (#1597)", async () => {
    const before = clean();
    await step(await planBringBack(root, s.id, "plans-b"), "Brought back B · plans");
    const plan = await planPickInstead(root, s.id, "plans-a");
    expect(plan).toMatchObject({ name: "plans", option: "A", again: true });
    await step(plan, "Picked A again · plans");
    expect(await state()).toEqual({ "plans-a": "candidate", "plans-b": "rejected (A won)", "plans-c": "rejected (A won)" });
    const trail = (await readExplorePickTrail(root, s.id, "plans"))!;
    expect(trail).toMatchObject({ winner: "plans-a", option: "A", why: "calmest" });
    expect(trail.losers.map((l) => [l.id, l.reasons, "broughtBack" in l])).toEqual([
      ["plans-b", ["too busy"], false],
      ["plans-c", [], false],
    ]);
    const b = (await listExploreDrafts(root, s.id)).find((r) => r.id === "plans-b")!;
    expect(b.rejected).toMatchObject({ pick: "plans", option: "B", won: "A", reasons: ["too busy"] });
    expect((await readPickIntent(root, s.id, "plans"))!.takes.find((t) => t.letter === "B")?.note).toBe("rejected: too busy");
    const d = (await listDecisions(root, { session: s.id })).find((x) => x.name === "plans")!;
    expect(d.losers.map((l) => [l.letter, l.reasons])).toEqual([
      ["B", ["too busy"]],
      ["C", []],
    ]);
    // With nothing brought back, A has no pick to run again.
    await expect(planPickInstead(root, s.id, "plans-a")).rejects.toThrow(/isn't part of a pick/);
    await undo(s);
    await reconcileExploreSteps(s);
    expect(await state()).toEqual({ "plans-a": "candidate", "plans-b": "candidate", "plans-c": "rejected (A won)" });
    expect(clean()).toEqual(before);
  });
});
