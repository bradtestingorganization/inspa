// Playwright project `explore-drafts` (derived from this file, see e2e/projects.mjs): the drafts half of gate 6 (#656, FR-19, P0-12, OV-12, P1-9): on Ledgerly with the fake agent, "make this" on a boxes-and-arrows sketch keeps 1 lo-fi explore draft built from the library (x3 keeps three), nothing reaches the working tree or the design's history, a pick with a reason leaves the other two Rejected on refs/inspa/explore/<session>, and Make it real puts exactly the pick into inspa/drafts/<name>/ with its intent.md and 0 off-token values; Undo takes the files back out and the explore draft back to the ref, Redo clears it again; starts `inspa` itself
//
// The canvas side (the Explore badge, "make this" in the sketch toolbar, Make it real in the frame menu) is the
// editor's (#560, #586), so this spec sends the requests from the canvas page, as the canvas will.
// Runs against a throwaway copy of examples/ledgerly (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkDiff } from "@inspa/core/guardrails";
import { discoverTokens, loadConfig } from "@inspa/core";
import { sketchDraftCommand } from "@inspa/protocol";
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
/** The design's history (refs/inspa/sessions/*): every draft path any of its commits touched, and its head commits' trees. */
const designHistory = () => {
  const refs = git("for-each-ref", "--format=%(refname)", "refs/inspa/sessions/").split("\n").filter(Boolean);
  if (!refs.length) return { refs, touched: "", tree: "" };
  return {
    refs,
    touched: git("log", "--format=", "--name-only", ...refs, "--", "inspa/drafts"),
    tree: refs.map((r) => git("ls-tree", "-r", "--name-only", r, "--", "inspa/drafts")).join("\n"),
  };
};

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
    // No commit of the design's history holds an explore draft (Decisions › Losing options: outside the branch).
    const history = designHistory();
    expect(history.refs.length, "the design has a history before the pick").toBeGreaterThan(0);
    expect(history.touched).not.toMatch(/plans-[abc]|pricing/);
    expect(history.tree).not.toMatch(/plans-[abc]|pricing/);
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
    // The design's history gains the pick and nothing of the losers or the untouched draft, in any commit.
    const history = designHistory();
    expect(history.refs.length, "Make it real is a step in the design's history").toBeGreaterThan(0);
    expect(history.tree).toMatch(/inspa\/drafts\/plans-b\/A\.tsx/);
    expect(history.touched).toMatch(/inspa\/drafts\/plans-b\//);
    expect(history.touched).not.toMatch(/plans-[ac]\/|pricing\//);
    expect(history.tree).not.toMatch(/plans-[ac]\/|pricing\//);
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

interface Render {
  fidelity: string;
  takes: string[];
  pages: Record<string, string>;
  folder: string;
  changed: boolean;
  check: { offToken: number; proposals: unknown[] };
}

/** Open a take's page on the app's dev server (the canvas frame's origin) and wait for its content. */
async function openTake(page: Page, pagePath: string, text: string, shot: string): Promise<void> {
  const app = new URL((await page.locator('[data-testid="canvas-screen"] iframe').first().getAttribute("src")) ?? "/", inspaUrl);
  const view = await page.context().newPage();
  await view.setViewportSize({ width: 1280, height: 800 });
  await view.goto(new URL(pagePath, app).toString());
  await expect(view.getByText(text).first()).toBeVisible({ timeout: 30_000 });
  await view.screenshot({ path: test.info().outputPath(shot) });
  await view.close();
}

test("FR-19 / P0-12 / RN-11: an explore draft renders from the ref, and a prompt has the agent make one", async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto(inspaUrl);
  await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
  const head = git("rev-parse", "HEAD");
  // The test before this one may leave its pick made real (Redo), so "clean" means nothing changed from here on.
  const status = () => git("status", "--porcelain", "--untracked-files=all");
  const baseline = status();
  const clean = () => (status() === baseline ? "" : status());

  let first = "";
  await test.step('"make this" renders at its harness page, lo-fi, git status clean', async () => {
    const made = await send(page, "POST", "/api/sketch-drafts", { marks: SKETCH, name: "rendered" });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    const r = (await send(page, "GET", "/api/explore-drafts/rendered/render")) as unknown as { status: number; body: Render };
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ fidelity: "lo-fi", takes: ["A"], changed: true, check: { offToken: 0 } });
    first = r.body.folder;
    expect(existsSync(join(tmp, first, "A.tsx"))).toBe(true);
    await openTake(page, r.body.pages.A!, "Pick a plan", "explore-draft-render.png");
    expect(clean()).toBe("");
  });

  await test.step("adding a take moves the ref: the render follows; throwing it away removes the copy", async () => {
    const take = (await send(page, "GET", "/api/explore-drafts/rendered")).body as unknown as { files: Record<string, string> };
    const b = take.files["A.tsx"]!.replace("Pick a plan", "Choose your plan");
    expect((await send(page, "POST", "/api/explore-drafts/rendered/files", { files: { "B.tsx": b } })).status).toBe(200);
    const r = (await send(page, "GET", "/api/explore-drafts/rendered/render")) as unknown as { body: Render };
    expect(r.body).toMatchObject({ takes: ["A", "B"], changed: true });
    expect(r.body.folder).not.toBe(first);
    expect(existsSync(join(tmp, first))).toBe(false);
    await openTake(page, r.body.pages.B!, "Choose your plan", "explore-draft-take-b.png");
    expect(clean()).toBe("");
    expect((await send(page, "DELETE", "/api/explore-drafts/rendered")).status).toBe(200);
    expect(existsSync(join(tmp, r.body.folder))).toBe(false);
    expect(clean()).toBe("");
  });

  await test.step("a prompt in the explore project keeps one explore draft; 0 off-token values; x3 gives three", async () => {
    const before = git("for-each-ref", "--format=%(refname) %(objectname)", "refs/heads/");
    const r = await send(page, "POST", "/api/explore-drafts", { prompt: "A calmer plan picker", name: "calmer" });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.explore!.map((d) => [d.id, d.fidelity])).toEqual([["calmer", "lo-fi"]]);
    const shown = (await send(page, "GET", "/api/explore-drafts/calmer/render")) as unknown as { body: Render };
    expect(shown.body.check).toEqual({ offToken: 0, proposals: [] });
    await openTake(page, shown.body.pages.A!, "A calmer plan picker", "explore-draft-prompt.png");
    const three = await send(page, "POST", "/api/explore-drafts", { prompt: "A calmer plan picker", name: "calm", takes: 3 });
    expect(three.body.explore!.map((d) => d.id)).toEqual(["calm-a", "calm-b", "calm-c"]);
    expect(clean()).toBe("");
    expect(git("rev-parse", "HEAD")).toBe(head);
    expect(git("for-each-ref", "--format=%(refname) %(objectname)", "refs/heads/")).toBe(before);
    expect(git("worktree", "list").split("\n")).toHaveLength(1);
  });

  await test.step("a prompt on an explore draft keeps a new one beside it; the one it started from stays as it was", async () => {
    const source = (await send(page, "GET", "/api/explore-drafts/calmer")).body as unknown as { files: Record<string, string> };
    const r = await send(page, "POST", "/api/explore-drafts/calmer/prompt", { prompt: "Make the heading friendlier" });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.explore!.map((d) => [d.id, d.fidelity])).toEqual([["calmer-2", "lo-fi"]]);
    expect(((await send(page, "GET", "/api/explore-drafts/calmer")).body as unknown as { files: unknown }).files).toEqual(source.files);
    const shown = (await send(page, "GET", "/api/explore-drafts/calmer-2/render")) as unknown as { body: Render };
    expect(shown.body.check).toEqual({ offToken: 0, proposals: [] });
    await openTake(page, shown.body.pages.A!, "A calmer plan picker", "explore-draft-prompt-on-draft.png");
    const three = await send(page, "POST", "/api/explore-drafts/calmer/prompt", { prompt: "Make the heading friendlier", takes: 3 });
    expect(three.body.explore!.map((d) => d.id)).toEqual(["calmer-a", "calmer-b", "calmer-c"]);
    expect(clean()).toBe("");
    expect(git("rev-parse", "HEAD")).toBe(head);
  });

  await test.step("Make it real clears its rendered copy; Undo brings the draft back and it renders again", async () => {
    const shown = (await send(page, "GET", "/api/explore-drafts/calmer-2/render")) as unknown as { body: Render };
    expect(existsSync(join(tmp, shown.body.folder))).toBe(true);
    const made = await send(page, "POST", "/api/explore-drafts/calmer-2/make-real", {});
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect(existsSync(join(tmp, shown.body.folder))).toBe(false);
    expect(existsSync(join(tmp, "inspa", "drafts", made.body.made!.name, "A.tsx"))).toBe(true);
    expect((await send(page, "POST", "/api/session/undo", {})).status).toBe(200);
    expect(existsSync(join(tmp, "inspa", "drafts", made.body.made!.name, "A.tsx"))).toBe(false);
    const back = (await send(page, "GET", "/api/explore-drafts/calmer-2/render")) as unknown as { status: number; body: Render };
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(existsSync(join(tmp, back.body.folder, "A.tsx"))).toBe(true);
    expect(clean()).toBe("");
  });
});

