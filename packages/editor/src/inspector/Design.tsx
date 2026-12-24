/**
 * The Design tab: what the picked thing looks like, in the order a designer reads it (Layout, Corners, Text, Fill,
 * Stroke, Shadow), and More for everything used less often. Each value comes from the page (./designModel.ts), shows
 * on it as it changes, and writes through the host's `writeStyle`; a write that fails puts the page back and says so.
 * Several things picked: the value they share, "Mixed" for the rest, and an edit writes to each of them.
 */
import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { usePresence } from "../sheets/Sheet.js";
import type { Frame } from "../doc.js";
import { pickColourFromFrame } from "../overlay/eyedrop.js";
import { OverlayContext, type ElementRef } from "../overlay/selection.js";
import { useCommands } from "../stores.js";
import type { DesignChange } from "./commands.js";
import { calledOf } from "./context.js";
import {
  asField,
  boxFour,
  boxFrom,
  cornerOf,
  cornerSteps,
  cssOf,
  hasShadow,
  hasStroke,
  opacityText,
  placeCss,
  placeOf,
  previewOf,
  resolveTokens,
  sharedStyles,
  sideChange,
  SIDES,
  cssSize,
  sizeMode,
  tailwindSides,
  tokensOf,
  useDesignTarget,
  type Box,
  type Side,
  type SizeMode,
} from "./designModel.js";
import { SwapSection, TextSection } from "./Structure.js";
import { FontRow } from "./FontRow.js";
import { fontName, fontTokens, normStack } from "./fontModel.js";
import { ImageRow } from "./ImageRow.js";
import { AccessibilitySection, ElementActions } from "./Actions.js";
import { Field } from "./Field.js";
import { hexOf, isMixed, MIXED, normColour, parseLength, shortName, valueText, type FieldValue, type Token } from "./fieldModel.js";
import { TokenPicker } from "./TokenPicker.js";
import { tokenEditTarget } from "./tokenEdit.js";
import { useLiveTokenPreview } from "../system/livePreview.js";
import { useInspector, useInspectorApi } from "./store.js";
import { useWriteScope } from "./writeScope.js";
import { MotionSection } from "./Motion.js";
import { Seg } from "./Seg.js";
import { editTitle, unsaved } from "./edits.js";
import { tip } from "../surfaces/tips.js";

const NO_TOKENS: readonly Token[] = [];

/** The project's tokens, once per inspector (the host reads `/api/tokens`); null until they are read. */
function useTokens(): [readonly Token[] | null, () => void] {
  const commands = useCommands();
  const [tokens, setTokens] = useState<readonly Token[] | null>(commands.getTokens ? null : NO_TOKENS);
  const [rev, setRev] = useState(0);
  useEffect(() => {
    let live = true;
    commands.getTokens?.().then(
      (t) => live && setTokens(t),
      () => live && setTokens((t) => t ?? NO_TOKENS),
    );
    return () => {
      live = false;
    };
  }, [commands, rev]);
  return [tokens, () => setRev((n) => n + 1)];
}

type Styles = Record<string, string>;

/** One declaration to write: its value as the code says it, and as the page can show it before the code is saved. */
interface Edit {
  prop: string;
  value: string;
  from: string;
  preview: string;
  token?: string;
  /** Written even where the page has the value already: nothing in the code says it yet. */
  always?: true;
}

interface FieldSpec {
  id: string;
  label: string;
  name: string;
  kind: "space" | "colour" | "raw";
  read: (s: Styles) => FieldValue;
  /** The change for a new value of this field, given one element's styles. */
  change: (v: FieldValue, s: Styles) => Edit;
  /** The tokens the picker lists, when they differ from the field's own (shadows: the field doesn't step them). */
  pick?: readonly Token[];
  /** The picker's group for a token with none ("Color", "Space"). */
  group?: string;
}

/** The tokens whose name matches `re`, with a size when `sized`. */
const named = (tokens: readonly Token[], re: RegExp, sized: boolean) => tokens.filter((t) => re.test(t.name) && (!sized || parseLength(t.value) !== null));

/** Half a row, or less, has no room for a token's name. */
const NARROW = new Set(["pad-x", "pad-y", "size", ...["t", "r", "b", "l"].flatMap((k) => [`pad-${k}`, `mar-${k}`]), "radius"]);

/** How Your edits lists a change: "Fill", from "accent" to "ink". */
interface Said {
  label: string;
  before?: string | undefined;
  after?: string | undefined;
}

const labelOf = (list: ReadonlyArray<{ id: string; label: string }>, id: string | null) => list.find((o) => o.id === id)?.label ?? "Other";

