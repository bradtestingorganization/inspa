// Playwright project `option-metrics` (derived from this file, see e2e/projects.mjs): option metrics (#456; master doc › E15 › RN-13 Option criteria, Build order P0-11): on Ledgerly with the fake agent, ×3 returns three options, each with the check pass's on-system score, contrast and accessibility findings and the bundle size change (Ledgerly is a Vite app, so it is built and measured), stored with the option, served again by the options list and sent on the event socket as `options.measured`; starts `inspa` itself
//
// The editor shows these numbers on every option and in the vote; this spec reads them from the daemon's options
// route and event socket, on the editor's origin, as the editor will.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-option-metrics-");
  const started = await startInspa(tmp);
  inspa = started.child;
  inspaUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

interface Reply {
  status: number;
  body: Record<string, unknown>;
}
const call = (page: Page, method: string, path: string, body?: unknown): Promise<Reply> =>
  page.evaluate(
    async ([m, p, b]) => {
      const res = await fetch(p, { method: m, ...(b === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(b) }) });
      return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
    },
    [method, path, body] as const,
  );

interface Metrics {
  onSystem?: number;
  a11yFindings?: number;
  contrastIssues?: number;
  bundleDeltaBytes?: number;
  lcpDeltaMs?: number;
}
interface Option {
  id: string;
  letter: string;
  metrics?: Metrics;
}

test("×3 on Ledgerly: every option carries onSystem, contrastIssues, a11yFindings and bundleDeltaBytes, on create and on list", async ({ page }) => {
  test.setTimeout(300_000);
  // A page on the daemon's origin that is not the editor. The editor's canvas tiles, frame shots and state thumbs
  // launch the process's shared screenshot browser even with the browser check skipped (a cold first open shoots its
  // first tiles at once, #1631), and once that browser is up ×3 measures LCP. This test is about a daemon with no
  // screenshot browser, so nothing here may start one; the LCP case is the next test.
  await page.goto(new URL("/api/health", inspaUrl).href);
  // The event socket (#12), opened before ×3 runs, as the editor keeps it open.
  await page.evaluate(async () => {
    const w = window as unknown as { __frames: unknown[] };
    w.__frames = [];
    const ws = new WebSocket(`${location.origin.replace(/^http/, "ws")}/api/events`);
    ws.onmessage = (m) => w.__frames.push(JSON.parse(String(m.data)));
    await new Promise((r) => (ws.onopen = r));
  });
  const context = { target: { file: "src/billing/InvoiceTable.tsx", line: 14, component: "InvoiceTable" } };

  const made = await test.step("×3 on the Customer header", async () => {
    const r = await call(page, "POST", "/api/variants", { prompt: "Bolder header", context, n: 3 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body as { variants: Option[] };
  });
  expect(made.variants.map((v) => v.letter)).toEqual(["a", "b", "c"]);
  test.info().annotations.push({ type: "metrics", description: JSON.stringify(made.variants.map((v) => ({ [v.letter]: v.metrics }))) });
  for (const v of made.variants) {
    const m = v.metrics;
    expect(m, `option ${v.letter} has metrics`).toBeDefined();
    expect(typeof m!.onSystem, `option ${v.letter} onSystem`).toBe("number");
    expect(m!.onSystem).toBeGreaterThanOrEqual(0);
    expect(m!.onSystem).toBeLessThanOrEqual(1);
    expect(typeof m!.contrastIssues).toBe("number");
    expect(typeof m!.a11yFindings).toBe("number");
    // Ledgerly is a Vite app: its build is measured, so the size change is a number (an integer of bytes).
    expect(Number.isInteger(m!.bundleDeltaBytes), `option ${v.letter} bundleDeltaBytes ${m!.bundleDeltaBytes}`).toBe(true);
    // This inspa runs without its screenshot browser (the e2e default), so no LCP is measured: absent, never 0.
    expect("lcpDeltaMs" in m!).toBe(false);
  }

  await test.step("the options list serves the same numbers", async () => {
    const r = await call(page, "GET", "/api/variants");
    expect(r.status).toBe(200);
    const listed = (r.body as { variants: Option[] }).variants;
    expect(listed.map((v) => v.metrics)).toEqual(made.variants.map((v) => v.metrics));
  });

  await test.step("the event socket sent the same numbers as options.measured", async () => {
    type Frame = { kind: string; event?: { type: string; reason?: string; options?: Option[] } };
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => (window as unknown as { __frames: Frame[] }).__frames)).filter((f) => f.event?.type === "options.measured").length,
      )
      .toBe(1);
    const frames = await page.evaluate(() => (window as unknown as { __frames: Frame[] }).__frames);
    const measured = frames.find((f) => f.event?.type === "options.measured")!.event!;
    expect(measured.reason).toBe("made");
    expect(measured.options).toEqual(made.variants.map((v) => ({ id: v.id, letter: v.letter, metrics: v.metrics })));
  });
});

test("×3 on Ledgerly with the screenshot browser on: every option carries lcpDeltaMs from its production build", async ({ page }) => {
  test.setTimeout(300_000);
  const dir = makeDemoCopy(".e2e-option-lcp-");
  const started = await startInspa(dir, {}, { screenshots: true });
  try {
    await page.goto(started.url);
    const context = { target: { file: "src/billing/InvoiceTable.tsx", line: 14, component: "InvoiceTable" } };
    const r = await call(page, "POST", "/api/variants", { prompt: "Bolder header", context, n: 3 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const made = (r.body as { variants: Option[] }).variants;
    test.info().annotations.push({ type: "lcp", description: JSON.stringify(made.map((v) => ({ [v.letter]: v.metrics?.lcpDeltaMs }))) });
    expect(made.map((v) => v.letter)).toEqual(["a", "b", "c"]);
    for (const v of made) {
      const lcp = v.metrics?.lcpDeltaMs;
      expect(typeof lcp, `option ${v.letter} lcpDeltaMs ${lcp}`).toBe("number");
      expect(Number.isFinite(lcp)).toBe(true);
      // A header made bolder moves first paint by tens of ms at most, never seconds.
      expect(Math.abs(lcp!)).toBeLessThan(5_000);
    }
    const listed = (await call(page, "GET", "/api/variants")).body as { variants: Option[] };
    expect(listed.variants.map((v) => v.metrics?.lcpDeltaMs)).toEqual(made.map((v) => v.metrics?.lcpDeltaMs));
  } finally {
    await killTree(started.child);
    await removeDir(dir);
  }
});
