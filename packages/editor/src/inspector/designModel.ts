/**
 * The Design tab's data (#547, master doc › E09 Inspector): the selected element's computed values, asked from its
 * frame over the overlay bridge (`inspa:inspect`, answered by `inspa:styles`), read as field values named the way the
 * source names them (a token when the value is one), and the frame previews (`inspa:style-preview`). Pure helpers
 * are unit tested; `useDesignTarget` is the frame's side.
 */
import { ORIGINAL_APP, PROTOCOL_VERSION } from "@inspa/protocol";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Frame } from "../doc.js";
import { createBridge, frameOrigin, type Bridge } from "../overlay/bridge.js";
import { useOverlay, type ElementRef } from "../overlay/selection.js";
import { useSessionApi } from "../stores.js";
import type { A11yLite } from "./contrast.js";
import { cssValue, fieldValueFrom, hexOf, isMixed, normColour, parseLength, sharedValue, type FieldValue, type Token } from "./fieldModel.js";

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

/** The same write in Tailwind: only the sides that change have a class to write (`px-10`, `pt-2`). */
export function tailwindSides(
  s: Record<string, string | undefined>,
  box: Box,
  sides: "inline" | "block" | Side,
  v: FieldValue,
): { prop: string; value: string; from: string } {
  const f = boxFour(s, box);
  const [a, b] = sides === "inline" ? [f.left, f.right] : sides === "block" ? [f.top, f.bottom] : [f[sides], f[sides]];
  return { prop: `${box}-${sides}`, value: cssOf(v), from: a === b ? a : `${a} ${b}` };
}

/** What a field value writes in CSS: `var(--space-3)` for a token, the raw value else. */
export function cssOf(v: FieldValue): string {
  if (isMixed(v)) return "";
  if ("token" in v) return tokenRef(v.token);
  return "variable" in v ? `var(--${v.variable})` : v.raw;
}

/** A colour the browser computed as the code should say it: its token, or `#ff0000` for `rgb(255, 0, 0)`. */
export function colourCode(css: string, tokens: readonly Token[]): string {
  const v = cssOf(asField(css, tokens, "colour"));
  return /^rgb\(/.test(v) ? (hexOf(v) ?? v) : v;
}

/** A size in px, through `var()` and one `calc(a ± b)` ("calc(var(--radius) - 4px)"); null when it isn't one. */
export function sizeOf(value: string, tokens: readonly Token[], depth = 5): number | null {
  const v = value.trim();
  const plain = parseLength(v);
  if (plain !== null || depth === 0) return plain;
  const ref = /^var\(\s*(--[\w-]+)\s*\)$/.exec(v);
  if (ref) {
    const t = tokens.find((k) => k.name === ref[1]);
    return t ? sizeOf(t.value, tokens, depth - 1) : null;
  }
  const sum = /^calc\(\s*(\S+)\s+([-+*])\s+(\S+)\s*\)$/.exec(v);
  if (!sum) return null;
  const a = sizeOf(sum[1]!, tokens, depth - 1);
  const b = sum[2] === "*" ? Number(sum[3]) : sizeOf(sum[3]!, tokens, depth - 1);
  if (a === null || b === null || !Number.isFinite(b)) return null;
  return sum[2] === "*" ? a * b : sum[2] === "+" ? a + b : a - b;
}

/** The project's tokens with aliases followed, so `var(--primary)` reads as its colour and a `calc()` radius as its px. */
export function resolveTokens(tokens: readonly Token[]): Token[] {
  return tokens.map((t) => {
    let value = t.value;
    for (let i = 0; i < 5; i++) {
      const ref = /^var\(\s*(--[\w-]+)\s*\)$/.exec(value.trim());
      const to = ref && tokens.find((k) => k.name === ref[1]);
      if (!to) break;
      value = to.value;
    }
    const px = t.px ?? (/calc\(/.test(value) ? sizeOf(value, tokens) : null);
    return px !== null && px !== undefined ? { ...t, value: `${px}px`, px } : { ...t, value };
  });
}

export type Corner = "small" | "medium" | "large" | "full";

/** Small, Medium, Large and Full as the project's own radius tokens; 4, 8, 12 px and round where it has none. */
export function cornerSteps(radius: readonly Token[]): Record<Corner, FieldValue> {
  const pick = (re: RegExp, raw: string): FieldValue => {
    const token = radius.find((t) => re.test(t.name));
    return token ? { token } : { raw };
  };
  return {
    small: pick(/[-_](sm|small)$/i, "4px"),
    medium: pick(/[-_](md|medium|base)$/i, "8px"),
    large: pick(/[-_](lg|large)$/i, "12px"),
    full: pick(/[-_](full|pill|round|circle)$/i, "9999px"),
  };
}

/** Which step a computed radius is; null for a size between them. */
export function cornerOf(value: string | undefined, steps: Record<Corner, FieldValue>): Corner | null {
  const px = parseLength(value ?? "");
  if (px === null) return null;
  if (px >= 500) return "full";
  return (["small", "medium", "large"] as const).find((k) => parseLength(previewOf(steps[k])) === px) ?? null;
}

/** How opaque a colour is, as the panel says it: "100%". Null for a value that isn't a colour. */
export function opacityText(css: string): string | null {
  const v = css.trim().toLowerCase();
  if (v === "transparent") return "0%";
  const hex = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}([0-9a-f]{2})?)$/.exec(v);
  if (hex) return `${hex[1] ? Math.round((parseInt(hex[1], 16) / 255) * 100) : 100}%`;
  if (!/^(rgb|hsl|oklch|oklab|lab|lch|color)/.test(v)) return null;
  const a = /\/\s*([\d.]+)(%?)\s*\)$/.exec(v) ?? /^(?:rgba|hsla)\([^,]+,[^,]+,[^,]+,\s*([\d.]+)(%?)\s*\)$/.exec(v);
  return a ? `${Math.round(Number(a[1]) * (a[2] ? 1 : 100))}%` : "100%";
}

