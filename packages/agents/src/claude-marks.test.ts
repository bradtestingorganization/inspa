/**
 * The marks of a Claude run's start (#1701), with no real AI: `StartMarks` on its own. Through `ClaudeAgent` (cold
 * and warm paths) it is tested in core's src/agent/claude-marks-agent.test.ts until the adapters move (#200).
 */
import { describe, expect, it } from "vitest";
import type { AgentMark } from "./adapter.js";
import type { SdkMessage } from "./claude-sdk.js";
import { contextOf, shortSession, StartMarks } from "./claude-marks.js";

const init = (session: string): SdkMessage => ({ type: "system", subtype: "init", session_id: session });
const said = (usage?: unknown): SdkMessage => ({ type: "assistant", message: { content: [{ type: "text", text: "Looking." }], ...(usage ? { usage } : {}) } });
const done = (extra: Record<string, unknown> = {}): SdkMessage => ({ type: "result", subtype: "success", result: "Headline: Done\nDone.", ...extra });

describe("StartMarks (#1701)", () => {
  it("turns init, the first assistant message and the result into ready, first-output and report, once each", () => {
    const marks: AgentMark[] = [];
    const m = new StartMarks({ onMark: (x) => marks.push(x), turn: 3, warm: true });
    m.prompt(1200, 1, undefined);
    m.see(init("0f3a9c2e-first-session"));
    m.see(init("ffffffff-second-session")); // a second init of the same run changes nothing
    m.see(said({ input_tokens: 12, cache_creation_input_tokens: 300, cache_read_input_tokens: 18_000, output_tokens: 40 }));
    m.see(said({ input_tokens: 99_999 }));
    m.see(done({ time_to_request_ms: 410, ttft_ms: 2300, duration_api_ms: 5100, num_turns: 3 }));
    m.see(done({ ttft_ms: 1 }));
    expect(marks).toEqual([
      { type: "prompt", chars: 1200, files: 1 },
      { type: "ready", session: "0f3a9c2e", turn: 3, warm: true },
      { type: "first-output", contextTokens: 18_312, cacheReadTokens: 18_000 },
      { type: "report", requestMs: 410, ttftMs: 2300, apiMs: 5100, turns: 3 },
    ]);
  });

  it("passes on only what was reported: no session, no usage and no timings give marks without numbers, never zeros", () => {
    const marks: AgentMark[] = [];
    const m = new StartMarks({ onMark: (x) => marks.push(x), turn: 1, warm: false });
    m.see({ type: "system", subtype: "init" });
    m.see(said());
    m.see(done({ ttft_ms: "soon", time_to_request_ms: -4, duration_api_ms: Number.NaN }));
    expect(marks).toEqual([{ type: "ready", turn: 1 }, { type: "first-output" }]);
  });

  it("does nothing without a listener, and a listener that throws never fails the run", () => {
    expect(() => new StartMarks({ onMark: undefined, turn: 1, warm: false }).see(init("abc"))).not.toThrow();
    const m = new StartMarks({
      onMark: () => {
        throw new Error("listener broke");
      },
      turn: 1,
      warm: false,
    });
    expect(() => {
      m.prompt(10, undefined, undefined);
      m.see(init("abc"));
      m.see(said());
      m.see(done({ ttft_ms: 5 }));
    }).not.toThrow();
  });

  it("shortSession keeps 8 letters or digits; contextOf sums what the call was sent", () => {
    expect(shortSession("0f3a9c2e-first")).toBe("0f3a9c2e");
    expect(shortSession("--")).toBeUndefined();
    expect(shortSession(42)).toBeUndefined();
    expect(contextOf({ input_tokens: 5, cache_read_input_tokens: 0 })).toEqual({ contextTokens: 5, cacheReadTokens: 0 });
    expect(contextOf({ output_tokens: 9 })).toEqual({});
    expect(contextOf(undefined)).toEqual({});
  });
});
