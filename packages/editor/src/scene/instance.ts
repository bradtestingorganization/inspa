/**
 * Component instances in a draft (E16 › DR-6, WF-6): a component layer is an instance of a project component, or of the
 * wireframe kit in a draft with no repo, and it takes props (variant, label, disabled, …) read from the component's prop
 * types. This is the scene API the inspector's props rows (#1696) and Make it real (DR-9, #1085) read and write through.
 *
 * The contract, as the scene hands it out: `component: { name, from }` and `props: Record<string, string | number |
 * boolean>` (`instanceOf`). A `Layer` keeps the protocol's flat fields (`component`, `from`, `props`); in the Yjs doc the
 * name and source are ONE field and each prop is its own field (yscene.ts), so a swap never mixes two people's halves and
 * two people setting different props at once both land.
 *
 * Edit as layers (⌥⌘B) turns an instance into plain layers, a frame with the instance's label as text, in one
 * transaction (one undo step brings the instance back). Plain layers use no component, so the check pass counts them as
 * off-system.
 */
import type * as Y from "yjs";
import type { Layer, Scene } from "@inspa/protocol";
import { applyOp, readScene } from "./yscene.js";

/** Where the wireframe kit's parts come from: an instance in a draft with no repo. */
export const KIT_SOURCE = "@inspa/kit/wireframe";

export type PropValue = string | number | boolean;

export interface Instance {
  component: { name: string; from?: string };
  props: Record<string, PropValue>;
}

type ComponentLayer = Extract<Layer, { kind: "component" }>;

export const isInstance = (l: Layer | undefined): l is ComponentLayer => l?.kind === "component";

const isPropValue = (v: unknown): v is PropValue => typeof v === "string" || typeof v === "number" || typeof v === "boolean";

/** A component layer as the contract reads it: its component and its props (values that aren't a string, number or boolean are left out). */
export function instanceOf(l: Layer | undefined): Instance | null {
  if (!isInstance(l)) return null;
  const props: Record<string, PropValue> = {};
  for (const [k, v] of Object.entries(l.props ?? {})) if (isPropValue(v)) props[k] = v;
  return { component: { name: l.component, ...(l.from ? { from: l.from } : {}) }, props };
}

/** The instance with this id in the doc, or null when it isn't one. */
export const readInstance = (doc: Y.Doc, id: string): Instance | null => instanceOf(readScene(doc).layers[id]);

/**
 * Sets an instance's props: each key given is written, a `null` removes it; keys not named are left as they are. One
 * transaction, one undo step. Throws when `id` is not a component layer.
 */
export function setInstanceProps(doc: Y.Doc, id: string, props: Record<string, PropValue | null>, origin?: unknown): void {
  const scene = readScene(doc);
  const inst = instanceOf(scene.layers[id]);
  if (!inst) throw new Error(`${id} is not a component instance`);
  const next: Record<string, PropValue> = { ...inst.props };
  for (const [k, v] of Object.entries(props)) {
    if (v === null) delete next[k];
    else next[k] = v;
  }
  applyOp(doc, Object.keys(next).length ? { op: "update", id, patch: { props: next } } : { op: "update", id, patch: {}, unset: ["props"] }, origin);
}

/**
 * Where a repo design draws an instance as the real component: the app's component harness (the one the Library's
 * previews use), with the instance's props. Null for a kit instance, one with no source, or when there is no app.
 */
export function harnessSrc(appUrl: string | null | undefined, inst: Instance | null): string | null {
  if (!appUrl || !inst?.component.from || inst.component.from === KIT_SOURCE) return null;
  try {
    const u = new URL("/__inspa/component", new URL(appUrl).origin);
    u.searchParams.set("name", inst.component.name);
    u.searchParams.set("file", inst.component.from);
    u.searchParams.set("single", "1");
    if (Object.keys(inst.props).length) u.searchParams.set("props", JSON.stringify(inst.props));
    return u.toString();
  } catch {
    return null;
  }
}

/** The words an instance shows when it becomes plain layers: its label, else its text, else its component's name. */
export function instanceText(inst: Instance): string {
  const { label, children, text, title } = inst.props;
  const t = label ?? children ?? text ?? title;
  return t === undefined || t === "" ? inst.component.name.replace(/^WF(?=[A-Z])/, "") : String(t);
}

/**
 * Edit as layers (⌥⌘B): the instance becomes a frame of the same box, place and name, holding its label as a text layer.
 * One transaction: one undo brings the instance back. Returns the new frame's id, or null when `id` is not an instance.
 */
export function editAsLayers(doc: Y.Doc, id: string, newId: () => string, origin?: unknown): string | null {
  const scene: Scene = readScene(doc);
  const layer = scene.layers[id];
  const inst = instanceOf(layer);
  if (!layer || !inst) return null;
  const index = (scene.children[layer.parent ?? ""] ?? []).indexOf(id);
  const frame = newId();
  const { w, h } = layer.box;
  doc.transact(() => {
    applyOp(doc, { op: "delete", id }, origin);
    applyOp(
      doc,
      {
        op: "create",
        index: index < 0 ? undefined : index,
        layer: {
          id: frame,
          kind: "frame",
          name: layer.name || inst.component.name,
          parent: layer.parent,
          box: { ...layer.box },
          ...(layer.style ? { style: layer.style } : {}),
          ...(layer.constraints ? { constraints: layer.constraints } : {}),
          ...(layer.sizing ? { sizing: layer.sizing } : {}),
        },
      },
      origin,
    );
    applyOp(
      doc,
      { op: "create", layer: { id: newId(), kind: "text", parent: frame, box: { x: 0, y: 0, w, h }, text: instanceText(inst), align: "center" } },
      origin,
    );
  }, origin);
  return frame;
}
