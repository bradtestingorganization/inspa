import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import type { Layer } from "@inspa/protocol";
import { KIT_SOURCE, editAsLayers, harnessSrc, instanceOf, readInstance, setInstanceProps } from "./instance.js";
import { applyOp, loadScene, readScene, saveScene, sceneUndo } from "./yscene.js";

const box = { x: 40, y: 30, w: 240, h: 96 };
const button = (props?: Record<string, string | number | boolean>): Layer => ({
  id: "btn",
  kind: "component",
  name: "Button",
  parent: null,
  box,
  component: "Button",
  from: "src/components/Button.tsx",
  ...(props ? { props } : {}),
});

const sync = (a: Y.Doc, b: Y.Doc) => {
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
};

describe("component instances (DR-6, WF-6)", () => {
  it("pins the format: component { name, from } and props, stored as @component and one @prop field each", () => {
    const doc = new Y.Doc();
    applyOp(doc, { op: "create", layer: button({ variant: "primary", label: "Pay" }) });
    const m = doc.getMap<Y.Map<unknown>>("scene.layers").get("btn")!;
    expect(m.get("@component")).toEqual({ name: "Button", from: "src/components/Button.tsx" });
    expect(m.get("@prop:variant")).toBe("primary");
    expect(m.get("@prop:label")).toBe("Pay");
    expect(m.has("component") || m.has("props") || m.has("from")).toBe(false);
    expect(readInstance(doc, "btn")).toEqual({ component: { name: "Button", from: "src/components/Button.tsx" }, props: { variant: "primary", label: "Pay" } });
    // The Layer keeps the protocol's flat fields.
    expect(readScene(doc).layers.btn).toMatchObject({ component: "Button", from: "src/components/Button.tsx", props: { variant: "primary", label: "Pay" } });
  });

  it("round-trips through canvas.json: reload keeps component and props", () => {
    const doc = new Y.Doc();
    applyOp(doc, { op: "create", layer: button() });
    setInstanceProps(doc, "btn", { variant: "secondary", label: "Send invoice", disabled: true });
    const json = JSON.parse(JSON.stringify(saveScene(doc)));
    const again = new Y.Doc();
    loadScene(again, json);
    expect(readInstance(again, "btn")).toEqual({
      component: { name: "Button", from: "src/components/Button.tsx" },
      props: { variant: "secondary", label: "Send invoice", disabled: true },
    });
    expect(saveScene(again)).toEqual(saveScene(doc));
  });

  it("migrates a component layer written before WF-6 (flat fields in the doc): reads the same, moves on its first update", () => {
    const doc = new Y.Doc();
    // The old layout: the layer's fields as they were, flat.
    doc.getMap<Y.Map<unknown>>("scene.layers").set(
      "btn",
      new Y.Map<unknown>([
        ["id", "btn"],
        ["kind", "component"],
        ["name", "WFButton"],
        ["box", box],
        ["component", "WFButton"],
        ["props", { label: "Save" }],
        ["@place", { parent: null, order: "a0" }],
      ]),
    );
    expect(readInstance(doc, "btn")).toEqual({ component: { name: "WFButton" }, props: { label: "Save" } });
    setInstanceProps(doc, "btn", { variant: "primary" });
    const m = doc.getMap<Y.Map<unknown>>("scene.layers").get("btn")!;
    expect(m.get("@component")).toEqual({ name: "WFButton" });
    expect(m.has("props") || m.has("component")).toBe(false);
    expect(readInstance(doc, "btn")).toEqual({ component: { name: "WFButton" }, props: { label: "Save", variant: "primary" } });
  });

  it("two people setting different props at once both land; the same prop converges", () => {
    const a = new Y.Doc();
    a.clientID = 1;
    const b = new Y.Doc();
    b.clientID = 2;
    applyOp(a, { op: "create", layer: button({ label: "Pay" }) });
    sync(a, b);
    setInstanceProps(a, "btn", { variant: "primary" });
    setInstanceProps(b, "btn", { disabled: true, label: "Pay now" });
    sync(a, b);
    expect(readInstance(a, "btn")).toEqual(readInstance(b, "btn"));
    expect(readInstance(a, "btn")!.props).toEqual({ label: "Pay now", variant: "primary", disabled: true });
  });

  it("a swap writes name and source as one field, so concurrent swaps never mix halves", () => {
    const a = new Y.Doc();
    a.clientID = 1;
    const b = new Y.Doc();
    b.clientID = 2;
    applyOp(a, { op: "create", layer: button() });
    sync(a, b);
    applyOp(a, { op: "update", id: "btn", patch: { component: "WFButton", from: KIT_SOURCE } });
    applyOp(b, { op: "update", id: "btn", patch: { component: "IconButton", from: "src/components/IconButton.tsx" } });
    sync(a, b);
    const c = readInstance(a, "btn")!.component;
    expect(readInstance(b, "btn")!.component).toEqual(c);
    expect([JSON.stringify({ name: "WFButton", from: KIT_SOURCE }), JSON.stringify({ name: "IconButton", from: "src/components/IconButton.tsx" })]).toContain(
      JSON.stringify(c),
    );
  });

  it("null removes a prop; an update that unsets props clears them all", () => {
    const doc = new Y.Doc();
    applyOp(doc, { op: "create", layer: button({ label: "Pay", disabled: true }) });
    setInstanceProps(doc, "btn", { disabled: null });
    expect(readInstance(doc, "btn")!.props).toEqual({ label: "Pay" });
    applyOp(doc, { op: "update", id: "btn", patch: {}, unset: ["props"] });
    expect(readInstance(doc, "btn")!.props).toEqual({});
    expect(readScene(doc).layers.btn).not.toHaveProperty("props");
  });

  it("setting props is one undo step", () => {
    const doc = new Y.Doc();
    const undo = sceneUndo(doc, "me");
    applyOp(doc, { op: "create", layer: button({ label: "Pay" }) }, "me");
    setInstanceProps(doc, "btn", { label: "Send", variant: "primary" }, "me");
    undo.undo();
    expect(readInstance(doc, "btn")!.props).toEqual({ label: "Pay" });
  });

  it("leaves a line's own `from` (a stuck end) alone", () => {
    const doc = new Y.Doc();
    applyOp(doc, {
      op: "create",
      layer: {
        id: "l",
        kind: "line",
        parent: null,
        box,
        points: [
          [0, 0],
          [10, 10],
        ],
        from: "btn",
      },
    });
    expect(readScene(doc).layers.l).toMatchObject({ from: "btn" });
    expect(instanceOf(readScene(doc).layers.l)).toBeNull();
  });

  it("Edit as layers turns the instance into a frame with its label, in place; one undo brings the instance back", () => {
    const doc = new Y.Doc();
    const undo = sceneUndo(doc, "me");
    applyOp(doc, { op: "create", layer: { id: "f", kind: "frame", parent: null, box: { x: 0, y: 0, w: 800, h: 600 } } }, "me");
    applyOp(doc, { op: "create", layer: { id: "r1", kind: "rect", parent: "f", box } }, "me");
    applyOp(doc, { op: "create", layer: { ...button({ variant: "primary", label: "Pay" }), parent: "f" } }, "me");
    applyOp(doc, { op: "create", layer: { id: "r2", kind: "rect", parent: "f", box } }, "me");
    let n = 0;
    const id = editAsLayers(doc, "btn", () => `new${++n}`, "me");
    expect(id).toBe("new1");
    const s = readScene(doc);
    expect(s.layers.btn).toBeUndefined();
    expect(s.children.f).toEqual(["r1", "new1", "r2"]);
    expect(s.layers.new1).toMatchObject({ kind: "frame", name: "Button", parent: "f", box });
    expect(s.children.new1).toEqual(["new2"]);
    expect(s.layers.new2).toMatchObject({ kind: "text", text: "Pay", box: { x: 0, y: 0, w: 240, h: 96 } });
    expect(Object.values(s.layers).some((l) => l.kind === "component")).toBe(false);
    undo.undo();
    const back = readScene(doc);
    expect(back.children.f).toEqual(["r1", "btn", "r2"]);
    expect(readInstance(doc, "btn")).toEqual({ component: { name: "Button", from: "src/components/Button.tsx" }, props: { variant: "primary", label: "Pay" } });
    expect(back.layers.new1).toBeUndefined();
  });

  it("Edit as layers on a plain layer does nothing", () => {
    const doc = new Y.Doc();
    applyOp(doc, { op: "create", layer: { id: "r", kind: "rect", parent: null, box } });
    expect(editAsLayers(doc, "r", () => "x")).toBeNull();
    expect(Object.keys(readScene(doc).layers)).toEqual(["r"]);
  });

  it("a repo instance draws through the app's component harness with its props; a kit one, or no app, doesn't", () => {
    const inst = { component: { name: "Button", from: "src/components/Button.tsx" }, props: { variant: "primary", label: "Pay", disabled: true } };
    const u = new URL(harnessSrc("http://127.0.0.1:5173/invoices", inst)!);
    expect(u.origin + u.pathname).toBe("http://127.0.0.1:5173/__inspa/component");
    expect(u.searchParams.get("name")).toBe("Button");
    expect(u.searchParams.get("file")).toBe("src/components/Button.tsx");
    expect(JSON.parse(u.searchParams.get("props")!)).toEqual({ variant: "primary", label: "Pay", disabled: true });
    expect(harnessSrc(null, inst)).toBeNull();
    expect(harnessSrc("http://127.0.0.1:5173", { component: { name: "WFButton", from: KIT_SOURCE }, props: {} })).toBeNull();
    expect(harnessSrc("http://127.0.0.1:5173", { component: { name: "WFButton" }, props: {} })).toBeNull();
  });
});