/** A shadow you can see: Tailwind leaves a list of transparent zero shadows on everything. */
export const hasShadow = (v: string | undefined) => !!v && v !== "none" && v.split(/,(?![^(]*\))/).some((part) => !/rgba\(0, 0, 0, 0\)|transparent/.test(part));

export const hasStroke = (s: Record<string, string | undefined>) =>
  (parseLength(s["border-top-width"] ?? "") ?? 0) > 0 &&
  !/^(none|hidden|)$/.test(s["border-top-style"] ?? "") &&
  opacityText(s["border-top-color"] ?? "") !== "0%";

export type SizeMode = "hug" | "fill" | "fixed";

/** Whether a side hugs what is inside it, fills what it is in, or has a size of its own in the code. */
export function sizeMode(s: Record<string, string | undefined>, side: "width" | "height"): SizeMode {
  const own = (s[`authored-${side}`] ?? "").trim();
  if (/^(100%|stretch|-webkit-fill-available)$/.test(own)) return "fill";
  if (own && !/^(auto|fit-content|max-content|min-content|initial|unset)$/.test(own)) return "fixed";
  const outer = parseLength(s[`outer-${side}`] ?? "");
  const parent = parseLength(s[`parent-${side}`] ?? "");
  return side === "width" && !/^inline/.test(s.display ?? "") && outer !== null && parent !== null && parent > 0 && Math.abs(outer - parent) < 1
    ? "fill"
    : "hug";
}

/** The CSS size that makes a box `size` wide or high: without its padding and borders where the CSS doesn't count them. Anything but px is as written. */
export function cssSize(s: Record<string, string | undefined>, side: "width" | "height", size: string | undefined): string {
  const edges = parseLength(s[`edges-${side}`] ?? "") ?? 0;
  const px = /^-?[\d.]+px$/.test(size ?? "") ? parseLength(size!) : null;
  return edges && px !== null ? `${Math.max(0, Math.round((px - edges) * 100) / 100)}px` : (size ?? "");
}

const PLACE: Readonly<Record<string, number>> = { "flex-start": 0, start: 0, left: 0, normal: 0, center: 1, "flex-end": 2, end: 2, right: 2 };
const PLACES = ["flex-start", "center", "flex-end"] as const;

