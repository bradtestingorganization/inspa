// The merge card's detail (#443, RN-7): both versions of the element two changes clashed on.
import { MAX_MERGE_SNIPPET, RunMergeSchema } from "@inspa/protocol";
import { describe, expect, it } from "vitest";
import { mergeSnippets, whose } from "./merge-card.js";

const pill = (tone: string, label: string) =>
  [
    "import { Pill } from './Pill';",
    "",
    "export function StatusPill({ status }: { status: string }) {",
    "  return (",
    '    <div className="status">',
    `      <Pill tone="${tone}">`,
    `        ${label}`,
    "      </Pill>",
    "    </div>",
    "  );",
    "}",
    "",
  ].join("\n");

const card = (r: ReturnType<typeof mergeSnippets>) => ({ element: r.element, ours: { who: "Yours", ...r.ours }, theirs: { who: "Maya's", ...r.theirs } });

describe("mergeSnippets (RN-7)", () => {
  it("shows one element on both sides when each changed a different line of it", () => {
    // The tone line on one side, the label two lines below on the other: a tree-level merge (git older than 2.38)
    // conflicts on these, and the card still shows the same <Pill> twice.
    const r = mergeSnippets("src/StatusPill.tsx", { base: pill("red", "Overdue"), ours: pill("orange", "Overdue"), theirs: pill("red", "Late") });
    expect(r).toEqual({
      element: "StatusPill",
      ours: { source: '<Pill tone="orange">\n        Overdue\n      </Pill>', location: "src/StatusPill.tsx:6:7" },
      theirs: { source: '<Pill tone="red">\n        Late\n      </Pill>', location: "src/StatusPill.tsx:6:7" },
    });
    expect(RunMergeSchema.safeParse(card(r)).success).toBe(true);
  });

  it("finds the same element on a side that added a sibling above it, where it now starts a line lower", () => {
    const base = pill("red", "Overdue");
    const theirs = base.replace('    <div className="status">\n', '    <div className="status">\n      <Dot />\n');
    const r = mergeSnippets("src/StatusPill.tsx", { base, ours: pill("red", "Late"), theirs });
    expect(r).toEqual({
      element: "StatusPill",
      ours: { source: '<Pill tone="red">\n        Late\n      </Pill>', location: "src/StatusPill.tsx:6:7" },
      theirs: { source: '<Pill tone="red">\n        Overdue\n      </Pill>', location: "src/StatusPill.tsx:7:7" },
    });
  });

  it("maps the changed lines into each side when no element holds them all", () => {
    const base = pill("red", "Overdue");
    const ours = base
      .replace("import { Pill } from './Pill';", "import { Pill } from './Pill';\nimport './status.css';")
      .replace('tone="red"', 'tone="danger"');
    const r = mergeSnippets("src/StatusPill.tsx", { base, ours, theirs: pill("blue", "Overdue") });
    // From the import to the tone: the lines themselves, on each side.
    expect(r.element).toBe("StatusPill");
    expect(r.ours).toEqual({ source: expect.stringMatching(/^import '\.\/status\.css';[\s\S]*tone="danger">$/), location: "src/StatusPill.tsx:2" });
    expect(r.theirs).toEqual({ source: expect.stringMatching(/^\nexport function[\s\S]*tone="blue">$/), location: "src/StatusPill.tsx:2" });
  });

  it("prefers the run's target element when it holds every change", () => {
    const r = mergeSnippets(
      "src/StatusPill.tsx",
      { base: pill("red", "Overdue"), ours: pill("orange", "Overdue"), theirs: pill("green", "Overdue") },
      "src/StatusPill.tsx:5",
    );
    expect(r.ours).toEqual({
      source: expect.stringMatching(/^<div className="status">[\s\S]*tone="orange"[\s\S]*<\/div>$/),
      location: "src/StatusPill.tsx:5:5",
    });
    expect(r.theirs.source).toMatch(/^<div className="status">[\s\S]*tone="green"/);
    // A target in another file, or one that does not hold the change, is passed over.
    expect(
      mergeSnippets(
        "src/StatusPill.tsx",
        { base: pill("red", "Overdue"), ours: pill("orange", "Overdue"), theirs: pill("green", "Overdue") },
        "src/Other.tsx:5",
      ).ours.location,
    ).toBe("src/StatusPill.tsx:6:7");
  });

  it("names the tag when the element is in no component, and the file when there is no element", () => {
    const top = (label: string) => `export const view = <section>\n  <h1>${label}</h1>\n</section>;\n`;
    expect(mergeSnippets("src/view.tsx", { base: top("A"), ours: top("B"), theirs: top("C") })).toMatchObject({
      element: "h1",
      ours: { source: "<h1>B</h1>" },
    });
    const css = (v: string) => `:root {\n  --space-2: ${v};\n}\n`;
    expect(mergeSnippets("src/tokens.css", { base: css("8px"), ours: css("10px"), theirs: css("12px") })).toEqual({
      element: "tokens",
      ours: { source: "  --space-2: 10px;", location: "src/tokens.css:2" },
      theirs: { source: "  --space-2: 12px;", location: "src/tokens.css:2" },
    });
  });

  it("shows an empty version for a side that deleted the file, and a new file whole", () => {
    const r = mergeSnippets("src/StatusPill.tsx", { base: pill("red", "Overdue"), ours: pill("orange", "Overdue"), theirs: undefined });
    expect(r.theirs).toEqual({ source: "", location: "src/StatusPill.tsx:1" });
    expect(r.ours.source).toContain('tone="orange"');
    expect(RunMergeSchema.safeParse(card(r)).success).toBe(true);
    const added = mergeSnippets("src/New.tsx", { base: undefined, ours: "export const A = () => <b>a</b>;\n", theirs: "export const A = () => <i>i</i>;\n" });
    expect(added).toEqual({
      element: "A",
      ours: { source: "<b>a</b>", location: "src/New.tsx:1:24" },
      theirs: { source: "<i>i</i>", location: "src/New.tsx:1:24" },
    });
  });

  describe("when one side deleted the element the other changed", () => {
    const comp = (body: string) => `export function Card() {\n  return (\n    <section>\n${body}\n    </section>\n  );\n}\n`;
    const both = (h1: string) => comp(`      <h1>${h1}</h1>\n      <p>a</p>`);
    const section = (body: string) => `<section>\n${body}\n    </section>`;

    it.each([undefined, "src/Card.tsx:4", "src/Card.tsx:4:7"])("shows the parent on both sides, never the sibling now on its line (target %s)", (target) => {
      // The run deleted the <h1>; the session changed its text. The run's side must not show the <p> now on line 4.
      const r = mergeSnippets("src/Card.tsx", { base: both("T"), ours: comp("      <p>a</p>"), theirs: both("Z") }, target);
      expect(r).toEqual({
        element: "Card",
        ours: { source: section("      <p>a</p>"), location: "src/Card.tsx:3:5" },
        theirs: { source: section("      <h1>Z</h1>\n      <p>a</p>"), location: "src/Card.tsx:3:5" },
      });
      expect(RunMergeSchema.safeParse(card(r)).success).toBe(true);
    });

    it("does the same when the session deleted it and the run changed it", () => {
      const r = mergeSnippets("src/Card.tsx", { base: both("T"), ours: both("Z"), theirs: comp("      <p>a</p>") }, "src/Card.tsx:4:7");
      expect(r).toEqual({
        element: "Card",
        ours: { source: section("      <h1>Z</h1>\n      <p>a</p>"), location: "src/Card.tsx:3:5" },
        theirs: { source: section("      <p>a</p>"), location: "src/Card.tsx:3:5" },
      });
      expect(RunMergeSchema.safeParse(card(r)).success).toBe(true);
    });

    it("shows the parent when the deleted element was its last child", () => {
      // Without the check, the guess on the deleting side lands on </section> and shows the <section> beside a <p>.
      const r = mergeSnippets("src/Card.tsx", { base: both("T"), ours: comp("      <h1>T</h1>"), theirs: comp("      <h1>T</h1>\n      <p>b</p>") });
      expect(r).toEqual({
        element: "Card",
        ours: { source: section("      <h1>T</h1>"), location: "src/Card.tsx:3:5" },
        theirs: { source: section("      <h1>T</h1>\n      <p>b</p>"), location: "src/Card.tsx:3:5" },
      });
      expect(RunMergeSchema.safeParse(card(r)).success).toBe(true);
    });

    it("shows nothing on the deleting side when the element has no parent element", () => {
      const base = "export const A = () => <b>a</b>;\nexport const n = 1;\n";
      const r = mergeSnippets("src/A.tsx", { base, ours: "export const n = 1;\n", theirs: base.replace("<b>a</b>", "<b>z</b>") });
      expect(r).toEqual({ element: "A", ours: { source: "", location: "src/A.tsx:1" }, theirs: { source: "<b>z</b>", location: "src/A.tsx:1:24" } });
      expect(RunMergeSchema.safeParse(card(r)).success).toBe(true);
    });
  });

  it("does not break on source that does not parse", () => {
    const r = mergeSnippets("src/A.tsx", {
      base: "export function A( {\n  <div>\n",
      ours: "export function A( {\n  <div>a\n",
      theirs: "export function A( {\n  <span>\n",
    });
    expect(RunMergeSchema.safeParse(card(r)).success).toBe(true);
    expect(r.ours.location).toMatch(/^src\/A\.tsx:\d+/);
  });

  it("cuts a version longer than the card shows", () => {
    const long = (c: string) => `export const A = () => <p>\n${c.repeat(MAX_MERGE_SNIPPET + 10)}\n</p>;\n`;
    const r = mergeSnippets("src/A.tsx", { base: long("a"), ours: long("b"), theirs: long("c") });
    expect(r.ours.source.length).toBe(MAX_MERGE_SNIPPET);
    expect(r.ours.source.endsWith("…")).toBe(true);
    expect(RunMergeSchema.safeParse(card(r)).success).toBe(true);
  });
});

describe("whose", () => {
  it("is the person's, one line, else the fallback", () => {
    expect(whose("Maya", "The session's")).toBe("Maya's");
    expect(whose("  Maya\nChen ", "x")).toBe("Maya Chen's");
    expect(whose("   ", "The session's")).toBe("The session's");
    expect(whose(undefined, "This run's")).toBe("This run's");
    expect(whose("m".repeat(300), "x")).toHaveLength(200);
  });
});
