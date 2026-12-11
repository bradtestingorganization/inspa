import { describe, expect, it } from "vitest";
import { mixClashes, mixedOptions, mixPicks, mixSections, sectionName } from "./mix.js";
import type { RunOption } from "./store.js";

const opt = (id: string, letter: string, sections?: RunOption["sections"], failed?: string): RunOption => ({
  id,
  letter,
  frameId: `option-${id}`,
  ...(sections ? { sections } : {}),
  ...(failed ? { failed } : {}),
});

const A = opt("a", "A", [
  {
    key: "src/Header.tsx#0",
    file: "src/Header.tsx",
    label: "padding: var(--space-8)",
    start: 10,
    end: 12,
  },
  {
    key: "src/Header.tsx#1",
    file: "src/Header.tsx",
    label: "gap: var(--space-4)",
    start: 30,
    end: 30,
  },
]);
const B = opt("b", "B", [
  {
    key: "src/Header.tsx#0",
    file: "src/Header.tsx",
    label: "padding: var(--space-12)",
    start: 12,
    end: 14,
  },
]);
const C = opt("c", "C", [{ key: "src/Footer.tsx#all", file: "src/Footer.tsx", label: "file changed" }]);

describe("RN-8 Mix sections", () => {
  it("keeps every section of a ticked option until one is unticked", () => {
    expect(mixSections(A, {}).map((s) => s.key)).toEqual(["src/Header.tsx#0", "src/Header.tsx#1"]);
    expect(mixSections(A, { a: ["src/Header.tsx#0"] }).map((s) => s.key)).toEqual(["src/Header.tsx#1"]);
  });

  it("counts only ticked, live options with a section left in; an option without sections counts whole", () => {
    const failed = opt("f", "D", undefined, "it failed");
    const bare = opt("e", "E");
    const items = [A, B, C, failed, bare];
    expect(mixedOptions(items, ["a", "b", "f", "e"], {}).map((o) => o.id)).toEqual(["a", "b", "e"]);
    // B's only section unticked: B no longer counts.
    expect(mixedOptions(items, ["a", "b"], { b: ["src/Header.tsx#0"] }).map((o) => o.id)).toEqual(["a"]);
  });

  it("sends section keys only for options where some section was left out", () => {
    expect(mixPicks([A, B], {})).toEqual({});
    expect(mixPicks([A, B], { a: ["src/Header.tsx#0"] })).toEqual({
      a: ["src/Header.tsx#1"],
    });
  });

  it("flags ticked sections of two options that change the same lines, with the file's name and the lines", () => {
    expect(mixClashes([A, B], {})).toEqual(["A and B both change Header.tsx line 12"]);
    // Leaving A's padding out removes the clash: A's gap (line 30) and B's padding (12–14) don't overlap.
    expect(mixClashes([A, B], { a: ["src/Header.tsx#0"] })).toEqual([]);
    const B2 = opt("b", "B", [
      {
        key: "src/Header.tsx#0",
        file: "src/Header.tsx",
        label: "x",
        start: 9,
        end: 14,
      },
    ]);
    expect(mixClashes([A, B2], {})).toEqual(["A and B both change Header.tsx lines 10–12"]);
  });

  it("treats a whole-file change as touching every line, and different files never clash", () => {
    const C2 = opt("c2", "C", [
      {
        key: "src/Header.tsx#all",
        file: "src/Header.tsx",
        label: "file changed",
      },
    ]);
    expect(mixClashes([A, C2], {})).toEqual(["A and C both change Header.tsx"]);
    expect(mixClashes([A, C], {})).toEqual([]);
  });

  it("names no file or line on a draft file (SY-3)", () => {
    const msgs = mixClashes([A, B], {}, true);
    expect(msgs).toEqual(["A and B both change the same part"]);
    expect(msgs.join(" ")).not.toMatch(/Header|line/);
  });

  it("names a section in plain words, never by its code, so code words never show on the card (AC8)", () => {
    const GIT_WORDS = /\b(merge|branch|commit|ref|pull|push|PR)\b/i;
    const code = { key: "src/Table.tsx#0", file: "src/Table.tsx", label: "<input ref={inputRef} /> rows.push(row)", start: 16, end: 18 };
    expect(sectionName(code, 0)).toBe("Table.tsx · lines 16–18");
    expect(sectionName({ ...code, end: 16 }, 0)).toBe("Table.tsx · line 16");
    expect(sectionName({ key: "a.css#all", file: "src/a.css", label: "file changed" }, 0)).toBe("a.css · whole file");
    expect(sectionName(code, 1, true)).toBe("Change 2");
    for (const n of [sectionName(code, 0), sectionName(code, 0, true)]) expect(n).not.toMatch(GIT_WORDS);
  });
});