/** Where a flex box puts what is in it: column 0 to 2 and row 0 to 2; null when it stretches or spreads them. */
export function placeOf(s: Record<string, string | undefined>): { x: number; y: number } | null {
  const main = PLACE[s["justify-content"] ?? ""];
  const cross = s["align-items"] === "normal" ? undefined : PLACE[s["align-items"] ?? ""];
  if (main === undefined || cross === undefined) return null;
  return /^column/.test(s["flex-direction"] ?? "") ? { x: cross, y: main } : { x: main, y: cross };
}

/** The two properties that put things at `x`, `y` in a box laid out in `direction`. */
export function placeCss(direction: string | undefined, x: number, y: number): { justify: string; align: string } {
  const column = /^column/.test(direction ?? "");
  return { justify: PLACES[column ? y : x]!, align: PLACES[column ? x : y]! };
}

/** IN-15: several elements' styles as one, a value only where they all agree. */
export function sharedStyles(all: readonly Record<string, string>[], read: (s: Record<string, string>) => FieldValue): FieldValue {
  return sharedValue(all.map(read));
}

/** The CSS value the frame previews for a field value (the declared value, so the preview needs no variables). */
export const previewOf = (v: FieldValue) => cssValue(v) ?? "";

/** Whether the browser takes `value` for `prop`: what is typed goes in the code, so a slip must not. */
export const canBe = (prop: string, value: string) => typeof CSS === "undefined" || typeof CSS.supports !== "function" || CSS.supports(prop, value);

/** The number typed or stepped to in a field that isn't in px (`50` for 50%); null when it is none. */
export function numberIn(v: FieldValue): number | null {
  const n = isMixed(v) ? NaN : parseFloat(previewOf(v));
  return Number.isFinite(n) ? n : null;
}

/** A size typed for a line: `1.5` is times the text, `24` is px. */
export function lineHeightOf(v: FieldValue): FieldValue {
  if (isMixed(v) || !("raw" in v)) return v;
  if (/^(auto|normal)$/i.test(v.raw)) return { raw: "normal" };
  const n = /^(\d*\.?\d+)px$/.exec(v.raw)?.[1];
  return n && Number(n) > 0 && Number(n) < 4 ? { raw: n } : v;
}

/** Space between letters: `5%` is of the text's size, and none is what the font does by itself. */
export function letterSpacingOf(v: FieldValue): FieldValue {
  if (isMixed(v) || !("raw" in v)) return v;
  if (/^(auto|normal|none|-?0(px)?)$/i.test(v.raw)) return { raw: "normal" };
  const share = /^(-?\d*\.?\d+)%$/.exec(v.raw)?.[1];
  return share ? { raw: `${Math.round(Number(share) * 100) / 10000}em` } : v;
}

/** The blur in a `filter`, in px. */
export const blurOf = (filter: string | undefined) => parseLength(/(?:^|\s)blur\(([^()]+)\)/.exec(filter ?? "")?.[1] ?? "0") ?? 0;

/** A `filter` with another blur; what else it does stays. */
export function withBlur(filter: string | undefined, px: number): string {
  const rest = (filter ?? "none").replace(/(^|\s)blur\([^()]*\)/, "$1").trim();
  return [rest === "none" ? "" : rest, px > 0 ? `blur(${px}px)` : ""].filter(Boolean).join(" ") || "none";
}

export const CORNER_KEYS = ["top-left", "top-right", "bottom-right", "bottom-left"] as const;
export type CornerKey = (typeof CORNER_KEYS)[number];
const radiusOf = (s: Record<string, string | undefined>, k: CornerKey) => s[`border-${k}-radius`] || "0px";

/** The four corners' sizes as one `border-radius`, as short as CSS allows. */
export function cornersFrom(s: Record<string, string | undefined>): string {
  const four = CORNER_KEYS.map((k) => radiusOf(s, k));
  return four.every((r) => r === four[0]) ? four[0]! : four.join(" ");
}

