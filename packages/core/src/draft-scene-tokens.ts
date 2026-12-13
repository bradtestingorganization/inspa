/**
 * A drawn draft speaks the repo's tokens (#1538, master doc › PM-Specs-DX › DX-10): the draft scene model's side of it.
 * The scene keeps each colour, size and shadow as a `ValueRef`, a token first and a raw value allowed (`@inspa/protocol`
 * scene). This module is what the draft pickers, the token-off mark and Make it real read:
 *
 * - {@link tokenChoices}: what a colour, type or spacing picker offers, the project's tokens of that kind first.
 * - {@link sceneOffTokens}: every raw value in the scene, each with the nearest token of its kind, for the token-off
 *   mark and its "Snap to brand-500" (V3-06 Checks words).
 * - {@link snapSceneToTokens}: Make it real's snap: raw values within ΔE 2 / 2 px become their token; the rest are
 *   listed, never refused.
 *
 * Tokens come from TK-1's one model (#1751: `GET /api/tokens/model`'s entries, or core `readTokenModel`), read in the
 * draft's mode (`{ mode: "dark" }`): each token's value in that mode, an alias resolved through its target's. An alias
 * is offered and snapped to over the token it points to. A plain `{ name, value }` list still works.
 *
 * Pure: no file or network access, so the editor can run it too.
 */
import type { Layer, SceneJson, ValueRef } from "@inspa/protocol";
import { parseColor } from "./guardrails/offSystem.js";
import { BASE_MODE, deltaE, type ModeToken, type ModelToken, preferToken, SNAP_DELTA_E, SNAP_PX, toPx, tokensForMode } from "./draft-snap.js";

/** What a value slot holds, as the pickers and the check name it. */
export type ValueKind = "color" | "spacing" | "font-size" | "radius" | "shadow";

/** A token as the scene reads it: TK-1's model entry, or a plain `{ name, value }`. */
export type SceneToken = ModelToken | { name: string; value: string };

/** Which of each token's values to read. */
export interface SceneTokenOptions {
  /** The mode the draft is drawn in (a theme id such as `dark`); default `base`. */
  mode?: string;
}

/** Each token in `mode`, as `{ name, value }` with its value resolved, plus how the tie-break ranks it. */
function inMode(tokens: readonly SceneToken[], opts: SceneTokenOptions): ModeToken[] {
  return tokensForMode(tokens, opts.mode ?? BASE_MODE);
}

/** Token names of each non-colour family (the design check's naming). */
const FAMILY_NAME: Record<Exclude<ValueKind, "color">, RegExp> = {
  spacing: /(^|[^a-z])spac(e|ing)([^a-z]|$)|(^|[^a-z])gap([^a-z]|$)/i,
  "font-size": /font-?size|(^|[-_.])text-(xs|sm|md|base|lg|xl|\dxl)|(^|[-_.])type-/i,
  radius: /radius|rounded|corner/i,
  shadow: /shadow|elevation/i,
};

/** The project's tokens of one kind, in the order the project lists them, each with its value in `opts.mode`. */
export function tokensOfKind(tokens: readonly SceneToken[], kind: ValueKind, opts: SceneTokenOptions = {}): ModeToken[] {
  return ofKind(inMode(tokens, opts), kind);
}

function ofKind(tokens: readonly ModeToken[], kind: ValueKind): ModeToken[] {
  if (kind === "color") return tokens.filter((t) => parseColor(t.value) !== undefined && !FAMILY_NAME.shadow.test(t.name));
  return tokens.filter((t) => FAMILY_NAME[kind].test(t.name.replace(/^--/, "")));
}

export interface TokenChoice {
  /** `{ token }` for a project token, `{ value }` for the raw value already on the layer. */
  ref: ValueRef;
  /** What the picker shows: the token's name without `--`, or the raw value. */
  label: string;
  /** The value it resolves to. */
  value: string;
  /** True for the layer's current raw value, which matches no token (shown last, with the token-off mark). */
  offToken?: true;
}

