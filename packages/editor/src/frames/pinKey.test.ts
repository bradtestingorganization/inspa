import { describe, expect, it } from "vitest";
import { pinKeyFrame } from "./PinDialog.js";

/** A document with one frame `s2` whose iframe's window is `win`. */
function docWith(win: object): Document {
  const frame = { getAttribute: (n: string) => (n === "data-frame" ? "s2" : null) };
  const iframe = { contentWindow: win, closest: () => frame };
  return { querySelectorAll: () => [iframe] } as unknown as Document;
}

describe("pinKeyFrame (FR-10: ⌘⇧S forwarded from Interact)", () => {
  const win = {} as MessageEventSource;
  const key = { type: "inspa:key", version: 1, key: "S", meta: false, ctrl: true, shift: true, alt: false };

  it("names the frame whose app forwarded ⌘⇧S or Ctrl+Shift+S", () => {
    expect(pinKeyFrame(key, win, docWith(win))).toBe("s2");
    expect(pinKeyFrame({ ...key, key: "s", ctrl: false, meta: true }, win, docWith(win))).toBe("s2");
  });

  it("ignores other keys, key-ups, and senders that are not a frame's app", () => {
    expect(pinKeyFrame({ ...key, shift: false }, win, docWith(win))).toBeNull();
    expect(pinKeyFrame({ ...key, ctrl: false }, win, docWith(win))).toBeNull();
    expect(pinKeyFrame({ ...key, key: "g" }, win, docWith(win))).toBeNull();
    expect(pinKeyFrame({ ...key, up: true }, win, docWith(win))).toBeNull();
    expect(pinKeyFrame({ ...key, type: "inspa:click" }, win, docWith(win))).toBeNull();
    expect(pinKeyFrame(key, {} as MessageEventSource, docWith(win))).toBeNull();
    expect(pinKeyFrame(key, null, docWith(win))).toBeNull();
  });
});
