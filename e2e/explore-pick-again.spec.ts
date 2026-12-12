// Playwright project `explore-pick-again` (derived from this file, see e2e/projects.mjs): DX-9 follow-ups (#1597;
// master doc › PM-Specs-DX › DX-9, Decisions › Losing options), on examples/ledgerly with INSPA_AGENT=fake:
//   1. Pick A over B and C; Bring back B. History's card reads "brought back", not "picked", and its Why line says
//      "Brought back B", the pick's Why showing B lost with its reasons ending "brought back".
//   2. Plain Pick on A, still the pick: one step ("Picked A again"); B is set aside again with its reasons, C stays in
//      the decision record, and ⌘Z undoes it (B a candidate again).
//   3. Pick it instead on B: Decisions links the pick to the new step, not the original one.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { git, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    {
      id: "s1",
      route: "/invoices",
      label: "Invoices",
      viewport: "desktop",
      x: 0,
      y: 0,
      w: 1280,
      h: 800,
    },
  ],
  sections: [],
  flows: [],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-explore-pick-again-");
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

const repoState = () => ({
  status: git(app, "status", "--porcelain", "--untracked-files=all"),
  head: git(app, "rev-parse", "HEAD"),
  branches: git(app, "for-each-ref", "refs/heads"),
});
const frame = (page: Page, id: string) => page.locator(`[data-frame="explore:${id}"]`);
const pile = (page: Page) => page.locator('[data-frame="s1"]').getByTestId("explore-pile");

/** Pans the canvas until `f`'s top is mid-screen. */
async function panTo(page: Page, f: ReturnType<Page["locator"]>) {
  for (let i = 0; i < 10; i++) {
    const b = (await f.boundingBox())!;
    const [dx, dy] = [b.x + Math.min(b.width / 2, 300) - 720, b.y - 250];
    if (Math.abs(dx) < 120 && Math.abs(dy) < 120) break;
    await page.mouse.move(720, 450);
    await page.mouse.wheel(Math.max(-600, Math.min(600, dx)), Math.max(-600, Math.min(600, dy)));
    await page.waitForTimeout(200);
  }
}

/** Pans explore draft `id` to mid-screen and hovers it: header chips show on hover (V3-02 › Header chips). */
async function hoverFrame(page: Page, id: string) {
  const f = frame(page, id);
  await expect(f).toHaveCount(1, { timeout: 30_000 });
  for (let i = 0; i < 10; i++) {
    const b = (await f.boundingBox())!;
    const [dx, dy] = [b.x + b.width / 2 - 720, b.y - 250];
    if (Math.abs(dx) < 120 && Math.abs(dy) < 120) break;
    await page.mouse.move(720, 450);
    await page.mouse.wheel(Math.max(-600, Math.min(600, dx)), Math.max(-600, Math.min(600, dy)));
    await page.waitForTimeout(200);
  }
  const bb = (await f.boundingBox())!;
  await page.mouse.move(bb.x + bb.width / 2, bb.y + Math.min(bb.height / 2, 200));
}

/** Each explore draft's state as the daemon has it: "candidate", or "rejected (A won)". */
async function drafts(request: APIRequestContext): Promise<Record<string, string>> {
  const res = await request.get(new URL("/api/explore-drafts", baseUrl).toString());
  const { drafts: list } = (await res.json()) as {
    drafts: { id: string; rejected?: { won?: string } }[];
  };
  return Object.fromEntries(list.map((d) => [d.id, d.rejected ? `rejected (${d.rejected.won} won)` : "candidate"]));
}

test.use({ actionTimeout: 20_000 });

async function decision(request: APIRequestContext) {
  const res = await request.get(new URL("/api/decisions", baseUrl).toString());
  const { decisions } = (await res.json()) as {
    decisions: {
      name: string;
      chosen: { letter: string };
      losers: { letter: string; reasons: string[] }[];
      links: { step?: number };
    }[];
  };
  return decisions.find((d) => d.name === "plans");
}
const cur = async (request: APIRequestContext) =>
  ((await (await request.get(new URL("/api/session", baseUrl).toString())).json()) as { session: { cur: number } }).session.cur;

