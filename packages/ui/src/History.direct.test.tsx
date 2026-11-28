/** Direct write (#1373): a step Inspa wrote itself says "Direct write" where an agent step names its model. */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseSession, type SessionInfo } from "./api.js";
import { HistoryPanel } from "./History.js";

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

  it("the row says Direct write where an agent change says the model", () => {
    const session = parseSession(RAW) as SessionInfo;
    render(<HistoryPanel session={session} busy={false} note={null} onGoto={vi.fn()} onDrop={vi.fn()} />);
    expect(screen.getByTestId("history-run-1").textContent).toBe("sonnet · 48s");
    expect(screen.queryByTestId("history-direct-1")).toBeNull();
    expect(screen.getByTestId("history-direct-2").textContent).toBe("Direct write");
    expect(screen.queryByTestId("history-run-2")).toBeNull();
    // The typed request is the row's headline.
    expect(screen.getByTestId("history-step-2").textContent).toContain("more padding");
  });
});
