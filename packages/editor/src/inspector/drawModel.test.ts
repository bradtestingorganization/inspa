import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import type { Layer } from "@inspa/protocol";
import { applyOp, readScene, saveScene, sceneUndo } from "../scene/yscene.js";
import { type DraftTokens, drawRows as rowsWith, propRows, rawRef, setProp, setSlot, snapSlot } from "./drawModel.js";
import { inspected } from "./context.js";

const TOKENS = [
  { name: "--brand-500", value: "#2563eb" },
  { name: "--ink", value: "#111111" },
  { name: "--space-2", value: "8px" },
  { name: "--space-4", value: "16px" },
  { name: "--radius-md", value: "6px" },
  { name: "--font-size-sm", value: "14px" },
];

/**
 * A stand-in for core's drafts model (`@inspa/core/draft-tokens`, tested in core): vitest's \`@inspa/core\` alias points
 * at core's index, so its subpath exports don't load here. Colours by name; the nearest colour token is the first.
 */
const isColour = (v: string) => v.startsWith("#");
const fam = (kind: string) =>
  TOKENS.filter((t) => (kind === "color" ? isColour(t.value) : t.name.includes(kind === "font-size" ? "font-size" : kind === "radius" ? "radius" : "space")));
const MODEL: DraftTokens = {
  tokenChoices: ((tokens: typeof TOKENS, kind: string, current?: { value?: string; token?: string }) => [
    ...fam(kind).map((t) => ({ ref: { token: t.name }, label: t.name.replace(/^--/, ""), value: t.value })),
    ...(current?.value && !fam(kind).some((t) => t.value === current.value)
      ? [{ ref: current, label: current.value, value: current.value, offToken: true }]
      : []),
  ]) as unknown as DraftTokens["tokenChoices"],
  sceneOffTokens: ((scene: { layers: Layer[] }) =>
    scene.layers.flatMap((l) =>
      l.style?.fill && "value" in l.style.fill
        ? [
            {
              layer: l.id,
              field: "style.fill",
              kind: "color",
              value: l.style.fill.value,
              nearest: { token: "--brand-500", distance: 1 },
              snapLabel: "Snap to brand-500",
            },
          ]
        : [],
    )) as unknown as DraftTokens["sceneOffTokens"],
};
const drawRows = (l: Layer, t: typeof TOKENS) => rowsWith(MODEL, l, t);
const sceneOffTokens = MODEL.sceneOffTokens;

const frame = (over: Partial<Layer> = {}): Layer =>
  ({ id: "f1", kind: "frame", name: "Frame 1", parent: null, box: { x: 0, y: 0, w: 200, h: 100 }, ...over }) as Layer;

describe("Draw section rows (DR-6, #1696)", () => {
  it("a frame shows fill, stroke and radius; tokens of each kind come first", () => {
    const rows = drawRows(frame(), TOKENS);
    expect(rows.map((r) => r.field)).toEqual(["style.fill", "style.stroke", "style.radius"]);
    const fill = rows[0]!;
    expect(fill.choices.map((c) => c.label)).toEqual(["brand-500", "ink"]);
    expect(rows[2]!.choices.map((c) => c.label)).toEqual(["radius-md"]);
    expect(fill.off).toBeUndefined();
  });

  it("a Stack frame adds gap and padding; text shows colour and type; notes and pencil show nothing", () => {
    const stack = frame({ layout: { mode: "stack", direction: "column" } } as Partial<Layer>);
    expect(drawRows(stack, TOKENS).map((r) => r.field)).toContain("layout.gap");
    const text = { id: "t", kind: "text", name: "T", parent: null, box: { x: 0, y: 0, w: 10, h: 10 }, text: "Hi" } as Layer;
    expect(drawRows(text, TOKENS).map((r) => r.field)).toEqual(["color", "typeStyle"]);
    const note = { id: "n", kind: "note", name: "N", parent: null, box: { x: 0, y: 0, w: 10, h: 10 }, text: "x" } as Layer;
    expect(drawRows(note, TOKENS)).toEqual([]);
  });

  it("picking a token stores the token reference, not its hex", () => {
    const op = setSlot(frame(), "style.fill", { token: "--brand-500" });
    expect(op).toEqual({ op: "update", id: "f1", patch: { style: { fill: { token: "--brand-500" } } } });
  });

  it("a raw #3b82f6 carries the off-token mark with Snap to the nearest colour token, and the snap is a token ref", () => {
    const l = frame({ style: { fill: { value: "#3b82f6" } } });
    const fill = drawRows(l, TOKENS)[0]!;
    expect(fill.text).toBe("#3b82f6");
    expect(fill.off?.snapLabel).toBe("Snap to brand-500");
    expect(fill.choices.at(-1)).toMatchObject({ label: "#3b82f6", offToken: true });
    expect(snapSlot(l, fill)).toEqual({ op: "update", id: "f1", patch: { style: { fill: { token: "--brand-500" } } } });
  });

  it("each change is one undo step on the scene, and a snapped draft has 0 off-token values", () => {
    const doc = new Y.Doc();
    const origin = "draw-local";
    const undo = sceneUndo(doc, origin);
    applyOp(doc, { op: "create", layer: frame() }, origin);
    undo.stopCapturing();
    const set = (op: ReturnType<typeof setSlot>) => {
      doc.transact(() => applyOp(doc, op, origin), origin);
      undo.stopCapturing();
    };
    const at = () => readScene(doc).layers.f1!;
    set(setSlot(at(), "style.fill", rawRef(" #3b82f6 ")!));
    expect(sceneOffTokens(saveScene(doc), TOKENS)).toHaveLength(1);
    set(snapSlot(at(), drawRows(at(), TOKENS)[0]!)!);
    expect(at().style?.fill).toEqual({ token: "--brand-500" });
    expect(sceneOffTokens(saveScene(doc), TOKENS)).toHaveLength(0);
    undo.undo();
    expect(at().style?.fill).toEqual({ value: "#3b82f6" });
  });

  it("gap on a Stack keeps the rest of its layout", () => {
    const stack = frame({ layout: { mode: "stack", direction: "row" } } as Partial<Layer>);
    expect(setSlot(stack, "layout.gap", { token: "--space-2" })).toEqual({
      op: "update",
      id: "f1",
      patch: { layout: { mode: "stack", direction: "row", gap: { token: "--space-2" } } },
    });
  });

  it("instance props: rows only when the scene carries props; a change keeps the others", () => {
    const btn = { id: "b", kind: "component", name: "Button", parent: null, box: { x: 0, y: 0, w: 80, h: 32 }, component: "Button" } as Layer;
    expect(propRows(btn)).toEqual([]);
    const withProps = { ...btn, props: { variant: "primary", label: "Save", disabled: false } } as Layer;
    expect(propRows(withProps).map((p) => [p.name, p.type])).toEqual([
      ["variant", "text"],
      ["label", "text"],
      ["disabled", "boolean"],
    ]);
    expect(setProp(withProps, "disabled", true)).toEqual({ op: "update", id: "b", patch: { props: { variant: "primary", label: "Save", disabled: true } } });
  });

  it("the inspector opens on picked drawn layers when no element is selected", () => {
    expect(inspected([], null, [], [{ id: "f1" }])).toEqual({ kind: "drawn", ids: ["f1"], frame: null });
    expect(inspected([], null, [], [])).toEqual({ kind: "none" });
  });
});
