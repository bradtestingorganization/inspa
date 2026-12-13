import path from "node:path";
import { fileURLToPath } from "node:url";
import { type Layer, type Scene, sceneFromJson } from "@inspa/protocol";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { discoverTokens, loadConfig } from "./context.js";
import { readCssMotion } from "./edit/motion.js";
import { componentName, MakeRealError, makeRealFromScene } from "./scene-codegen.js";

const LEDGERLY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../examples/ledgerly");
const ledgerlyTokens = () => discoverTokens(LEDGERLY, loadConfig(LEDGERLY)).tokens;

const t = (token: string) => ({ token });
const scene = (layers: Layer[]): Scene => sceneFromJson({ version: 1, layers });

/** Ledgerly's "New invoice" drawn as a draft (E16's example): a phone frame drawn Free, a title, a customer card with
 * a Ledgerly Select and Button inside, a Pay button; a note and a pencil mark beside it on the canvas. */
function newInvoice(extra: Layer[] = []): Scene {
  return scene([
    {
      id: "f",
      kind: "frame",
      name: "New invoice",
      parent: null,
      box: { x: 100, y: 100, w: 390, h: 300 },
      layout: { mode: "free" },
      style: { fill: t("--color-surface"), radius: t("--radius-lg") },
    },
    { id: "title", kind: "text", name: "Title", parent: "f", box: { x: 16, y: 16, w: 200, h: 24 }, text: "New invoice", color: t("--color-ink"), bold: true },
    {
      id: "card",
      kind: "frame",
      name: "Customer card",
      parent: "f",
      box: { x: 16, y: 52, w: 358, h: 120 },
      layout: { mode: "stack", direction: "column", gap: t("--space-3"), padding: t("--space-4") },
      style: { fill: t("--color-surface-muted"), stroke: t("--color-border"), strokeWidth: 1, radius: t("--radius-md") },
    },
    { id: "due", kind: "text", parent: "card", box: { x: 16, y: 16, w: 120, h: 20 }, text: "Due in 14 days", color: t("--color-ink-muted") },
    {
      id: "add",
      kind: "component",
      parent: "card",
      box: { x: 16, y: 48, w: 140, h: 36 },
      component: "Button",
      from: "src/components/Button.tsx",
      props: { variant: "secondary", children: "Add customer" },
    },
    {
      id: "pay",
      kind: "component",
      name: "Pay button",
      parent: "f",
      box: { x: 16, y: 184, w: 120, h: 40 },
      component: "Button",
      from: "src/components/Button.tsx",
      props: { variant: "primary", children: "Pay" },
    },
    { id: "note", kind: "note", parent: null, box: { x: 520, y: 100, w: 200, h: 80 }, text: "Use the Pay button from the kit." },
    {
      id: "sketch",
      kind: "pencil",
      parent: null,
      box: { x: 520, y: 220, w: 40, h: 40 },
      points: [
        [0, 0],
        [40, 40],
      ],
    },
    ...extra,
  ]);
}

const parses = (code: string) => {
  const out = ts.transpileModule(code, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext }, reportDiagnostics: true });
  return out.diagnostics ?? [];
};

