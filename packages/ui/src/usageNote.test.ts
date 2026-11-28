/** #1611: the chip and the composer's note for a selection whose location is the usage that rendered it. */
import { describe, expect, it } from "vitest";
import { chipLabel, editTarget, usageNote, type Selection } from "./protocol.js";

const base = { source: { file: "src/App.tsx", line: 8, column: 7 }, src: "src/App.tsx:8:7", component: "Button", tag: "button", props: {}, rect: { x: 0, y: 0, width: 1, height: 1 }, label: "", text: "" } as Selection;

describe("a usage selection (#1611)", () => {
  it("the chip names the component and where it is used", () => {
    const sel: Selection = { ...base, usageOf: { component: "Button", from: "outside", definedIn: "../../packages/ui/src/Button.tsx" } };
    expect(chipLabel(sel)).toBe("Button, used in src/App.tsx:8");
    // It is sent as it is: there is no component scope to retarget to, and the server is told what it is.
    expect(editTarget(sel, "instance")).toBe(sel);
    expect(editTarget(sel, "component")).toBe(sel);
  });

  it("a sibling package says so, and gives the next step", () => {
    const note = usageNote({ ...base, usageOf: { component: "Button", from: "outside", definedIn: "../../packages/ui/src/Button.tsx" } })!;
    expect(note).toContain("Button is defined in ../../packages/ui/src/Button.tsx, in a sibling package outside this project");
    expect(note).toContain("A change here edits this use in src/App.tsx:8");
    expect(note).toContain("open its package in Inspa");
  });

  it("a package, an element with no recorded source, and an ordinary selection", () => {
    expect(usageNote({ ...base, usageOf: { component: "Picker", from: "package", package: "date-kit" } })).toContain("comes from the package date-kit");
    expect(usageNote({ ...base, usageOf: { component: "App", from: "unknown" } })).toContain("cannot tell where this element itself is written");
    // #1704: the element IS written in the project; what the browser's stack lacks depends on the engine (QA on PR #1773).
    const note = (engine?: "chromium" | "firefox" | "webkit" | "unknown") => usageNote({ ...base, usageOf: { component: "Card", from: "unknown", reason: "unread-stack", ...(engine ? { engine } : {}) } })!;
    for (const engine of ["webkit", "firefox", "chromium", "unknown", undefined] as const) {
      expect(note(engine)).toContain("written in this project");
      expect(note(engine)).not.toMatch(/made in code or by a library/);
      expect(note(engine)).toMatch(/A change here edits this use in .*: where Card is used/);
      expect(note(engine)).toMatch(/npx inspa init/);
    }
    // WebKit gives no frame, and Chrome or Firefox is a way out.
    expect(note("webkit")).toMatch(/WebKit .* gave no stack frame for it/);
    expect(note("webkit")).toMatch(/open this session in Chrome or Firefox/);
    // Firefox and Chrome give a frame that could not be proven: they are not told there is none, nor to open Firefox.
    for (const engine of ["firefox", "chromium"] as const) {
      expect(note(engine)).not.toMatch(/no stack frame|Chrome or Firefox/);
      expect(note(engine)).toMatch(/could not prove from the stack (Firefox|Chrome) gave/);
    }
    expect(usageNote(base)).toBeNull();
    expect(chipLabel(base)).toBe("<Button> src/App.tsx:8");
  });
});
