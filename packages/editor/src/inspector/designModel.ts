/**
 * The Design tab's data (#547, master doc › E09 Inspector): the selected element's computed values, asked from its
 * frame over the overlay bridge (`inspa:inspect`, answered by `inspa:styles`), read as field values named the way the
 * source names them (a token when the value is one), and the frame previews (`inspa:style-preview`). Pure helpers
 * are unit tested; `useDesignTarget` is the frame's side.
 */
import { PROTOCOL_VERSION } from "@inspa/protocol";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Frame } from "../doc.js";
import { createBridge, frameOrigin, type Bridge } from "../overlay/bridge.js";
import type { ElementRef } from "../overlay/selection.js";
import type { A11yLite } from "./contrast.js";
import { cssValue, fieldValueFrom, isMixed, normColour, parseLength, sharedValue, type FieldValue, type Token } from "./fieldModel.js";

/** A token as the project declares it (`--space-3: 12px`), and what a write puts in CSS for it. */
export const tokenRef = (t: Token) => (t.name.startsWith("--") ? `var(${t.name})` : t.name);

const KIND: Record<string, RegExp> = {
  space: /space|spacing|gap|pad/i,
  colour: /colou?r|bg|fill|text|ink|surface|danger|success|warning/i,
};

export { normColour };

/** The tokens that fit a field kind: space tokens for padding and gap, colour tokens for fill and text. */
export function tokensOf(kind: "space" | "colour", tokens: readonly Token[]): Token[] {
  if (kind === "space") return tokens.filter((t) => KIND.space!.test(t.name) && parseLength(t.value) !== null);
  return tokens.filter((t) => (KIND.colour!.test(t.name) || /^#[0-9a-f]{3,8}$/i.test(t.value.trim())) && /^(#|rgb|hsl|oklch)/i.test(t.value.trim()));
}

/**
 * A computed value as a field value: the token whose value it is, else raw (V3-07 › Value resolution: a `var(--x)`
 * is the token x, or the variable with its computed value, never the raw `var(` text).
 */
export function asField(value: string | undefined, tokens: readonly Token[], kind: "space" | "colour" | "raw"): FieldValue {
  const v = (value ?? "").trim();
  if (/^var\(/i.test(v)) return fieldValueFrom(v, tokens);
  if (kind === "space") {
    const px = parseLength(v);
    const t = px === null ? undefined : tokens.find((k) => parseLength(k.value) === px);
    if (t) return { token: t };
  } else if (kind === "colour") {
    const c = normColour(v);
    const t = tokens.find((k) => normColour(k.value) === c);
    if (t) return { token: t };
  }
  return { raw: v };
}

/**
 * An element's padding as its Y and X (top and right): from the `padding` shorthand (CSS's one to four values), or
 * from the longhands the overlay's `inspa:styles` answer carries (`padding-top`, `padding-right`).
 */
export function boxSides(s: Record<string, string | undefined>): { y: string; x: string } {
  const parts = (s.padding ?? "").trim().split(/\s+/).filter(Boolean);
  const t = parts[0] ?? s["padding-top"] ?? "0px";
  const r = parts[1] ?? parts[0] ?? s["padding-right"] ?? t;
  return { y: t, x: r };
}

/** The `from` a padding write checks: the shorthand, or the longhands as one. */
export function paddingFrom(s: Record<string, string | undefined>): string {
  return boxFrom(s, "padding");
}

/** A box shorthand IN-7 edits: padding, or margin (under its fold). */
export type Box = "padding" | "margin";
export const SIDES = ["top", "right", "bottom", "left"] as const;
export type Side = (typeof SIDES)[number];

/** A box's four sides, from its shorthand (CSS's one to four values) or its longhands; a side with none is `0px`. */
export function boxFour(s: Record<string, string | undefined>, box: Box): Record<Side, string> {
  const parts = (s[box] ?? "")
    .trim()
    .split(/\s+(?![^(]*\))/)
    .filter(Boolean);
  if (parts.length) {
    const [t, r = t, b = t, l = r] = parts as [string, string?, string?, string?];
    return { top: t, right: r!, bottom: b!, left: l! };
  }
  const side = (k: Side) => s[`${box}-${k}`] ?? "0px";
  return { top: side("top"), right: side("right"), bottom: side("bottom"), left: side("left") };
}

/** The `from` a box write checks: the shorthand, or the longhands as one (as short as CSS allows). */
export function boxFrom(s: Record<string, string | undefined>, box: Box): string {
  const own = s[box];
  if (own) return own;
  const { top: t, right: r, bottom: b, left: l } = boxFour(s, box);
  if (t === b && r === l) return t === r ? t : `${t} ${r}`;
  return `${t} ${r} ${b} ${l}`;
}

/** Top and bottom, or left and right, differ: X and Y can't say it, so the four sides show (no silent flatten). */
export function uneven(s: Record<string, string | undefined>, box: Box): boolean {
  const f = boxFour(s, box);
  const n = (x: string) => parseLength(x) ?? x.trim();
  return n(f.top) !== n(f.bottom) || n(f.left) !== n(f.right);
}

/** Any side is not zero: the margin fold opens by itself. */
export function boxUsed(s: Record<string, string | undefined>, box: Box): boolean {
  const f = boxFour(s, box);
  return SIDES.some((k) => (parseLength(f[k]) ?? 0) !== 0);
}

/**
 * One side's write: the shorthand with that side's new value and the other three as they are (a side that is a token
 * stays its token), what it previews (the declared values, no variables), and the `from` it checks.
 */
export function sideChange(
  s: Record<string, string | undefined>,
  box: Box,
  side: Side,
  v: FieldValue,
  tokens: readonly Token[],
): { prop: Box; value: string; from: string; preview: string } {
  const f = boxFour(s, box);
  const value = SIDES.map((k) => (k === side ? cssOf(v) : cssOf(asField(f[k], tokens, "space")))).join(" ");
  const preview = SIDES.map((k) => (k === side ? previewOf(v) : f[k])).join(" ");
  return { prop: box, value, from: boxFrom(s, box), preview };
}

/** What a field value writes in CSS: `var(--space-3)` for a token, the raw value else. */
export function cssOf(v: FieldValue): string {
  if (isMixed(v)) return "";
  if ("token" in v) return tokenRef(v.token);
  return "variable" in v ? `var(--${v.variable})` : v.raw;
}

/**
 * The Design tab's sections (master doc › V3-07 Inspector › Sections): each folds under a 44 px header. Applies to and
 * Props belong to a component instance; an element has neither.
 */
export type SectionId =
  | "applies"
  | "props"
  | "text"
  | "layout"
  | "spacing"
  | "margin"
  | "type"
  | "colour"
  | "border"
  | "a11y"
  | "image"
  | "swap"
  | "slots"
  | "motion";
export type SectionKind = "component" | "element";

/**
 * T-INS-02: the sections open by default. A component: Applies to, Props, and the section that holds the last edited
 * field; the rest fold. An element has no Applies to or Props, so its Spacing opens in their place (an element with
 * every section folded would show nothing to edit; the board is silent here, so this is the smallest safe reading).
 */
export function defaultOpen(kind: SectionKind, lastEdited?: SectionId | null): Set<SectionId> {
  const open = new Set<SectionId>(kind === "component" ? ["applies", "props"] : ["spacing"]);
  if (lastEdited) open.add(lastEdited);
  return open;
}

/** How a folded summary joins its tokens; a token never contains it. */
export const SUMMARY_SEP = " · ";

/**
 * A folded summary that fits (AU-6, #1255): the first `keep` tokens, then "+n" for the ones left out, so it always
 * ends on a whole token or "+n", never mid-word. `keep` 0 is "+n" alone.
 */
export function fitSummary(tokens: readonly string[], keep: number): string {
  const k = Math.max(0, Math.min(keep, tokens.length));
  const shown = tokens.slice(0, k);
  if (k < tokens.length) shown.push(`+${tokens.length - k}`);
  return shown.join(SUMMARY_SEP);
}

/** A folded header's summary of its values (V3-07 › Sections): up to three, joined with " · " ("space-2 · space-0"). */
export function foldSummary(parts: readonly string[]): string {
  return parts
    .filter((p) => p.trim() !== "")
    .slice(0, 3)
    .join(" · ");
}

interface FoldStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const FOLD_KEY = "inspa.inspector.open.";

/**
 * The open set, remembered per kind (T-INS-02) in the viewer's browser: a per-viewer convenience, so storage that is
 * missing or throws (a private window) only forgets.
 */
export function createFoldMemory(storage: FoldStorage | null) {
  return {
    get(kind: SectionKind): Set<SectionId> | null {
      try {
        const raw = storage?.getItem(FOLD_KEY + kind);
        if (!raw) return null;
        const list = JSON.parse(raw) as unknown;
        return Array.isArray(list) ? new Set(list.filter((x): x is SectionId => typeof x === "string")) : null;
      } catch {
        return null;
      }
    },
    set(kind: SectionKind, open: ReadonlySet<SectionId>): void {
      try {
        storage?.setItem(FOLD_KEY + kind, JSON.stringify([...open]));
      } catch {
        // A private window: the fold is only forgotten.
      }
    },
  };
}

/** IN-15: several elements' styles as one, a value only where they all agree. */
export function sharedStyles(all: readonly Record<string, string>[], read: (s: Record<string, string>) => FieldValue): FieldValue {
  return sharedValue(all.map(read));
}

/** The CSS value the frame previews for a field value (the declared value, so the preview needs no variables). */
export const previewOf = (v: FieldValue) => cssValue(v) ?? "";

export function iframeOf(id: string): HTMLIFrameElement | null {
  for (const f of document.querySelectorAll<HTMLElement>("[data-frame]")) if (f.dataset.frame === id) return f.querySelector("iframe");
  return null;
}

export interface DesignTarget {
  /** The selected elements' computed styles, in selection order; null while they are asked. */
  styles: Record<string, string>[] | null;
  /** The primary element's accessibility facts (`inspa:styles`' a11y), once read; null when the frame has none. */
  a11y: A11yLite | null;
  /** Shows `changes` on the frame at once (`[]` drops the preview). */
  preview: (changes: Array<{ prop: string; value: string }>) => void;
  /** Asks the styles again (after a write lands). */
  refresh: () => void;
  /** After a write lands: drops the preview once the frame has had time to show the code (unless previewed again). */
  settle: () => void;
  /** MO-1: pin an interaction state on the selection for preview (`inspa:force-state`; null lets it go). Writes nothing. */
  forceState: (state: "hover" | "active" | "focus-visible" | null) => void;
  /** MO-3 (#1754): play the selection's enter or exit again on the frame (`inspa:motion-replay`). Writes nothing. */
  replay: (which: "enter" | "exit", ms?: number) => void;
}

/** V3-01 / docs/polish.md --dur-settle: how long the frame's hot update gets before the preview steps aside. */
const SETTLE_MS = 600;

/** The selected elements' frame: a bridge to it, their styles, and the preview. */
export function useDesignTarget(frame: Frame | null, els: readonly ElementRef[]): DesignTarget {
  const [styles, setStyles] = useState<Record<string, string>[] | null>(null);
  const [a11y, setA11y] = useState<A11yLite | null>(null);
  const bridge = useRef<Bridge | null>(null);
  const seq = useRef(0);
  const [tick, setTick] = useState(0);
  const key = els.map((e) => `${e.src}#${e.nth}`).join("|");
  const src = frame?.src ?? null;
  const id = frame?.id ?? null;
  useEffect(() => {
    if (!id || !src) return;
    const origin = frameOrigin(src, location.href);
    if (!origin) return;
    const b = createBridge(window, () => iframeOf(id)?.contentWindow, origin);
    bridge.current = b;
    return () => {
      b.close();
      if (bridge.current === b) bridge.current = null;
    };
  }, [id, src]);
  const targets = useMemo(
    () => els.map((e) => ({ src: e.src, ...(e.usage ? { usage: e.usage } : {}), component: e.isComponent ? e.name : "", tag: e.isComponent ? "" : e.name })),
    [key],
  );
  useEffect(() => {
    const b = bridge.current;
    if (!b || !targets.length) return;
    let live = true;
    const uniq = [...new Map(targets.map((t) => [`${t.src}|${t.usage ?? ""}`, t])).values()];
    void Promise.all(uniq.map((t) => b.request({ type: "inspa:inspect", ...t } as never, "inspa:styles", 4000))).then((answers) => {
      if (!live) return;
      const bySrc = new Map(uniq.map((t, i) => [`${t.src}|${t.usage ?? ""}`, answers[i]?.found ? (answers[i]?.styles ?? {}) : {}]));
      setStyles(targets.map((t) => bySrc.get(`${t.src}|${t.usage ?? ""}`) ?? {}));
      setA11y((answers[0]?.a11y as A11yLite | undefined) ?? null);
    });
    return () => {
      live = false;
    };
  }, [targets, tick, id, src]);
  useEffect(() => setStyles(null), [key]);
  return useMemo(() => {
    const preview = (changes: Array<{ prop: string; value: string }>) => {
      seq.current++;
      const b = bridge.current;
      if (!b) return;
      const uniq = [...new Map(targets.map((t) => [`${t.src}|${t.usage ?? ""}`, t])).values()];
      for (const t of uniq) b.post({ type: "inspa:style-preview", version: PROTOCOL_VERSION, ...t, changes });
    };
    return {
      styles,
      a11y,
      preview,
      // Names the element (#1685): the editor keeps the selection, so the overlay has none of its own to force.
      forceState: (state: "hover" | "active" | "focus-visible" | null) =>
        bridge.current?.post({ type: "inspa:force-state", version: PROTOCOL_VERSION, state, ...(targets.at(-1) ?? {}) }),
      replay: (which: "enter" | "exit", ms?: number) =>
        bridge.current?.post({
          type: "inspa:motion-replay",
          version: PROTOCOL_VERSION,
          which,
          ...(targets.at(-1) ?? { src: "" }),
          ...(ms !== undefined ? { ms: Math.min(Math.max(ms, 0), 10_000) } : {}),
        }),
      refresh: () => setTick((n) => n + 1),
      settle: () => {
        // The file has the value now and the frame's hot update follows: once it has (--dur-settle), the preview steps
        // aside, so the frame shows the code again (an undo that follows is seen), with nothing moving. A newer
        // preview in the meantime keeps it.
        const at = seq.current;
        setTimeout(() => {
          if (seq.current === at) preview([]);
        }, SETTLE_MS);
      },
    };
  }, [styles, a11y, targets]);
}