const SWATCHES = 7;
/** Tailwind's own shadows, which a project uses without declaring them. */
const TAILWIND_SHADOWS: readonly Token[] = [
  { name: "--shadow-xs", value: "0 1px 2px 0 rgb(0 0 0 / 0.05)" }, // allow-raw-hex: Tailwind shadow data, not a style
  { name: "--shadow-sm", value: "0 1px 3px 0 rgb(0 0 0 / 0.1), 0 1px 2px -1px rgb(0 0 0 / 0.1)" }, // allow-raw-hex: Tailwind shadow data, not a style
  { name: "--shadow-md", value: "0 4px 6px -1px rgb(0 0 0 / 0.1), 0 2px 4px -2px rgb(0 0 0 / 0.1)" }, // allow-raw-hex: Tailwind shadow data, not a style
  { name: "--shadow-lg", value: "0 10px 15px -3px rgb(0 0 0 / 0.1), 0 4px 6px -4px rgb(0 0 0 / 0.1)" }, // allow-raw-hex: Tailwind shadow data, not a style
  { name: "--shadow-xl", value: "0 20px 25px -5px rgb(0 0 0 / 0.1), 0 8px 10px -6px rgb(0 0 0 / 0.1)" }, // allow-raw-hex: Tailwind shadow data, not a style
];

const edit = (prop: string, v: FieldValue, from: string | undefined): Edit => ({
  prop,
  value: cssOf(v),
  from: from ?? "",
  preview: previewOf(v),
  ...(!isMixed(v) && "token" in v ? { token: v.token.name } : {}),
});
const raw = (prop: string, value: string, from: string | undefined): Edit => ({ prop, value, from: from ?? "", preview: value });

const Glyph = ({ d }: { d: string }) => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);

type Direction = "grid" | "column" | "row";
const DIRECTIONS = [
  { id: "grid", label: "Grid", icon: <Glyph d="M2.5 2.5H7V7H2.5zM9 2.5h4.5V7H9zM2.5 9H7v4.5H2.5zM9 9h4.5v4.5H9z" /> },
  { id: "column", label: "Down", icon: <Glyph d="M8 3v10M4 9l4 4 4-4" /> },
  { id: "row", label: "Across", icon: <Glyph d="M3 8h10M9 4l4 4-4 4" /> },
] as const;
const CORNERS = [
  { id: "small", label: "Small" },
  { id: "medium", label: "Medium" },
  { id: "large", label: "Large" },
  { id: "full", label: "Full" },
] as const;
const WEIGHTS = [
  { id: "400", label: "Regular" },
  { id: "500", label: "Medium" },
  { id: "600", label: "Semi" },
  { id: "700", label: "Bold" },
] as const;
const MODES: ReadonlyArray<{ id: SizeMode; label: string; css: string | null }> = [
  { id: "hug", label: "Hug", css: "fit-content" },
  { id: "fill", label: "Fill", css: "100%" },
  { id: "fixed", label: "Fixed", css: null },
];

/** The value every element agrees on; null when they differ. */
function agreed<T>(all: readonly Styles[], read: (s: Styles) => T): T | null {
  const first = read(all[0] ?? {});
  const key = JSON.stringify(first);
  return all.every((s) => JSON.stringify(read(s)) === key) ? first : null;
}

const directionOf = (s: Styles): Direction | null =>
  /grid/.test(s.display ?? "") ? "grid" : /flex/.test(s.display ?? "") ? (/^column/.test(s["flex-direction"] ?? "") ? "column" : "row") : null;

/** Padding left and right (or top and bottom) as one field; Mixed when the two sides differ. */
const PAIR = { x: ["left", "right"], y: ["top", "bottom"] } as const;

/** Elements that are words and nothing else. */
const PLAIN_TEXT = /^(h[1-6]|p|span|em|strong|b|i|small|label|blockquote|figcaption|cite|time|a|li|dt|dd)$/i;

function Section({ title, action, children, testId }: { title: string; action?: ReactNode; children?: ReactNode; testId?: string }) {
  return (
    <div className="v-sec" data-testid={testId}>
      <span className="v-sh">
        {title}
        {action}
      </span>
      {children}
    </div>
  );
}

/** A section's + (add it) or − (take it away). */
function Toggle({ on, what, onClick }: { on: boolean; what: string; onClick: () => void }) {
  const label = `${on ? "Remove" : "Add"} ${what.toLowerCase()}`;
  return (
    <button
      type="button"
      className="n ed-plus"
      aria-label={label}
      {...tip(label)}
      data-testid={`editor-design-${what.toLowerCase()}-${on ? "remove" : "add"}`}
      onClick={onClick}
    >
      <Glyph d={on ? "M3 8h10" : "M8 3v10M3 8h10"} />
    </button>
  );
}

const ROWS = ["Top", "Middle", "Bottom"] as const;
const COLUMNS = ["left", "centre", "right"] as const;

const placeName = (at: { x: number; y: number } | null) => (at ? `${ROWS[at.y]} ${COLUMNS[at.x]}` : "Spread");