test("FR-19 (#775): explore drafts beside Invoices start from its code, and the pick goes back onto /invoices", async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto(inspaUrl);
  await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
  const file = "src/billing/InvoicesPage.tsx";
  const parent = { route: "/invoices", file };
  const original = readFileSync(join(tmp, file), "utf8");
  const head = git("rev-parse", "HEAD");
  const status = () => git("status", "--porcelain", "--untracked-files=all");
  const baseline = status();
  const sessionTip = () => git("for-each-ref", "--format=%(refname) %(objectname)", "refs/heads/");

  await test.step("a prompt beside Invoices: one explore draft that renders the Invoices screen; nothing else changes", async () => {
    const tip = sessionTip();
    const r = await send(page, "POST", "/api/explore-drafts", { prompt: "explore a calmer Invoices", name: "beside", parent });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.explore!.map((d) => d.id)).toEqual(["beside"]);
    const shown = (await send(page, "GET", "/api/explore-drafts/beside/render")) as unknown as { body: Render };
    expect(shown.body.check).toEqual({ offToken: 0, proposals: [] });
    // The take is the Invoices screen itself (its header actions), not a blank page with the prompt on it.
    await openTake(page, shown.body.pages.A!, "New invoice", "explore-draft-beside-invoices.png");
    expect(status()).toBe(baseline);
    expect(git("rev-parse", "HEAD")).toBe(head);
    expect(sessionTip()).toBe(tip);
  });

  await test.step("x3 gives three beside Invoices; pick one with a reason, the others stay Rejected", async () => {
    const three = await send(page, "POST", "/api/explore-drafts", { prompt: "explore a calmer Invoices", name: "inv", parent, takes: 3 });
    expect(three.body.explore!.map((d) => d.id)).toEqual(["inv-a", "inv-b", "inv-c"]);
    const picked = await send(page, "POST", "/api/explore-drafts/inv-b/pick", {
      losers: ["inv-a", "inv-c"],
      why: "calmest",
      reasons: { "inv-a": ["too loud"], "inv-c": ["too busy"] },
    });
    expect(picked.status, JSON.stringify(picked.body)).toBe(200);
    const listed = (await send(page, "GET", "/api/explore-drafts")).body.drafts!;
    for (const id of ["inv-a", "inv-c"]) expect(listed.find((d) => d.id === id)?.rejected).toBeTruthy();
    expect(status()).toBe(baseline);
  });

  await test.step("Make it real onto /invoices: one step, 0 off-token values; Undo puts the file and the draft back", async () => {
    const made = await send(page, "POST", "/api/explore-drafts/inv-b/make-real", { to: "route" });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    const now = readFileSync(join(tmp, file), "utf8");
    expect(now).not.toBe(original);
    expect(now).toContain('from "../components/Button.js"');
    expect(now).not.toContain("as default");
    expect(status()).toContain(file);
    const tokens = discoverTokens(tmp, loadConfig(tmp)).tokens;
    expect(checkDiff({ before: { [file]: original }, after: { [file]: now }, tokens })).toEqual([]);
    expect((await send(page, "POST", "/api/session/undo", {})).status).toBe(200);
    expect(readFileSync(join(tmp, file), "utf8")).toBe(original);
    expect((await send(page, "GET", "/api/explore-drafts")).body.drafts!.some((d) => d.id === "inv-b")).toBe(true);
    expect(status()).toBe(baseline);
  });

  await test.step("the Invoices file changed since the seed: onto the route is refused in plain words; as a draft works", async () => {
    writeFileSync(join(tmp, file), original.replace('title="Invoices"', 'title="All invoices"'));
    const refused = await send(page, "POST", "/api/explore-drafts/beside/make-real", { to: "route" });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatch(/changed since this explore draft started from it/);
    const asDraft = await send(page, "POST", "/api/explore-drafts/beside/make-real", {});
    expect(asDraft.status, JSON.stringify(asDraft.body)).toBe(200);
    expect(existsSync(join(tmp, "inspa", "drafts", asDraft.body.made!.name, "A.tsx"))).toBe(true);
    expect((await send(page, "POST", "/api/session/undo", {})).status).toBe(200);
    writeFileSync(join(tmp, file), original);
  });
});

