/**
 * Decision memory's words (#657, master doc › Decisions › No git words): every string of every index entry the shell
 * shows is fit for any file, checked with the shell's own `gitWordsIn`. Losers live in a "draft" or an "explore
 * draft", never a ref; reasons, criteria and votes are the designer's words.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createExploreDraft, keepRejectedOptions, listDecisions, recordDraftAsked, recordDraftPick, searchDecisions } from "@inspa/core";
// The shell's own git-word check (drafts' `packages/ui/src/modes/`), so this test and the shell agree on what a git
// word is. A pure function, and tests are outside the build; the ui project's jsdom set-up can't load @inspa/core.
// eslint-disable-next-line inspa/package-boundaries
import { gitWordsIn } from "../../ui/src/modes/shell.js";

const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-decision-words-"));
  sh(root, "init", "-q", "-b", "main");
  sh(root, "config", "user.email", "dee@example.test");
  sh(root, "config", "user.name", "Dee");
  execFileSync("mkdir", ["-p", path.join(root, "src")]);
  execFileSync("sh", ["-c", "printf 'export const Welcome = 1;\\n' > src/Welcome.tsx"], { cwd: root });
  sh(root, "add", "-A");
  sh(root, "commit", "-q", "-m", "init");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function strings(v: unknown, out: string[] = []): string[] {
  if (typeof v === "string") out.push(v);
  else if (Array.isArray(v)) for (const x of v) strings(x, out);
  else if (v && typeof v === "object") for (const x of Object.values(v)) strings(x, out);
  return out;
}

it("has no git words in any string of the index, for draft picks and flow-level picks", async () => {
  recordDraftAsked(root, "welcome", {
    prompt: "Calm first screen",
    by: "Maya, with Claude Code",
    takes: [
      { letter: "A", summary: "stat-first" },
      { letter: "B", summary: "big preview" },
    ],
  });
  recordDraftPick(root, "welcome", "B", {
    why: "one clear action",
    rejected: { A: "too busy" },
    criteria: ["calm"],
    votes: [{ letter: "B", who: "Maya", reason: "calmest" }],
    at: new Date().toISOString(),
    step: { n: 2, session: "calm-welcome-mi3k-a1b2c3" },
  });

  // A real flow-level pick: two options on their own lines of work, one kept as a loser on the explore ref.
  const base = sh(root, "rev-parse", "HEAD");
  for (const l of ["a", "b"]) {
    sh(root, "checkout", "-q", "-b", `inspa/welcome-${l}`, base);
    execFileSync("sh", ["-c", `printf 'export const Welcome = "${l}";\\n' > src/Welcome.tsx`], { cwd: root });
    sh(root, "commit", "-q", "-am", l);
  }
  sh(root, "checkout", "-q", "main");
  await keepRejectedOptions(root, {
    session: "s1",
    name: "onboarding",
    prompt: "Make onboarding calmer",
    options: [
      { letter: "a", direction: "Stat-first", baseCommit: base, branch: "inspa/welcome-a", reasons: ["too busy"], metrics: { onSystem: 0.8 } },
      { letter: "b", direction: "Big preview", baseCommit: base, branch: "inspa/welcome-b" },
    ],
    picked: "b",
    why: "3 votes to 1",
    criteria: ["calm", "works on phone"],
    parent: { route: "/onboarding" },
    by: "Maya, with Claude Code",
    votes: [{ letter: "b", who: "Sam", reason: "fewer clicks" }],
    at: new Date().toISOString(),
    step: 3,
  });
  await createExploreDraft(root, "s1", { name: "loose", intent: { asked: "Loose idea" }, files: { "A.tsx": "export default 1;\n" } });

  const index = await listDecisions(root);
  expect(index.map((d) => d.id).sort()).toEqual(["draft:welcome", "pick:s1:onboarding"]);
  const flow = index.find((d) => d.kind === "flow")!;
  expect(flow.losers[0]?.lives).toEqual({ kind: "explore-draft", id: "onboarding-a", session: "s1" });
  expect(flow.votes).toEqual([{ letter: "B", who: "Sam", reason: "fewer clicks" }]);
  expect(flow.criteria).toEqual(["calm", "works on phone"]);
  expect(flow.links).toEqual({ step: 3, session: "s1" }); // keepRejectedOptions writes the step it is given
  expect(searchDecisions(index, { q: "clicks" }).map((d) => d.id)).toEqual(["pick:s1:onboarding"]);

  const all = strings(index);
  expect(all.length).toBeGreaterThan(20);
  expect(all.flatMap((s) => gitWordsIn(s).map((w) => `${w} in ${JSON.stringify(s)}`))).toEqual([]);
});
