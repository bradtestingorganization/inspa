/** Direct write (#1373): a step Inspa wrote itself says "Direct write" where an agent step names its model. */
import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { parseSession } from "./api.js";

afterEach(cleanup);

const AT = "2026-11-11T10:00:00Z";
const RAW = {
  id: "s",
  name: "Session",
  cur: 2,
  steps: [
    { n: 0, kind: "manual", summary: "Session start", at: AT },
    { n: 1, kind: "prompt", prompt: "make the header calmer", model: "sonnet", elapsedMs: 48000, at: AT },
    { n: 2, kind: "inspector", prompt: "more padding", summary: ".card-title padding: var(--space-2) → var(--space-3) (Card.css)", direct: true, at: AT },
  ],
};

describe("History: direct write steps (#1373)", () => {
  it("parseSession keeps the direct flag, only when it is true", () => {
    const s = parseSession(RAW)!;
    expect(s.steps[2]!.direct).toBe(true);
    expect("direct" in s.steps[1]!).toBe(false);
    expect("direct" in parseSession({ ...RAW, steps: [{ ...RAW.steps[2], direct: "yes" }] })!.steps[0]!).toBe(false);
  });
});