test("OV-12 / FR-16 (#775): make this over Invoices starts each take from the screen, and the pick goes back onto it", async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto(inspaUrl);
  await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
  const file = "src/billing/InvoicesPage.tsx";
  const parent = { route: "/invoices", file };
  const original = readFileSync(join(tmp, file), "utf8");
  const head = git("rev-parse", "HEAD");
  const status = () => git("status", "--porcelain", "--untracked-files=all");
  const baseline = status();

  await test.step("make this on marks over Invoices: one explore draft that is the Invoices screen, not a blank lo-fi page", async () => {
    const r = await send(page, "POST", "/api/sketch-drafts", { marks: SKETCH, name: "over", parent });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const body = r.body as unknown as { library: string; intent: { asked: string; references: string[] }; explore: Array<{ id: string; parent: unknown }> };
    // The reply is what the protocol says it is, so a schema-typed client reads it as sent.
    expect(sketchDraftCommand.response.safeParse(r.body).success).toBe(true);
    expect(body.library).toBe("screen");
    expect(body.explore.map((d) => d.id)).toEqual(["over"]);
    expect(body.explore[0]!.parent).toEqual(parent);
    // PF-Explore 02: "make this" gives one lo-fi draft (a view only; the code is the real screen).
    expect((body.explore[0] as { fidelity?: string }).fidelity).toBe("lo-fi");
    expect(body.intent.asked).toMatch(/^make this: 4 boxes, 2 arrows \(box 2 → box 4, box 3 → box 4\), notes: "box 1: Pick a plan", "box 4: Continue"$/);
    expect(body.intent.references.some((x) => x.startsWith("started from screen /invoices (src/billing/InvoicesPage.tsx, version "))).toBe(true);
    // Words: what the designer reads of the reply says nothing in git terms (Decisions › "Words").
    const said = [body.intent.asked, ...body.intent.references].join("\n");
    expect(said).not.toMatch(/\b(?:git|commits?|branch(?:es)?|refs?|HEAD|diffs?|worktrees?)\b/i);
    const shown = (await send(page, "GET", "/api/explore-drafts/over/render")) as unknown as { body: Render };
    expect(shown.body.check).toEqual({ offToken: 0, proposals: [] });
    await openTake(page, shown.body.pages.A!, "New invoice", "make-this-over-invoices.png");
    expect(status()).toBe(baseline);
    expect(git("rev-parse", "HEAD")).toBe(head);
  });

  await test.step("x3 over Invoices gives three explore drafts beside it", async () => {
    const three = await send(page, "POST", "/api/sketch-drafts", { marks: SKETCH, name: "overs", parent, takes: 3 });
    expect(three.status, JSON.stringify(three.body)).toBe(200);
    expect(three.body.explore!.map((d) => d.id)).toEqual(["overs-a", "overs-b", "overs-c"]);
    expect(status()).toBe(baseline);
  });

  await test.step("Make it real onto /invoices puts the take back on the screen; Undo restores it", async () => {
    const made = await send(page, "POST", "/api/explore-drafts/over/make-real", { to: "route" });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect(readFileSync(join(tmp, file), "utf8")).not.toBe(original);
    expect((await send(page, "POST", "/api/session/undo", {})).status).toBe(200);
    expect(readFileSync(join(tmp, file), "utf8")).toBe(original);
    expect(status()).toBe(baseline);
  });
});

