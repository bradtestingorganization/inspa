import { describe, expect, it } from "vitest";
import { EDITOR_WRITES, OVERLAY_WRITES, readOnlyWhile, viewingNote, viewingPlaceholder } from "./readOnly.js";

const noop = () => {};

describe("read-only while viewing a History step (E12 SF-10, SF-6)", () => {
  it("leaves the commands as they are when not viewing, the same object", () => {
    const commands = { writeStyle: noop, prompt: noop };
    expect(readOnlyWhile(false, commands, EDITOR_WRITES)).toBe(commands);
  });

  it("leaves out every inspector and canvas write while viewing, and keeps the rest", () => {
    const commands = { writeStyle: noop, setProp: noop, editText: noop, swapComponent: noop, prompt: noop, revertSteps: noop, getTokens: noop };
    const ro = readOnlyWhile(true, commands, EDITOR_WRITES);
    expect(Object.keys(ro).sort()).toEqual(["getTokens", "prompt", "revertSteps"]);
    // The host's own object is untouched.
    expect(commands.writeStyle).toBe(noop);
  });

  it("leaves out the overlay's writes (style, move, text, structure, order) and keeps reads and locks", () => {
    const overlay = { setStyle: noop, move: noop, text: noop, editText: noop, structure: noop, reorder: noop, readText: noop, setLock: noop, measure: noop };
    expect(Object.keys(readOnlyWhile(true, overlay, OVERLAY_WRITES)).sort()).toEqual(["measure", "readText", "setLock"]);
  });

  it("says what is going on in plain words", () => {
    expect(viewingNote("13:30")).toBe("Viewing 13:30 · read-only. Back to now to edit");
    expect(viewingPlaceholder("13:30")).toBe("Viewing 13:30 · Back to now to ask the agent");
  });

  it("T-HI-03: refuses selection, composer send, direct edits and frame menus with 'Viewing the past' while allowing Restore", async () => {
    const mod = await import("./readOnly.js");
    expect(mod.VIEWING_PAST_REASON).toBe("Viewing the past");
    expect(mod.canMutateWhileViewing(true, "select")).toEqual({ ok: false, reason: "Viewing the past" });
    expect(mod.canMutateWhileViewing(true, "send")).toEqual({ ok: false, reason: "Viewing the past" });
    expect(mod.canMutateWhileViewing(true, "directEdit")).toEqual({ ok: false, reason: "Viewing the past" });
    expect(mod.canMutateWhileViewing(true, "frameMenu")).toEqual({ ok: false, reason: "Viewing the past" });
    expect(mod.canMutateWhileViewing(true, "restore")).toEqual({ ok: true });
    expect(mod.canMutateWhileViewing(false, "select")).toEqual({ ok: true });
  });
});
