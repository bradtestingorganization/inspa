import { describe, expect, it } from "vitest";
import type { z } from "zod";
import {
  A11yToOverlayMessageSchema,
  A11yToUiMessageSchema,
  AnchorsToOverlayMessageSchema,
  AnchorsToUiMessageSchema,
  AuditToOverlayMessageSchema,
  AuditToUiMessageSchema,
  CanvasToOverlayMessageSchema,
  CanvasToUiMessageSchema,
  CoreToOverlayMessageSchema,
  CoreToUiMessageSchema,
  DrawToOverlayMessageSchema,
  DrawToUiMessageSchema,
  EditsToOverlayMessageSchema,
  EditsToUiMessageSchema,
  FrameErrorToUiMessageSchema,
  DataGapsToUiMessageSchema,
  DataWritesToOverlayMessageSchema,
  DataWritesToUiMessageSchema,
  HotUpdateMessageSchema,
  InspaMessageSchema,
  LayersToOverlayMessageSchema,
  LayersToUiMessageSchema,
  OverlayToUiMessageSchema,
  PresenceToOverlayMessageSchema,
  PresenceToUiMessageSchema,
  PROTOCOL_VERSION,
  RequestsToOverlayMessageSchema,
  RequestsToUiMessageSchema,
  RoutesToOverlayMessageSchema,
  RoutesToUiMessageSchema,
  SelectionToOverlayMessageSchema,
  SelectionToUiMessageSchema,
  StateRecipeToOverlayMessageSchema,
  StateRecipeToUiMessageSchema,
  StatesToOverlayMessageSchema,
  StylesToOverlayMessageSchema,
  StylesToUiMessageSchema,
  ThemesToOverlayMessageSchema,
  ThemesToUiMessageSchema,
  TokensToOverlayMessageSchema,
  TokensToUiMessageSchema,
  UiToOverlayMessageSchema,
  type InspaElementInfo,
  type LayerNode,
  type OverlayToUiMessage,
  type UiToOverlayMessage,
} from "../index.js";

const version = PROTOCOL_VERSION;

const element: InspaElementInfo = {
  src: "src/billing/InvoiceTable.tsx:42:5",
  source: { file: "src/billing/InvoiceTable.tsx", line: 42, column: 5 },
  component: "InvoiceTable",
  usage: "src/App.tsx:12:3",
  tag: "td",
  props: { status: "paid", onClick: "[function]" },
  rect: { x: 10, y: 20, width: 120, height: 32 },
  label: "<InvoiceTable> src/billing/InvoiceTable.tsx:42",
  text: "Acme Corp",
  styles: { color: "rgb(0, 0, 0)" },
};

const tree: LayerNode = {
  id: "n1",
  kind: "component",
  label: "InvoiceTable",
  component: "InvoiceTable",
  tag: "table",
  src: "src/billing/InvoiceTable.tsx:40:3",
  children: [
    {
      id: "n2",
      kind: "element",
      label: 'th "Customer"',
      component: "InvoiceTable",
      tag: "th",
      src: "src/billing/InvoiceTable.tsx:41:7",
      hidden: true,
      children: [],
    },
  ],
};

interface Family {
  name: string;
  schema: z.ZodType;
  valid: object;
  /** Fails the family schema: a missing or wrong field, never an unknown `type`. */
  invalid: object;
}

