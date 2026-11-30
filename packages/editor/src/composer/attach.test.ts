// Text attached to the composer from the canvas (master doc › E05 Flow, FR-16: a note's Turn into a prompt).
import { describe, expect, it, vi } from "vitest";
import { attachToComposer, composerListening, onComposerAttach, withAttached } from "./attach.js";

describe("attach to the composer", () => {
  it("goes on a new line after what is typed, or alone", () => {
    expect(withAttached("", "Check totals")).toBe("Check totals");
    expect(withAttached("  \n", "Check totals")).toBe("Check totals");
    expect(withAttached("Make it calmer  ", "Check totals")).toBe("Make it calmer\nCheck totals");
  });

  it("reaches the mounted composer, and does nothing with no composer or no text", () => {
    expect(composerListening()).toBe(false);
    expect(attachToComposer("Check totals")).toBe(false);
    const got = vi.fn();
    const off = onComposerAttach(got);
    expect(composerListening()).toBe(true);
    expect(attachToComposer("   ")).toBe(false);
    expect(attachToComposer("  Check totals \n")).toBe(true);
    expect(got).toHaveBeenCalledExactlyOnceWith("Check totals");
    off();
    expect(composerListening()).toBe(false);
  });
});