test.describe("acceptance 4: a repo with no component library", () => {
  let bare = "";
  let bareInspa: ChildProcess | undefined;
  let bareUrl = "";
  const bareGit = (...args: string[]) => execFileSync("git", args, { cwd: bare, encoding: "utf8" }).trim();

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    bare = makeDemoCopy(".e2e-explore-starter-");
    // An app with no components of its own: one default-export page and its tokens, nothing a library scan picks up.
    for (const d of ["components", "layout", "billing", "App.test.tsx", "states.test.tsx", "loader.test.tsx", "App.css"])
      rmSync(join(bare, "src", d), { recursive: true, force: true });
    writeFileSync(join(bare, "src", "App.tsx"), "export default function App() {\n  return (\n    <main>\n      <h1>Ledgerly</h1>\n    </main>\n  );\n}\n");
    writeFileSync(
      join(bare, "src", "main.tsx"),
      readFileSync(join(bare, "src", "main.tsx"), "utf8").replace('import { App } from "./App.js";', 'import App from "./App.js";'),
    );
    bareGit("add", "-A");
    bareGit("commit", "-q", "-m", "no component library", "--no-gpg-sign");
    seedWorkspace(bare, { schemaVersion: 2, screens: [{ id: "s1", route: "/invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }] });
    const started = await startInspa(bare);
    bareInspa = started.child;
    bareUrl = started.url;
  });

  test.afterAll(async () => {
    if (bareInspa) await killTree(bareInspa);
    if (bare) await removeDir(bare);
    expect(bare && existsSync(bare), `temp dir ${bare} should be removed`).toBeFalsy();
  });

  test("the starter-kit explore draft renders at its page with its kit, git status clean", async ({ page }) => {
    test.setTimeout(240_000);
    await page.goto(bareUrl);
    await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
    const clean = () => bareGit("status", "--porcelain", "--untracked-files=all");
    expect(clean()).toBe("");
    const ds = await send(page, "GET", "/api/explore");
    expect(ds.body.designSystem?.source).toBe("starter");
    const made = await send(page, "POST", "/api/sketch-drafts", { marks: SKETCH, name: "starter" });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect(made.body.library).toBe("starter");
    const r = (await send(page, "GET", "/api/explore-drafts/starter/render")) as unknown as { status: number; body: Render & { files: string[] } };
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ fidelity: "lo-fi", takes: ["A"], check: { offToken: 0 } });
    expect(r.body.files).toEqual(expect.arrayContaining(["A.tsx", "kit/Button.tsx", "kit/tokens.css"]));
    const app = new URL((await page.locator('[data-testid="canvas-screen"] iframe').first().getAttribute("src")) ?? "/", bareUrl);
    const view = await page.context().newPage();
    await view.setViewportSize({ width: 1280, height: 800 });
    await view.goto(new URL(r.body.pages.A!, app).toString());
    await expect(view.getByText("Pick a plan").first()).toBeVisible({ timeout: 30_000 });
    // The kit's own components drew it: its Button is on the page.
    await expect(view.getByRole("button").first()).toBeVisible();
    await view.screenshot({ path: test.info().outputPath("explore-draft-starter-kit.png") });
    await view.close();
    expect(clean()).toBe("");
  });
});