/**
 * What a draft picker offers for a slot of `kind`: every project token of that kind first (as the project lists
 * them), then the slot's current raw value when it is off-token, so a person always sees the system before a free
 * value. A current value equal to a token is that token, not a second choice.
 */
export function tokenChoices(tokens: readonly SceneToken[], kind: ValueKind, current?: ValueRef, opts: SceneTokenOptions = {}): TokenChoice[] {
  const fam = tokensOfKind(tokens, kind, opts);
  const out: TokenChoice[] = fam.map((t) => ({ ref: { token: t.name }, label: t.name.replace(/^--/, ""), value: t.value }));
  if (current && "value" in current && !fam.some((t) => same(kind, t.value, current.value)))
    out.push({ ref: current, label: current.value, value: current.value, offToken: true });
  return out;
}

function same(kind: ValueKind, a: string, b: string): boolean {
  if (kind === "color") {
    const x = parseColor(a);
    const y = parseColor(b);
    return !!x && !!y && x.every((c, i) => c === y[i]);
  }
  if (kind === "shadow") return a.trim().replace(/\s+/g, " ").toLowerCase() === b.trim().replace(/\s+/g, " ").toLowerCase();
  const pa = toPx(a);
  return Number.isFinite(pa) && pa === toPx(b);
}

/** One value slot of a layer: where it is, what kind of value it holds. */
type Slot = { field: string; kind: ValueKind; get: (l: Layer) => ValueRef | undefined; set: (l: Layer, ref: ValueRef) => Layer };

const styleSlot = (key: "fill" | "stroke" | "radius" | "shadow", kind: ValueKind): Slot => ({
  field: `style.${key}`,
  kind,
  get: (l) => l.style?.[key],
  set: (l, ref) => ({ ...l, style: { ...l.style, [key]: ref } }) as Layer,
});

const layoutSlot = (key: "gap" | "padding"): Slot => ({
  field: `layout.${key}`,
  kind: "spacing",
  get: (l) => (l.kind === "frame" && l.layout && l.layout.mode !== "free" ? (l.layout as { gap?: ValueRef; padding?: ValueRef })[key] : undefined),
  set: (l, ref) => (l.kind === "frame" && l.layout ? ({ ...l, layout: { ...l.layout, [key]: ref } } as Layer) : l),
});

const textSlot = (key: "color" | "typeStyle", kind: ValueKind): Slot => ({
  field: key,
  kind,
  get: (l) => (l.kind === "text" ? l[key] : undefined),
  set: (l, ref) => (l.kind === "text" ? ({ ...l, [key]: ref } as Layer) : l),
});

const SLOTS: readonly Slot[] = [
  styleSlot("fill", "color"),
  styleSlot("stroke", "color"),
  styleSlot("radius", "radius"),
  styleSlot("shadow", "shadow"),
  layoutSlot("gap"),
  layoutSlot("padding"),
  textSlot("color", "color"),
  textSlot("typeStyle", "font-size"),
];

/** A raw value in a drawn draft: what the token-off mark shows. */
export interface SceneOffToken {
  /** The layer's id. */
  layer: string;
  /** Where on the layer: `style.fill`, `layout.gap`, `color`, `typeStyle`. */
  field: string;
  kind: ValueKind;
  /** The raw value as stored. */
  value: string;
  /** The nearest token of its kind, however far, with its distance (ΔE for colours, px for lengths). */
  nearest?: { token: string; distance: number };
  /** The mark's action: `Snap to brand-500`. Set when there is a nearest token. */
  snapLabel?: string;
}

