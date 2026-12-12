// Playwright project `overlay-force-target` (derived from this file, see e2e/projects.mjs): pinning an interaction
// state on the element the editor names (#1685, master doc › PM-Specs-MO › MO-2 "state forcing in the overlay", for
// MO-1's state pins). Editor 2 keeps the selection itself, so the frame's overlay has none: `inspa:force-state`
// carries the element's stamp (`src`) and the overlay forces that element, on examples/ledgerly behind `?editor=2`.
//   1. Press pinned on the Sidebar, then `.sidebar:active { scale: 0.97 }` written to Sidebar.css: after hot reload
//      the frame's .sidebar computes scale 0.97 (the pointer is nowhere near it); unpinning puts it back to none.
//   2. Without `src` (and no overlay selection) nothing is forced: the rule is there, scale stays none.
//   3. Hover pinned on the Sidebar with a `.sidebar:hover` fill already in Sidebar.css: the fill shows in a fresh
//      page with the pointer elsewhere (the #1685 comment's 1-in-5 Hover gap).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  killTree,
  makeDemoCopy,
  removeDir,
  seedWorkspace,
  startInspa,
} from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    {
      id: "s2",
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
let original = "";
const css = () => join(app, "src", "layout", "Sidebar.css");

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-overlay-force-target-");
  seedWorkspace(app, WORKSPACE);
  original = readFileSync(css(), "utf8");
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(
    app && existsSync(app),
    `demo copy ${app} should be removed`,
  ).toBeFalsy();
});

test.afterEach(() => {
  if (app && readFileSync(css(), "utf8") !== original)
    writeFileSync(css(), original);
});

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("iframe.ed-app")).toHaveAttribute(
    "data-loaded",
    "",
    { timeout: 60_000 },
  );
  const frame = page.frameLocator("iframe.ed-app");
  await expect(frame.locator(".sidebar")).toBeVisible({ timeout: 60_000 });
  // Keep the real pointer off the frame, so only a forced state can match :hover or :active.
  await page.mouse.move(1430, 890);
  return frame;
}

/** The Sidebar's stamp, as the editor's selection names it. */
async function sidebarSrc(page: Page): Promise<string> {
  const src = await page
    .frameLocator("iframe.ed-app")
    .locator(".sidebar")
    .getAttribute("data-inspa-src");
  expect(src, "the Sidebar carries a source stamp").toBeTruthy();
  return src!;
}

/** Post `inspa:force-state` into the app frame from the editor's window, as the editor does. */
async function force(
  page: Page,
  state: "hover" | "active" | null,
  src?: string,
) {
  await page.evaluate(
    ({ state, src }) => {
      const iframe = document.querySelector<HTMLIFrameElement>("iframe.ed-app");
      iframe?.contentWindow?.postMessage(
        {
          type: "inspa:force-state",
          version: 1,
          state,
          ...(src ? { src } : {}),
        },
        "*",
      );
    },
    { state, src },
  );
}

function computed(page: Page, prop: "scale" | "backgroundColor") {
  return page
    .frameLocator("iframe.ed-app")
    .locator(".sidebar")
    .evaluate((el, prop) => getComputedStyle(el)[prop], prop);
}

function forcedAttr(page: Page) {
  return page
    .frameLocator("iframe.ed-app")
    .locator(".sidebar")
    .getAttribute("data-inspa-force");
}

/** Whether the frame's stylesheets hold `.sidebar:<state>` with `prop` (the hot reload landed). */
function ruleLoaded(page: Page, state: string, prop: string) {
  return page
    .frameLocator("iframe.ed-app")
    .locator("body")
    .evaluate(
      (_body, { state, prop }) => {
        for (const sheet of Array.from(document.styleSheets)) {
          let rules: CSSRuleList;
          try {
            rules = sheet.cssRules;
          } catch {
            continue;
          }
          for (const r of Array.from(rules)) {
            if (
              r instanceof CSSStyleRule &&
              r.selectorText === `.sidebar:${state}` &&
              r.style.getPropertyValue(prop)
            )
              return true;
          }
        }
        return false;
      },
      { state, prop },
    );
}

test("Press pinned on the element the editor names shows a :active rule written while pinned; unpin restores", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await open(page);
  const src = await sidebarSrc(page);
  expect(await computed(page, "scale")).toBe("none");

  await force(page, "active", src);
  await expect.poll(() => forcedAttr(page), { timeout: 10_000 }).toBe("active");

  writeFileSync(css(), `${original}\n.sidebar:active {\n  scale: 0.97;\n}\n`);
  await expect
    .poll(() => ruleLoaded(page, "active", "scale"), { timeout: 30_000 })
    .toBe(true);
  await expect
    .poll(() => computed(page, "scale"), { timeout: 30_000 })
    .toBe("0.97");

  await force(page, null);
  await expect.poll(() => forcedAttr(page), { timeout: 10_000 }).toBeNull();
  await expect
    .poll(() => computed(page, "scale"), { timeout: 10_000 })
    .toBe("none");
});

test("with no src and no overlay selection, a pinned Press forces nothing", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await open(page);
  writeFileSync(css(), `${original}\n.sidebar:active {\n  scale: 0.97;\n}\n`);
  await expect
    .poll(() => ruleLoaded(page, "active", "scale"), { timeout: 30_000 })
    .toBe(true);

  await force(page, "active");
  // The force sheet is built (the rule is copied), but no element is named, so none carries the attribute.
  await expect
    .poll(
      () =>
        page
          .frameLocator("iframe.ed-app")
          .locator("style")
          .evaluateAll((els) =>
            els.some((s) => /data-inspa-force/.test(s.textContent ?? "")),
          ),
      {
        timeout: 10_000,
      },
    )
    .toBe(true);
  expect(await forcedAttr(page)).toBeNull();
  expect(await computed(page, "scale")).toBe("none");
  await force(page, null);
});

test("Hover pinned on the named element shows a :hover fill already in the file, pointer elsewhere", async ({
  page,
}) => {
  test.setTimeout(120_000);
  writeFileSync(
    css(),
    `${original}\n.sidebar:hover {\n  background-color: var(--color-accent);\n}\n`,
  );
  await open(page);
  await expect
    .poll(() => ruleLoaded(page, "hover", "background-color"), {
      timeout: 30_000,
    })
    .toBe(true);
  const rest = await computed(page, "backgroundColor");

  await force(page, "hover", await sidebarSrc(page));
  await expect.poll(() => forcedAttr(page), { timeout: 10_000 }).toBe("hover");
  await expect
    .poll(() => computed(page, "backgroundColor"), { timeout: 10_000 })
    .not.toBe(rest);
  const accent = await page
    .frameLocator("iframe.ed-app")
    .locator(".sidebar")
    .evaluate((el) => {
      const probe = document.createElement("div");
      probe.style.backgroundColor = "var(--color-accent)";
      el.parentElement!.appendChild(probe);
      const c = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return c;
    });
  expect(await computed(page, "backgroundColor")).toBe(accent);

  await force(page, null);
  await expect
    .poll(() => computed(page, "backgroundColor"), { timeout: 10_000 })
    .toBe(rest);
});
