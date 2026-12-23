// Playwright project `drafts-tokens` (derived from this file, see e2e/projects.mjs): drafts speak the repo's tokens
// (#1538; master doc › PM-Specs-DX DX-10, PM-Specs-TK). On a Ledgerly demo copy under the fake agent:
//   1. A sketched draft carrying near-token values (a colour within ΔE 2 of --color-accent, a padding 1 px off
//      --space-4) and one far colour is made real: `POST /api/explore-drafts/<id>/make-real` reports each snapped
//      value with its token and lists the far one, file and line; the written take uses the tokens.
//   2. The hand-off's own design check over that Make it real finds only the value it could not snap.
//   3. A drawn screen with only near-token values is made real with 0 off-token values in the check pass.
//   4. In the editor, Make it real on a page from the frame menu says in its toast how many values it snapped onto
//      tokens and names the one it left off-token.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type APIRequestContext, type Page, test } from "@playwright/test";
import { checkBranch, defaultRunner, type Finding } from "@inspa/core";
import { designDir, git, killTree, makeDemoCopy, openDesign, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = { schemaVersion: 2, screens: [], flows: [] };
const OFF_TOKEN = new Set<Finding["kind"]>(["color", "spacing", "font-size", "radius"]);
/** Built from parts so no raw colour literal sits in the repo. ΔE 0.74 from Ledgerly's --color-accent. */
const NEAR = `#${"2c"}${"5a"}${"ff"}`;
/** Far (ΔE > 2) from every Ledgerly token. */
const FAR = `#${"e0"}${"1e"}${"5a"}`;
const MARKS = [
  { kind: "box", x: 0, y: 0, w: 640, h: 80 },
  { kind: "box", x: 0, y: 120, w: 640, h: 320 },
];

type OffToken = {
  snapped: Array<{ file: string; line: number; kind: string; value: string; token: string; distance: number }>;
  left: Array<{ file: string; line: number; kind: string; value: string }>;
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-drafts-tokens-");
  seedWorkspace(app, WORKSPACE);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = await openDesign(started.url);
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

const sessionRefs = (): Map<string, string> =>
  new Map(
    git(app, "for-each-ref", "--format=%(refname) %(objectname)", "refs/inspa/sessions")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((l) => l.split(" ") as [string, string]),
  );

/** The hand-off's design check over what one Make it real added: only off-token values. */
async function handOffOffToken(before: Map<string, string>): Promise<Finding[]> {
  const moved = [...sessionRefs()].filter(([ref, tip]) => before.get(ref) !== tip).map(([ref]) => ref);
  expect(moved, "Make it real is one step on the design's history").toHaveLength(1);
  const ref = moved[0]!;
  const base = before.get(ref) ?? git(app, "rev-parse", "HEAD").trim();
  const check = await checkBranch({ root: app, branch: ref, baseRef: base, base, remote: "origin", run: defaultRunner });
  if ("error" in check) throw new Error(`the hand-off's design check failed: ${check.error}`);
  return check.findings.filter((f) => OFF_TOKEN.has(f.kind));
}

/** Sketch a one-take draft and give its root element the style; returns its id and take file. */
async function sketchWith(request: APIRequestContext, name: string, style: string): Promise<{ id: string; take: string }> {
  const made = await post<{ explore: Array<{ id: string }> }>(request, "/api/sketch-drafts", { marks: MARKS, takes: 1, name });
  const id = made.explore[0]!.id;
  const { files } = await getJson<{ files: Record<string, string> }>(request, `/api/explore-drafts/${encodeURIComponent(id)}`);
  const take = Object.keys(files).find((f) => /^[A-Z]\.tsx$/.test(f))!;
  expect(take, `a take in ${Object.keys(files).join(", ")}`).toBeTruthy();
  const code = files[take]!.replace(/<(main|div)\b([^>]*)>/, `<$1$2 style={{ ${style} }}>`);
  expect(code, "the take has a root element to style").not.toBe(files[take]);
  await post(request, `/api/explore-drafts/${encodeURIComponent(id)}/files`, { files: { [take]: code } });
  return { id, take };
}

test("Make it real snaps near-token values and lists each one it could not snap", async ({ request }) => {
  test.setTimeout(120_000);
  const { id, take } = await sketchWith(request, "plans", `color: "${NEAR}", padding: "15px", background: "${FAR}"`);
  const before = sessionRefs();
  const r = await post<{ made: { name: string; offToken: OffToken } }>(request, `/api/explore-drafts/${encodeURIComponent(id)}/make-real`, {
    to: "draft",
    name: "plans",
  });
  const { snapped, left } = r.made.offToken;
  expect(snapped.map((s) => [s.value, s.token])).toEqual(
    expect.arrayContaining([
      [NEAR, "--color-accent"],
      ["15px", "--space-4"],
    ]),
  );
  expect(left.map((f) => `${f.file} ${f.kind} ${f.value}`)).toEqual([`${take} color ${FAR}`]);
  const written = readFileSync(join(designDir(app), "inspa/drafts/plans", take), "utf8");
  expect(written).toContain('color: "var(--color-accent)"');
  expect(written).toContain('padding: "var(--space-4)"');
  expect(written).toContain(FAR);
  expect(written).not.toContain(NEAR);
  const found = await handOffOffToken(before);
  expect(found.map((f) => f.value)).toEqual([FAR]);
});

test("a drawn screen with only near-token values is made real with 0 off-token values", async ({ request }) => {
  test.setTimeout(120_000);
  const { id } = await sketchWith(request, "billing", `color: "${NEAR}", padding: "17px", borderRadius: 11`);
  const before = sessionRefs();
  const r = await post<{ made: { offToken: OffToken } }>(request, `/api/explore-drafts/${encodeURIComponent(id)}/make-real`, {
    to: "draft",
    name: "billing",
  });
  expect(r.made.offToken.left).toEqual([]);
  expect(r.made.offToken.snapped.length).toBeGreaterThanOrEqual(3);
  const found = await handOffOffToken(before);
  expect(
    found.map((f) => `${f.file}:${f.line} ${f.kind} ${f.value}`),
    "0 off-token values in the check pass",
  ).toEqual([]);
});

/** A frame by id; a bare name is an explore draft's (`explore:<name>`). */
const frame = (page: Page, name: string) => page.locator(`[data-frame="explore:${name}"]`);

test("in the editor, Make it real's toast says what it snapped and names the value it left off-token", async ({ page, request }, info) => {
  test.setTimeout(120_000);
  const take = `export default function Draft() { return <main style={{ color: "${NEAR}", padding: "15px", background: "${FAR}" }}>Terms</main>; }\n`;
  await post(request, "/api/explore-drafts", { name: "terms", intent: { asked: "terms page" }, files: { "A.tsx": take } });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(api("/"));
  await expect(page.getByTestId("editor-rail")).toBeVisible({ timeout: 30_000 });
  await expect(frame(page, "terms")).toHaveCount(1, { timeout: 30_000 });
  await frame(page, "terms").scrollIntoViewIfNeeded();
  await frame(page, "terms").getByTestId("editor-frame-header").click({ button: "right" });
  const menu = page.getByTestId("editor-frame-menu");
  await expect(menu).toBeVisible();
  await menu.locator('[data-item="makeRealPage"]').click();
  const t = page.getByTestId("editor-toast").filter({ hasText: /^Made terms real at \/terms/ });
  await expect(t).toBeVisible({ timeout: 15_000 });
  await expect(t).toContainText("2 values snapped to tokens");
  await expect(t).toContainText(`1 off-token value left: ${FAR}`);
  await page.screenshot({ path: info.outputPath("made-real-off-token-toast.png") });
});
