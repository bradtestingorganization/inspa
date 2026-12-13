// Playwright project `editor-token-preview-speed` (derived from this file, see e2e/projects.mjs): the instant token
// preview's speed budget on Ledgerly (TK-2, #1534, line 6; master doc › PM-Specs-TK, E14-System › SY-6, ARCH-Target's
// 'direct edit visible (optimistic) ≤ 100 ms'). With two live screens of a copy of examples/ledgerly and the fake
// agent:
// - picking a new --color-accent in the Design system sheet's colour picker shows it on every live frame (the
//   active sidebar link's background, on every screen) before anything is written;
// - the time from the picker's input event in the editor to the first animation frame in which each live frame has
//   the new colour is measured in the pages, not by Playwright's polling: the editor stamps the input event and a
//   watcher inside each app frame stamps the rAF after its link's colour changes, both as epoch times
//   (timeOrigin + now), since the editor and the frames have different time origins;
// - over SAMPLES picks after WARMUP, the median of the slowest frame per pick is held to the 100 ms budget (the
//   p95 and every sample are printed and attached);
// - Revert puts each frame's own colour back and nothing was ever written.
import type { ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { expect, type FrameLocator, type Page, test } from "@playwright/test";
import {
  killTree,
  makeDemoCopy,
  removeDir,
  seedWorkspace,
  startInspa,
} from "./helpers";
import { median, p95 } from "./perf-stats.mjs";

// A trace snapshots both pages around every action, inside the measured window (see perf in e2e/projects.mjs).
test.use({ trace: "off" });

/** ARCH-Target › Budgets: direct edit visible (optimistic) ≤ 100 ms; PM-Specs-TK TK-2: instant preview under 100 ms. */
const BUDGET_MS = 100;
const WARMUP = 2;
const SAMPLES = 10;
/** Ledgerly's --color-accent (src/tokens.css), the active sidebar link, on every screen. */
const OWN = "rgb(43, 89, 255)";
/** Painted with --color-accent on every Ledgerly screen (src/layout/Sidebar.css). */
const ACCENT = ".sidebar__link--active";
const PICKS = [
  "#e8590c",
  "#2f9e44",
  "#ae3ec9",
  "#f08c00",
  "#1098ad",
  "#c2255c",
];
const rgb = (hex: string) =>
  `rgb(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)})`;

const SCREENS = [
  {
    id: "s1",
    route: "/",
    label: "Invoices",
    viewport: "desktop",
    x: 0,
    y: 0,
    w: 1280,
    h: 800,
  },
  {
    id: "s2",
    route: "/settings",
    label: "Settings",
    viewport: "desktop",
    x: 1400,
    y: 0,
    w: 1280,
    h: 800,
  },
];
const WORKSPACE = {
  schemaVersion: 2,
  screens: SCREENS,
  sections: [],
  flows: [],
};

/** Arms a watcher in an app frame: resolves `window.__tkSeen` with the epoch time of the rAF after the active sidebar link turns `want`. */
async function arm(doc: FrameLocator, want: string): Promise<void> {
  await doc.locator("html").evaluate(
    (html, [want, sel]) => {
      const w = window as unknown as {
        __tkSeen: number | null;
        __tkStop?: () => void;
      };
      w.__tkStop?.();
      w.__tkSeen = null;
      const el = document.querySelector(sel) ?? html;
      const now = () => performance.timeOrigin + performance.now();
      const check = () => {
        if (
          w.__tkSeen !== null ||
          getComputedStyle(el).backgroundColor !== want
        )
          return;
        requestAnimationFrame(() => {
          if (w.__tkSeen === null) w.__tkSeen = now();
        });
      };
      const mo = new MutationObserver(check);
      mo.observe(html, { attributes: true, attributeFilter: ["style"] });
      w.__tkStop = () => mo.disconnect();
    },
    [want, ACCENT] as const,
  );
}

const seen = (doc: FrameLocator) =>
  doc
    .locator("html")
    .evaluate(
      () => (window as unknown as { __tkSeen: number | null }).__tkSeen,
    );

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-token-preview-speed-");
  seedWorkspace(app, WORKSPACE);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
});

