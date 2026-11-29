// Playwright project `explore-drafts` (derived from this file, see e2e/projects.mjs): the drafts half of gate 6 (#656, FR-19, P0-12, OV-12, P1-9): on Ledgerly with the fake agent, "make this" on a boxes-and-arrows sketch keeps 1 lo-fi explore draft built from the library (x3 keeps three), nothing reaches the working tree or the design's history, a pick with a reason leaves the other two Rejected on refs/inspa/explore/<session>, and Make it real puts exactly the pick into inspa/drafts/<name>/ with its intent.md and 0 off-token values; Undo takes the files back out and the explore draft back to the ref, Redo clears it again; starts `inspa` itself
//
// The canvas side (the Explore badge, "make this" in the sketch toolbar, Make it real in the frame menu) is the
// editor's (#560, #586), so this spec sends the requests from the canvas page, as the canvas will.
// Runs against a throwaway copy of examples/ledgerly (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { checkDiff } from "@inspa/core/guardrails";
import { discoverTokens, loadConfig } from "@inspa/core";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-explore-drafts-");
  seedWorkspace(tmp, { schemaVersion: 2, screens: [{ id: "s1", route: "/invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }] });
  const started = await startInspa(tmp);
  inspa = started.child;
  inspaUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

const git = (...args: string[]) => execFileSync("git", args, { cwd: tmp, encoding: "utf8" }).trim();

/** Words the app never shows a designer unless "I ship code" is on (master doc › Terms). */
const GIT_WORDS = /\b(?:git|commits?|branch(?:es)?|push(?:ed)?|pull(?:ed)?|merges?|rebase|diffs?|refs?|HEAD|PRs?|pull requests?)\b/i;

/** A title band, two plan cards, a button, arrows from the cards to the button, and notes. */
const SKETCH = [
  { kind: "box", x: 116, y: 100, w: 400, h: 64 },
  { kind: "note", at: { x: 130, y: 120 }, text: "Pick a plan" },
  { kind: "box", x: 116, y: 188, w: 192, h: 160 },
  { kind: "box", x: 324, y: 188, w: 192, h: 160 },
  { kind: "box", x: 116, y: 372, w: 400, h: 48 },
  { kind: "note", at: { x: 130, y: 390 }, text: "Continue" },
  { kind: "arrow", from: { x: 212, y: 348 }, to: { x: 300, y: 372 } },
  { kind: "arrow", from: { x: 420, y: 348 }, to: { x: 330, y: 372 } },
];

interface Rec {
  id: string;
  fidelity: string;
  rejected?: { reasons: string[]; won: string };
}
/** The fields of the replies this spec reads. */
interface Body {
  error?: string;
  library?: string;
  takes?: Array<{ components: string[] }>;
  explore?: Rec[];
  drafts?: Rec[];
  designSystem?: { source: string };
  intent?: { status: string };
  rejected?: Rec[];
  made?: { name: string };
}
type Reply = { status: number; body: Body };

async function send(page: Page, method: string, path: string, body?: unknown): Promise<Reply> {
  const reply = await page.evaluate(
    async ({ method, path, body }) => {
      const res = await fetch(path, {
        method,
        headers: { "content-type": "application/json", accept: "application/json" },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    },
    { method, path, body },
  );
  const out = reply as Reply;
  if (typeof out.body.error === "string") expect(out.body.error, out.body.error).not.toMatch(GIT_WORDS);
  return out;
}

test("gate 6, drafts half: make this, x3, pick with a reason, Make it real, Undo", async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto(inspaUrl);
  await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
  const head = git("rev-parse", "HEAD");

  await test.step("the explore project starts from the repo's library", async () => {
    const r = await send(page, "GET", "/api/explore");
    expect(r.status).toBe(200);
    expect(r.body.designSystem?.source).toBe("repo");
  });

  await test.step('"make this" keeps 1 lo-fi explore draft built from library components', async () => {
    const r = await send(page, "POST", "/api/sketch-drafts", { marks: SKETCH, name: "pricing" });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.library).toBe("repo");
    expect(r.body.takes).toHaveLength(1);
    expect(r.body.takes![0]!.components.length).toBeGreaterThan(0);
    expect(r.body.explore!.map((d) => d.id)).toEqual(["pricing"]);
    expect(r.body.explore![0]!.fidelity).toBe("lo-fi");
  });

  await test.step("x3 keeps three explore drafts beside each other", async () => {
    const r = await send(page, "POST", "/api/sketch-drafts", { marks: SKETCH, name: "plans", takes: 3 });
    expect(r.status).toBe(200);
    expect(r.body.explore!.map((d) => d.id)).toEqual(["plans-a", "plans-b", "plans-c"]);
    const list = await send(page, "GET", "/api/explore-drafts");
    expect(list.body.drafts!.map((d) => d.id).sort()).toEqual(["plans-a", "plans-b", "plans-c", "pricing"]);
  });

  let sessionRef = "";
  await test.step("nothing in the working tree or on the design's history", async () => {
    expect(git("status", "--porcelain", "--untracked-files=all")).toBe("");
    expect(git("rev-parse", "HEAD")).toBe(head);
    const refs = git("for-each-ref", "--format=%(refname)", "refs/inspa/explore/").split("\n").filter(Boolean);
    expect(refs).toHaveLength(1);
    sessionRef = refs[0]!;
    const session = await send(page, "GET", "/api/session");
    expect(session.status).toBe(200);
    expect(JSON.stringify(session.body)).not.toMatch(/plans-[abc]/);
  });

  await test.step("pick B with a reason: A and C stay on the ref, Rejected with theirs", async () => {
    const r = await send(page, "POST", "/api/explore-drafts/plans-b/pick", {
      losers: ["plans-a", "plans-c"],
      why: "clearest cards",
      reasons: { "plans-a": ["too busy"], "plans-c": ["button too far down"] },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.intent?.status).toBe("picked B");
    expect(r.body.rejected!.map((d) => [d.id, d.rejected?.won, d.rejected?.reasons])).toEqual([
      ["plans-a", "B", ["too busy"]],
      ["plans-c", "B", ["button too far down"]],
    ]);
    expect(git("show", `${sessionRef}:plans-a/explore.json`)).toContain("too busy");
    expect(git("show", `${sessionRef}:_picks/plans/intent.md`)).toContain("picked B");
  });

  const dir = join(tmp, "inspa", "drafts", "plans-b");
  await test.step("Make it real puts exactly the pick into inspa/drafts/plans-b/ with its intent and 0 off-token values", async () => {
    const r = await send(page, "POST", "/api/explore-drafts/plans-b/make-real", {});
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.made?.name).toBe("plans-b");
    expect(existsSync(join(dir, "A.tsx"))).toBe(true);
    expect(readFileSync(join(dir, "intent.md"), "utf8")).toMatch(/make this/);
    const changed = git("status", "--porcelain", "--untracked-files=all", "--", "inspa/drafts");
    expect(changed).toMatch(/plans-b\/A\.tsx/);
    expect(changed).not.toMatch(/plans-[ac]|pricing/);
    const after: Record<string, string> = {};
    for (const f of ["A.tsx", "A.module.css", "A.css"]) if (existsSync(join(dir, f))) after[`inspa/drafts/plans-b/${f}`] = readFileSync(join(dir, f), "utf8");
    const tokens = discoverTokens(tmp, loadConfig(tmp)).tokens;
    expect(checkDiff({ before: {}, after, tokens })).toEqual([]);
    // A one-take screen draft like any other: listed, so the harness serves it.
    const protos = await send(page, "GET", "/api/prototypes");
    expect(JSON.stringify(protos.body)).toContain("plans-b");
    const left = await send(page, "GET", "/api/explore-drafts");
    expect(left.body.drafts!.map((d) => [d.id, Boolean(d.rejected)]).sort()).toEqual([
      ["plans-a", true],
      ["plans-c", true],
      ["pricing", false],
    ]);
  });

  await test.step("Undo takes the files back out of the project and the explore draft back to the ref", async () => {
    const r = await send(page, "POST", "/api/session/undo", {});
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(existsSync(join(dir, "A.tsx"))).toBe(false);
    const back = await send(page, "GET", "/api/explore-drafts");
    expect(back.body.drafts!.map((d) => [d.id, Boolean(d.rejected)]).sort()).toEqual([
      ["plans-a", true],
      ["plans-b", false],
      ["plans-c", true],
      ["pricing", false],
    ]);
    const [ref] = git("for-each-ref", "--format=%(refname)", "refs/inspa/explore/").split("\n").filter(Boolean);
    expect(git("ls-tree", "--name-only", ref!)).toContain("plans-b");
    // Redo puts the pick back in the project and clears it from the ref again.
    const again = await send(page, "POST", "/api/session/redo", {});
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(existsSync(join(dir, "A.tsx"))).toBe(true);
    const cleared = await send(page, "GET", "/api/explore-drafts");
    expect(cleared.body.drafts!.map((d) => d.id).sort()).toEqual(["plans-a", "plans-c", "pricing"]);
  });
});
