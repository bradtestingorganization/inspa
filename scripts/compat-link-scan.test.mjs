// The compat harness waits for the editor's first-open link scan before click-to-source (#1007, #1230).
import { describe, expect, it } from "vitest";
import { waitForLinkScan } from "./compat/lib/measure.mjs";

describe("the editor's first-open link scan (#1007)", () => {
  // A stand-in for the editor page: `scans` answers "is the hidden scan frame there?", one answer per poll.
  const pageWith = (scans) => ({ evaluate: async () => (scans.length ? scans.shift() : false) });

  it("waits while the hidden scan frame is on the page and says how long", async () => {
    const waited = await waitForLinkScan(pageWith([true, true, false]), { until: Date.now() + 5000 });
    expect(waited).toBeGreaterThanOrEqual(400);
  });

  it("returns at once when no scan runs, and gives up at `until`", async () => {
    expect(await waitForLinkScan(pageWith([false]), { until: Date.now() + 5000 })).toBeLessThan(200);
    const t = Date.now();
    await waitForLinkScan({ evaluate: async () => true }, { until: t + 600 });
    expect(Date.now() - t).toBeLessThan(1500);
  });

  it("a page that cannot answer counts as no scan", async () => {
    const page = {
      evaluate: async () => {
        throw new Error("Target closed");
      },
    };
    expect(await waitForLinkScan(page, { until: Date.now() + 5000 })).toBeLessThan(200);
  });
});
