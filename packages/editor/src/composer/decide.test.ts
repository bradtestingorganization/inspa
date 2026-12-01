// T-CM-05 (master doc › V3-08 Composer, deciding; MO-CM-13..15): the decide model. Keys 1/2/3 and ← → set the
// previewed option, ↵ picks it, Esc keeps all; a pick sends the losers to explore drafts with their metrics; undo
// restores the original and the three options.
import { describe, expect, it } from "vitest";
import { decideKey, decideStart, pickOutcome, undoPick, type DecideOption } from "./decide.js";

const OPTIONS: DecideOption[] = [
  { id: "a", letter: "A", headline: "Dense rows", onSystem: 0.96, files: 2 },
  { id: "b", letter: "B", headline: "Grouped", onSystem: 1, files: 3 },
  { id: "c", letter: "C", headline: "Cards", onSystem: 0.88, files: 4, findings: 1 },
];

describe("T-CM-05 deciding", () => {
  it("starts previewing A", () => {
    expect(decideStart(OPTIONS)).toEqual({ previewed: "a" });
  });

  it("1, 2, 3 preview that option; ← → step through them (holding at the ends)", () => {
    const s = decideStart(OPTIONS);
    expect(decideKey(s, OPTIONS, "2")).toEqual({ state: { previewed: "b" }, action: "preview" });
    expect(decideKey(s, OPTIONS, "3").state.previewed).toBe("c");
    expect(decideKey(s, OPTIONS, "4")).toEqual({ state: s, action: null });
    expect(decideKey({ previewed: "b" }, OPTIONS, "ArrowRight").state.previewed).toBe("c");
    expect(decideKey({ previewed: "c" }, OPTIONS, "ArrowRight").state.previewed).toBe("c");
    expect(decideKey({ previewed: "b" }, OPTIONS, "ArrowLeft").state.previewed).toBe("a");
    expect(decideKey({ previewed: "a" }, OPTIONS, "ArrowLeft").state.previewed).toBe("a");
  });

  it("↵ picks the previewed option; Esc keeps all", () => {
    expect(decideKey({ previewed: "b" }, OPTIONS, "Enter")).toEqual({ state: { previewed: "b" }, action: "pick" });
    expect(decideKey({ previewed: "b" }, OPTIONS, "Escape")).toEqual({ state: { previewed: "b" }, action: "keep" });
  });

  it("a failed option is never previewed or picked", () => {
    const withFail = [OPTIONS[0]!, { ...OPTIONS[1]!, failed: "timed out" }, OPTIONS[2]!];
    expect(decideKey({ previewed: "a" }, withFail, "2").action).toBeNull();
    expect(decideKey({ previewed: "a" }, withFail, "ArrowRight").state.previewed).toBe("c");
  });

  it("a pick sends the losers to explore drafts with their metrics; undo restores all three", () => {
    const out = pickOutcome(OPTIONS, "b");
    expect(out.winner?.id).toBe("b");
    expect(out.explore.map((o) => o.id)).toEqual(["a", "c"]);
    expect(out.explore[1]).toMatchObject({ onSystem: 0.88, files: 4, findings: 1 });
    expect(out.toast).toBe("Picked B. 2 kept as explore drafts.");
    expect(undoPick(out)).toEqual({ options: OPTIONS, previewed: "b" });
  });

  it("Esc keeps all three as explore drafts", () => {
    const out = pickOutcome(OPTIONS, null);
    expect(out.winner).toBeNull();
    expect(out.explore).toHaveLength(3);
    expect(out.toast).toBe("Kept 3 as explore drafts.");
  });
});
