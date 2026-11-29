// Playwright project `option-metrics` (derived from this file, see e2e/projects.mjs): option metrics (#456; master doc › E15 › RN-13 Option criteria, Build order P0-11): on Ledgerly with the fake agent, ×3 returns three options, each with the check pass's on-system score, contrast and accessibility findings and the bundle size change (Ledgerly is a Vite app, so it is built and measured), stored with the option and served again by the options list; starts `inspa` itself
//
// The editor shows these numbers on every option and in the vote; this spec reads them from the daemon's options
// route, from the editor's own page, as the editor will.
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
  await page.goto(inspaUrl);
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
    expect("lcpDeltaMs" in m!).toBe(false);
  }

  await test.step("the options list serves the same numbers", async () => {
    const r = await call(page, "GET", "/api/variants");
    expect(r.status).toBe(200);
    const listed = (r.body as { variants: Option[] }).variants;
    expect(listed.map((v) => v.metrics)).toEqual(made.variants.map((v) => v.metrics));
  });
});
