// The e2e CPU throttle (#1738): INSPA_E2E_CPU_THROTTLE parsing (off by default), and on a real Chromium that a context's
// pages really run slower (a fixed busy loop takes about `rate` times longer) and are logged, from newPage and
// browser.newPage alike. The repeat reporter's job summary reads that log.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { addCpuThrottle, installCpuThrottle, throttleRate } from "./cpu-throttle.mjs";
import { summaryMarkdown, throttleApplied } from "./repeat-reporter.mjs";

const playwright = createRequire(import.meta.url)("playwright-core");
const hasChromium = (() => {
  try {
    return existsSync(playwright.chromium.executablePath());
  } catch {
    return false;
  }
})();
const dir = mkdtempSync(join(tmpdir(), "inspa-cpu-throttle-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("throttleRate", () => {
  it("is off unless the variable asks for more than 1x", () => {
    expect(throttleRate({})).toBeNull();
    expect(throttleRate({ INSPA_E2E_CPU_THROTTLE: "" })).toBeNull();
    expect(throttleRate({ INSPA_E2E_CPU_THROTTLE: "1" })).toBeNull();
    expect(throttleRate({ INSPA_E2E_CPU_THROTTLE: "4" })).toBe(4);
    expect(throttleRate({ INSPA_E2E_CPU_THROTTLE: " 2.5 " })).toBe(2.5);
  });

  it("refuses a value that isn't a rate, rather than running unthrottled", () => {
    expect(() => throttleRate({ INSPA_E2E_CPU_THROTTLE: "fast" })).toThrow(/number from 1 to 20/);
    expect(() => throttleRate({ INSPA_E2E_CPU_THROTTLE: "50" })).toThrow(/number from 1 to 20/);
  });

  it("installs nothing on a default run", () => {
    expect(installCpuThrottle({})).toBeNull();
  });
});

describe("summary", () => {
  const rows = [{ file: "e2e/a.spec.ts", line: 3, title: "works", project: "e2e", runs: 2, passed: 1, skipped: 0, error: "boom" }];
  it("says off, applied or asked-but-missing", () => {
    expect(summaryMarkdown(rows)).toContain("CPU throttle: off.");
    expect(summaryMarkdown(rows, { asked: 4, applied: { pages: 3, rates: [4] } })).toContain("CPU throttle: 4x applied to 3 page(s) (asked 4x).");
    expect(summaryMarkdown(rows, { asked: 4, applied: null })).toContain("**no page was throttled**");
    expect(summaryMarkdown(rows)).toContain("| `e2e/a.spec.ts:3` › works | e2e | **1/2** | boom |");
  });
});

describe.skipIf(!hasChromium)("on Chromium", () => {
  /** Wall time of a fixed busy loop in the page, best of three. */
  const busy = (page) =>
    page.evaluate(() => {
      let best = Infinity;
      for (let round = 0; round < 3; round++) {
        const start = performance.now();
        let x = 0;
        for (let i = 0; i < 2e7; i++) x = (x + i * 7) % 1_000_003;
        best = Math.min(best, performance.now() - start + (x < 0 ? 1 : 0));
      }
      return best;
    });

  it("slows every page of a new context about `rate` times and logs each one", async () => {
    const browser = await playwright.chromium.launch();
    const log = join(dir, "throttle.log");
    try {
      const plain = await (await browser.newContext()).newPage();
      const base = await busy(plain);
      const listener = addCpuThrottle(playwright, 4, { log });
      try {
        const viaContext = await (await browser.newContext()).newPage();
        const viaBrowser = await browser.newPage();
        const slow = await busy(viaContext);
        const slow2 = await busy(viaBrowser);
        expect(slow / base, `base ${base} ms, throttled ${slow} ms`).toBeGreaterThan(2);
        expect(slow2 / base, `base ${base} ms, throttled ${slow2} ms`).toBeGreaterThan(2);
        expect(throttleApplied(log)).toEqual({ pages: 2, rates: [4] });
        expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(2);
      } finally {
        playwright._instrumentation.removeListener(listener);
      }
      // A context made after the listener is gone is not throttled.
      const after = await (await browser.newContext()).newPage();
      expect((await busy(after)) / base).toBeLessThan(2);
    } finally {
      await browser.close();
    }
  }, 60_000);
});
