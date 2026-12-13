// DX-9 (#1597): Pick it instead on an option that lost a composer ×3 pick ("Continue with this option") and was
// brought back. The winner's code is in the files, so the pick swaps the code as ONE History step, the explore ref
// follows it, and one undo puts A's code and the decision back. Over a real git repo.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyExploreStep, listExploreDrafts, planBringBack, readPickIntent, reconcileExploreSteps } from "./explore-drafts.js";
import { applyVariantInstead, planVariantPickInstead } from "./explore-variant-instead.js";
import { applyStep, checkpoint, createSession, redo, undo, type Session } from "./session/session.js";
import { keepRejectedVariants } from "./variants-keep.js";

const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

let dir: string;
let root: string;
let s: Session;
let base: string;
const PAGE = "src/pages/Plans.tsx";
const code: Record<string, string> = {
  A: `export default function Plans() { return <main>A</main>; }\n`,
  B: `import { price } from "../lib/price";\nimport "./plans-b.css";\nexport default function Plans() { return <main>B {price}</main>; }\n`,
  C: `export default function Plans() { return <main>C</main>; }\n`,
};

const write = (f: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
  writeFileSync(path.join(root, f), text);
};
const read = (f: string) => readFileSync(path.join(root, f), "utf8");

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "inspa-variant-instead-"));
  root = path.join(dir, "work");
  execFileSync("git", ["init", "--quiet", "-b", "main", root]);
  sh(root, "config", "user.email", "designer@example.com");
  sh(root, "config", "user.name", "Dee Signer");
  sh(root, "config", "commit.gpgsign", "false");
  write(".gitignore", ".inspa/\n");
  write(PAGE, "export default function Plans() { return <main>Plans</main>; }\n");
  write("src/lib/price.ts", `export const price = "$9";\n`);
  sh(root, "add", ".");
  sh(root, "commit", "--quiet", "-m", "init");
  base = sh(root, "rev-parse", "HEAD");
  // Three options, each on its own branch from the same base, as ×3 makes them.
  for (const letter of ["A", "B", "C"]) {
    sh(root, "checkout", "--quiet", "-b", `opt-${letter.toLowerCase()}`, base);
    write(PAGE, code[letter]!);
    if (letter === "B") write("src/pages/plans-b.css", "main { color: teal; }\n");
    sh(root, "add", ".");
    sh(root, "commit", "--quiet", "-m", `option ${letter}`);
  }
  sh(root, "checkout", "--quiet", "main");
  s = await createSession(root, { name: "Plans" });
  // Continue with this option: A's diff lands as a `variant` step; B and C are kept as Rejected explore drafts.
  const patch = execFileSync("git", ["diff", "--binary", base, "opt-a"], { cwd: root });
  await applyStep(s, patch, { kind: "variant", prompt: "Make plans calmer", summary: "option A" });
  const variants = ["A", "B", "C"].map((l) => ({ id: `v-${l}`, letter: l, branch: `opt-${l.toLowerCase()}`, baseCommit: base }));
  await keepRejectedVariants(root, variants[0]!, variants, {
    session: s.id,
    name: "plans",
    prompt: "Make plans calmer",
    rejected: { B: "too busy" },
    parent: { route: "/plans", file: PAGE },
    step: s.cur,
    at: new Date().toISOString(),
  });
  // Bring B back (one step), as the API does.
  const back = await planBringBack(root, s.id, "plans-b");
  const cp = await checkpoint(s, { kind: "pick", prompt: "Brought back B · plans" });
  await applyExploreStep(root, s.id, cp.at, back.files);
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

const state = async () =>
  Object.fromEntries((await listExploreDrafts(root, s.id)).map((r) => [r.id, r.rejected ? `rejected (${r.rejected.won ?? "?"} won)` : "candidate"]));

/** Pick B instead as the API does: the code-swapping step first, then the explore ref noted against it. */
async function pickInstead(id: string, reasons: string[] = []) {
  const plan = await planVariantPickInstead(s, id, { reasons, step: s.cur + 1 });
  const cp = await applyStep(s, plan.patch, { kind: "pick", prompt: `Picked ${plan.option} instead of ${plan.instead} · ${plan.name}` });
  await applyVariantInstead(root, s.id, cp.at, plan.files);
  return plan;
}

describe("Pick it instead on a ×3 variant pick (DX-9, #1597)", () => {
  it("swaps A's code for B's in one step, keeps A as a Rejected option, and the decision says B", async () => {
    expect(read(PAGE)).toBe(code.A);
    expect(await state()).toEqual({ "plans-b": "candidate", "plans-c": "rejected (A won)" });
    const steps = s.cur;
    const plan = await pickInstead("plans-b", ["too quiet"]);
    expect(plan).toMatchObject({ name: "plans", option: "B", instead: "A" });
    expect(s.cur).toBe(steps + 1);
    // B's files exactly as its option made them: its imports point home again.
    expect(read(PAGE)).toBe(code.B);
    expect(read("src/pages/plans-b.css")).toBe("main { color: teal; }\n");
    expect(await state()).toEqual({ "plans-a": "rejected (B won)", "plans-c": "rejected (B won)" });
    const a = (await listExploreDrafts(root, s.id)).find((r) => r.id === "plans-a")!;
    expect(a.rejected).toMatchObject({ pick: "plans", option: "A", won: "B", reasons: ["too quiet"] });
    const intent = await readPickIntent(root, s.id, "plans");
    expect(intent?.status).toBe("picked B");
    expect(intent?.pickedStep).toBe(s.cur);
    expect(intent?.takes.find((t) => t.letter === "A")?.note).toMatch(/^rejected: too quiet; picked B instead · explore\/plans-a$/);
    // Nothing else moved: HEAD and the branches are where they were.
    expect(sh(root, "rev-parse", "HEAD")).toBe(base);
  });

  it("one undo puts A's code and the decision back; redo brings B again", async () => {
    await pickInstead("plans-b");
    expect(await undo(s)).toBe(true);
    await reconcileExploreSteps(s);
    expect(read(PAGE)).toBe(code.A);
    expect(await state()).toEqual({ "plans-b": "candidate", "plans-c": "rejected (A won)" });
    expect((await readPickIntent(root, s.id, "plans"))?.status).toBe("picked A");
    expect(await redo(s)).toBe(true);
    await reconcileExploreSteps(s);
    expect(read(PAGE)).toBe(code.B);
    expect(await state()).toEqual({ "plans-a": "rejected (B won)", "plans-c": "rejected (B won)" });
  });

  it("refuses an option still set aside, and one that isn't from a ×3 pick", async () => {
    await expect(planVariantPickInstead(s, "plans-c")).rejects.toMatchObject({ code: "bad-input" });
    await expect(planVariantPickInstead(s, "nope-b")).rejects.toMatchObject({ code: "not-found" });
  });
});