/** One corner's write: the others stay as they are, a token stays its token. */
export function cornerChange(s: Record<string, string | undefined>, corner: CornerKey, v: FieldValue, tokens: readonly Token[]) {
  const say = (of: (v: FieldValue) => string) => {
    const four = CORNER_KEYS.map((k) => of(k === corner ? v : asField(radiusOf(s, k), tokens, "space")));
    return four.every((r) => r === four[0]) ? four[0]! : four.join(" ");
  };
  return { prop: "border-radius", value: say(cssOf), preview: say(previewOf), from: cornersFrom(s) };
}

/** `object-position` as one of nine places; null for one between them. */
export function pictureSpot(value: string | undefined): { x: number; y: number } | null {
  const [x, y] = (value ?? "").split(/\s+/).map((v) => ["0%", "50%", "100%"].indexOf(v));
  return x !== undefined && y !== undefined && x >= 0 && y >= 0 ? { x, y } : null;
}

/** How many columns a grid's computed tracks are. */
export const columnsOf = (tracks: string | undefined) =>
  !tracks || tracks === "none"
    ? 1
    : tracks
        .replace(/\[[^\]]*\]/g, " ")
        .split(/\s+(?![^(]*\))/)
        .filter(Boolean).length;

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
  /** Asks the styles again (after a write lands). `at`: what `mark` gave when it was sent, so a newer preview isn't read as written. */
  refresh: (at?: number) => void;
  /** Which preview is on the frame now. */
  mark: () => number;
  /** After a write lands: drops the preview once the frame has had time to show the code (unless previewed again). */
  settle: () => void;
  /** MO-1: pin an interaction state on the selection for preview (`inspa:force-state`; null lets it go). Writes nothing. */
  forceState: (state: "hover" | "active" | "focus-visible" | null) => void;
  /** Plays how the selection appears or leaves again on the frame. Writes nothing. */
  replay: (which: "enter" | "exit", ms: number, hiddenClass?: string) => void;
}

/** V3-01 / docs/polish.md --dur-settle: how long the frame's hot update gets before the preview steps aside. */
const SETTLE_MS = 600;