test("#1597: Brought back reads right in History; Pick A again sets B aside, one undo; Pick it instead links the new step", async ({ page, request }, info) => {
  test.setTimeout(200_000);
  const headers = { origin: new URL(baseUrl).origin };
  for (const [name, take, look] of [
    ["plans-a", "A", "Stat first"],
    ["plans-b", "B", "Big preview"],
    ["plans-c", "C", "Split layout"],
  ] as const) {
    const res = await request.post(new URL("/api/explore-drafts", baseUrl).toString(), {
      headers,
      data: {
        name,
        parent: { route: "/invoices" },
        intent: { asked: `Invoices: ${look}` },
        files: {
          [`${take}.tsx`]: `export default function P() { return <main>${look}</main>; }\n`,
        },
      },
    });
    expect(res.status(), await res.text()).toBe(200);
  }
  const pickRes = await request.post(new URL("/api/explore-drafts/plans-a/pick", baseUrl).toString(), {
    headers,
    data: {
      name: "plans",
      losers: ["plans-b", "plans-c"],
      reasons: { "plans-b": ["too busy"] },
    },
  });
  expect(pickRes.status(), await pickRes.text()).toBe(200);
  const firstPick = await cur(request);
  const before = repoState();

  await page.addInitScript(() => {
    try {
      localStorage.setItem("inspa.editor.welcomed", "1");
    } catch {
      /* private window */
    }
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("composer")).toBeVisible({ timeout: 30_000 });
  await expect(pile(page)).toHaveText("2 explore drafts", { timeout: 30_000 });

  // 1. Bring back B (canvas), then History: the card says "brought back" and its Why line "Brought back B".
  await panTo(page, page.locator('[data-frame="s1"]'));
  await pile(page).click();
  await hoverFrame(page, "plans-b");
  await frame(page, "plans-b").getByTestId("editor-frame-bring-back").click();
  await expect(pile(page)).toHaveText("1 explore draft", { timeout: 15_000 });
  // B returns beside A, the pick: right of it, top-aligned, with nothing between them.
  await expect(frame(page, "plans-b").getByTestId("editor-frame-rejected")).toHaveCount(0, { timeout: 15_000 });
  const [a, b] = [(await frame(page, "plans-a").boundingBox())!, (await frame(page, "plans-b").boundingBox())!];
  expect(Math.abs(b.y - a.y)).toBeLessThan(2);
  expect(b.x).toBeGreaterThan(a.x + a.width);
  expect(b.x - (a.x + a.width)).toBeLessThan(a.width / 4);
  await page.getByTestId("editor-steps").click();
  const sheet = page.getByTestId("history");
  await expect(sheet).toBeVisible();
  const back = sheet.getByTestId("history-entry").filter({ hasText: "Brought back B · plans" });
  await expect(back).toHaveCount(1, { timeout: 15_000 });
  // Stored as kind "pick", but nothing on the card says picked: the Why line reads "Brought back B".
  await expect(back).not.toContainText(/picked/i);
  const backLine = back.getByTestId("history-pick");
  await expect(backLine).toContainText("Brought back B");
  await backLine.getByTestId("history-why-toggle").click();
  await expect(backLine.getByTestId("history-why-won-A")).toBeVisible();
  await expect(backLine.getByTestId("history-why-lost-B")).toContainText("brought back");
  await expect(backLine.getByTestId("history-why-lost-C")).toBeVisible();
  await page.screenshot({ path: info.outputPath("history-brought-back.png") });
  await sheet.getByTestId("history-close").click();
  await expect(sheet).toBeHidden();

  // 2. Plain Pick on A (still the pick): one step, B set aside again with its reasons, C kept; ⌘Z undoes it.
  await hoverFrame(page, "plans-a");
  const pickA = frame(page, "plans-a").getByTestId("editor-frame-pick-explore");
  await expect(pickA).toHaveText("Pick", { timeout: 15_000 });
  const beforeAgain = await cur(request);
  await pickA.click();
  await expect(page.getByText("Picked A again")).toBeVisible({
    timeout: 15_000,
  });
  await expect(pile(page)).toHaveText("2 explore drafts", { timeout: 15_000 });
  expect(await drafts(request)).toEqual({
    "plans-a": "candidate",
    "plans-b": "rejected (A won)",
    "plans-c": "rejected (A won)",
  });
  expect(await cur(request)).toBe(beforeAgain + 1);
  const again = (await decision(request))!;
  expect(again.chosen.letter).toBe("A");
  expect(again.losers.map((l) => [l.letter, l.reasons])).toEqual([
    ["B", ["too busy"]],
    ["C", []],
  ]);
  await page.screenshot({ path: info.outputPath("picked-again.png") });
  await page.mouse.click(720, 880);
  await page.keyboard.press("ControlOrMeta+z");
  await expect
    .poll(() => drafts(request), { timeout: 15_000 })
    .toEqual({
      "plans-a": "candidate",
      "plans-b": "candidate",
      "plans-c": "rejected (A won)",
    });
  await expect(pile(page)).toHaveText("1 explore draft", { timeout: 15_000 });

  // 3. Pick it instead on B: the decision links to the new step, not the first pick's.
  expect((await decision(request))!.links.step).toBe(firstPick);
  await hoverFrame(page, "plans-b");
  const instead = frame(page, "plans-b").getByTestId("editor-frame-pick-explore");
  await expect(instead).toHaveText("Pick it instead", { timeout: 15_000 });
  await instead.click();
  await expect(page.getByText("Picked B instead of A")).toBeVisible({
    timeout: 15_000,
  });
  const now = await cur(request);
  const d = (await decision(request))!;
  expect(d.chosen.letter).toBe("B");
  expect(d.links.step).toBe(now);
  expect(d.links.step).not.toBe(firstPick);

  // Nothing reached the working tree, HEAD or a branch.
  expect(repoState()).toEqual(before);
});
