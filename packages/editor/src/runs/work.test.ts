import { describe, expect, it } from "vitest";
import type { Run } from "./store.js";
import { HOLD_S, workOf, workTime, workWords } from "./work.js";

const run = (more: Partial<Run> = {}): Run => ({ id: "r", prompt: "p", by: "you", at: 0, state: "running", ...more });
const step = (activity: string) => ({ at: "", activity });

describe("the line that says what an agent is doing", () => {
  it("says the newest step alone", () => {
    const steps = [step("Read src/billing/InvoicesPage.tsx"), step("Edited src/ui/StatusPill.tsx"), step("Edited src/ui/Footer.tsx")];
    expect(workOf(run(), steps).text).toBe("Changing the footer");
    expect(workOf(run({ activity: "Run npx tsc" }), undefined).text).toBe("Running a quick check");
    expect(workOf(undefined, steps).text).toBe("Changing the footer");
  });

  it("says how it stands before the first step, at the end and when stopped", () => {
    expect(workOf(run({ activity: "Started" }), []).text).toBe("Getting started");
    expect(workOf(run(), [], true).text).toBe("Making a design for this change");
    expect(workOf(run({ state: "landing" }), [step("Edited a.tsx")]).text).toBe("Finishing up");
    expect(workOf(run({ asksVersions: true }), []).text).toBe("Making three versions");
    expect(workOf(run({ stopping: true, state: "landing" }), []).text).toBe("Stopping");
  });

  it("changes its words while one step goes on, and comes back to the step", () => {
    const work = workOf(run(), [step("Edited src/ui/Footer.tsx")]);
    const said = [0, 1, 2, 3].map((n) => workWords(work, n * HOLD_S));
    expect(said).toEqual(["Changing the footer", "Working out the details", "Still on it", "Changing the footer"]);
    expect(workWords(work, HOLD_S - 1)).toBe("Changing the footer");
    expect(workWords({ kind: "still", text: "Stopping" }, 60)).toBe("Stopping");
  });

  it("counts the time", () => {
    expect([-5, 8_900, 65_000, 3_600_000].map(workTime)).toEqual(["0s", "8s", "1m 05s", "60m 00s"]);
  });
});