/** Where things sit in the box: nine places, picked with a click or the arrow keys. */
function PlacePad({ at, onPick }: { at: { x: number; y: number } | null; onPick: (x: number, y: number) => void }) {
  const root = useRef<HTMLDivElement>(null);
  return (
    <div
      ref={root}
      className="ed-place"
      role="radiogroup"
      aria-label="Place"
      data-testid="editor-design-place"
      onKeyDown={(e) => {
        const dx = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
        const dy = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
        if (!dx && !dy) return;
        e.preventDefault();
        const x = Math.min(2, Math.max(0, (at?.x ?? 0) + dx));
        const y = Math.min(2, Math.max(0, (at?.y ?? 0) + dy));
        onPick(x, y);
        root.current?.querySelectorAll("button")[y * 3 + x]?.focus();
      }}
    >
      {ROWS.flatMap((row, y) =>
        COLUMNS.map((column, x) => {
          const on = at?.x === x && at.y === y;
          return (
            <button
              key={`${x}${y}`}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={`${row} ${column}`}
              tabIndex={on || (!at && x + y === 0) ? 0 : -1}
              onClick={() => onPick(x, y)}
            />
          );
        }),
      )}
    </div>
  );
}

export function DesignSections({
  frame,
  els,
  onlyHere = false,
  children,
  scopeChip,
}: {
  frame: Frame | null;
  els: readonly ElementRef[];
  /** A component's edit changes the picked use of it, not the component. */
  onlyHere?: boolean;
  /** What a component adds at the top of More (its props and slots). */
  children?: ReactNode;
  scopeChip?: ReactNode;
}) {
  const commands = useCommands();
  const [listed, reloadTokens] = useTokens();
  const tokens = useMemo(() => resolveTokens(listed ?? NO_TOKENS), [listed]);
  const tokenPreview = useLiveTokenPreview();
  const clip = useInspector((s) => s.clip);
  const more = useInspector((s) => s.more);
  const inspector = useInspectorApi();
  const target = useDesignTarget(frame, els, !onlyHere);
  // What was written since the values were last read, by place and property: a change that follows at once starts from it.
  const written = useRef(new Map<string, { from: string | undefined; now: string }>());
  useEffect(() => written.current.clear(), [target.styles]);
  const scope = useWriteScope(frame);
  const plain = scope.states.length === 1 && scope.states[0] === "";
  const [picking, setPicking] = useState<string | null>(null);
  const pickPresence = usePresence(picking);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(null), 2400);
    return () => clearTimeout(t);
  }, [note]);
  const anchors = useRef(new Map<string, HTMLElement>());
  const overlayStore = useContext(OverlayContext);
  const space = tokensOf("space", tokens);
  const colour = tokensOf("colour", tokens);
  const radius = named(tokens, /radius|rounded|corner/i, true);
  const type = named(tokens, /(^|-)(text|font-size|fs|type)(-|$)/i, true).filter((t) => !colour.includes(t));
  const ownShadows = named(tokens, /shadow|elevation|(^|-)sh-/i, false);
  // Tailwind 3 has no shadow-xs; only 4 has radius-xs.
  const shadow = ownShadows.length || !scope.tailwind ? ownShadows : TAILWIND_SHADOWS.slice(tokens.some((t) => t.name === "--radius-xs") ? 0 : 1);
  const weights = named(tokens, /weight/i, false);
  const all = target.styles;
  // While the values and the tokens are read, rows breathe where the sections will be: a press before the tokens are in
  // would write a raw value where the project has a name for it.
  if (!all || !listed)
    return (
      <div className="ed-insp-skel" data-testid="editor-design-loading" role="status" aria-label={`Reading ${els[0]?.name ?? "the styles"}`}>
        {[0, 1, 2, 3].map((i) => (
          <span key={i} className="r" />
        ))}
      </div>
    );
  const first = all[0] ?? {};

  const pad = (side: "x" | "y"): FieldSpec => ({
    id: `pad-${side}`,
    label: side.toUpperCase(),
    name: `Padding ${side.toUpperCase()}`,
    kind: "space",
    read: (s) => {
      const four = boxFour(s, "padding");
      const [a, b] = PAIR[side];
      return four[a] === four[b] ? asField(four[a], space, "space") : MIXED;
    },
    change: (v, s) => {
      if (scope.tailwind) return { ...edit("padding", v, undefined), ...tailwindSides(s, "padding", side === "x" ? "inline" : "block", v) };
      const four = boxFour(s, "padding");
      const mine = PAIR[side] as readonly Side[];
      const code = SIDES.map((k) => cssOf(mine.includes(k) ? v : asField(four[k], space, "space")));
      const shown = SIDES.map((k) => (mine.includes(k) ? previewOf(v) : four[k]));
      const short = (p: string[]) => (p[0] === p[2] && p[1] === p[3] ? `${p[0]} ${p[1]}` : p.join(" "));
      return { ...edit("padding", v, boxFrom(s, "padding")), value: short(code), preview: short(shown) };
    },
  });
  const sideSpec = (box: Box, side: Side): FieldSpec => ({
    id: `${box === "padding" ? "pad" : "mar"}-${side[0]}`,
    label: side[0]!.toUpperCase(),
    name: `${box === "padding" ? "Padding" : "Margin"} ${side}`,
    kind: "space",
    read: (s) => asField(boxFour(s, box)[side], space, "space"),
    change: (v, s) => ({ ...edit(box, v, undefined), ...(scope.tailwind ? tailwindSides(s, box, side, v) : sideChange(s, box, side, v, space)) }),
  });
  const prop = (
    id: string,
    label: string,
    name: string,
    css: string,
    kind: FieldSpec["kind"],
    list: readonly Token[],
    own: Partial<FieldSpec> & { from?: string } = {},
  ): FieldSpec => ({
    id,
    label,
    name,
    kind,
    read: (s) => asField(s[own.from ?? css], list, kind),
    change: (v, s) => edit(css, v, s[own.from ?? css]),
    ...own,
  });

  // The media query and themes a CSS write goes under; left out, the element's own rule.
  const cssFields = scope.tailwind
    ? {}
    : {
        ...(scope.css.media ? { media: scope.css.media } : {}),
        ...(scope.css.themes.length === 1 && scope.css.themes[0] === "light" ? {} : { themes: scope.css.themes }),
      };
  const what =
    els.length > 1 ? `${els.length} elements` : `${els[0] ? calledOf(els[0]) : ""}${els[0]?.isComponent && els[0].usage && !onlyHere ? ", all uses" : ""}`;
  /** Writes what `build` says for each picked element, once per place in the code. `said` is how Your edits lists it. */
  const write = async (build: (s: Styles) => readonly Edit[], said: Said) => {
    if (!commands.writeStyle) return false;
    const at = target.mark();
    const done = new Set<string>();
    for (const [i, el] of els.entries()) {
      const here = onlyHere && el.isComponent && !!el.usage;
      const key = here ? `${el.src}|${el.usage}` : el.src;
      if (done.has(key)) continue;
      done.add(key);
      const edits = build(all[i] ?? {}).map((c) => {
        const last = written.current.get(`${key}|${c.prop}`);
        return last && last.from === c.from ? { ...c, was: c.from, from: last.now } : { ...c, was: c.from };
      });
      const fontSize = scope.tailwind ? undefined : all[i]?.["font-size"];
      const changes: DesignChange[] = edits
        .filter((c) => c.always || c.value !== c.from)
        .map(({ preview: _p, was: _w, always: _a, ...c }) => ({ ...c, ...(fontSize && c.prop !== "font-size" ? { fontSize } : {}) }));
      if (!changes.length) continue;
      const before = new Map(written.current);
      for (const c of edits) written.current.set(`${key}|${c.prop}`, { from: c.was, now: c.preview });
      const sent = commands.writeStyle({
        src: el.src,
        changes,
        title: editTitle(what, said.label, said.before ?? null, said.after ?? null),
        name: el.name,
        isComponent: el.isComponent,
        ...(el.usage ? { usage: el.usage } : {}),
        ...(el.isComponent ? { appliesTo: here ? ("one" as const) : ("component" as const) } : {}),
        ...(frame?.route ? { route: frame.route } : {}),
        ...(plain ? (frame ? { width: frame.w } : {}) : { states: scope.states }),
        ...cssFields,
      });
      let ok: unknown = false;
      try {
        ok = await sent;
      } finally {
        if (ok === false) written.current = before;
      }
      if (ok === false) return false;
    }
    target.refresh(at);
    target.settle();
    return true;
  };
  const show = (edits: readonly Edit[]) => target.preview(edits.map((c) => ({ prop: c.prop, value: c.preview })));
  /** A choice made with one click: on the page at once, then in the code; a failure puts the page back. */
  const apply = (build: (s: Styles) => readonly Edit[], said: Said) => {
    show(build(first));
    const fail = (e?: unknown) => {
      target.preview([]);
      setNote(unsaved(e));
    };
    void write(build, said).then((ok) => (ok ? undefined : fail()), fail);
  };

  const specs = new Map<string, { spec: FieldSpec; list: readonly Token[] }>();
  const field = (spec: FieldSpec, list: readonly Token[] = NO_TOKENS, lead?: ReactNode) => {
    const value = sharedStyles(all, spec.read);
    const isColour = spec.kind === "colour";
    specs.set(spec.id, { spec, list });
    return (
      <div
        className="ed-design-field"
        key={spec.id}
        ref={(el) => {
          if (el) anchors.current.set(spec.id, el);
          else anchors.current.delete(spec.id);
        }}
      >
        {isColour && !isMixed(value) && <span className="v-sw ed-design-sw" style={{ background: previewOf(value) }} aria-hidden="true" />}
        <Field
          label={spec.label}
          name={spec.name}
          value={value}
          tokens={list}
          testId={`editor-field-${spec.id}`}
          {...(spec.id === "shadow" ? { note: null } : isColour ? { note: isMixed(value) ? null : opacityText(previewOf(value)) } : {})}
          {...(lead ? { lead } : {})}
          narrow={NARROW.has(spec.id)}
          onPreview={(v) => show([spec.change(v, first)])}
          onRevert={() => target.preview([])}
          onCommit={commands.writeStyle ? (v) => write((s) => [spec.change(v, s)], says(spec, v)) : () => false}
          {...((spec.pick ?? list).length > 0 ? { onPick: () => setPicking(spec.id) } : {})}
        />
      </div>
    );
  };
  const says = (spec: FieldSpec, v: FieldValue): Said => ({ label: spec.name, before: valueText(sharedStyles(all, spec.read)), after: valueText(v) });
  const picked = (spec: FieldSpec, v: FieldValue) => {
    setPicking(null);
    anchors.current.get(spec.id)?.querySelector("input")?.focus();
    apply((s) => [spec.change(v, s)], says(spec, v));
  };
  /** The picker for the field it opened from (read after the fields above have registered); it stays for its exit. */
  const picker = () => {
    const open = pickPresence.shown ? specs.get(pickPresence.shown) : undefined;
    if (!open) return null;
    const value = sharedStyles(all, open.spec.read);
    // TK-2: a field on a token can change the token itself (every use), in the scope chip's mode, or just this element.
    const editing = open.spec.kind === "raw" ? null : tokenEditTarget(value, scope.theme);
    const setTokenValue = commands.panels?.setTokenValue;
    return (
      <TokenPicker
        closing={pickPresence.closing}
        anchor={anchors.current.get(open.spec.id) ?? null}
        name={open.spec.name}
        value={value}
        tokens={open.spec.pick ?? open.list}
        kind={open.spec.group ?? (open.spec.kind === "colour" ? "Color" : "Space")}
        swatches={open.spec.kind === "colour"}
        onPreview={(v) => {
          show([open.spec.change(v, first)]);
        }}
        onPick={(v) => picked(open.spec, v)}
        {...(editing && setTokenValue
          ? {
              edit: editing,
              onPreviewToken: (v: string | null) => {
                target.preview([]);
                tokenPreview(editing.token.name, v);
              },
              onEditToken: async (next: string) => {
                await setTokenValue(editing.token.name, next, editing.mode);
                const id = open.spec.id;
                setPicking(null);
                reloadTokens();
                anchors.current.get(id)?.querySelector("input")?.focus();
                // The app's CSS reloads with the new value; until then the frames keep the preview.
                setTimeout(() => {
                  tokenPreview(editing.token.name, null);
                  target.preview([]);
                  target.refresh();
                }, 600);
              },
            }
          : {})}
        {...(commands.panels?.addToken
          ? {
              onMake: async (name: string, value: string) => {
                const t = name.startsWith("--") ? name : `--${name}`;
                await commands.panels!.addToken!({ name: t, value });
                reloadTokens();
                picked(open.spec, { token: { name: t, value } });
              },
            }
          : {})}
        onClose={() => {
          const id = open.spec.id;
          setPicking(null);
          target.preview([]);
          if (editing) tokenPreview(editing.token.name, null);
          anchors.current.get(id)?.querySelector("input")?.focus();
        }}
      />
    );
  };

  // On plain text "Fill" reads as the text's own colour, so there it is called what it is.
  const plainText = els.every((e) => !e.isComponent && PLAIN_TEXT.test(e.name));
  const filled = all.every((s) => !/^(transparent|rgba\(0, 0, 0, 0\))?$/.test(s["background-color"] ?? ""));
  const fillName = plainText ? "Background" : "Fill";
  const fill = prop("fill", "", fillName, "background-color", "colour", colour);
  const ink = prop("text", "Color", "Text color", "color", "colour", colour);
  const size: FieldSpec = prop("size", "Size", "Font size", "font-size", "space", type, { group: "Type" });
  const line = prop("lh", "Line", "Line height", "line-height", "raw", NO_TOKENS, {
    change: (v, s) => edit("line-height", !isMixed(v) && "raw" in v && /^auto$/i.test(v.raw) ? { raw: "normal" } : v, s["line-height"]),
  });
  const corner = prop("radius", "Radius", "Radius", "border-radius", "space", radius, { from: "border-top-left-radius", group: "Radius" });
  const shade = prop("shadow", "", "Shadow", "box-shadow", "raw", NO_TOKENS, { pick: shadow, group: "Shadow", read: (s) => shadowField(s, shadow) });
  const strokeColour = prop("bc", "", "Stroke color", "border-color", "colour", colour, { from: "border-top-color", group: "Color" });
  const strokeWidth = prop("bw", "Width", "Stroke width", "border-width", "raw", NO_TOKENS, { from: "border-top-width" });
  const weight = prop("weight", "Weight", "Weight", "font-weight", "raw", NO_TOKENS);
  // A weight is a choice, not a field, but Copy style takes it along.
  specs.set("weight", { spec: weight, list: NO_TOKENS });

  // The browser's EyeDropper takes a colour from anywhere on screen; without it, from the element you click in the page.
  const eyedropper = typeof window !== "undefined" && ("EyeDropper" in window || !!frame?.src);
  const eyedrop = async (spec: FieldSpec) => {
    try {
      if ("EyeDropper" in window) {
        const Dropper = (window as unknown as { EyeDropper: new () => { open: () => Promise<{ sRGBHex: string }> } }).EyeDropper;
        const { sRGBHex } = await new Dropper().open();
        picked(spec, { raw: sRGBHex });
      } else if (frame) {
        const hex = await pickColourFromFrame(frame, overlayStore, "background");
        if (hex) picked(spec, { raw: hex });
      }
    } catch {
      /* Esc: nothing picked */
    }
  };
  // Copy style and Paste style: every value to the inspector's clipboard, then onto what is picked as one write.
  const copyStyle = () => {
    const values: Record<string, FieldValue> = {};
    for (const [id, { spec }] of specs) {
      const v = sharedStyles(all, spec.read);
      if (!isMixed(v) && (cssOf(v) ?? "") !== "") values[id] = v;
    }
    inspector.getState().setClip({ source: els[0]?.name ?? "element", values });
  };
  const pasteStyle = () => {
    if (!clip) return;
    const from = clip;
    apply(
      (s) => {
        const byProp = new Map<string, Edit>();
        for (const [id, v] of Object.entries(from.values)) {
          const spec = specs.get(id)?.spec;
          if (!spec || /^(pad|mar)-/.test(id)) continue;
          const c = spec.change(v, s);
          if (c.from !== "" && c.preview !== c.from) byProp.set(c.prop, c);
        }
        for (const box of ["padding", "margin"] as const) {
          const four = SIDES.map((k) => from.values[`${box === "padding" ? "pad" : "mar"}-${k[0]}`]);
          const was = boxFrom(s, box);
          if (!was || four.some((v) => !v || isMixed(v))) continue;
          const shown = four.map((v) => previewOf(v!)).join(" ");
          if (shown !== SIDES.map((k) => boxFour(s, box)[k]).join(" "))
            byProp.set(box, { prop: box, value: four.map((v) => cssOf(v!)).join(" "), from: was, preview: shown });
        }
        return [...byProp.values()];
      },
      { label: `Style of ${from.source}` },
    );
  };

  const sizeField = (side: "width" | "height") => {
    const mode = agreed(all, (s) => sizeMode(s, side));
    const label = side === "width" ? "Width" : "Height";
    return field(
      prop(side[0]!, side[0]!.toUpperCase(), label, side, "raw", NO_TOKENS, {
        change: (v, s) => raw(side, cssSize(s, side, cssOf(v)), cssSize(s, side, s[side])),
      }),
      NO_TOKENS,
      <select
        className="ed-size-mode"
        aria-label={`${label}: how it is sized`}
        data-testid={`editor-design-${side}-mode`}
        value={mode ?? ""}
        disabled={!commands.writeStyle}
        onChange={(e) => {
          const next = MODES.find((m) => m.id === e.target.value)!;
          const now = (s: Styles) => cssSize(s, side, s[side]);
          apply((s) => [{ ...raw(side, next.css ?? now(s), now(s)), ...(next.css ? {} : { always: true as const }) }], {
            label,
            before: labelOf(MODES, mode),
            after: next.label,
          });
        }}
      >
        {mode === null && <option value="">Mixed</option>}
        {MODES.map((m) => (
          <option key={m.id} value={m.id}>
            {m.label}
          </option>
        ))}
      </select>,
    );
  };
  const direction = agreed(all, directionOf);
  const setDirection = (d: Direction) =>
    apply(
      (s) => {
        const inline = /^inline/.test(s.display ?? "") ? "inline-" : "";
        const box = `${inline}${d === "grid" ? "grid" : "flex"}`;
        return [
          ...(s.display === box ? [] : [raw("display", box, s.display)]),
          ...(d === "grid" || (s["flex-direction"] ?? "row") === d ? [] : [raw("flex-direction", d, s["flex-direction"])]),
        ];
      },
      { label: "Direction", before: direction ? labelOf(DIRECTIONS, direction) : "None", after: labelOf(DIRECTIONS, d) },
    );
  const pickFont = (token: Token) => {
    const known = listed.some((t) => t.name === token.name);
    const was = agreed(all, (s) => s["font-family"] ?? "");
    const before = was === null ? "Mixed" : (fontTokens(tokens).find((t) => normStack(t.value) === normStack(was)) ?? { name: "", value: was });
    apply((s) => [edit("font-family", { token }, s["font-family"])], {
      label: "Font",
      before: typeof before === "string" ? before : fontName(before),
      after: fontName(token),
    });
    if (!known) reloadTokens();
  };
  const boxed = all.every((s) => /flex|grid/.test(s.display ?? ""));
  const flex = direction === "row" || direction === "column";
  const radii = cornerSteps(radius);
  const rounded = agreed(all, (s) => cornerOf(s["border-top-left-radius"], radii));
  const heavy = agreed(all, (s) => s["font-weight"] ?? "");
  const strokes = all.every(hasStroke);
  const shadows = all.every((s) => hasShadow(s["box-shadow"]));
  const lines = colour.find((t) => /(^|-)(border|line|stroke|divider)s?$/i.test(t.name));
  const softShadow: FieldValue = shadow[0] ? { token: shadow.find((t) => t.name === "--shadow-sm") ?? shadow[0] } : { raw: TAILWIND_SHADOWS[1]!.value };
  const words = !els.every((e) => !e.isComponent && /^(img|svg|video|canvas|hr|picture)$/i.test(e.name));
  const one = els.length === 1 ? els[0]! : null;
  return (
    <>
      {note && (
        <p className="ed-f-note ed-design-note" role="status" data-testid="editor-design-note">
          {note}
        </p>
      )}
      {one && <ImageRow el={one} onDone={target.refresh} />}
      <Section title="Layout">
        <Seg
          label="Direction"
          testId="editor-design-direction"
          options={DIRECTIONS}
          value={direction}
          onChange={setDirection}
          disabled={!commands.writeStyle}
        />
        <div className="v-g2">
          {sizeField("width")}
          {sizeField("height")}
        </div>
        <div className={flex ? "ed-place-row" : undefined}>
          {flex && (
            <PlacePad
              at={agreed(all, placeOf)}
              onPick={(x, y) =>
                apply(
                  (s) => {
                    const to = placeCss(s["flex-direction"], x, y);
                    return [raw("justify-content", to.justify, s["justify-content"]), raw("align-items", to.align, s["align-items"])];
                  },
                  { label: "Place", before: placeName(agreed(all, placeOf)), after: placeName({ x, y }) },
                )
              }
            />
          )}
          <div className="ed-g1">
            {boxed && field(prop("gap", "Gap", "Gap", "gap", "space", space), space)}
            <div className="v-g2">
              {field(pad("x"), space)}
              {field(pad("y"), space)}
            </div>
          </div>
        </div>
      </Section>
      <Section title="Corners">
        <Seg
          label="Corners"
          testId="editor-design-corners"
          options={CORNERS}
          value={rounded}
          onChange={(c) =>
            apply((s) => [corner.change(radii[c], s)], {
              label: "Corners",
              before: rounded ? labelOf(CORNERS, rounded) : valueText(sharedStyles(all, corner.read)),
              after: labelOf(CORNERS, c),
            })
          }
          disabled={!commands.writeStyle}
        />
      </Section>
      {words && (
        <Section title="Text">
          <FontRow stack={agreed(all, (s) => s["font-family"] ?? "")} tokens={tokens} onPick={commands.writeStyle ? pickFont : undefined} />
          <Seg
            label="Weight"
            testId="editor-design-weight"
            options={WEIGHTS}
            value={WEIGHTS.find((w) => w.id === heavy)?.id ?? null}
            onChange={(w) => {
              const token = weights.find((t) => t.value.trim() === w);
              apply((s) => [weight.change(token ? { token } : { raw: w }, s)], {
                label: "Weight",
                before: WEIGHTS.find((x) => x.id === heavy)?.label ?? (heavy || "Mixed"),
                after: labelOf(WEIGHTS, w),
              });
            }}
            disabled={!commands.writeStyle}
          />
          <div className="v-g2">
            {field(size, type)}
            {field(line)}
          </div>
          {plainText && (
            <Swatches
              label="Text colors"
              testId="editor-design-text-swatches"
              colours={colour}
              value={sharedStyles(all, ink.read)}
              onPick={(token) => apply((s) => [ink.change({ token }, s)], says(ink, { token }))}
            />
          )}
          {field(ink, colour)}
        </Section>
      )}
      <Section title={fillName}>
        {(!plainText || filled) && (
          <Swatches
            label="Fill colors"
            testId="editor-design-swatches"
            colours={colour}
            value={sharedStyles(all, fill.read)}
            onPick={(token) => apply((s) => [fill.change({ token }, s)], says(fill, { token }))}
          />
        )}
        {field(fill, colour)}
      </Section>
      <Section
        title="Stroke"
        action={
          commands.writeStyle && (
            <Toggle
              on={strokes}
              what="Stroke"
              onClick={() =>
                apply(
                  (s) =>
                    strokes
                      ? [raw("border-width", "0px", s["border-top-width"])]
                      : [
                          raw("border-width", "1px", s["border-top-width"]),
                          raw("border-style", "solid", s["border-top-style"]),
                          strokeColour.change(lines ? { token: lines } : { raw: "currentColor" }, s),
                        ],
                  strokes
                    ? { label: "Stroke", before: valueText(sharedStyles(all, strokeWidth.read)), after: "none" }
                    : { label: "Stroke", before: "none", after: "1" },
                )
              }
            />
          )
        }
      >
        {strokes && field(strokeColour, colour)}
        {strokes && <div className="v-g2">{field(strokeWidth)}</div>}
      </Section>
      <Section
        title="Shadow"
        action={
          commands.writeStyle && (
            <Toggle
              on={shadows}
              what="Shadow"
              onClick={() => {
                const next: FieldValue = shadows ? { raw: "none" } : softShadow;
                apply((s) => [edit("box-shadow", next, s["box-shadow"])], says(shade, next));
              }}
            />
          )
        }
      >
        {shadows && field(shade)}
      </Section>
      {one && <MotionSection el={one} frame={frame} target={target} onlyHere={!!onlyHere} what={what} />}
      <details className="ed-more" open={more} onToggle={(e) => inspector.getState().setMore(e.currentTarget.open)} data-testid="editor-design-more">
        <summary>More</summary>
        {more && (
          <>
            {one && <TextSection el={one} frame={frame} onDone={target.refresh} />}
            {children}
            <Section title="Padding" testId="editor-design-padding-sides">
              <div className="v-g2">{SIDES.map((k) => field(sideSpec("padding", k), space))}</div>
            </Section>
            <Section title="Margin">
              <div className="v-g2">{SIDES.map((k) => field(sideSpec("margin", k), space))}</div>
            </Section>
            {boxed && (
              <Section title="Things inside">
                <div className="v-g2">
                  {field(prop("justify", "Along", "Along the box", "justify-content", "raw", NO_TOKENS))}
                  {field(prop("align", "Across", "Across the box", "align-items", "raw", NO_TOKENS))}
                </div>
              </Section>
            )}
            {words && (
              <Section title="Words">
                <div className="v-g2">
                  {field(prop("text-align", "Align", "Text align", "text-align", "raw", NO_TOKENS))}
                  {field(prop("case", "Case", "Case", "text-transform", "raw", NO_TOKENS))}
                </div>
              </Section>
            )}
            <Section title="Effects">
              <div className="v-g2">
                {field(corner, radius)}
                {field(prop("opacity", "Opacity", "Opacity", "opacity", "raw", NO_TOKENS))}
                {field(prop("blur", "Blur", "Blur", "filter", "raw", NO_TOKENS))}
                {field(prop("bs", "Stroke", "Stroke style", "border-style", "raw", NO_TOKENS, { from: "border-top-style" }))}
              </div>
            </Section>
            {one && <AccessibilitySection el={one} frame={frame} a11y={target.a11y} onDone={target.refresh} />}
            {one && <SwapSection el={one} frame={frame} onDone={target.refresh} />}
            <div className="v-sec ed-insp-actions" data-testid="editor-design-clip">
              {eyedropper && (
                <button type="button" className="ip-kit-btn ip-kit-btn--sm" data-testid="editor-design-eyedropper" onClick={() => void eyedrop(fill)}>
                  Pick a fill from the screen
                </button>
              )}
              <button type="button" className="ip-kit-btn ip-kit-btn--sm" data-testid="editor-style-copy" onClick={copyStyle}>
                Copy style
              </button>
              <button
                type="button"
                className="ip-kit-btn ip-kit-btn--sm"
                disabled={!clip || !commands.writeStyle}
                title={clip ? `Paste the style of ${clip.source}` : "Copy a style first"}
                data-testid="editor-style-paste"
                onClick={pasteStyle}
              >
                Paste style
              </button>
            </div>
            {one && <ElementActions el={one} frame={frame} onDone={target.refresh} />}
            {scopeChip}
          </>
        )}
      </details>
      {picker()}
    </>
  );
}

