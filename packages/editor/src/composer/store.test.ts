// T-CM-01 (master doc › V3-08 Composer, DOM contract `composer` data-state): the composer's shape is a state machine
// of its own, not the input's focus: rest → open (focus) → sending (↵) → rest; rest → open → deciding (a ×3 result)
// → rest (pick, keep all); Esc from open → rest keeps the draft; offline blocks sending.
import { describe, expect, it } from "vitest";
import { createComposerStore, nextShape } from "./store.js";

describe("T-CM-01 the composer's shape", () => {
  it("rest → open on focus → sending on ↵ → rest when the drop lands", () => {
    expect(nextShape("rest", "focus")).toBe("open");
    expect(nextShape("open", "send")).toBe("sending");
    expect(nextShape("sending", "landed")).toBe("rest");
  });

  it("rest → open → deciding when a ×3 result arrives → rest on pick or keep all", () => {
    expect(nextShape("open", "options")).toBe("deciding");
    expect(nextShape("rest", "options")).toBe("deciding");
    expect(nextShape("deciding", "pick")).toBe("rest");
    expect(nextShape("deciding", "keep")).toBe("rest");
    // A focus while deciding stays deciding: the strip is the composer.
    expect(nextShape("deciding", "focus")).toBe("deciding");
  });

  it("Esc or blur from open goes to rest; typing at rest opens it again", () => {
    expect(nextShape("open", "esc")).toBe("rest");
    expect(nextShape("open", "blur")).toBe("rest");
    expect(nextShape("rest", "type")).toBe("open");
    // Typing again while the drop is in the air re-opens the card.
    expect(nextShape("sending", "type")).toBe("open");
  });

  it("offline blocks sending: the card stays open", () => {
    expect(nextShape("open", "send", { offline: true })).toBe("open");
  });

  it("the store keeps the draft when Esc rests the composer, and clears it when it sends", () => {
    const store = createComposerStore();
    store.getState().shapeEvent("focus");
    expect(store.getState().shape).toBe("open");
    expect(store.getState().open).toBe(true);
    store.getState().setText("make it louder");
    store.getState().shapeEvent("esc");
    expect(store.getState().shape).toBe("rest");
    expect(store.getState().open).toBe(false);
    expect(store.getState().text).toBe("make it louder");
    store.getState().shapeEvent("focus");
    store.getState().sent("make it louder");
    store.getState().shapeEvent("send");
    expect(store.getState().shape).toBe("sending");
    expect(store.getState().open).toBe(false);
    expect(store.getState().text).toBe("");
    store.getState().shapeEvent("landed");
    expect(store.getState().shape).toBe("rest");
  });

  it("×3 resets after each send (V3-08 CM-10: one result stays the default)", () => {
    const store = createComposerStore();
    store.getState().toggleX3();
    expect(store.getState().x3).toBe(true);
    store.getState().sent("three takes");
    expect(store.getState().x3).toBe(false);
  });
});
