// Playwright project `explore-gate6` (derived from this file, see e2e/projects.mjs): PF-Explore's gate 6 walked end to
// end under the fake agent (#1198; master doc › PF-Explore "The test that proves it (gate 6)", PM-Specs-DX DX-4).
// On a demo copy whose canvas has no screens (a blank explore project), one designer:
//   1. Start: the editor shows the explore project card; `GET /api/explore` names the design system it starts from.
//   2. Sketch + Make this ×3: two boxes sent to `POST /api/sketch-drafts { takes: 3 }`: three lo-fi explore drafts.
//   3. Share a lo-fi link: DX-3 (#1197), `test.fixme` below until it lands.
//   4. Pick B with reasons: `POST /api/explore-drafts/<B>/pick`; the check pass on B finds 0 off-token values.
//      The trail (criteria, a "Picked B" History step, its Why view) is DX-2 (#1196), `test.fixme` below.
//   5. Make it real: `POST /api/explore-drafts/<B>/make-real { to: "draft" }`.
//   6. The hand-off diff: the hand-off's own design check (core `checkBranch`, the check pass's off-token finder) over
//      what the design changed since the start. Any off-token value fails the gate.
// Throughout steps 1 to 4 the working tree, HEAD and every branch stay as they were (FR-19); only step 5 changes them.
// The summary (per-step wall time and History's steps) is printed and attached as `gate6-summary.txt`.
// A second test plants an off-token colour in a picked draft and proves the same gate check goes red on it.
// `GATE6_PLANT=1` plants it in the main walk too, to watch the gate itself fail.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, type APIRequestContext, test } from "@playwright/test";
import { checkBranch, defaultRunner, type Finding } from "@inspa/core";
import { git, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

/** A blank explore project: the app is there, its canvas has no screens yet. */
const WORKSPACE = { schemaVersion: 2, screens: [], flows: [] };
/** The check pass's off-token kinds (guardrails/offSystem.ts); component and client-boundary advice is not a value. */
const OFF_TOKEN = new Set<Finding["kind"]>(["color", "spacing", "font-size", "radius"]);
/**
 * Built at run time from parts so no raw colour literal sits in the repo's sources. Far (ΔE > 2) from every Ledgerly
 * token, so Make it real can't snap it onto one (DX-10, #1538) and it reaches the hand-off as written.
 */
const PLANTED = `#${"e0"}${"1e"}${"5a"}`;
/** Two boxes: a header bar over a content card, as a designer would rough out a new Plans screen. */
const MARKS = [
  { kind: "box", x: 0, y: 0, w: 640, h: 80 },
  { kind: "box", x: 0, y: 120, w: 640, h: 320 },
];

type Rec = { id: string; fidelity?: string };
type Step = { name: string; ms: number };

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-explore-gate6-");
  seedWorkspace(app, WORKSPACE);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

const api = (p: string) => new URL(p, baseUrl).toString();
const headers = () => ({ origin: new URL(baseUrl).origin });

async function post<T>(request: APIRequestContext, p: string, data: unknown): Promise<T> {
  const res = await request.post(api(p), { headers: headers(), data });
  expect(res.status(), `${p}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}

async function getJson<T>(request: APIRequestContext, p: string): Promise<T> {
  const res = await request.get(api(p));
  expect(res.ok(), `${p}: ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

/** What steps 1 to 4 must never change: the working tree, the checked-out commit and every branch. */
function repoState(): { status: string; head: string; branches: string } {
  return {
    status: git(app, "status", "--porcelain"),
    head: git(app, "rev-parse", "HEAD").trim(),
    branches: git(app, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads"),
  };
}

/** The design's history refs (core's session `ref`, one commit per History step) and their tips. */
const sessionRefs = (): Map<string, string> =>
  new Map(
    git(app, "for-each-ref", "--format=%(refname) %(objectname)", "refs/inspa/sessions")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((l) => l.split(" ") as [string, string]),
  );

/** The design whose History a call just moved: the hand-off is made from that ref. */
function movedSession(before: Map<string, string>): string {
  const moved = [...sessionRefs()].filter(([ref, tip]) => before.get(ref) !== tip).map(([ref]) => ref);
  expect(moved, "Make it real is one step on the design's history").toHaveLength(1);
  return moved[0]!;
}

/** The hand-off's design check over what `branch` changed since `base`: only the off-token values. */
async function offTokenValues(branch: string, base: string): Promise<Finding[]> {
  const check = await checkBranch({ root: app, branch, baseRef: base, base, remote: "origin", run: defaultRunner });
  if ("error" in check) throw new Error(`the hand-off's design check failed: ${check.error}`);
  return check.findings.filter((f) => OFF_TOKEN.has(f.kind));
}

/** Gate 6's last line: the pick hands off with 0 off-token values. */
function expectOnToken(found: Finding[]): void {
  expect(
    found.map((f) => `${f.file}:${f.line} ${f.kind} ${f.value}`),
    "the hand-off diff has off-token values (PF-Explore gate 6 needs 0)",
  ).toEqual([]);
}

/** Replace a take's colours with a planted off-token one, through the explore draft's own files route. */
async function plant(request: APIRequestContext, id: string): Promise<void> {
  const { files } = await getJson<{ files: Record<string, string> }>(request, `/api/explore-drafts/${encodeURIComponent(id)}`);
  const take = Object.keys(files).find((f) => /^[A-Z]\.tsx$/.test(f));
  expect(take, `a take in ${Object.keys(files).join(", ")}`).toBeTruthy();
  const code = files[take!]!.replace(/<main\b([^>]*)>/, `<main$1 style={{ color: "${PLANTED}" }}>`);
  const planted = code === files[take!] ? `${code}\nexport const accent = { color: "${PLANTED}" };\n` : code;
  await post(request, `/api/explore-drafts/${encodeURIComponent(id)}/files`, { files: { [take!]: planted } });
}

function summary(steps: Step[], history: string[]): string {
  const total = steps.reduce((s, x) => s + x.ms, 0);
  return [
    "PF-Explore gate 6 (fake agent)",
    ...steps.map((s, i) => `  ${String(i + 1).padStart(2)}. ${s.name.padEnd(34)} ${(s.ms / 1000).toFixed(2).padStart(7)} s`),
    `      ${"total".padEnd(34)} ${(total / 1000).toFixed(2).padStart(7)} s (budget 20 min)`,
    "History steps:",
    ...(history.length ? history.map((h, i) => `  ${i + 1}. ${h}`) : ["  (none)"]),
  ].join("\n");
}

/** History as the design shows it (`GET /api/session/history`, protocol's SessionHistory): each entry, oldest first. */
async function historySteps(request: APIRequestContext): Promise<string[]> {
  const body = await getJson<{ days: Array<{ entries: Array<Record<string, unknown>> }> }>(request, "/api/session/history");
  const entries = body.days.flatMap((d) => d.entries).reverse();
  return entries.map((e) => `${String(e.kind)}: ${String(e.summary ?? e.prompt ?? e.optionSet ?? e.title ?? "")}`);
}

test("gate 6: blank explore project → sketch → Make this ×3 → pick with reasons → Make it real, 0 off-token values", async ({ page, request }, info) => {
  test.setTimeout(240_000);
  const steps: Step[] = [];
  const timed = async <T>(name: string, body: () => Promise<T>): Promise<T> =>
    test.step(name, async () => {
      const t0 = Date.now();
      try {
        return await body();
      } finally {
        steps.push({ name, ms: Date.now() - t0 });
      }
    });

  const start = repoState();
  const base = start.head;

  await timed("Start: blank explore project", async () => {
    const { designSystem } = await getJson<{ designSystem: { source: string } }>(request, "/api/explore");
    expect(["repo", "starter"]).toContain(designSystem.source);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(api("/"));
    await expect(page.getByTestId("editor-explore-project")).toBeVisible({ timeout: 30_000 });
    await info.attach("gate6-start.png", { body: await page.screenshot(), contentType: "image/png" });
  });

  const takes = await timed("Sketch, Make this ×3", async () => {
    const made = await post<{ explore: Rec[] }>(request, "/api/sketch-drafts", { marks: MARKS, takes: 3, name: "plans" });
    expect(made.explore, "three lo-fi explore drafts").toHaveLength(3);
    for (const d of made.explore) expect(d.fidelity ?? "lo-fi").toBe("lo-fi");
    return made.explore.map((d) => d.id);
  });
  // The design session starts with the sketch; its history lives on a private ref, never a branch (ARCH-Target).
  const afterSketch = repoState();
  expect(afterSketch.status, "Make this ×3 left the working tree alone").toBe(start.status);
  expect(afterSketch.head, "Make this ×3 left the checked-out commit alone").toBe(start.head);
  expect(afterSketch.branches, "Make this ×3 made or moved no branch").toBe(start.branches);

  // Step 3 (share a lo-fi link) is DX-3, #1197: see the fixme below.

  const [a, b, c] = takes as [string, string, string];
  await timed("Pick B with reasons", async () => {
    const picked = await post<{ ok: boolean; winner: unknown }>(request, `/api/explore-drafts/${encodeURIComponent(b)}/pick`, {
      losers: [a, c],
      why: "B reads best at a glance; the crit voted 3 to 1",
      reasons: { [a]: ["too busy"], [c]: ["weak on phone"] },
    });
    expect(picked.ok).toBe(true);
    if (process.env.GATE6_PLANT === "1") await plant(request, b);
    const render = await getJson<{ check?: { offToken: number } }>(request, `/api/explore-drafts/${encodeURIComponent(b)}/render`);
    if (process.env.GATE6_PLANT !== "1") expect(render.check?.offToken ?? 0, "the check pass on the pick").toBe(0);
  });
  const beforeReal = repoState();
  expect(beforeReal, "nothing before Make it real changes the working tree or a branch").toEqual(afterSketch);

  const refsBefore = sessionRefs();
  const made = await timed("Make it real", async () => {
    const r = await post<{ ok: boolean; made: { files: string[] } }>(request, `/api/explore-drafts/${encodeURIComponent(b)}/make-real`, {
      to: "draft",
      name: "plans",
    });
    expect(r.ok).toBe(true);
    expect(r.made.files.length, "the pick landed files").toBeGreaterThan(0);
    return r.made;
  });

  const found = await timed("Hand-off diff: off-token check", async () => {
    const branch = movedSession(refsBefore);
    const changed = git(app, "diff", "--name-only", base, branch).trim().split("\n").filter(Boolean);
    expect(changed.length, `the design changed files on ${branch}`).toBeGreaterThan(0);
    for (const f of made.files)
      expect(
        changed.some((c) => c.endsWith(f) || f.endsWith(c)),
        `${f} is in the hand-off diff`,
      ).toBe(true);
    return offTokenValues(branch, base);
  });

  const history = await historySteps(request);
  const text = summary(steps, history);
  console.log(text);
  await info.attach("gate6-summary.txt", { body: text, contentType: "text/plain" });
  expect(
    steps.reduce((s, x) => s + x.ms, 0),
    "gate 6's 20-minute budget",
  ).toBeLessThan(20 * 60_000);
  expectOnToken(found);
});

test("a planted off-token colour in the picked draft turns the gate red", async ({ request }) => {
  test.setTimeout(120_000);
  const made = await post<{ explore: Rec[] }>(request, "/api/sketch-drafts", { marks: MARKS, takes: 1, name: "planted" });
  expect(made.explore).toHaveLength(1);
  const id = made.explore[0]!.id;
  await plant(request, id);
  const render = await getJson<{ check?: { offToken: number } }>(request, `/api/explore-drafts/${encodeURIComponent(id)}/render`);
  expect(render.check?.offToken, "the check pass sees the planted colour").toBeGreaterThan(0);
  const refsBefore = sessionRefs();
  await post(request, `/api/explore-drafts/${encodeURIComponent(id)}/make-real`, { to: "draft", name: "planted" });
  const ref = movedSession(refsBefore);
  // Only what this Make it real added: the design's tip just before it is the base.
  const found = await offTokenValues(ref, refsBefore.get(ref) ?? git(app, "rev-parse", "HEAD").trim());
  expect(found.map((f) => f.value)).toContain(PLANTED);
  // The gate's own assertion fails on it.
  expect(() => expectOnToken(found)).toThrow(/off-token/);
});

test.fixme("DX-3 (#1197): share a lo-fi snapshot link of the three explore drafts; comments pin to their elements", async () => {});

test.fixme("DX-2 (#1196): the pick takes criteria; History shows a 'Picked B' step with its Why view; the branch is untouched", async () => {});