/** One valid and one invalid example per message family and direction (18 families). */
const toUi: Family[] = [
  {
    name: "core",
    schema: CoreToUiMessageSchema,
    valid: { type: "inspa:ready", version, url: "http://localhost:5173/", dataStates: { query: "state", values: ["empty"] }, source: "runtime", react: 19 },
    invalid: { type: "inspa:source", version, source: "webpack" },
  },
  {
    name: "selection",
    schema: SelectionToUiMessageSchema,
    valid: { type: "inspa:select", version, ...element, nodeId: "n1", multi: [{ ...element, nodeId: "n1" }], matching: { scope: "line", total: 3 } },
    invalid: { type: "inspa:select", version, ...element, source: "src/billing/InvoiceTable.tsx:42:5" },
  },
  {
    name: "routes",
    schema: RoutesToUiMessageSchema,
    valid: { type: "inspa:view", version, url: "http://localhost:5173/invoices", scrollX: 0, scrollY: 120, selected: { x: 1, y: 2, width: 3, height: 4 } },
    invalid: { type: "inspa:links", version, url: "http://localhost:5173/", links: "/invoices", nav: [] },
  },
  {
    name: "requests",
    schema: RequestsToUiMessageSchema,
    valid: { type: "inspa:requests", version, hold: { mode: "loading", match: "/api/*" }, held: 2, seen: ["/api/invoices"] },
    invalid: { type: "inspa:requests", version, hold: { mode: "slow" }, held: 0, seen: [] },
  },
  {
    name: "styles",
    schema: StylesToUiMessageSchema,
    valid: {
      type: "inspa:computed-style",
      version,
      src: "src/Button.tsx:3:5",
      style: { color: "red" },
      state: "hover",
      rules: [
        { selector: ".btn:hover", file: "src/Button.css" },
        { selector: ".card:hover .btn", inside: true },
      ],
      base: null,
      states: ["checked"],
    },
    invalid: { type: "inspa:reorder-preview", version, src: "src/A.tsx:1:1", component: "A", tag: "div", siblingComponent: "B", via: "mouse" },
  },
  {
    name: "themes",
    schema: ThemesToUiMessageSchema,
    valid: {
      type: "inspa:themes",
      version,
      mechanisms: [
        { kind: "media", values: ["dark"] },
        { kind: "attribute", name: "data-theme", target: "html", values: ["light", "dark"] },
      ],
      themes: ["light", "dark"],
      forced: null,
      current: "light",
      properties: { "--color-surface": "#ffffff" },
    },
    invalid: { type: "inspa:themes", version, mechanisms: [{ kind: "class", target: "main", values: [] }], themes: [], forced: null, properties: {} },
  },
  {
    name: "a11y",
    schema: A11yToUiMessageSchema,
    valid: {
      type: "inspa:a11y",
      version,
      src: "src/Button.tsx:3:5",
      facts: {
        color: "rgb(0,0,0)",
        backgrounds: ["rgb(255,255,255)"],
        fontSize: "14px",
        fontWeight: "400",
        name: "Pay",
        nameFrom: "contents",
        role: "button",
        missingLabel: false,
        focusable: true,
        tabIndex: 0,
      },
    },
    invalid: { type: "inspa:a11y", version, src: "src/Button.tsx:3:5", facts: { color: "rgb(0,0,0)" } },
  },
  {
    name: "edits",
    schema: EditsToUiMessageSchema,
    valid: { type: "inspa:text-commit", version, src: "src/A.tsx:1:1", text: "Pay now", before: "Pay" },
    invalid: { type: "inspa:text-commit", version, src: "src/A.tsx:1:1", text: "Pay now" },
  },
  {
    name: "layers",
    schema: LayersToUiMessageSchema,
    valid: { type: "inspa:tree", version, nodes: [tree], selected: "n2", selectedIds: ["n1", "n2"] },
    invalid: { type: "inspa:tree", version, nodes: [{ ...tree, children: [{ id: "n3" }] }], selected: null },
  },
  {
    name: "canvas",
    schema: CanvasToUiMessageSchema,
    valid: {
      type: "inspa:measure",
      version,
      measure: { kind: "spacing", src: "src/A.tsx:1:1", region: "gap", line: { side: "left", px: 12, token: "--space-3", offScale: false } },
    },
    invalid: { type: "inspa:insert-drop", version, target: { src: "src/A.tsx:1:1", component: "A", tag: "div", site: "src/A.tsx:1:1" }, where: "around" },
  },
  {
    name: "audit",
    schema: AuditToUiMessageSchema,
    valid: {
      type: "inspa:audit",
      version,
      url: "http://localhost:5173/",
      elements: [
        {
          src: "src/A.tsx:1:1",
          component: "A",
          tag: "div",
          count: 2,
          values: { "padding-top": "13px" },
          contrast: { color: "red", backgrounds: [], fontSize: "12px", fontWeight: "400" },
        },
      ],
    },
    invalid: {
      type: "inspa:audit",
      version,
      url: "http://localhost:5173/",
      elements: [{ src: "src/A.tsx:1:1", component: "A", tag: "div", count: 1, values: { width: "10px" } }],
    },
  },
  {
    name: "tokens",
    schema: TokensToUiMessageSchema,
    valid: {
      type: "inspa:selection-colours-result",
      version,
      src: "src/A.tsx:1:1",
      colours: [{ colour: "--color-ink", kind: "token", value: "#111", count: 3, rules: [{ file: "src/a.css", selector: ".a", inside: 3, outside: 0 }] }],
    },
    invalid: { type: "inspa:token-usage-result", version, name: "--color-ink", count: "3", srcs: [], properties: [] },
  },
  {
    name: "anchors",
    schema: AnchorsToUiMessageSchema,
    valid: { type: "inspa:anchors-result", version, url: "http://localhost:5173/", found: [{ id: "t1", by: "text", confidence: 0.8 }], missing: ["t2"] },
    invalid: { type: "inspa:anchors-result", version, url: "http://localhost:5173/", found: [{ id: "t1", by: "guess", confidence: 1 }], missing: [] },
  },
  {
    name: "presence",
    schema: PresenceToUiMessageSchema,
    valid: { type: "inspa:pointer", version, cursor: { x: 10, y: 20, anchor: { src: "src/A.tsx:1:1", n: 0, fx: 0.5, fy: 0.5 } } },
    invalid: { type: "inspa:pointer", version, cursor: { x: "10", y: 20 } },
  },
  {
    name: "draw",
    schema: DrawToUiMessageSchema,
    valid: {
      type: "inspa:boxes",
      version,
      requestId: "r1",
      scrollX: 0,
      scrollY: 0,
      width: 1280,
      height: 800,
      boxes: [{ src: "src/A.tsx:1:1", tag: "div", x: 0, y: 0, width: 10, height: 10 }],
    },
    invalid: { type: "inspa:boxes", version, requestId: "r1", scrollX: 0, scrollY: 0, width: 1280, height: 800 },
  },
  {
    name: "data-gaps",
    schema: DataGapsToUiMessageSchema,
    valid: { type: "inspa:data-gaps", version, gaps: [{ key: "GET api.invoices", method: "GET", path: "/api/invoices", list: true }] },
    invalid: { type: "inspa:data-gaps", version, gaps: [{ key: "", method: "GET", path: "/", list: true }] },
  },
  {
    name: "data-writes",
    schema: DataWritesToUiMessageSchema,
    valid: { type: "inspa:data-dirty", version, count: 1, files: [{ key: "GET api.invoices", body: [{ id: 1 }] }] },
    invalid: { type: "inspa:data-dirty", version, count: -1, files: [] },
  },
  {
    name: "frame-error",
    schema: FrameErrorToUiMessageSchema,
    valid: { type: "inspa:frame-error", version, message: "TypeError: items is undefined", stack: "", source: { file: "src/A.tsx", line: 3 } },
    invalid: { type: "inspa:frame-error", version, stack: "" },
  },
  {
    name: "state-recipe",
    schema: StateRecipeToUiMessageSchema,
    valid: {
      type: "inspa:state-captured",
      version,
      id: "c1",
      ok: true,
      recipe: {
        route: "/invoices",
        state: "default",
        steps: [{ action: "click", target: { selector: "[data-testid=new-invoice]", src: "src/Invoices.tsx:12:5" } }],
      },
      title: "New invoice",
    },
    invalid: { type: "inspa:state-captured", version, id: "c1", ok: true },
  },
];