/** The selected elements' frame: a bridge to it, their styles, and the preview. */
export function useDesignTarget(frame: Frame | null, els: readonly ElementRef[], everyUse = false): DesignTarget {
  const [styles, setStyles] = useState<Record<string, string>[] | null>(null);
  const [a11y, setA11y] = useState<A11yLite | null>(null);
  const bridge = useRef<Bridge | null>(null);
  const seq = useRef(0);
  // A preview nothing has written yet is on the frame. It can change the element's size, and what the frame would answer
  // then is the preview: a write that starts from it says the code has that value already. So nothing is read until it is
  // written or gone; `missed` says a reading was due.
  const trying = useRef(false);
  const missed = useRef(false);
  const [tick, setTick] = useState(0);
  const rev = useOverlay((s) => s.rev);
  // An edit made elsewhere, or an undo, shows as new code on the page or as a box of another size.
  const size = els.map((e) => `${e.box.width}x${e.box.height}`).join("|");
  const key = els.map((e) => `${e.src}#${e.nth}`).join("|");
  const src = frame?.src ?? null;
  const id = frame?.id ?? null;
  // A first change is written in a new design, never in the original app: that page keeps the preview until it is swapped.
  const session = useSessionApi();
  const original = useRef(false);
  useEffect(() => {
    const d = session.getState().designs;
    original.current = !!d && (!d.open || d.open === ORIGINAL_APP) && !d.original.direct;
  }, [session, src]);
  useEffect(() => {
    if (!id || !src) return;
    const origin = frameOrigin(src, location.href);
    if (!origin) return;
    const b = createBridge(window, () => iframeOf(id)?.contentWindow, origin);
    bridge.current = b;
    // A page swapped in (the first change's own design) can't answer until it is up: asked again once it says so.
    const ready = (e: MessageEvent) => {
      if ((e.data as { type?: unknown } | null)?.type === "inspa:ready" && e.source && e.source === iframeOf(id)?.contentWindow) setTick((n) => n + 1);
    };
    window.addEventListener("message", ready);
    return () => {
      window.removeEventListener("message", ready);
      b.close();
      if (bridge.current === b) bridge.current = null;
    };
  }, [id, src]);
  // Desktop to Phone: the element can look different there, once the page has laid out and its own transitions are over.
  const width = frame?.w;
  const was = useRef(width);
  useEffect(() => {
    if (was.current === width) return;
    was.current = width;
    const again = [100, SETTLE_MS].map((ms) => setTimeout(() => setTick((n) => n + 1), ms));
    return () => again.forEach(clearTimeout);
  }, [width]);
  const targets = useMemo(
    () => els.map((e) => ({ src: e.src, ...(e.usage ? { usage: e.usage } : {}), component: e.isComponent ? e.name : "", tag: e.isComponent ? "" : e.name })),
    [key],
  );
  const read = useRef(targets);
  useEffect(() => {
    const b = bridge.current;
    if (!b || !targets.length) return;
    // Another element: what is tried on the one before says nothing about it.
    if (read.current !== targets) trying.current = false;
    read.current = targets;
    if (trying.current) {
      missed.current = true;
      return;
    }
    missed.current = false;
    let live = true;
    // Each by its own row: a list's items share a source and can look different.
    const ask = targets.map((t, i) => b.request({ type: "inspa:inspect", ...t, nth: els[i]!.nth } as never, "inspa:styles", 4000));
    void Promise.all(ask).then((answers) => {
      if (!live) return;
      // Asked before the preview, and answered with it on the page.
      if (trying.current) {
        missed.current = true;
        return;
      }
      // No answer says nothing about the element: what was read stands.
      setStyles((was) => answers.map((a, i) => (a?.found ? (a.styles ?? {}) : (was?.[i] ?? {}))));
      setA11y((answers[0]?.a11y as A11yLite | undefined) ?? null);
    });
    return () => {
      live = false;
    };
  }, [targets, tick, rev, size, id, src]);
  useEffect(() => setStyles(null), [key]);
  return useMemo(() => {
    const preview = (changes: Array<{ prop: string; value: string }>) => {
      seq.current++;
      trying.current = changes.length > 0;
      if (!changes.length && missed.current) setTick((n) => n + 1);
      const b = bridge.current;
      if (!b) return;
      const uniq = [...new Map(targets.map((t) => [`${t.src}|${t.usage ?? ""}`, t])).values()];
      for (const { usage, ...t } of uniq)
        b.post({ type: "inspa:style-preview", version: PROTOCOL_VERSION, ...t, ...(usage && !everyUse ? { usage } : {}), changes });
    };
    return {
      styles,
      a11y,
      preview,
      // Names the element (#1685): the editor keeps the selection, so the overlay has none of its own to force.
      forceState: (state: "hover" | "active" | "focus-visible" | null) =>
        bridge.current?.post({ type: "inspa:force-state", version: PROTOCOL_VERSION, state, ...(targets.at(-1) ?? {}) }),
      replay: (which: "enter" | "exit", ms: number, hiddenClass?: string) =>
        targets.length &&
        bridge.current?.post({
          type: "inspa:motion-replay",
          version: PROTOCOL_VERSION,
          which,
          ms: Math.min(ms, 10_000),
          ...(hiddenClass ? { hiddenClass } : {}),
          ...targets.at(-1)!,
          nth: els.at(-1)!.nth,
        }),
      mark: () => seq.current,
      refresh: (at?: number) => {
        if (at === undefined || at === seq.current) trying.current = false;
        setTick((n) => n + 1);
      },
      settle: () => {
        // The file has the value now and the frame's hot update follows: once it has (--dur-settle), the preview steps
        // aside, so the frame shows the code again (an undo that follows is seen), with nothing moving. A newer
        // preview in the meantime keeps it.
        if (original.current) return;
        const at = seq.current;
        setTimeout(() => {
          if (seq.current === at) preview([]);
        }, SETTLE_MS);
      },
    };
  }, [styles, a11y, targets, everyUse]);
}
