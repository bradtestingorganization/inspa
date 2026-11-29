/** Crit deck inputs (P1-6): option sets from the options boards, screens in canvas order, where a pasted comment goes. */
import { describe, expect, it } from "vitest";
import type { BoardState } from "./App.js";
import { boardFrames } from "./CanvasOptions.js";
import type { WorkspaceDoc } from "./canvasModel.js";
import { critCommandTitle, critNoteSrc, critOptionSets, critScreensOf } from "./critDeckInputs.js";
import { buildCritDeck } from "./critDeckModel.js";
import type { VariantInfo } from "./variantsApi.js";

const variant = (letter: string, extra: Partial<VariantInfo> = {}): VariantInfo => ({
  id: `late-${letter}`,
  letter,
  branch: `inspa/late-${letter}`,
  url: `http://localhost:510${letter.charCodeAt(0) - 96}/`,
  diffs: [{ file: "src/Table.tsx", added: 3, removed: 1 } as never],
  changedFiles: ["src/Table.tsx"],
  ...extra,
});

const ready = (variants: VariantInfo[], prompt = "make late invoices obvious"): BoardState =>
  ({ kind: "ready", variants, prompt, highlight: null }) as BoardState;

describe("critOptionSets", () => {
  it("takes the canvas's letters and names (boardFrames), the prompt, and which options are ready", () => {
    const b = ready([variant("a", { direction: { name: "Red rows" } as never }), variant("b", { headline: "Overdue on top" }), variant("c", { state: "failed", error: "port in use" })]);
    const sets = critOptionSets({ s1: b });
    expect(sets.s1!.prompt).toBe("make late invoices obvious");
    expect(sets.s1!.options.map((o) => [o.letter, o.name, o.state])).toEqual([
      ["A", "Red rows", "ready"],
      ["B", "Overdue on top", "ready"],
      ["C", "inspa/late-c", "failed"],
    ]);
    // The same letters as the frames on the canvas, so "option B" means the same thing on the slide.
    expect(sets.s1!.options.map((o) => o.letter)).toEqual(boardFrames(b)!.map((f) => f.letter));
    expect(sets.s1!.options[0]!.summary).toBe("+3 −1 · 1 file");
  });

  it("counts options still being written; a plan or no board gives no set", () => {
    const sets = critOptionSets({
      s1: { kind: "pending", branches: ["inspa/x-a", "inspa/x-b", "inspa/x-c"], names: ["Warm", "Bold", "Calm"], prompt: "bolder" },
      s2: { kind: "none" },
      s3: { kind: "plan", prompt: "p", n: 3, sel: {} as never, directions: [] } as unknown as BoardState,
    });
    expect(Object.keys(sets)).toEqual(["s1"]);
    expect(sets.s1!.options.map((o) => o.state)).toEqual(["writing", "writing", "writing"]);
    expect(sets.s1!.options.map((o) => o.name)).toEqual(["Warm", "Bold", "Calm"]);
  });

  it("makes the options slide: ready options on it, the rest counted as left out", () => {
    const deck = buildCritDeck({
      screens: [{ id: "s1", route: "/invoices", label: "Invoices" }],
      options: critOptionSets({ s1: ready([variant("a"), variant("b"), variant("c", { state: "failed" })]) }),
    });
    expect(deck.slides.map((s) => s.title)).toEqual(["Invoices", "Invoices · options"]);
    expect(deck.slides[1]!.options!.map((o) => o.letter)).toEqual(["A", "B"]);
    expect(deck.slides[1]!.leftOut).toBe(1);
  });
});

describe("critScreensOf", () => {
  const doc: WorkspaceDoc = {
    schemaVersion: 2,
    screens: [
      { id: "a", route: "/", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
      { id: "b", route: "/invoices", viewport: "desktop", x: 1400, y: 0, w: 1280, h: 800 },
      { id: "c", route: "/settings", viewport: "desktop", x: 2800, y: 0, w: 1280, h: 800 },
    ],
  };
  it("keeps the canvas's order, whatever order they were selected in, and skips what is no screen", () => {
    expect(critScreensOf(doc, ["c", "section-1", "a"]).map((s) => s.id)).toEqual(["a", "c"]);
    expect(critScreensOf(doc, [])).toEqual([]);
  });
  it("titles the command by how many", () => {
    expect(critCommandTitle(3)).toBe("Make a crit deck from 3 screens");
    expect(critCommandTitle(1)).toBe("Make a crit deck from 1 screen");
  });
});

describe("critNoteSrc", () => {
  const layout = ["src/App.tsx:10:3", "src/Nav.tsx:4:5"];
  it("pins to the page's own content: the first element not on every other screen's page", () => {
    const srcs = {
      inv: [...layout, "src/InvoicesPage.tsx:8:5", "src/Table.tsx:42:5"],
      set: [...layout, "src/SettingsPage.tsx:6:5"],
    };
    expect(critNoteSrc("inv", srcs)).toBe("src/InvoicesPage.tsx:8:5");
    expect(critNoteSrc("set", srcs)).toBe("src/SettingsPage.tsx:6:5");
  });
  it("falls back to the first element when all are shared or no other screen reported; null before the page reported", () => {
    expect(critNoteSrc("a", { a: layout, b: layout })).toBe("src/App.tsx:10:3");
    expect(critNoteSrc("a", { a: layout })).toBe("src/App.tsx:10:3");
    expect(critNoteSrc("a", { a: layout, b: [] })).toBe("src/App.tsx:10:3");
    expect(critNoteSrc("c", { a: layout })).toBeNull();
    expect(critNoteSrc("c", { c: [] })).toBeNull();
  });
});