function nearest(kind: ValueKind, value: string, fam: readonly ModeToken[]): { token: string; distance: number } | undefined {
  let best: { token: string; distance: number; t: ModeToken } | undefined;
  for (const t of fam) {
    let d: number;
    if (kind === "color") {
      const a = parseColor(value);
      const b = parseColor(t.value);
      if (!a || !b) continue;
      d = Math.round(deltaE(a, b) * 100) / 100;
    } else if (kind === "shadow") {
      if (!same(kind, value, t.value)) continue;
      d = 0;
    } else {
      const a = toPx(value);
      const b = toPx(t.value);
      if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
      d = Math.abs(a - b);
    }
    // Equal distance: an alias over its target, then the one the repo uses more (`preferToken`).
    if (!best || d < best.distance || (d === best.distance && preferToken(t, best.t))) best = { token: t.name, distance: d, t };
  }
  return best && { token: best.token, distance: best.distance };
}

/** Layers that become UI on Make it real (notes and pencil marks never do), in scene order. */
const uiLayers = (scene: SceneJson): Layer[] => scene.layers.filter((l) => l.kind !== "note" && l.kind !== "pencil");

/**
 * Every raw value in a drawn draft (notes and pencil marks skipped: they never become code), each with the nearest
 * token of its kind so the token-off mark can offer "Snap to <token>". A `{ token }` ref is on-system and not listed.
 */
export function sceneOffTokens(scene: SceneJson, tokens: readonly SceneToken[], opts: SceneTokenOptions = {}): SceneOffToken[] {
  const out: SceneOffToken[] = [];
  const all = inMode(tokens, opts);
  for (const layer of uiLayers(scene)) {
    for (const slot of SLOTS) {
      const ref = slot.get(layer);
      if (!ref || !("value" in ref)) continue;
      const fam = ofKind(all, slot.kind);
      // A value equal to a token's is still raw: snapping it changes nothing on screen but names the token.
      const near = nearest(slot.kind, ref.value, fam);
      out.push({
        layer: layer.id,
        field: slot.field,
        kind: slot.kind,
        value: ref.value,
        ...(near ? { nearest: near, snapLabel: `Snap to ${near.token.replace(/^--/, "")}` } : {}),
      });
    }
  }
  return out;
}

/** Within Make it real's snap distance: ΔE 2 for a colour, 2 px for a length, equal for a shadow. */
function closeEnough(o: SceneOffToken): boolean {
  if (!o.nearest) return false;
  if (o.kind === "color") return o.nearest.distance <= SNAP_DELTA_E;
  if (o.kind === "shadow") return o.nearest.distance === 0;
  return o.nearest.distance <= SNAP_PX;
}

export interface SceneSnap {
  /** The scene with each close-enough raw value replaced by its token. */
  scene: SceneJson;
  /** Values moved onto a token. */
  snapped: Array<SceneOffToken & { nearest: { token: string; distance: number } }>;
  /** Raw values left as they are, each listed in Make it real's plan. */
  left: SceneOffToken[];
}

/**
 * Make it real's snap on a drawn draft: every raw value within ΔE 2 (colour) or 2 px (length) of a token of its kind
 * becomes `{ token }`; the others stay and are listed in `left`. Nothing is refused. The input is not changed.
 */
export function snapSceneToTokens(scene: SceneJson, tokens: readonly SceneToken[], opts: SceneTokenOptions = {}): SceneSnap {
  const offs = sceneOffTokens(scene, tokens, opts);
  const snapped: SceneSnap["snapped"] = [];
  const left: SceneOffToken[] = [];
  const byLayer = new Map<string, SceneOffToken[]>();
  for (const o of offs) {
    if (closeEnough(o)) {
      snapped.push(o as SceneSnap["snapped"][number]);
      byLayer.set(o.layer, [...(byLayer.get(o.layer) ?? []), o]);
    } else left.push(o);
  }
  const layers = scene.layers.map((l) => {
    let next = l;
    for (const o of byLayer.get(l.id) ?? []) {
      const slot = SLOTS.find((s) => s.field === o.field)!;
      next = slot.set(next, { token: o.nearest!.token });
    }
    return next;
  });
  return { scene: { ...scene, layers }, snapped, left };
}