const toOverlay: Family[] = [
  {
    name: "data-writes",
    schema: DataWritesToOverlayMessageSchema,
    valid: { type: "inspa:data-slow", version, on: true },
    invalid: { type: "inspa:data-slow", version, on: "yes" },
  },
  {
    name: "core",
    schema: CoreToOverlayMessageSchema,
    valid: { type: "inspa:mode", version, on: true, mode: "design" },
    invalid: { type: "inspa:mode", version, on: true, mode: "select" },
  },
  {
    name: "selection",
    schema: SelectionToOverlayMessageSchema,
    valid: { type: "inspa:select-src", version, src: "src/App.tsx:12", srcs: ["src/App.tsx:12:3", "src/App.tsx:14:3"] },
    invalid: { type: "inspa:hit-test", version, x: 10, y: 20 },
  },
  {
    name: "routes",
    schema: RoutesToOverlayMessageSchema,
    valid: { type: "inspa:route-go", version, path: "/invoices?state=empty", replace: true },
    invalid: { type: "inspa:navigate", version, to: "sibling" },
  },
  {
    name: "requests",
    schema: RequestsToOverlayMessageSchema,
    valid: { type: "inspa:request-hold", version, hold: null },
    invalid: { type: "inspa:request-hold", version },
  },
  {
    name: "styles",
    schema: StylesToOverlayMessageSchema,
    valid: {
      type: "inspa:style-preview",
      version,
      src: "src/A.tsx:1:1",
      component: "A",
      tag: "div",
      changes: [{ prop: "padding", value: "var(--space-4)", token: "--space-4", state: "hover" }],
    },
    invalid: { type: "inspa:move-selection", version, dir: 2 },
  },
  {
    name: "styles: reorder room (OV-8)",
    schema: StylesToOverlayMessageSchema,
    valid: {
      type: "inspa:reorder-room",
      version,
      src: "src/Row.tsx:3:5",
      usage: "src/List.tsx:8:9",
      nth: 1,
      target: { src: "src/Row.tsx:3:5", nth: 2, where: "after" },
    },
    invalid: { type: "inspa:reorder-room", version, src: "src/Row.tsx:3:5", nth: -1 },
  },
  {
    name: "states",
    schema: StatesToOverlayMessageSchema,
    valid: { type: "inspa:force-state", version, state: "expanded", src: "src/T.tsx:2:3", component: "T", tag: "button" },
    invalid: { type: "inspa:force-state", version, state: "pressed" },
  },
  {
    name: "states: motion replay",
    schema: StatesToOverlayMessageSchema,
    valid: { type: "inspa:motion-replay", version, which: "enter", src: "src/InvoiceDialog.tsx:3:3", component: "InvoiceDialog", tag: "dialog" },
    invalid: { type: "inspa:motion-replay", version, which: "bounce", src: "src/InvoiceDialog.tsx:3:3" },
  },
  {
    name: "themes",
    schema: ThemesToOverlayMessageSchema,
    valid: { type: "inspa:force-theme", version, theme: "dark" },
    invalid: { type: "inspa:force-theme", version, theme: 1 },
  },
  {
    name: "a11y",
    schema: A11yToOverlayMessageSchema,
    valid: { type: "inspa:focus-order", version, on: false },
    invalid: { type: "inspa:focus-order", version, on: "yes" },
  },
  {
    name: "edits",
    schema: EditsToOverlayMessageSchema,
    valid: { type: "inspa:mark-edits", version, requestId: "r1", marks: [{ file: "src/A.tsx", lines: [[1, 4]], outside: true }], scroll: true },
    invalid: { type: "inspa:mark-edits", version, requestId: "r1", marks: [{ file: "src/A.tsx", lines: [[1, 4, 9]] }] },
  },
  {
    name: "layers",
    schema: LayersToOverlayMessageSchema,
    valid: { type: "inspa:select-node", version, id: "n1", toggle: true },
    invalid: { type: "inspa:hover-node", version },
  },
  {
    name: "canvas",
    schema: CanvasToOverlayMessageSchema,
    valid: { type: "inspa:note-markers", version, notes: [{ id: "note-1", n: 1, src: "src/A.tsx:1" }] },
    invalid: { type: "inspa:proposed-markers", version, proposals: [{ src: "src/A.tsx:1" }] },
  },
  {
    name: "audit",
    schema: AuditToOverlayMessageSchema,
    valid: {
      type: "inspa:check-marks",
      version,
      marks: [
        {
          id: "space|src/A.tsx:1:1|padding-top",
          src: "src/A.tsx:1:1",
          prop: "padding-top",
          from: "13px",
          label: "13px → space-3",
          fix: { prop: "padding", value: "var(--space-3)" },
        },
      ],
    },
    invalid: { type: "inspa:stress", version, modes: ["upside-down"] },
  },
  {
    name: "tokens",
    schema: TokensToOverlayMessageSchema,
    valid: { type: "inspa:selection-colours", version, preview: { from: "rgb(0, 0, 0)", to: "--color-ink" } },
    invalid: { type: "inspa:token-preview", version, value: "#fff" },
  },
  {
    name: "anchors",
    schema: AnchorsToOverlayMessageSchema,
    valid: {
      type: "inspa:anchors",
      version,
      anchors: [{ id: "t1", n: 1, src: null, component: "A", cssPath: "main > div", text: null, position: { x: 0.5, y: 0 } }],
    },
    invalid: { type: "inspa:anchors", version, anchors: [{ id: "t1", n: 1 }] },
  },
  {
    name: "presence",
    schema: PresenceToOverlayMessageSchema,
    valid: { type: "inspa:peer-cursors", version, cursors: [{ id: "u1", name: "Ada", color: "#2448d8", x: 1, y: 2 }] },
    invalid: { type: "inspa:peer-cursors", version, cursors: [{ id: "u1", x: 1, y: 2 }] },
  },
  {
    name: "draw",
    schema: DrawToOverlayMessageSchema,
    valid: { type: "inspa:get-boxes", version, requestId: "r1" },
    invalid: { type: "inspa:get-boxes", version, requestId: 1 },
  },
  {
    name: "state-recipe",
    schema: StateRecipeToOverlayMessageSchema,
    valid: {
      type: "inspa:restore-state",
      version,
      id: "r1",
      recipe: {
        route: "/invoices",
        state: "default",
        steps: [{ action: "click", target: { selector: "[data-testid=new-invoice]", src: "src/Invoices.tsx:12:5" } }],
      },
    },
    invalid: { type: "inspa:restore-state", version, id: "r1", recipe: { route: "invoices", state: null, steps: [] } },
  },
];

