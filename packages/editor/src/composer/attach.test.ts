// Text attached to the composer from the canvas (master doc › E05 Flow, FR-16: a note's Turn into a prompt).
import { describe, expect, it, vi } from "vitest";
import { attachToComposer, composerListening, onComposerAttach, opensComposer, watchComposerListening, withAttached } from "./attach.js";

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

  it("opens the chat for text that comes while it is closed, once", () => {
    const got = vi.fn();
    let off = () => undefined as void;
    const gone = opensComposer(() => void (off = onComposerAttach(got)));
    expect(composerListening()).toBe(true);
    expect(attachToComposer("Fix this")).toBe(true);
    expect(got).toHaveBeenCalledExactlyOnceWith("Fix this");
    off();
    gone();
    expect(composerListening()).toBe(false);
  });

  // #1728: the build banner's Fix it and the crashed card's Ask to fix show only while a composer can take the text.
  it("tells its watchers when a composer mounts and unmounts, once each", () => {
    const seen: boolean[] = [];
    const unwatch = watchComposerListening(() => seen.push(composerListening()));
    const off = onComposerAttach(() => {});
    off();
    off();
    unwatch();
    onComposerAttach(() => {})();
    expect(seen).toEqual([true, false]);
  });
});