/** A shadow as its token when it is one, else the code's own words. */
function shadowField(s: Styles, tokens: readonly Token[]): FieldValue {
  const v = s["box-shadow"] ?? "";
  const token = tokens.find((t) => shadowKey(t.value) === shadowKey(v));
  return token ? { token } : { raw: v };
}

/** A shadow as the numbers in it, the parts you can't see left out: how the browser's words and the code's compare. */
const shadowKey = (v: string) =>
  v
    .split(/,(?![^(]*\))/)
    .filter((part) => !/rgba\(0, 0, 0, 0\)/.test(part))
    .map((part) => {
      const paint = /(?:rgba?|hsla?|oklch)\([^)]*\)|#[0-9a-f]+/i.exec(part)?.[0] ?? "";
      const sizes = part.replace(paint, "").match(/-?[\d.]+/g) ?? [];
      return [...(hexOf(paint) ?? paint).matchAll(/[\d.]+|#\w+/g)]
        .map(String)
        .concat([...sizes, "0", "0", "0"].slice(0, 4).map((n) => String(Number(n))))
        .join(" ");
    })
    .join();

/** The project's colours to click, the one in use ringed. */
function Swatches({
  label: name,
  testId,
  colours,
  value,
  onPick,
}: {
  label: string;
  testId: string;
  colours: readonly Token[];
  value: FieldValue;
  onPick: (t: Token) => void;
}) {
  const current = isMixed(value) ? null : normColour(previewOf(value));
  const list = useMemo(() => {
    const seen = new Set<string>();
    const unique = [...colours]
      .sort((a, b) => (b.uses ?? 0) - (a.uses ?? 0))
      .filter((t) => {
        const c = normColour(t.value);
        return seen.has(c) ? false : (seen.add(c), true);
      });
    const shown = unique.slice(0, SWATCHES);
    const mine = unique.find((t) => normColour(t.value) === current);
    if (mine && !shown.includes(mine)) shown[shown.length - 1] = mine;
    return shown;
  }, [colours, current]);
  if (!list.length) return null;
  return (
    <div className="ed-fills" role="group" aria-label={name} data-testid={testId}>
      {list.map((t) => {
        const label = shortName(t.name);
        const on = normColour(t.value) === current;
        return (
          <button
            key={t.name}
            type="button"
            aria-label={label}
            {...tip(label)}
            aria-pressed={on}
            style={{ background: t.value }}
            onClick={() => !on && onPick(t)}
          />
        );
      })}
    </div>
  );
}
