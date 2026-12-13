/**
 * The inspector's Draw section for drawn layers (master doc › E16 › DR-6, PM-Specs-WF › WF-5; #1696): the pure part.
 * Fill, stroke, type, radius and space pick the project's tokens first; a raw value is allowed and carries the
 * off-token mark with "Snap to <nearest token>". The choices, the mark and the nearest token come from the drafts
 * model in core (`@inspa/core/draft-tokens`, #1591), so the inspector, the check and Make it real agree on what is
 * off-token. Each change is one `update` op (one undo step).
 */
// Types only here: the functions are loaded by the section (`loadDraftTokens`) and passed in, so nothing that imports
// the inspector loads core's module before a drawn layer is picked.
import type { SceneOffToken, TokenChoice, ValueKind } from "@inspa/core/draft-tokens";
import { type Layer, SCENE_VERSION, type SceneOp, type ValueRef } from "@inspa/protocol";

/** The drafts model's functions this section uses (`@inspa/core/draft-tokens`, #1591). */
export interface DraftTokens {
  sceneOffTokens: typeof import("@inspa/core/draft-tokens").sceneOffTokens;
  tokenChoices: typeof import("@inspa/core/draft-tokens").tokenChoices;
}

/** Loads the drafts model (once): the same check Make it real runs. */
let loading: Promise<DraftTokens> | null = null;
export const loadDraftTokens = (): Promise<DraftTokens> => (loading ??= import("@inspa/core/draft-tokens"));

/** A token as the inspector has it (`/api/tokens`): only its name and value matter here. */
export interface DrawToken {
  name: string;
  value: string;
}

/** One row of the Draw section. */
export interface DrawRow {
  /** Where on the layer: `style.fill`, `layout.gap`, `color`, `typeStyle` (the drafts model's field names). */
  field: string;
  label: string;
  kind: ValueKind;
  /** What the layer holds now, or undefined when it holds nothing. */
  ref: ValueRef | undefined;
  /** What the row shows: the token's name without `--`, the raw value, or "None". */
  text: string;
  /** Tokens of this kind first, then the current raw value when it is off-token. */
  choices: TokenChoice[];
  /** Set on a raw value: the off-token mark, with the nearest token when there is one. */
  off?: SceneOffToken;
}

/** The kinds that have a fill and an outline. */
const BOXED = new Set(["frame", "rect", "ellipse", "path", "image", "component"]);

const labelOf = (ref: ValueRef | undefined): string => (!ref ? "None" : "token" in ref ? ref.token.replace(/^--/, "") : ref.value);

/** The slots a layer of this kind shows, in the section's order. */
function slotsOf(layer: Layer): Array<{ field: string; label: string; kind: ValueKind; ref: ValueRef | undefined }> {
  const s = layer.style ?? {};
  const out: Array<{ field: string; label: string; kind: ValueKind; ref: ValueRef | undefined }> = [];
  if (layer.kind === "text") {
    out.push({ field: "color", label: "Colour", kind: "color", ref: layer.color });
    out.push({ field: "typeStyle", label: "Type", kind: "font-size", ref: layer.typeStyle });
    return out;
  }
  if (BOXED.has(layer.kind)) out.push({ field: "style.fill", label: "Fill", kind: "color", ref: s.fill });
  if (layer.kind !== "note" && layer.kind !== "pencil") out.push({ field: "style.stroke", label: "Stroke", kind: "color", ref: s.stroke });
  if (layer.kind === "frame" || layer.kind === "rect" || layer.kind === "image" || layer.kind === "component")
    out.push({ field: "style.radius", label: "Radius", kind: "radius", ref: s.radius });
  if (layer.kind === "frame" && layer.layout && layer.layout.mode !== "free") {
    const l = layer.layout as { gap?: ValueRef; padding?: ValueRef };
    out.push({ field: "layout.gap", label: "Gap", kind: "spacing", ref: l.gap });
    out.push({ field: "layout.padding", label: "Padding", kind: "spacing", ref: l.padding });
  }
  return out;
}

/** The Draw section's rows for one drawn layer (notes and pencil marks have none: they never become UI). */
export function drawRows(model: DraftTokens, layer: Layer, tokens: readonly DrawToken[]): DrawRow[] {
  if (layer.kind === "note" || layer.kind === "pencil") return [];
  const offs = model.sceneOffTokens({ version: SCENE_VERSION, layers: [layer] }, tokens);
  return slotsOf(layer).map((slot) => {
    const off = offs.find((o) => o.field === slot.field);
    return { ...slot, text: labelOf(slot.ref), choices: model.tokenChoices(tokens, slot.kind, slot.ref), ...(off ? { off } : {}) };
  });
}

/** The op that sets one slot (a token or a raw value): one `update`, so one undo step. */
export function setSlot(layer: Layer, field: string, ref: ValueRef): SceneOp {
  if (field.startsWith("style.")) {
    const key = field.slice("style.".length);
    return { op: "update", id: layer.id, patch: { style: { ...layer.style, [key]: ref } } };
  }
  if (field.startsWith("layout.")) {
    const key = field.slice("layout.".length);
    const layout = layer.kind === "frame" ? layer.layout : undefined;
    return { op: "update", id: layer.id, patch: { layout: { ...layout, [key]: ref } } };
  }
  return { op: "update", id: layer.id, patch: { [field]: ref } };
}

/** The op behind "Snap to <token>": the raw value becomes its nearest token. Null when there is none. */
export function snapSlot(layer: Layer, row: DrawRow): SceneOp | null {
  const near = row.off?.nearest;
  return near ? setSlot(layer, row.field, { token: near.token }) : null;
}

/** A typed raw value: trimmed, and null when empty. A value equal to a token of its kind stays raw (the mark offers the snap). */
export function rawRef(text: string): ValueRef | null {
  const v = text.trim();
  return v ? { value: v } : null;
}

/** Instance props (DR-6): the props a component layer carries, as rows; none when the scene carries none. */
export interface PropRow {
  name: string;
  value: unknown;
  type: "boolean" | "text";
}

export function propRows(layer: Layer): PropRow[] {
  if (layer.kind !== "component" || !layer.props) return [];
  return Object.entries(layer.props).map(([name, value]) => ({ name, value, type: typeof value === "boolean" ? "boolean" : "text" }));
}

/** The op that sets one instance prop. */
export function setProp(layer: Layer, name: string, value: unknown): SceneOp {
  const props = layer.kind === "component" ? layer.props : undefined;
  return { op: "update", id: layer.id, patch: { props: { ...props, [name]: value } } };
}
