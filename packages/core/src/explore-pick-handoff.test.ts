import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createExploreDraft,
  makeExploreDraftReal,
  pickExploreDraft,
  pickShotName,
  pickSummaryForHandoff,
  pickTrailOfWinner,
  writeExploreTakeShot,
} from "./explore-drafts.js";
import { defaultRunner, type CommandRunner } from "./handoff.js";
import { handoffSession } from "./session/handoff.js";
import { checkpoint, createSession, type Session } from "./session/session.js";

// DX-15 (#1602): a made-real explore pick's hand-off says why: the takes, the pick, its criteria, reasons and metric.

const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

let dir: string;
let root: string;
let s: Session;

const write = (f: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
  writeFileSync(path.join(root, f), text);
};

const welcome = (label: string) =>
  `import { Button } from "../../../src/Button";\n\nexport default function Welcome() {\n  return <main><h1>${label}</h1><Button /></main>;\n}\n`;

/** A tiny stand-in PNG per take: the signature plus the letter, so each thumbnail's bytes can be told apart. */
const png = (letter: string) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(letter)]);

/** Make this ×3 beside Welcome: takes A, B and C, each with its thumbnail; then B is picked with criteria and reasons. */
async function pickBOfThree() {
  const parent = { route: "/welcome", file: "src/pages/Welcome.tsx" };
  const looks: Array<[string, string]> = [
    ["A", "Stat first"],
    ["B", "Big preview"],
    ["C", "Split layout"],
  ];
  const drafts = [];
  for (const [l, look] of looks)
    drafts.push(
      await createExploreDraft(root, s.id, {
        name: `welcome ${l.toLowerCase()}`,
        parent,
        intent: { asked: `make this: calmer welcome (take ${l})`, by: "Dee Signer" },
        files: { [`${l}.tsx`]: welcome(look), [`shots/${l}.png`]: png(l) },
      }),
    );
  const [a, b, c] = drafts;
  await pickExploreDraft(root, s.id, {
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
  dir = mkdtempSync(path.join(tmpdir(), "inspa-explored-"));
  root = path.join(dir, "work");
  execFileSync("git", ["init", "--quiet", "--bare", "-b", "main", path.join(dir, "remote.git")]);
  execFileSync("git", ["init", "--quiet", "-b", "main", root]);
  sh(root, "config", "user.email", "designer@example.com");
  sh(root, "config", "user.name", "Dee Signer");
  sh(root, "config", "commit.gpgsign", "false");
  write(".gitignore", ".inspa/\n");
  write("src/Button.tsx", "export const Button = () => <button>Start</button>;\n");
  write("src/pages/Welcome.tsx", welcome("Welcome"));
  sh(root, "add", ".");
  sh(root, "commit", "--quiet", "-m", "init");
  sh(root, "remote", "add", "origin", path.join(dir, "remote.git"));
  sh(root, "push", "--quiet", "-u", "origin", "main");
  s = await createSession(root, { name: "Calmer welcome" });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("pickSummaryForHandoff (DX-15, #1602)", () => {
  it("renders the Explored section of a made-real pick: three thumbnails, the pick marked, criteria, reasons, metric", async () => {
    const { b } = await pickBOfThree();
    const made = await makeExploreDraftReal(s, b.id);
    const shotsDir = path.join(dir, "shots");

    const summary = await pickSummaryForHandoff(root, s.id, [made.step.at], { shotsDir });
    expect(summary.trails.map((t) => [t.name, t.option])).toEqual([["welcome", "B"]]);
    // Each take's thumbnail, the winner's too (Make it real cleared it from the explore ref).
    expect(summary.shots.map((x) => [x.option, x.name])).toEqual([
      ["B", "explored-welcome-B.png"],
      ["A", "explored-welcome-A.png"],
      ["C", "explored-welcome-C.png"],
    ]);
    for (const x of summary.shots) expect(readFileSync(x.file)).toEqual(png(x.option));

    const section = summary.section((name, alt) => `![${alt}](https://github.com/acme/app/blob/abc/${name}?raw=true)`);
    expect(section).toEqual([
      "## Explored",
      "",
      "3 takes explored; **B** was picked by Dee Signer and made real.",
      "",
      "| A | **B (picked)** | C |",
      "| --- | --- | --- |",
      `| ![take A](https://github.com/acme/app/blob/abc/${pickShotName("welcome", "A")}?raw=true) | ![take B](https://github.com/acme/app/blob/abc/explored-welcome-B.png?raw=true) | ![take C](https://github.com/acme/app/blob/abc/explored-welcome-C.png?raw=true) |`,
      "",
      "- **Criteria:** calm, works on phone",
      "- **Picked B:** the preview sells it",
      "- **A not picked:** too dense",
      "- **C not picked:** split breaks on phone",
      expect.stringMatching(/^- \*\*Metric:\*\* B (\d+% on-system|nothing to score) · \d+ off-tokens? \(A .+; C .+\)$/),
      "",
    ]);
    // Link-free: nothing in it points into inspa or the designer's machine.
    expect(section.join("\n")).not.toMatch(/localhost|127\.0\.0\.1|__inspa|refs\/inspa|_picks/);
  });

  it("says in one plain sentence when the thumbnails couldn't be attached", async () => {
    const { b } = await pickBOfThree();
    const made = await makeExploreDraftReal(s, b.id);
    const section = (await pickSummaryForHandoff(root, s.id, [made.step.at])).section();
    expect(section.slice(0, 4)).toEqual(["## Explored", "", "_Pictures of the takes couldn't be attached to this hand-off._", ""]);
    expect(section.join("\n")).not.toContain("|");
    expect(section).toContain("- **Picked B:** the preview sells it");
  });

  it("brings nothing for ordinary edits, a pick not made real, or a made-real draft that no pick chose", async () => {
    write("src/Button.tsx", "export const Button = () => <button>Get started</button>;\n");
    const edit = await checkpoint(s, { kind: "inspector", summary: "Button label: Get started", direct: true });
    expect((await pickSummaryForHandoff(root, s.id, [edit.at])).section()).toEqual([]);

    const { a } = await pickBOfThree();
    const none = await pickSummaryForHandoff(root, s.id, [edit.at]);
    expect(none.trails).toEqual([]);
    expect(none.section()).toEqual([]);

    // A loser made real is not the pick's winner: the hand-off doesn't present it as the pick.
    const loser = await makeExploreDraftReal(s, a.id);
    expect((await pickSummaryForHandoff(root, s.id, [edit.at, loser.step.at])).trails).toEqual([]);

    const plain = await createExploreDraft(root, s.id, { name: "lonely", intent: { asked: "one idea" }, files: { "A.tsx": welcome("Lonely") } });
    const made = await makeExploreDraftReal(s, plain.id);
    expect((await pickSummaryForHandoff(root, s.id, [made.step.at])).trails).toEqual([]);
  });

  it("the session hand-off's PR body carries the Explored section with the three thumbnails pushed beside the screenshots", async () => {
    const { b } = await pickBOfThree();
    await makeExploreDraftReal(s, b.id);
    write("src/Button.tsx", "export const Button = () => <button>Get started</button>;\n");
    await checkpoint(s, { kind: "inspector", summary: "Button label: Get started", direct: true });

    let body = "";
    const run: CommandRunner = async (cmd, args, opts) => {
      if (cmd === "gh") {
        if (args[0] === "--version") return { code: 0, stdout: "gh version 2.0.0", stderr: "" };
        if (args[0] === "auth") return { code: 0, stdout: "", stderr: "Logged in" };
        if (args[0] === "repo") return { code: 0, stdout: "WRITE\n", stderr: "" };
        body = readFileSync(args[args.indexOf("--body-file") + 1]!, "utf8");
        return { code: 0, stdout: "https://github.com/acme/app/pull/9\n", stderr: "" };
      }
      // The fake host: the remote reads as GitHub so the images render inline.
      if (cmd === "git" && args[0] === "remote" && args[1] === "get-url") return { code: 0, stdout: "https://github.com/acme/app.git\n", stderr: "" };
      return defaultRunner(cmd, args, opts);
    };
    const screenshot = async (reqs: Array<{ pageFile: string }>) => {
      for (const r of reqs) writeFileSync(r.pageFile, png("shot"));
      return reqs.map((r) => r.pageFile);
    };
    const res = await handoffSession(s, { baseRef: "main", run, gh: true, beforeUrl: "http://127.0.0.1:9/", afterUrl: "http://127.0.0.1:9/", screenshot });
    expect(res.prUrl).toBe("https://github.com/acme/app/pull/9");

    const explored = body.slice(body.indexOf("## Explored"), body.indexOf("## Design-system check"));
    expect(explored).toContain("3 takes explored; **B** was picked by Dee Signer and made real.");
    expect(explored).toContain("| A | **B (picked)** | C |");
    expect(explored.match(/!\[take [ABC]\]\(https:\/\/github\.com\/acme\/app\/blob\/[0-9a-f]{40}\/explored-welcome-[ABC]\.png\?raw=true\)/g)).toHaveLength(3);
    expect(explored).toContain("- **Criteria:** calm, works on phone");
    expect(explored).toContain("- **C not picked:** split breaks on phone");
    expect(explored).toMatch(/- \*\*Metric:\*\* B /);
    // The thumbnails are on the screenshots ref, not the branch.
    expect(sh(root, "ls-tree", "--name-only", res.screenshotsRef!).split("\n")).toEqual(
      expect.arrayContaining(["explored-welcome-A.png", "explored-welcome-B.png", "explored-welcome-C.png"]),
    );
    expect(sh(root, "ls-tree", "-r", "--name-only", res.branch)).not.toContain("explored-");
  });

  it("a hand-off with no screenshots keeps the section, in words, with one plain sentence for the pictures", async () => {
    const { b } = await pickBOfThree();
    await makeExploreDraftReal(s, b.id);
    write("src/Button.tsx", "export const Button = () => <button>Get started</button>;\n");
    await checkpoint(s, { kind: "inspector", summary: "Button label: Get started", direct: true });
    let body = "";
    const run: CommandRunner = async (cmd, args, opts) => {
      if (cmd === "gh") {
        if (args[0] === "--version") return { code: 0, stdout: "gh version 2.0.0", stderr: "" };
        if (args[0] === "auth") return { code: 0, stdout: "", stderr: "Logged in" };
        if (args[0] === "repo") return { code: 0, stdout: "WRITE\n", stderr: "" };
        body = readFileSync(args[args.indexOf("--body-file") + 1]!, "utf8");
        return { code: 0, stdout: "https://github.com/acme/app/pull/10\n", stderr: "" };
      }
      return defaultRunner(cmd, args, opts);
    };
    await handoffSession(s, { baseRef: "main", run, gh: true });
    expect(body).toContain("## Explored");
    expect(body).toContain("_Pictures of the takes couldn't be attached to this hand-off._");
    expect(body).not.toContain("explored-welcome-");
    expect(existsSync(path.join(root, "inspa/drafts"))).toBe(true);
  });

  it("a session hand-off of ordinary edits has no Explored section", async () => {
    write("src/Button.tsx", "export const Button = () => <button>Get started</button>;\n");
    await checkpoint(s, { kind: "inspector", summary: "Button label: Get started", direct: true });
    let body = "";
    const run: CommandRunner = async (cmd, args, opts) => {
      if (cmd === "gh") {
        if (args[0] === "--version") return { code: 0, stdout: "gh version 2.0.0", stderr: "" };
        if (args[0] === "auth") return { code: 0, stdout: "", stderr: "Logged in" };
        if (args[0] === "repo") return { code: 0, stdout: "WRITE\n", stderr: "" };
        body = readFileSync(args[args.indexOf("--body-file") + 1]!, "utf8");
        return { code: 0, stdout: "https://github.com/acme/app/pull/11\n", stderr: "" };
      }
      return defaultRunner(cmd, args, opts);
    };
    await handoffSession(s, { baseRef: "main", run, gh: true });
    expect(body).toContain("Get started");
    expect(body).not.toContain("## Explored");
  });
});

describe("writeExploreTakeShot and pickTrailOfWinner (DX-15, part 2)", () => {
  it("keeps a take's picture on the ref beside its draft, never in its record, and finds the pick a winner won", async () => {
    const parent = { route: "/welcome", file: "src/pages/Welcome.tsx" };
    const [a, b] = [
      await createExploreDraft(root, s.id, { name: "hero a", parent, intent: { asked: "take A" }, files: { "A.tsx": welcome("A") } }),
      await createExploreDraft(root, s.id, { name: "hero b", parent, intent: { asked: "take B" }, files: { "B.tsx": welcome("B") } }),
    ];
    expect(await pickTrailOfWinner(root, s.id, b.id)).toBeUndefined();
    await pickExploreDraft(root, s.id, { name: "hero", winner: b.id, losers: [a.id], why: "bolder" });
    expect(await pickTrailOfWinner(root, s.id, b.id)).toMatchObject({ name: "hero", winner: b.id, option: "B" });
    expect(await pickTrailOfWinner(root, s.id, a.id)).toBeUndefined();

    expect(await writeExploreTakeShot(root, s.id, b.id, "B", png("B"))).toBe(true);
    expect(await writeExploreTakeShot(root, s.id, "no-such-draft", "B", png("B"))).toBe(false);
    expect(await writeExploreTakeShot(root, s.id, b.id, "b", png("B"))).toBe(false);
    const ref = `refs/inspa/explore/${s.id}`;
    expect(execFileSync("git", ["cat-file", "blob", `${ref}:${b.id}/shots/B.png`], { cwd: root })).toEqual(png("B"));
    expect(JSON.parse(sh(root, "cat-file", "blob", `${ref}:${b.id}/explore.json`)).files).not.toContain("shots/B.png");
  });
});