describe("makeRealFromScene (DR-9)", () => {
  it("writes Ledgerly's New invoice as one TSX screen with 0 off-token values", () => {
    const out = makeRealFromScene(newInvoice(), { tokens: ledgerlyTokens() });
    expect(out.offToken).toEqual([]);
    expect(out.untidy).toEqual([]);
    expect(out.screens).toEqual([{ id: "f", component: "NewInvoice", file: "inspa/drafts/NewInvoice.tsx" }]);
    const code = out.files[0]!.content;
    expect(parses(code)).toEqual([]);
    expect(code).toContain('import { Button } from "../../src/components/Button";');
    expect(code).toContain("export default function NewInvoice()");
    expect(code).toContain('<Button variant={"primary"} children={"Pay"}');
    // Tidy turned the Free frame into a column whose gap and padding are Ledgerly's space tokens.
    expect(code).toMatch(/display: "flex", flexDirection: "column"/);
    expect(code).toContain('gap: "var(--space-3)"');
    expect(code).toContain('padding: "var(--space-4)"');
    expect(code).toContain('background: "var(--color-surface)"');
    expect(code).not.toMatch(/position: "absolute"/);
  });

  it("never writes notes, pencil marks, canvas-only layers or anything outside a frame", () => {
    const out = makeRealFromScene(
      newInvoice([
        { id: "loose", kind: "rect", parent: null, box: { x: 0, y: 0, w: 10, h: 10 } },
        { id: "ann", kind: "text", parent: "f", box: { x: 200, y: 260, w: 100, h: 20 }, text: "ANNOTATION", canvasOnly: true },
      ]),
      { tokens: ledgerlyTokens() },
    );
    const code = out.files.map((f) => f.content).join("\n");
    expect(code).not.toContain("Use the Pay button");
    expect(code).not.toContain("ANNOTATION");
    expect(out.left.sort()).toEqual(["ann", "loose", "note", "sketch"]);
    expect(out.files).toHaveLength(1);
  });

  it("lists every raw value that reaches the code", () => {
    const s = scene([
      {
        id: "f",
        kind: "frame",
        name: "Raw",
        parent: null,
        box: { x: 0, y: 0, w: 300, h: 200 },
        layout: { mode: "stack", direction: "row", gap: { value: "10" } },
        style: { fill: { value: "#ff0000" } },
      },
      { id: "r", kind: "rect", parent: "f", box: { x: 0, y: 0, w: 40, h: 40 }, style: { radius: { value: "4" } } },
    ]);
    const out = makeRealFromScene(s);
    expect(out.offToken).toEqual([
      { layer: "f", field: "fill", value: "#ff0000" },
      { layer: "f", field: "layout.gap", value: "10" },
      { layer: "r", field: "radius", value: "4" },
    ]);
    expect(out.files[0]!.content).toContain('gap: "10px"');
  });

  it("Tidy lists a Free frame whose layers overlap, and keeps absolute positions only when asked", () => {
    const s = scene([
      { id: "f", kind: "frame", name: "Stacked", parent: null, box: { x: 0, y: 0, w: 300, h: 200 }, layout: { mode: "free" } },
      { id: "a", kind: "rect", parent: "f", box: { x: 10, y: 10, w: 100, h: 100 } },
      { id: "b", kind: "rect", parent: "f", box: { x: 50, y: 50, w: 100, h: 100 } },
    ]);
    const tidied = makeRealFromScene(s);
    expect(tidied.untidy).toEqual([{ frame: "f", name: "Stacked", reason: expect.stringContaining("overlap") }]);
    expect(tidied.files[0]!.content).not.toContain('position: "absolute"');
    const kept = makeRealFromScene(s, { allowAbsolute: true });
    expect(kept.files[0]!.content).toContain('position: "absolute", left: "50px", top: "50px"');
  });

  it("turns equal tiles into a grid", () => {
    const tiles = [0, 1, 2, 3].map(
      (i): Layer => ({
        id: `t${i}`,
        kind: "rect",
        parent: "f",
        box: { x: 16 + (i % 2) * 116, y: 16 + Math.floor(i / 2) * 116, w: 100, h: 100 },
        style: { fill: t("--color-accent") },
      }),
    );
    const s = scene([{ id: "f", kind: "frame", name: "Tiles", parent: null, box: { x: 0, y: 0, w: 248, h: 248 }, layout: { mode: "free" } }, ...tiles]);
    const out = makeRealFromScene(s, { tokens: ledgerlyTokens() });
    expect(out.files[0]!.content).toContain('display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))"');
    expect(out.offToken).toEqual([]);
  });

  it("writes HTML and CSS when asked, with the same tokens", () => {
    const out = makeRealFromScene(newInvoice(), { tokens: ledgerlyTokens(), format: "html" });
    expect(out.files.map((f) => f.path)).toEqual(["inspa/drafts/NewInvoice.html", "inspa/drafts/NewInvoice.css"]);
    expect(out.files[0]!.content).toContain('data-component="Button"');
    expect(out.files[0]!.content).toContain("New invoice");
    expect(out.files[1]!.content).toContain("background: var(--color-surface);");
    expect(out.offToken).toEqual([]);
  });

  it("escapes words and refuses unsafe links and images", () => {
    const s = scene([
      { id: "f", kind: "frame", name: "x", parent: null, box: { x: 0, y: 0, w: 300, h: 200 }, layout: { mode: "stack", direction: "column" } },
      { id: "w", kind: "text", parent: "f", box: { x: 0, y: 0, w: 100, h: 20 }, text: '"}</p><script>alert(1)</script>{"' },
      { id: "i", kind: "image", parent: "f", box: { x: 0, y: 0, w: 10, h: 10 }, src: "javascript:alert(1)" },
    ]);
    const tsx = makeRealFromScene(s).files[0]!.content;
    expect(parses(tsx)).toEqual([]);
    expect(tsx).not.toContain("javascript:");
    expect(tsx).toContain(JSON.stringify('"}</p><script>alert(1)</script>{"'));
    const html = makeRealFromScene(s, { format: "html" }).files[0]!.content;
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("javascript:");
  });

  it("names screens uniquely and says when there is nothing to make real", () => {
    expect(componentName("New invoice", "Screen")).toBe("NewInvoice");
    expect(componentName("2 col", "Screen")).toBe("Screen2Col");
    expect(componentName("", "Screen")).toBe("Screen");
    const two = scene([
      { id: "a", kind: "frame", name: "Home", parent: null, box: { x: 0, y: 0, w: 10, h: 10 } },
      { id: "b", kind: "frame", name: "Home", parent: null, box: { x: 20, y: 0, w: 10, h: 10 } },
    ]);
    expect(makeRealFromScene(two).screens.map((s) => s.component)).toEqual(["Home", "Home2"]);
    expect(makeRealFromScene(two, { screen: "b" }).screens).toHaveLength(1);
    expect(() => makeRealFromScene(scene([{ id: "n", kind: "note", parent: null, box: { x: 0, y: 0, w: 1, h: 1 }, text: "hi" }]))).toThrow(MakeRealError);
    expect(() => makeRealFromScene(two, { screen: "zzz" })).toThrow(/isn't a screen/);
  });
});

describe("makeRealFromScene writes the drawn layers' motion (MO-4, DX-13, #1805)", () => {
  // A drawn "Save" rectangle with a hover background and a 150 ms ease-out transition, as POST /api/draft-scene/motion stores it.
  const HOVER = "rgb(220, 38, 38)";
  const saveScene = () =>
    scene([
      { id: "f", kind: "frame", name: "Checkout", parent: null, box: { x: 0, y: 0, w: 390, h: 200 }, layout: { mode: "stack", direction: "column" } },
      { id: "save", kind: "rect", name: "Save button", parent: "f", box: { x: 0, y: 0, w: 120, h: 40 }, style: { fill: t("--color-accent") } },
      { id: "plain", kind: "rect", name: "Plain", parent: "f", box: { x: 0, y: 60, w: 80, h: 20 }, style: { fill: t("--color-surface") } },
    ]);
  const motion = {
    save: {
      transition: [{ property: "background-color", durationMs: 150, easing: "ease-out", delayMs: 0 }],
      states: {
        hover: [{ prop: "background-color", value: HOVER }],
        active: [{ prop: "transform", value: "scale(0.98)" }],
        focusVisible: [{ prop: "outline", value: "var(--focus-ring)" }],
      },
    },
  };

  it("HTML: the transition joins the layer's class rule, :hover, :active and :focus-visible rules sit right after it", () => {
    const out = makeRealFromScene(saveScene(), { format: "html", motion });
    const css = out.files.find((f) => f.path.endsWith(".css"))!.content;
    const html = out.files.find((f) => f.path.endsWith(".html"))!.content;
    const cls = /<div class="([a-z0-9-]+)" data-layer="Save button">/.exec(html)?.[1];
    expect(cls).toBeTruthy();
    const lines = css.split("\n");
    const at = lines.findIndex((l) => l.startsWith(`.${cls} {`));
    expect(lines[at]).toContain("transition: background-color 150ms ease-out;");
    expect(lines[at + 1]).toBe(`.${cls}:hover { background-color: ${HOVER}; }`);
    expect(lines[at + 2]).toBe(`.${cls}:active { transform: scale(0.98); }`);
    expect(lines[at + 3]).toBe(`.${cls}:focus-visible { outline: var(--focus-ring); }`);
    // MO-2 reads it back from the same rule shape it writes, so the made-real CSS stays editable from the inspector.
    const back = readCssMotion(css, cls!);
    expect(back?.transition).toEqual([{ property: "background-color", durationMs: 150, easing: "ease-out", delayMs: 0 }]);
    expect(back?.states.hover).toEqual([{ prop: "background-color", value: HOVER }]);
    // A raw hover colour is a raw value that reaches the code: counted, like a raw fill.
    expect(out.offToken).toEqual([{ layer: "save", field: "hover.background-color", value: HOVER }]);
  });

  it("TSX: the layer's style moves into a sibling CSS module with its transition and state rules", () => {
    const out = makeRealFromScene(saveScene(), { motion });
    expect(out.files.map((f) => f.path)).toEqual(["inspa/drafts/Checkout.tsx", "inspa/drafts/Checkout.module.css"]);
    const [tsx, mod] = out.files.map((f) => f.content) as [string, string];
    expect(parses(tsx)).toEqual([]);
    expect(tsx).toContain('import styles from "./Checkout.module.css";');
    expect(tsx).toContain('<div data-layer={"Save button"} className={styles.saveButton} />');
    // No inline style on it: an inline background would beat the :hover rule.
    expect(tsx).not.toMatch(/data-layer=\{"Save button"\}[^\n]*style=/);
    expect(mod).toContain(
      ".saveButton {\n  width: 120px;\n  height: 40px;\n  box-sizing: border-box;\n  background: var(--color-accent);\n  transition: background-color 150ms ease-out;\n}",
    );
    expect(mod).toContain(`.saveButton:hover {\n  background-color: ${HOVER};\n}`);
    expect(mod).toContain(".saveButton:active {\n  transform: scale(0.98);\n}");
    expect(mod).toContain(".saveButton:focus-visible {\n  outline: var(--focus-ring);\n}");
    expect(readCssMotion(mod, "saveButton")?.states.hover).toEqual([{ prop: "background-color", value: HOVER }]);
  });

  it("a layer without motion is unchanged byte for byte, in both formats", () => {
    for (const format of ["tsx", "html"] as const) {
      const without = makeRealFromScene(saveScene(), { format });
      expect(makeRealFromScene(saveScene(), { format, motion: {} })).toEqual(without);
      expect(makeRealFromScene(saveScene(), { format, motion: { ghost: motion.save } })).toEqual(without);
      const withMotion = makeRealFromScene(saveScene(), { format, motion });
      const plainLine = (files: { content: string }[]) =>
        files
          .flatMap((f) => f.content.split("\n"))
          .filter((l) => l.includes("Plain") || l.includes("--color-surface)"))
          .join("\n");
      expect(plainLine(withMotion.files)).toBe(plainLine(without.files));
      expect(plainLine(without.files)).not.toBe("");
    }
  });

  it("snaps durations and easings to the repo's motion tokens; off-token only where the repo has them", () => {
    const tokens = [
      { name: "--duration-fast", value: "0.15s" },
      { name: "--ease-out", value: "cubic-bezier(0.2, 0, 0, 1)" },
      { name: "--color-accent", value: "#2448d8" },
    ];
    const onTok = {
      save: {
        transition: [{ property: "background-color", durationMs: 150, easing: "cubic-bezier(0.2,0,0,1)", delayMs: 0 }],
        states: { hover: [{ prop: "background-color", value: "var(--color-accent)" }] },
      },
    };
    const out = makeRealFromScene(saveScene(), { format: "html", motion: onTok, tokens });
    expect(out.files[1]!.content).toContain("transition: background-color var(--duration-fast) var(--ease-out);");
    expect(out.offToken).toEqual([]);
    const off = makeRealFromScene(saveScene(), {
      format: "html",
      motion: { save: { ...onTok.save, transition: [{ ...onTok.save.transition[0]!, durationMs: 170 }] } },
      tokens,
    });
    expect(off.offToken).toEqual([{ layer: "save", field: "transition.duration", value: "170ms" }]);
    // A repo with no motion tokens has nothing to snap to: the raw time is written and not flagged.
    expect(makeRealFromScene(saveScene(), { format: "html", motion: onTok }).offToken).toEqual([]);
  });

  it("writes enter as a keyframe the element plays from", () => {
    const enter = {
      save: { transition: [{ property: "opacity", durationMs: 200, easing: "ease-out", delayMs: 0 }], states: { enter: [{ prop: "opacity", value: "0" }] } },
    };
    const mod = makeRealFromScene(saveScene(), { motion: enter }).files[1]!.content;
    expect(mod).toContain("animation: saveButtonEnter 200ms ease-out both;");
    expect(mod).toContain("@keyframes saveButtonEnter {\n  from {\n    opacity: 0;\n  }\n}");
  });
});
