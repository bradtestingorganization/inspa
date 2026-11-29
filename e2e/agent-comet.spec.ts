// E2E for the agent working in the app frame (#63, the master doc's DS-Canvas "Agent working" and C05): the editor
// posts `inspa:glint` {src, agent} to the frame → the kit's spark comet (.k-agent) sits on that element and the agent
// chip (.k-agentchip) under it names the agent and the file → "Blue is you, the spark is the agent": your selection's
// blue box and chip leave the element while the comet is on it → `src: null` stops the comet and the blue comes back.
//
// The glint is posted from the editor page into the frame, as App.tsx does while a run holds an element (no real
// agent in tests). Real Chromium, so the kit's adopted sheet is what draws the comet.
import { type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { PROTOCOL_VERSION } from "@inspa/protocol";
import { APP_FRAME, expectInApp, killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-agent-comet-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

/** Post `inspa:glint` into the app frame from the editor, as App.tsx does. */
const glint = (page: Page, src: string | null, agent?: string) =>
  page.evaluate(({ sel, msg }) => (document.querySelector(sel) as HTMLIFrameElement).contentWindow!.postMessage(msg, "*"), {
    sel: APP_FRAME,
    msg: { type: "inspa:glint", version: PROTOCOL_VERSION, src, ...(agent ? { agent } : {}) },
  });

const boxOf = (l: ReturnType<ReturnType<Page["frameLocator"]>["locator"]>) =>
  l.evaluate((el) => (({ left, top, width, height }) => ({ left, top, width, height }))(el.getBoundingClientRect()));

test("the comet takes the blue's place on the element a run holds, names the agent, and gives it back (#63)", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto(inspaUrl);
  const frame = page.frameLocator(APP_FRAME);
  await expectInApp(page, () => expect(frame.locator("h1").first()).toBeVisible({ timeout: 30_000 }));
  const target = frame.locator("h1[data-inspa-src]").first();
  const src = await target.getAttribute("data-inspa-src");
  expect(src).toBeTruthy();
  const sel = frame.locator('[data-inspa-overlay="select"]').first();
  const selchip = frame.locator('[data-inspa-overlay="selchip"]');
  const comet = frame.locator('[data-inspa-overlay="agent"]');
  const chip = frame.locator('[data-inspa-overlay="agentchip"]');
  // Clicked until selected: the overlay may still be connecting, so the first clicks can miss.
  await expect(async () => {
    await target.click();
    await expect(sel).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 30_000 });
  await expect(selchip).toBeVisible();
  await expect(comet).toBeHidden();

  await glint(page, src, "Claude Code");
  await expect(comet).toBeVisible();
  await expect(comet).toHaveClass("k-agent");
  const file = src!.replace(/(:\d+)+$/, "").split("/").pop()!;
  await expect(chip.locator("b")).toHaveText("Claude Code");
  await expect(chip.locator("span")).toHaveText(`Editing ${file}`);
  await expect(chip).toHaveCSS("height", "22px");
  await expect(comet).toHaveCSS("pointer-events", "none");
  const [t, c] = await Promise.all([boxOf(target), boxOf(comet)]);
  expect(c).toEqual(t);
  // The blue leaves it: no box, no chip on the element the agent is editing.
  await expect(sel).toBeHidden();
  await expect(selchip).toBeHidden();

  // Without a name the chip says "Agent".
  await glint(page, src);
  await expect(chip.locator("b")).toHaveText("Agent");

  // The run lets go: the comet stops and the selection is blue again, where it was.
  await glint(page, null);
  await expect(comet).toBeHidden();
  await expect(chip).toBeHidden();
  await expect(sel).toBeVisible();
  await expect(selchip).toBeVisible();
  expect(await boxOf(sel)).toEqual(t);
});