async function openCanvas(page: Page): Promise<FrameLocator[]> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    try {
      localStorage.setItem("inspa.editor.welcomed", "1");
    } catch {
      // Storage blocked: the toast just shows.
    }
  });
  await page.goto(baseUrl);
  await expect(page.getByTestId("editor-frame")).toHaveCount(SCREENS.length, {
    timeout: 30_000,
  });
  const docs: FrameLocator[] = [];
  for (const s of SCREENS) {
    const frame = page.locator(`[data-frame="${s.id}"]`);
    await expect(frame.getByTestId("editor-frame-body")).toHaveAttribute(
      "data-detail",
      "live",
      { timeout: 30_000 },
    );
    await expect(frame.locator("iframe")).toHaveAttribute("data-loaded", "", {
      timeout: 60_000,
    });
    const doc = frame.locator("iframe").contentFrame();
    await expect(doc.locator(ACCENT).first()).toHaveCSS(
      "background-color",
      OWN,
      { timeout: 30_000 },
    );
    docs.push(doc);
  }
  return docs;
}

test("picking a token colour shows on every live Ledgerly frame within 100 ms, before anything is written", async ({
  page,
}, info) => {
  test.setTimeout(240_000);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: app, stdio: "pipe" }).toString();
  const docs = await openCanvas(page);

  // Mark menu › Design system › Tokens › accent.
  await page.getByTestId("editor-mark").click();
  await page.getByTestId("editor-menu-system").click();
  const sheet = page.getByTestId("system-sheet");
  await expect(sheet).toBeVisible();
  const row = sheet
    .getByTestId("system-token")
    .filter({ has: page.locator(".ed-sys-name", { hasText: /^accent$/ }) });
  await expect(row).toHaveCount(1, { timeout: 20_000 });
  await row.click();
  const detail = sheet.getByTestId("system-token-detail");
  await expect(detail).toContainText("--color-accent");
  const picker = detail.getByTestId("system-token-pick").first();
  await expect(picker).toBeEnabled();

  // The editor stamps the picker's input event (capture phase, before React handles it).
  await page.evaluate(() => {
    const w = window as unknown as { __tkInput: number | null };
    w.__tkInput = null;
    document.addEventListener(
      "input",
      (e) => {
        if (
          (e.target as HTMLElement | null)?.getAttribute?.("data-testid") ===
          "system-token-pick"
        ) {
          w.__tkInput = performance.timeOrigin + performance.now();
        }
      },
      true,
    );
  });

  const samples: number[] = [];
  for (let i = 0; i < WARMUP + SAMPLES; i++) {
    const hex = PICKS[i % PICKS.length]!;
    const want = rgb(hex);
    for (const doc of docs) await arm(doc, want);
    await page.evaluate(
      () =>
        void ((window as unknown as { __tkInput: number | null }).__tkInput =
          null),
    );
    await picker.fill(hex);
    // Every live frame shows it (Playwright's own check, not the measurement).
    for (const doc of docs)
      await expect(doc.locator(ACCENT).first()).toHaveCSS(
        "background-color",
        want,
        { timeout: 5_000 },
      );
    const t0 = await page.evaluate(
      () => (window as unknown as { __tkInput: number | null }).__tkInput,
    );
    expect(t0, "the picker's input event was stamped").not.toBeNull();
    const ends: number[] = [];
    for (const doc of docs) {
      await expect.poll(() => seen(doc), { timeout: 5_000 }).not.toBeNull();
      ends.push((await seen(doc))!);
    }
    const ms = Math.max(...ends) - t0!;
    if (i >= WARMUP) samples.push(Math.round(ms * 10) / 10);
  }

  expect(
    git("diff", "--numstat").trim(),
    "nothing is written while previewing",
  ).toBe("");
  await page.screenshot({ path: info.outputPath("ledgerly-preview.png") });

  const mid = median(samples);
  const high = p95(samples);
  const line = `token preview on ${docs.length} live Ledgerly frames, pick → painted: median ${mid} ms, p95 ${high} ms, budget ${BUDGET_MS} ms; samples ${samples.join(", ")}`;
  console.log(line);
  info.annotations.push({ type: "token-preview-ms", description: line });
  expect(mid, line).toBeLessThanOrEqual(BUDGET_MS);

  // Revert: each frame has its own colour again, and still nothing is written.
  await sheet.getByRole("button", { name: "Revert" }).click();
  for (const doc of docs) {
    await expect(doc.locator(ACCENT).first()).toHaveCSS(
      "background-color",
      OWN,
      { timeout: 5_000 },
    );
    await expect
      .poll(() =>
        doc
          .locator("html")
          .evaluate((el) => el.style.getPropertyValue("--color-accent")),
      )
      .toBe("");
  }
  expect(git("diff", "--numstat").trim()).toBe("");
});
