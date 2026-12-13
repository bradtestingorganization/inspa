import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { blankDraftTokens } from "./draft-blank.js";
import { checkDraftImports } from "./draft-imports.js";
import { formatIntent, parseIntent } from "./draft-intent.js";
import {
  describeSketch,
  MAX_SKETCH_TAKES,
  screenSketchAsk,
  sketchDraft,
  SketchDraftError,
  sketchLibrary,
  sketchTakeFiles,
  type SketchLibraryComponent,
  type SketchMark,
} from "./draft-sketch.js";
import { checkDiff } from "./guardrails/offSystem.js";

const REPO_NODE_MODULES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../node_modules");

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function write(root: string, rel: string, text: string): void {
  const file = path.join(root, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/** A small React app with a components index; `kind` picks its styling system. */
function fixture(kind: "tailwind" | "css-vars"): string {
  const root = mkdtempSync(path.join(tmpdir(), `inspa-sketch-${kind}-`));
  dirs.push(root);
  symlinkSync(REPO_NODE_MODULES, path.join(root, "node_modules"), "dir");
  const devDependencies: Record<string, string> = { typescript: "^5.0.0", "@types/react": "^18.0.0" };
  if (kind === "css-vars") devDependencies.vite = "^6.0.0";
  else devDependencies.tailwindcss = "^4.0.0";
  write(root, "package.json", JSON.stringify({ name: "app", private: true, dependencies: { react: "^18.0.0" }, devDependencies }, null, 2));
  write(root, "tsconfig.json", JSON.stringify({ compilerOptions: { jsx: "react-jsx", baseUrl: ".", paths: { "@/*": ["src/*"] } } }, null, 2));
  write(root, "src/components/Button.tsx", "export function Button({ label }: { label: string }) {\n  return <button>{label}</button>;\n}\n");
  write(root, "src/components/Card.tsx", "export function Card({ title }: { title: string }) {\n  return <section>{title}</section>;\n}\n");
  write(root, "src/components/Heading.tsx", "export function Heading({ children }: { children: string }) {\n  return <h1>{children}</h1>;\n}\n");
  write(
    root,
    "src/components/Input.tsx",
    "export function Input({ placeholder }: { placeholder?: string }) {\n  return <input placeholder={placeholder} />;\n}\n",
  );
  write(
    root,
    "src/components/index.ts",
    'export { Button } from "./Button";\nexport { Card } from "./Card";\nexport { Heading } from "./Heading";\nexport { Input } from "./Input";\n',
  );
  if (kind === "tailwind") write(root, "src/index.css", '@import "tailwindcss";\n');
  else write(root, "src/tokens.css", ":root {\n  --space-1: 4px;\n  --space-2: 8px;\n  --space-4: 16px;\n  --space-6: 24px;\n  --space-8: 32px;\n}\n");
  return root;
}

const LIBRARY: SketchLibraryComponent[] = [
  { name: "Card", importPath: "@/components/Card", textProp: "title" },
  { name: "Button", importPath: "@/components/Button", textProp: "label" },
  { name: "Heading", importPath: "@/components/Heading", textProp: "children" },
  { name: "Input", importPath: "@/components/Input", textProp: "placeholder" },
];

/** Boxes and arrows: a title band, two plan cards side by side, a button under them; arrows from each card to the button. */
function boxesAndArrows(): SketchMark[] {
  return [
    { kind: "box", x: 116, y: 100, w: 400, h: 48 + 16 },
    { kind: "text", x: 130, y: 120, w: 0, h: 0, text: "Pick a plan" },
    { kind: "box", x: 116, y: 188, w: 192, h: 160 },
    { kind: "box", x: 324, y: 188, w: 192, h: 160 },
    { kind: "text", x: 130, y: 200, w: 0, h: 0, text: "Basic" },
    { kind: "text", x: 340, y: 200, w: 0, h: 0, text: "Pro" },
    { kind: "box", x: 116, y: 372, w: 160, h: 40 },
    { kind: "text", x: 120, y: 380, w: 0, h: 0, text: "Continue" },
    { kind: "arrow", from: { x: 200, y: 300 }, to: { x: 150, y: 390 } },
    { kind: "arrow", from: { x: 420, y: 300 }, to: { x: 200, y: 395 } },
    { kind: "note", at: { x: 600, y: 120 }, text: "Keep it calm, one choice" },
    {
      kind: "pen",
      points: [
        { x: 600, y: 200 },
        { x: 640, y: 240 },
      ],
    },
  ];
}

/** The design check on a take's files as new files: every line counts as added. */
function designCheck(root: string, files: Record<string, string>): ReturnType<typeof checkDiff> {
  return checkDiff({ before: {}, after: files, tokens: blankDraftTokens(root) });
}

describe.each(["tailwind", "css-vars"] as const)("make this on a sketch in a %s project", (kind) => {
  it("turns a boxes-and-arrows sketch into one lo-fi take of library components with 0 off-token values", () => {
    const root = fixture(kind);
    const out = sketchDraft(root, boxesAndArrows(), LIBRARY, { name: "plans" });

    expect(out.takes).toHaveLength(1);
    const [take] = out.takes;
    expect(take.letter).toBe("A");
    expect(take.placements.map((p) => [p.component, p.props])).toEqual([
      ["Heading", { children: "Pick a plan" }],
      ["Card", { title: "Basic" }],
      ["Card", { title: "Pro" }],
      ["Button", { label: "Continue" }],
    ]);
    expect(take.layout.offToken).toEqual([]);

    const code = take.source.code;
    expect(code).toContain('import { Button, Card, Heading } from "../../../src/components";');
    expect(code).toContain("export default function PlansDraft()");
    expect(code).toContain("<Heading>Pick a plan</Heading>");
    expect(code).toContain('<Card title="Basic" />');
    expect(code).toContain('<Button label="Continue" />');
    // The only inline style is each drawn box's placeholder block at its drawn size (#1795): no px, no colours.
    expect(code.replace(/ style=\{\{ width: \d+, height: \d+, boxSizing: "border-box", border: "1px dashed", overflow: "hidden" \}\}/g, "")).not.toMatch(
      /style=|\d+px|#[0-9a-f]{3,6}\b/i,
    );
    expect(code.match(/data-sketch="box"/g)).toHaveLength(4);

    // Only what the app could import, and the check pass finds 0 off-token values.
    const files: Record<string, string> = { "inspa/drafts/plans/A.tsx": code };
    if (take.source.cssFile && take.source.css) files[`inspa/drafts/plans/${take.source.cssFile}`] = take.source.css;
    for (const [rel, text] of Object.entries(files)) write(root, rel, text);
    expect(checkDraftImports(root)).toEqual([]);
    expect(designCheck(root, files)).toEqual([]);
  });
});

describe("sketchDraft", () => {
  it("records the sketch in the draft's intent, and the record round-trips through intent.md", () => {
    const root = fixture("css-vars");
    const out = sketchDraft(root, boxesAndArrows(), LIBRARY, { name: "plans" });
    expect(out.sketch).toEqual({
      boxes: 4,
      flows: ["Card → Button", "Card → Button"],
      notes: ["Keep it calm, one choice"],
      strokes: 1,
      texts: 0,
      stickies: 1,
      readings: [
        'Box 1: a placeholder block 400×64 with Heading, labelled "Pick a plan"',
        'Box 2: a placeholder block 192×160 with Card, labelled "Basic"',
        'Box 3: a placeholder block 192×160 with Card, labelled "Pro"',
        'Box 4: a placeholder block 160×40 with Button, labelled "Continue"',
        'Note: "Keep it calm, one choice", an instruction (not drawn)',
        "Arrow: Card → Button, a flow (not drawn)",
        "Arrow: Card → Button, a flow (not drawn)",
        "1 pencil stroke: kept as a reference (not drawn)",
      ],
    });
    expect(out.intent.references[0]).toBe("From your sketch: 4 boxes, 1 note, 2 arrows, 1 stroke");
    expect(out.intent.status).toBe("sketch");
    expect(out.intent.asked).toBe('make this: 4 boxes, 2 arrows (Card → Button, Card → Button), 1 stroke, notes: "Keep it calm, one choice"');
    expect(out.intent.takes).toEqual([{ letter: "A", summary: "Lo-fi from the sketch: Heading, 2 Card, Button" }]);
    const parsed = parseIntent(formatIntent(out.intent));
    expect(parsed.asked).toBe(out.intent.asked);
    expect(parsed.status).toBe("sketch");
    expect(parsed.takes.map((t) => t.summary)).toEqual(["Lo-fi from the sketch: Heading, 2 Card, Button"]);
  });

  it("makes ×3 when asked: takes A, B and C read the open boxes differently, never past the library", () => {
    const root = fixture("tailwind");
    const out = sketchDraft(root, boxesAndArrows(), LIBRARY, { takes: 3 });
    expect(out.takes.map((t) => t.letter)).toEqual(["A", "B", "C"]);
    const pick = out.takes.map((t) => t.placements.map((p) => p.component).join(","));
    expect(new Set(pick).size).toBe(3);
    for (const t of out.takes) {
      for (const p of t.placements) expect(LIBRARY.map((c) => c.name)).toContain(p.component);
      expect(t.layout.offToken).toEqual([]);
    }
    expect(sketchDraft(root, boxesAndArrows(), LIBRARY, { takes: 10 }).takes).toHaveLength(MAX_SKETCH_TAKES);
    expect(sketchDraft(root, boxesAndArrows(), LIBRARY, { takes: 0 }).takes).toHaveLength(1);
  });

  it("picks by shape when a box has no label, and by name when the label names a component", () => {
    const root = fixture("css-vars");
    const marks: SketchMark[] = [
      { kind: "box", x: 0, y: 0, w: 320, h: 40 },
      { kind: "box", x: 0, y: 56, w: 120, h: 40 },
      { kind: "box", x: 0, y: 112, w: 320, h: 200 },
      { kind: "text", x: 10, y: 120, w: 0, h: 0, text: "search field" },
    ];
    const out = sketchDraft(root, marks, LIBRARY);
    expect(out.takes[0].placements.map((p) => p.component)).toEqual(["Input", "Button", "Input"]);
    // No label, no props: nothing made up.
    expect(out.takes[0].placements[0].props).toBeUndefined();
  });

  it("says plainly when there is nothing to build from", () => {
    const root = fixture("css-vars");
    expect(() => sketchDraft(root, [{ kind: "note", at: { x: 0, y: 0 }, text: "hi" }], LIBRARY)).toThrow(SketchDraftError);
    expect(() => sketchDraft(root, boxesAndArrows(), [])).toThrow("no components");
  });

  it("keeps a label take A has no text prop for as a note, so the designer's words are never dropped", () => {
    const root = fixture("css-vars");
    const bare = LIBRARY.map(({ textProp: _, ...c }) => c);
    const out = sketchDraft(root, boxesAndArrows(), bare, { name: "plans" });
    for (const p of out.takes[0].placements) expect(p.props).toBeUndefined();
    expect(out.sketch.notes).toEqual(["Pick a plan", "Keep it calm, one choice", "Basic", "Pro", "Continue"]);
    expect(out.intent.asked).toContain('notes: "Pick a plan", "Keep it calm, one choice", "Basic", "Pro", "Continue"');
    // A label that is placed is not repeated as a note.
    const mixed = LIBRARY.map((c) => (c.name === "Card" ? { name: c.name, importPath: c.importPath } : c));
    expect(sketchDraft(root, boxesAndArrows(), mixed).sketch.notes).toEqual(["Keep it calm, one choice", "Basic", "Pro"]);
  });

  it("describes a sketch in the designer's words", () => {
    expect(describeSketch({ boxes: 1, flows: [], notes: [], strokes: 0 })).toBe("1 box");
    expect(describeSketch({ boxes: 2, flows: ["Card → Button"], notes: ["a\nb"], strokes: 2 })).toBe(
      '2 boxes, 1 arrow (Card → Button), 2 strokes, notes: "a b"',
    );
  });
});

describe("sketchLibrary: the components make this builds from", () => {
  it("lists the shared components, each with the prop its label goes into", () => {
    const root = fixture("css-vars");
    expect(sketchLibrary(root)).toEqual([
      { name: "Button", importPath: "src/components/Button.tsx", textProp: "label" },
      { name: "Card", importPath: "src/components/Card.tsx", textProp: "title" },
      { name: "Heading", importPath: "src/components/Heading.tsx", textProp: "children" },
      { name: "Input", importPath: "src/components/Input.tsx", textProp: "placeholder" },
    ]);
  });

  it("finds the text prop in the element attributes a component's props extend (ledgerly's Button and Card)", () => {
    const root = fixture("css-vars");
    write(
      root,
      "src/components/Button.tsx",
      'import type { ButtonHTMLAttributes } from "react";\n\nexport interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {\n  variant?: "primary" | "secondary";\n}\n\nexport function Button({ variant = "primary", className, type = "button", ...rest }: ButtonProps) {\n  return <button type={type} className={[variant, className].join(" ")} {...rest} />;\n}\n',
    );
    write(
      root,
      "src/components/Card.tsx",
      'import type { HTMLAttributes } from "react";\n\nexport function Card({ className, ...rest }: HTMLAttributes<HTMLElement>) {\n  return <section className={className} {...rest} />;\n}\n',
    );
    write(
      root,
      "src/components/Input.tsx",
      'import type { InputHTMLAttributes } from "react";\n\nexport function Input(props: InputHTMLAttributes<HTMLInputElement>) {\n  return <input {...props} />;\n}\n',
    );
    write(
      root,
      "src/components/Avatar.tsx",
      'import type { ImgHTMLAttributes } from "react";\n\nexport function Avatar(props: ImgHTMLAttributes<HTMLImageElement>) {\n  return <img {...props} />;\n}\n',
    );
    write(
      root,
      "src/components/Panel.tsx",
      'import type { ComponentPropsWithoutRef } from "react";\n\nexport function Panel(props: ComponentPropsWithoutRef<"aside">) {\n  return <aside {...props} />;\n}\n',
    );
    write(
      root,
      "src/components/Chip.tsx",
      'import type { HTMLAttributes } from "react";\n\nexport function Chip(props: Omit<HTMLAttributes<HTMLSpanElement>, "children">) {\n  return <span {...props} />;\n}\n',
    );
    write(
      root,
      "src/components/Tab.tsx",
      'import type { ButtonHTMLAttributes } from "react";\n\nexport interface TabProps extends ButtonHTMLAttributes<HTMLButtonElement> {\n  label: string;\n}\n\nexport function Tab({ label, ...rest }: TabProps) {\n  return <button {...rest}>{label}</button>;\n}\n',
    );
    const lib = Object.fromEntries(sketchLibrary(root).map((c) => [c.name, c.textProp]));
    expect(Object.keys(lib).sort()).toEqual(["Avatar", "Button", "Card", "Chip", "Heading", "Input", "Panel", "Tab"]);
    expect(lib).toStrictEqual({
      Button: "children",
      Card: "children",
      // A text field's text is its placeholder: an <input> can't hold children.
      Input: "placeholder",
      // An <img> holds no text, and Omit<…> may take children away: no label is made up.
      Avatar: undefined,
      Chip: undefined,
      Panel: "children",
      Heading: "children",
      // A prop the component lists wins over what it inherits.
      Tab: "label",
    });

    // The ledgerly repro: the sketch's words end up in the code.
    const marks: SketchMark[] = [
      { kind: "box", x: 0, y: 0, w: 400, h: 200 },
      { kind: "text", x: 10, y: 10, w: 0, h: 0, text: "Invoices" },
      { kind: "box", x: 0, y: 220, w: 120, h: 40 },
      { kind: "text", x: 10, y: 230, w: 0, h: 0, text: "Send" },
    ];
    const ledgerly = sketchLibrary(root).filter((c) => c.name === "Button" || c.name === "Card");
    const out = sketchDraft(root, marks, ledgerly, { name: "invoices" });
    const code = out.takes[0].source.code;
    expect(code).toContain("<Card>Invoices</Card>");
    expect(code).toContain("<Button>Send</Button>");
    expect(out.sketch.notes).toEqual([]);
  });

  it("leaves out what a lo-fi take can't render: drafts, default-only exports and required props it can't fill", () => {
    const root = fixture("css-vars");
    write(root, "src/components/Table.tsx", "export function Table({ rows }: { rows: string[] }) {\n  return <table>{rows.length}</table>;\n}\n");
    write(root, "src/components/Hero.tsx", "export default function Hero({ title }: { title?: string }) {\n  return <header>{title}</header>;\n}\n");
    write(root, "src/components/Tag.tsx", 'export function Tag({ tone }: { tone?: "info" | "warn" }) {\n  return <i>{tone}</i>;\n}\n');
    write(root, "inspa/drafts/old/A.tsx", "export function Old() {\n  return <div />;\n}\n");
    const lib = sketchLibrary(root);
    expect(lib.map((c) => c.name)).toEqual(["Button", "Card", "Heading", "Input", "Tag"]);
    // A union of literals is not a label.
    expect(lib.find((c) => c.name === "Tag")).toEqual({ name: "Tag", importPath: "src/components/Tag.tsx" });
  });

  it("puts the most used first, and takes the app's own components when there is no shared folder", () => {
    const root = fixture("css-vars");
    write(
      root,
      "src/App.tsx",
      'import { Card, Input } from "./components";\nexport function App() {\n  return (\n    <>\n      <Input />\n      <Card title="a" />\n      <Card title="b" />\n    </>\n  );\n}\n',
    );
    expect(sketchLibrary(root).map((c) => c.name)).toEqual(["Card", "Input", "Button", "Heading"]);

    const bare = mkdtempSync(path.join(tmpdir(), "inspa-sketch-bare-"));
    dirs.push(bare);
    write(bare, "package.json", JSON.stringify({ name: "bare", dependencies: { react: "^18.0.0" } }));
    write(bare, "src/ui/Pill.tsx", "export function Pill({ children }: { children?: React.ReactNode }) {\n  return <span>{children}</span>;\n}\n");
    expect(sketchLibrary(bare)).toEqual([{ name: "Pill", importPath: "src/ui/Pill.tsx", textProp: "children" }]);
  });

  it("is what sketchDraft builds a boxes-and-arrows sketch from, with 0 off-token values; the files are draft-relative", () => {
    const root = fixture("css-vars");
    const out = sketchDraft(root, boxesAndArrows(), sketchLibrary(root), { name: "plans", takes: 2 });
    expect(out.takes[0].placements.map((p) => [p.component, p.props])).toEqual([
      ["Heading", { children: "Pick a plan" }],
      ["Card", { title: "Basic" }],
      ["Card", { title: "Pro" }],
      ["Button", { label: "Continue" }],
    ]);
    expect(out.takes[0].source.code).toContain('import { Button, Card, Heading } from "../../../src/components";');
    const files = sketchTakeFiles(out);
    expect(Object.keys(files).sort()).toEqual(["A.module.css", "A.tsx", "B.module.css", "B.tsx"]);
    const inRepo = Object.fromEntries(Object.entries(files).map(([f, text]) => [`inspa/drafts/plans/${f}`, text]));
    for (const [rel, text] of Object.entries(inRepo)) write(root, rel, text);
    expect(checkDraftImports(root)).toEqual([]);
    expect(designCheck(root, inRepo)).toEqual([]);
  });

  it("is empty for a project with no components, and sketchDraft says so plainly", () => {
    const bare = mkdtempSync(path.join(tmpdir(), "inspa-sketch-empty-"));
    dirs.push(bare);
    write(bare, "package.json", JSON.stringify({ name: "bare" }));
    expect(sketchLibrary(bare)).toEqual([]);
    expect(() => sketchDraft(bare, boxesAndArrows(), sketchLibrary(bare))).toThrow("no components");
  });
});

describe("screenSketchAsk: make this over a real screen (FR-19, OV-12 / FR-16, #775)", () => {
  const marks: SketchMark[] = [
    { kind: "box", x: 300, y: 200, w: 400, h: 48 },
    { kind: "text", x: 310, y: 210, w: 0, h: 0, text: "Filters  here" },
    { kind: "box", x: 300, y: 280, w: 120, h: 40 },
    { kind: "arrow", from: { x: 320, y: 220 }, to: { x: 340, y: 300 } },
    { kind: "note", at: { x: 900, y: 900 }, text: "calmer" },
    { kind: "pen", points: [{ x: 0, y: 0 }] },
  ];

  it("numbers the boxes in reading order, places them from the sketch's corner and keeps labels, flows and notes", () => {
    const ask = screenSketchAsk(marks);
    expect(ask.sketch).toEqual({ boxes: 2, flows: ["box 1 → box 2"], notes: ["box 1: Filters here", "calmer"], strokes: 1 });
    expect(ask.asked).toBe('make this: 2 boxes, 1 arrow (box 1 → box 2), 1 stroke, notes: "box 1: Filters here", "calmer"');
    expect(ask.prompt).toContain("keep the rest of the screen as it is");
    expect(ask.prompt).toContain('- Box 1: 400×48 px at 0, 0 from the sketch\'s top-left, labelled "Filters here".');
    expect(ask.prompt).toContain("- Box 2: 120×40 px at 0, 80 from the sketch's top-left.");
    expect(ask.prompt).toContain("- Arrow: box 1 → box 2.");
    expect(ask.prompt).toContain('- Note: "calmer".');
  });

  it("refuses a selection with no box", () => {
    expect(() => screenSketchAsk([{ kind: "note", at: { x: 0, y: 0 }, text: "x" }])).toThrow(SketchDraftError);
  });
});

describe("the draft keeps what you drew (#1795, PF-Explore OV-12 / FR-16)", () => {
  /** A box, the text "Total due" under it and a sticky note beside them, as the canvas sends them. */
  const drawing = (): SketchMark[] => [
    { kind: "box", x: 100, y: 100, w: 240, h: 120 },
    { kind: "text", x: 100, y: 240, w: 120, h: 24, text: "Total due" },
    { kind: "note", at: { x: 500, y: 100 }, text: "make the total bold" },
  ];

  it("draws the box as a placeholder block at its size and the text as text, in the same order; the note is listed, never drawn", () => {
    const root = fixture("css-vars");
    const out = sketchDraft(root, drawing(), LIBRARY, { name: "totals" });
    const take = out.takes[0]!;
    const box = take.placements.find((p) => p.sketch?.kind === "box")!;
    const text = take.placements.find((p) => p.sketch?.kind === "text")!;
    // Same relative position and size as drawn: the box at the sketch's corner, the text 140 px under its top.
    expect([box.x, box.y, box.width, box.height]).toEqual([0, 0, 240, 120]);
    expect([text.x, text.y, text.props?.children]).toEqual([0, 140, "Total due"]);
    const code = take.source.code;
    expect(code).toMatch(/<div data-sketch="box" style=\{\{ width: 240, height: 120,/);
    expect(code).toContain('<p data-sketch="text" style={{ margin: 0 }}>Total due</p>');
    // The block comes before the text, as drawn top to bottom, and the text imports nothing.
    expect(code.indexOf('data-sketch="box"')).toBeLessThan(code.indexOf("Total due"));
    expect(code).not.toMatch(/import \{[^}]*\bText\b/);
    // The sticky note is an instruction: on the draft's intent, not in its code.
    expect(code).not.toContain("make the total bold");
    expect(out.sketch.notes).toEqual(["make the total bold"]);
    expect(out.intent.references).toEqual([
      "From your sketch: 1 box, 1 text, 1 note",
      "Box 1: a placeholder block 240×120 with Card",
      'Text: "Total due", drawn as text',
      'Note: "make the total bold", an instruction (not drawn)',
    ]);
    expect(out.intent.asked).toBe('make this: 1 box, 1 text, notes: "make the total bold"');
  });

  it("a text inside a box labels it; a component with no text prop shows the label in the placeholder", () => {
    const root = fixture("css-vars");
    const marks: SketchMark[] = [
      { kind: "box", x: 0, y: 0, w: 300, h: 200 },
      { kind: "text", x: 20, y: 20, w: 80, h: 20, text: "Recent invoices" },
    ];
    const plain = sketchDraft(root, marks, [{ name: "Panel", importPath: "@/components/Card" }]);
    expect(plain.takes[0]!.placements).toHaveLength(1);
    expect(plain.takes[0]!.source.code).toContain("<span>Recent invoices</span>");
    const titled = sketchDraft(root, marks, LIBRARY);
    expect(titled.takes[0]!.source.code).toContain('<Card title="Recent invoices" />');
    expect(titled.takes[0]!.source.code).not.toContain("<span>");
  });

  it("×3 seeds each take with the same placeholders and text", () => {
    const root = fixture("css-vars");
    const out = sketchDraft(root, drawing(), LIBRARY, { takes: 3 });
    expect(out.takes).toHaveLength(3);
    const shape = (t: (typeof out.takes)[number]) =>
      t.placements.map((p) => [p.sketch?.kind, p.x, p.y, p.width, p.height, p.sketch?.kind === "text" ? p.props?.children : null]);
    expect(shape(out.takes[1]!)).toEqual(shape(out.takes[0]!));
    expect(shape(out.takes[2]!)).toEqual(shape(out.takes[0]!));
    for (const t of out.takes) {
      expect(t.source.code.match(/data-sketch="box"/g)).toHaveLength(1);
      expect(t.source.code).toContain(">Total due</p>");
    }
  });

  it("over a screen, a drawn text outside a box goes to the agent as text to show", () => {
    const ask = screenSketchAsk(drawing());
    expect(ask.sketch.notes).toEqual(["make the total bold"]);
    expect(ask.sketch.texts).toBe(1);
    expect(ask.prompt).toContain(`- Text "Total due" at 0, 140 from the sketch's top-left.`);
    expect(ask.asked).toBe('make this: 1 box, 1 text, notes: "make the total bold"');
  });
});
