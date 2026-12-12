// V3-09 RN-3 and the agent tag (#1311): a run's four steps follow its edit events, never back; the agent is named by
// its product.
import { describe, expect, it } from "vitest";
import { agentProduct, RUN_STEPS, stepAfter } from "./hostRuns.js";

describe("stepAfter", () => {
  it("plans, edits on the agent's first output, checks written files, lands on done", () => {
    expect(RUN_STEPS).toBe(4);
    let s = stepAfter(undefined, { type: "started" });
    expect(s).toBe(1);
    s = stepAfter(s, { type: "context" });
    expect(s).toBe(1);
    s = stepAfter(s, { type: "agent-output" });
    expect(s).toBe(2);
    s = stepAfter(s, { type: "files-changed" });
    expect(s).toBe(3);
    s = stepAfter(s, { type: "done" });
    expect(s).toBe(4);
  });
  it("never goes back: output after the check (a retry's) stays on the check", () => {
    expect(stepAfter(3, { type: "agent-output" })).toBe(3);
    expect(stepAfter(4, { type: "error" })).toBe(4);
  });
});

describe("agentProduct", () => {
  it("names the agent by its product, never its id", () => {
    expect(agentProduct("claude")).toBe("Claude Code");
    expect(agentProduct("openai")).toBe("Codex");
    expect(agentProduct("cursor")).toBe("Cursor");
    expect(agentProduct("fake")).toBe("Fake agent");
    expect(agentProduct("Something")).toBe("Something");
  });
});