describe.each([
  ["app → UI", toUi, OverlayToUiMessageSchema],
  ["UI → app", toOverlay, UiToOverlayMessageSchema],
] as const)("%s", (_direction, families, direction) => {
  it.each(families.map((f) => [f.name, f] as const))("%s: a valid message round-trips", (_name, f) => {
    // Through JSON, as close as a test gets to postMessage's structured clone.
    const wire = JSON.parse(JSON.stringify(f.valid));
    expect(f.schema.parse(wire)).toEqual(f.valid);
    expect(direction.parse(wire)).toEqual(f.valid);
    expect(InspaMessageSchema.parse(wire)).toEqual(f.valid);
  });

  it.each(families.map((f) => [f.name, f] as const))("%s: an invalid message is refused", (_name, f) => {
    expect(f.schema.safeParse(f.invalid).success).toBe(false);
    expect(direction.safeParse(f.invalid).success).toBe(false);
  });
});

describe("every message", () => {
  it("is refused with another version", () => {
    expect(CoreToOverlayMessageSchema.safeParse({ type: "inspa:hello", version: 1 }).success).toBe(true);
    expect(CoreToOverlayMessageSchema.safeParse({ type: "inspa:hello", version: 2 }).success).toBe(false);
    expect(UiToOverlayMessageSchema.safeParse({ type: "inspa:hello" }).success).toBe(false);
  });

  it("is refused with a type of the other direction or no type", () => {
    expect(UiToOverlayMessageSchema.safeParse({ type: "inspa:ready", version, url: "http://x/" }).success).toBe(false);
    expect(OverlayToUiMessageSchema.safeParse({ type: "inspa:hello", version }).success).toBe(false);
    expect(InspaMessageSchema.safeParse({ type: "inspa:nope", version }).success).toBe(false);
    expect(InspaMessageSchema.safeParse({ version }).success).toBe(false);
  });

  it("goes both ways where the overlay and the editor share a type", () => {
    const hover = { type: "inspa:check-hover", version, id: null };
    expect(OverlayToUiMessageSchema.parse(hover)).toEqual(hover);
    expect(UiToOverlayMessageSchema.parse(hover)).toEqual(hover);
  });

  it("drops keys it does not know, as receivers ignore them", () => {
    expect(UiToOverlayMessageSchema.parse({ type: "inspa:clear", version, extra: 1 })).toEqual({ type: "inspa:clear", version });
  });

  it("covers the hot-update message the plugin's client module posts", () => {
    expect(HotUpdateMessageSchema.parse({ type: "inspa:hot-update", version })).toEqual({ type: "inspa:hot-update", version });
  });

  it("carries a teammate's selection (#63): src, which element with it, and the chip's name", () => {
    const msg = {
      type: "inspa:peer-selections",
      version,
      selections: [
        { id: "u1", name: "Maya", color: "#0e9f6e", src: "src/StatCard.tsx:4:5", n: 1, label: "StatCard" },
        { id: "u2", name: "Dev", color: "#0e7490", src: "src/App.tsx:9:3" },
      ],
    };
    expect(PresenceToOverlayMessageSchema.parse(JSON.parse(JSON.stringify(msg)))).toEqual(msg);
    expect(UiToOverlayMessageSchema.parse(msg)).toEqual(msg);
    const ok = (sel: Record<string, unknown>) => UiToOverlayMessageSchema.safeParse({ ...msg, selections: [sel] }).success;
    expect(ok({ id: "u1", name: "Maya", color: "#0e9f6e" })).toBe(false);
    expect(ok({ id: "u1", name: "Maya", color: "#0e9f6e", src: "src/A.tsx:1:1", n: -1 })).toBe(false);
    expect(ok({ id: "u1", name: "Maya", color: "#0e9f6e", src: "src/A.tsx:1:1", n: 0.5 })).toBe(false);
  });

  it("carries an Interact ⌘-click (OV-14): the point, the modifiers and the element under it, or null", () => {
    const msg = { type: "inspa:click", version, x: 30, y: 40.5, meta: true, ctrl: false, shift: false, src: "src/ui/Button.tsx:2:40", label: "<Button>" };
    expect(CoreToUiMessageSchema.parse(JSON.parse(JSON.stringify(msg)))).toEqual(msg);
    expect(OverlayToUiMessageSchema.parse(msg)).toEqual(msg);
    expect(OverlayToUiMessageSchema.safeParse({ ...msg, src: null, label: null }).success).toBe(true);
    expect(OverlayToUiMessageSchema.safeParse({ ...msg, x: "30" }).success).toBe(false);
    expect(OverlayToUiMessageSchema.safeParse({ ...msg, meta: undefined }).success).toBe(false);
    expect(UiToOverlayMessageSchema.safeParse(msg).success).toBe(false);
  });

  it("names the agent on the comet's chip, optionally (#63)", () => {
    const msg = { type: "inspa:glint", version, src: "src/billing/InvoiceDetail.tsx:12:3", agent: "Claude Code" };
    expect(UiToOverlayMessageSchema.parse(JSON.parse(JSON.stringify(msg)))).toEqual(msg);
    expect(UiToOverlayMessageSchema.parse({ type: "inspa:glint", version, src: null })).toEqual({ type: "inspa:glint", version, src: null });
    expect(UiToOverlayMessageSchema.safeParse({ ...msg, agent: 1 }).success).toBe(false);
  });

  it("checks a dropped File only as a File", () => {
    const file = new File(["x"], "logo.png", { type: "image/png" });
    expect(CanvasToUiMessageSchema.parse({ type: "inspa:file-drop", version, file }).type).toBe("inspa:file-drop");
    expect(CanvasToUiMessageSchema.safeParse({ type: "inspa:file-drop", version, file: { name: "logo.png" } }).success).toBe(false);
  });
});

// Type-level: the inferred unions are what the overlay and the editor switch on.
const _toUi: OverlayToUiMessage["type"] = "inspa:ready";
const _toOverlay: UiToOverlayMessage["type"] = "inspa:hello";
void _toUi;
void _toOverlay;
