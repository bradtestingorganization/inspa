import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as core from "@inspa/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { exploredForSheet, sessionExplored } from "./explored-sheet.js";

// DX-15 (#1602): the Send to dev sheet says what the PR body's Explored section says, for the ticked steps only.

const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

let dir: string;
let root: string;
let s: core.Session;

const write = (f: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
  writeFileSync(path.join(root, f), text);
};
const welcome = (label: string) =>
  `import { Button } from "../../../src/Button";\n\nexport default function Welcome() {\n  return <main><h1>${label}</h1><Button /></main>;\n}\n`;

async function pickBOfThree() {
  const parent = { route: "/welcome", file: "src/pages/Welcome.tsx" };
  const drafts = [];
  for (const [l, look] of [
    ["A", "Stat first"],
    ["B", "Big preview"],
    ["C", "Split layout"],
  ] as const)
    drafts.push(
      await core.createExploreDraft(root, s.id, {
        name: `welcome ${l.toLowerCase()}`,
        parent,
        intent: { asked: `make this: calmer welcome (take ${l})`, by: "Dee Signer" },
        files: { [`${l}.tsx`]: welcome(look) },
      }),
    );
  const [a, b, c] = drafts;
  await core.pickExploreDraft(root, s.id, {
    name: "welcome",
    winner: b!.id,
    losers: [a!.id, c!.id],
    why: "the preview sells it",
    criteria: ["calm", "works on phone"],
    reasons: { [a!.id]: ["too dense"], [c!.id]: ["split breaks on phone"] },
    by: "Dee Signer",
  });
  return { a: a!, b: b!, c: c! };
}

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "inspa-explored-sheet-"));
  root = path.join(dir, "work");
  execFileSync("git", ["init", "--quiet", "-b", "main", root]);
  sh(root, "config", "user.email", "designer@example.com");
  sh(root, "config", "user.name", "Dee Signer");
  sh(root, "config", "commit.gpgsign", "false");
  write(".gitignore", ".inspa/\n");
  write("src/Button.tsx", "export const Button = () => <button>Start</button>;\n");
  write("src/pages/Welcome.tsx", welcome("Welcome"));
  sh(root, "add", ".");
  sh(root, "commit", "--quiet", "-m", "init");
  s = await core.createSession(root, { name: "Calmer welcome" });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("sessionExplored (DX-15, #1602)", () => {
  it("says the made-real pick: takes, the pick, criteria, reasons, metric; nothing once its step is unticked", async () => {
    write("src/Button.tsx", "export const Button = () => <button>Get started</button>;\n");
    await core.checkpoint(s, { kind: "inspector", summary: "Button label: Get started", direct: true });
    const { b } = await pickBOfThree();
    const made = await core.makeExploreDraftReal(s, b.id);
    const n = s.checkpoints.findIndex((cp) => cp.at === made.step.at);
    expect(n).toBeGreaterThan(0);

    const picks = await sessionExplored(s, []);
    expect(picks).toEqual([
      {
        name: "welcome",
        picked: "B",
        takes: ["A", "B", "C"],
        by: "Dee Signer",
        criteria: ["calm", "works on phone"],
        why: "the preview sells it",
        notPicked: [
          { option: "A", reasons: ["too dense"] },
          { option: "C", reasons: ["split breaks on phone"] },
        ],
        metric: expect.stringMatching(/^B (\d+% on-system|nothing to score) · \d+ off-tokens? \(A .+; C .+\)$/),
      },
    ]);
    // No git, host or inspa words in what the sheet shows.
    expect(JSON.stringify(picks)).not.toMatch(/refs\/inspa|_picks|branch|commit|localhost|pull request/i);

    // Unticking the Make it real step leaves only the ordinary edit: nothing explored.
    expect(await sessionExplored(s, [n])).toEqual([]);
    // Unticking the ordinary edit keeps the pick.
    expect((await sessionExplored(s, [1])).map((p) => p.picked)).toEqual(["B"]);
  });

  it("brings nothing for ordinary edits", async () => {
    write("src/Button.tsx", "export const Button = () => <button>Get started</button>;\n");
    await core.checkpoint(s, { kind: "inspector", summary: "Button label: Get started", direct: true });
    expect(await sessionExplored(s, [])).toEqual([]);
  });

  it("puts a trail in one line each, with no reason said plainly left out", () => {
    const [p] = exploredForSheet([
      {
        name: "plans",
        winner: "plans-b",
        option: "B",
        criteria: ["calm\nand clear"],
        losers: [{ id: "plans-a", option: "A", reasons: [] }],
        metrics: [],
      },
    ]);
    expect(p).toEqual({ name: "plans", picked: "B", takes: ["A", "B"], criteria: ["calm and clear"], notPicked: [{ option: "A", reasons: [] }] });
  });
});
