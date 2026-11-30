/**
 * The Design tab's first sections (#547, master doc › E09 Inspector): IN-6 Layout, IN-7 Spacing and IN-9 Colour, each
 * made of IN-13 fields fed by the selected elements' computed values (./designModel.ts) and the project's tokens. Every
 * field previews on the frame as it changes (`inspa:style-preview`) and writes through the host's `writeStyle`; a
 * write that fails springs the field back. Several things selected (IN-15): a value they share, "Mixed" for the rest,
 * and an edit writes to every one. Part 2 adds IN-8 Type, IN-10 Border, radius and effects (folded until used), and
 * IN-14 the token picker (./TokenPicker.tsx) on every field that has tokens: ⌥-click the field, or double-click its
 * token. An off-token value names its nearest token under the field, and Match writes it (IN-9). There is no Simple depth here (Decisions 29 Nov, Files, not modes): every section shows in full.
 * IN-7 Spacing shows padding as X and Y, or its four sides from the header's "4 sides" (the board gives ⌥-click to the
 * token picker as well; the picker keeps it). Uneven padding always shows its four sides, so X and Y never flatten it.
 * Margin sits under its own fold (discouraged, the board says), open by itself when a side is set.
 *
 * IN-4 Applies to sits above these sections, in Inspector.tsx. Writes go to the scope chip's size and theme
 * (./writeScope.ts): in a Tailwind project the class gets `md:` / `md:max-lg:` / `dark:`. Still to come (#547): IN-5
 * Props, and CSS media queries (the direct CSS write can only change the element's own rule today).
 */
import { useContext, useEffect, useRef, useState } from "react";
import type { Frame } from "../doc.js";
import { pickColourFromFrame } from "../overlay/eyedrop.js";
import { OverlayContext, type ElementRef } from "../overlay/selection.js";
import { useCommands } from "../stores.js";
import type { DesignChange } from "./commands.js";
import {
  asField,
  boxFour,
  boxSides,
  boxUsed,
  cssOf,
  paddingFrom,
  previewOf,
  sharedStyles,
  sideChange,
  SIDES,
  tokensOf,
  uneven,
  useDesignTarget,
  type Box,
  type Side,
} from "./designModel.js";
import type { AppliesTo } from "./appliesToModel.js";
import { ImageSection, SwapSection, TextSection } from "./Structure.js";
import { AccessibilitySection, ElementActions } from "./Actions.js";
import { Field } from "./Field.js";
import { isMixed, parseLength, type FieldValue, type Token } from "./fieldModel.js";
import { TokenPicker } from "./TokenPicker.js";
import { useInspector, useInspectorApi } from "./store.js";
import { useWriteScope } from "./writeScope.js";

const NO_TOKENS: readonly Token[] = [];

/** The project's tokens, once per inspector (the host reads `/api/tokens`). */
function useTokens(): [readonly Token[], () => void] {
  const commands = useCommands();
  const [tokens, setTokens] = useState<readonly Token[]>(NO_TOKENS);
  const [rev, setRev] = useState(0);
  useEffect(() => {
    let live = true;
    commands.getTokens?.().then(
      (t) => live && setTokens(t),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [commands, rev]);
  return [tokens, () => setRev((n) => n + 1)];
}

type Styles = Record<string, string>;

interface FieldSpec {
  id: string;
  label: string;
  name: string;
  kind: "space" | "colour" | "raw";
  read: (s: Styles) => FieldValue;
  /** The CSS change for a new value of this field, given one element's styles. */
  change: (v: FieldValue, s: Styles) => { prop: string; value: string; from: string; preview: string };
  swatch?: boolean;
  /** The tokens the picker lists, when they differ from the field's own (shadows: the field doesn't step them). */
  pick?: readonly Token[];
  /** The picker's group for a token with none ("Colour", "Space"). */
  group?: string;
}

/** The tokens whose name matches `re`, with a size when `sized`. */
const named = (tokens: readonly Token[], re: RegExp, sized: boolean) => tokens.filter((t) => re.test(t.name) && (!sized || parseLength(t.value) !== null));

const NOTE = "Couldn't save that. It's back as it was.";

export function DesignSections({ frame, els, appliesTo }: { frame: Frame | null; els: readonly ElementRef[]; appliesTo?: AppliesTo }) {
  const commands = useCommands();
  const [tokens, reloadTokens] = useTokens();
  const clip = useInspector((s) => s.clip);
  const inspector = useInspectorApi();
  const target = useDesignTarget(frame, els);
  // IN-3: the scope chip's size and theme; the plain class (all sizes, light) sends no variants.
  const scope = useWriteScope(frame);
  const plain = scope.states.length === 1 && scope.states[0] === "";
  const [picking, setPicking] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  // IN-10 folded until used: null follows the styles; a click on the header decides.
  const [fold, setFold] = useState<boolean | null>(null);
  // IN-7: four sides instead of X and Y (null follows the styles: uneven padding shows its four sides, so X and Y never
  // flatten it), and margin under its own fold (null: open when a side is set).
  const [four, setFour] = useState<boolean | null>(null);
  const [marginFold, setMarginFold] = useState<boolean | null>(null);
  const anchors = useRef(new Map<string, HTMLElement>());
  const space = tokensOf("space", tokens);
  const colour = tokensOf("colour", tokens);
  const radius = named(tokens, /radius|rounded|corner/i, true);
  const type = named(tokens, /(^|-)(text|font-size|fs|type)(-|$)/i, true).filter((t) => !colour.includes(t));
  const shadow = named(tokens, /shadow|elevation|(^|-)sh-/i, false);
  const all = target.styles;
  if (!all)
    return (
      <p className="ed-insp-note" data-testid="editor-design-loading">
        Reading the styles…
      </p>
    );

  const pad = (side: "x" | "y"): FieldSpec => ({
    id: `pad-${side}`,
    label: side.toUpperCase(),
    name: `Padding ${side.toUpperCase()}`,
    kind: "space",
    read: (s) => asField(boxSides(s)[side], space, "space"),
    change: (v, s) => {
      const b = boxSides(s);
      const y = side === "y" ? cssOf(v) : cssOfComputed(b.y, space);
      const x = side === "x" ? cssOf(v) : cssOfComputed(b.x, space);
      const py = side === "y" ? previewOf(v) : b.y;
      const px = side === "x" ? previewOf(v) : b.x;
      return { prop: "padding", value: `${y} ${x}`, from: paddingFrom(s), preview: `${py} ${px}` };
    },
  });
  const sideSpec = (box: Box, side: Side): FieldSpec => ({
    id: `${box === "padding" ? "pad" : "mar"}-${side[0]}`,
    label: side[0]!.toUpperCase(),
    name: `${box === "padding" ? "Padding" : "Margin"} ${side}`,
    kind: "space",
    read: (s) => asField(boxFour(s, box)[side], space, "space"),
    change: (v, s) => sideChange(s, box, side, v, space),
  });
  const simpleProp = (
    id: string,
    label: string,
    name: string,
    prop: string,
    kind: FieldSpec["kind"],
    list: readonly Token[],
    swatch = false,
    read = prop,
  ): FieldSpec => ({
    id,
    label,
    name,
    kind,
    swatch,
    read: (s) => asField(s[read], list, kind),
    change: (v, s) => ({ prop, value: cssOf(v), from: s[read] ?? "", preview: previewOf(v) }),
  });

  // IN-3 in a CSS project: the media query, and the themes unless it's light alone (the element's own rule). Only when
  // the chip reads the project as CSS: an unknown Styling fact reads as Tailwind here, and its chip's default size must
  // not turn into a media query on the host's CSS write.
  const cssFields = scope.tailwind
    ? {}
    : {
        ...(scope.css.media ? { media: scope.css.media } : {}),
        ...(scope.css.themes.length === 1 && scope.css.themes[0] === "light" ? {} : { themes: scope.css.themes }),
      };
  const write = async (spec: FieldSpec, v: FieldValue) => {
    if (!commands.writeStyle) return false;
    const bySrc = new Map<string, { change: DesignChange; el: ElementRef }>();
    els.forEach((e, i) => {
      // An instance's edit is at its call site, so two instances of one component are two writes.
      const key = appliesTo === "component" || !appliesTo ? e.src : `${e.src}|${e.usage ?? ""}`;
      if (bySrc.has(key)) return;
      const c = spec.change(v, all[i] ?? {});
      bySrc.set(key, { el: e, change: { prop: c.prop, value: c.value, from: c.from, ...(!isMixed(v) && "token" in v ? { token: v.token.name } : {}) } });
    });
    for (const { change, el } of bySrc.values()) {
      const ok = await commands.writeStyle({
        src: el.src,
        changes: [change],
        name: el.name,
        isComponent: el.isComponent,
        ...(el.usage ? { usage: el.usage } : {}),
        ...(appliesTo ? { appliesTo } : {}),
        ...(frame?.route ? { route: frame.route } : {}),
        ...(plain ? {} : { states: scope.states }),
        ...cssFields,
      });
      if (ok === false) return false;
    }
    target.refresh();
    return true;
  };

  const specs = new Map<string, { spec: FieldSpec; list: readonly Token[] }>();
  const field = (spec: FieldSpec, list: readonly Token[]) => {
    const value = sharedStyles(all, spec.read);
    const swatch = spec.swatch && !isMixed(value) ? previewOf(value) : null;
    const pickable = (spec.pick ?? list).length > 0;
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
        {swatch !== null && <span className="v-sw ed-design-sw" style={{ background: swatch }} aria-hidden="true" />}
        <Field
          label={spec.label}
          name={spec.name}
          value={value}
          tokens={list}
          testId={`editor-field-${spec.id}`}
          onPreview={(v) => {
            const c = spec.change(v, all[0] ?? {});
            target.preview([{ prop: c.prop, value: c.preview }]);
          }}
          onRevert={() => target.preview([])}
          onCommit={commands.writeStyle ? (v) => write(spec, v) : () => false}
          {...(pickable ? { onPick: () => setPicking(spec.id) } : {})}
          {...(list.length ? { onMatch: (t: Token) => picked(spec, { token: t }) } : {})}
        />
        {notes[spec.id] && (
          <p className="ed-f-note" role="status" data-testid={`editor-field-${spec.id}-note`}>
            {notes[spec.id]}
          </p>
        )}
      </div>
    );
  };

  const fail = (id: string) => {
    target.preview([]);
    setNotes((n) => ({ ...n, [id]: NOTE }));
    setTimeout(() => setNotes(({ [id]: _gone, ...rest }) => rest), 2400);
  };
  /** The picker applies a value as the field would: preview at once, then the write; a failure puts the frame back. */
  const picked = (spec: FieldSpec, v: FieldValue) => {
    setPicking(null);
    const c = spec.change(v, all[0] ?? {});
    target.preview([{ prop: c.prop, value: c.preview }]);
    anchors.current.get(spec.id)?.querySelector("input")?.focus();
    void (commands.writeStyle ? write(spec, v) : Promise.resolve(false)).then(
      (ok) => (ok === false ? fail(spec.id) : undefined),
      () => fail(spec.id),
    );
  };

  const first = all[0] ?? {};
  const used = (s: Styles) =>
    (s["border-top-style"] ?? "none") !== "none" || !/^(0px)?$/.test(s["border-top-left-radius"] ?? "") || !/^(none)?$/.test(s["box-shadow"] ?? "");
  const borderOpen = fold ?? all.some(used);
  // Uneven padding always shows its four sides (no "X and Y" to go back to): an X or Y write would flatten it.
  const unevenPad = all.some((s) => uneven(s, "padding"));
  const fourOpen = unevenPad || (four ?? false);
  const marginOpen = marginFold ?? all.some((s) => boxUsed(s, "margin"));
  /** IN-14: the picker for the field it opened from (read after the fields above have registered). */
  const picker = () => {
    const open = picking ? specs.get(picking) : undefined;
    if (!open) return null;
    return (
      <TokenPicker
        anchor={anchors.current.get(open.spec.id) ?? null}
        name={open.spec.name}
        value={sharedStyles(all, open.spec.read)}
        tokens={open.spec.pick ?? open.list}
        kind={open.spec.group ?? (open.spec.kind === "colour" ? "Colour" : "Space")}
        swatches={open.spec.kind === "colour"}
        onPreview={(v) => {
          const c = open.spec.change(v, all[0] ?? {});
          target.preview([{ prop: c.prop, value: c.preview }]);
        }}
        onPick={(v) => picked(open.spec, v)}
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
          anchors.current.get(id)?.querySelector("input")?.focus();
        }}
      />
    );
  };

  const fillSpec = simpleProp("fill", "Fill", "Fill", "background-color", "colour", colour, true);
  // The browser's EyeDropper (Chromium): a colour from anywhere on screen, written raw (the picker can then make it a token).
  // Without it, the frame's own overlay picks (overlay/eyedrop.ts): the colour of the element you click in the page.
  const overlayStore = useContext(OverlayContext);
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
  // Copy style / Paste style: every field's value to the inspector's clipboard, then onto the selection as one write.
  const copyStyle = () => {
    const values: Record<string, FieldValue> = {};
    for (const [id, { spec }] of specs) {
      const v = sharedStyles(all, spec.read);
      if (!isMixed(v) && (cssOf(v) ?? "") !== "") values[id] = v;
    }
    inspector.getState().setClip({ source: els[0]?.name ?? "element", values });
  };
  const pasteStyle = async () => {
    if (!clip || !commands.writeStyle) return;
    const px = clip.values["pad-x"];
    const py = clip.values["pad-y"];
    const pad = px && py && !isMixed(px) && !isMixed(py) ? `${cssOf(py)} ${cssOf(px)}` : null;
    const seen = new Set<string>();
    for (const [i, e] of els.entries()) {
      if (seen.has(e.src)) continue;
      seen.add(e.src);
      const style = all[i] ?? {};
      // Each field's own change against this element (its `from` is the computed value the daemon checks it against).
      const byProp = new Map<string, DesignChange>();
      for (const [id, v] of Object.entries(clip.values)) {
        const hit = specs.get(id);
        if (!hit || id === "pad-x" || id === "pad-y") continue;
        const c = hit.spec.change(v, style);
        if (c.from !== "" && c.value !== c.from) byProp.set(c.prop, { prop: c.prop, value: c.value, from: c.from });
      }
      if (pad !== null && paddingFrom(style) !== "" && pad !== paddingFrom(style))
        byProp.set("padding", { prop: "padding", value: pad, from: paddingFrom(style) });
      const changes = [...byProp.values()];
      if (!changes.length) continue;
      const ok = await commands
        .writeStyle({
          src: e.src,
          changes,
          name: e.name,
          isComponent: e.isComponent,
          ...(e.usage ? { usage: e.usage } : {}),
          ...(appliesTo ? { appliesTo } : {}),
          ...(frame?.route ? { route: frame.route } : {}),
          ...(plain ? {} : { states: scope.states }),
          ...cssFields,
        })
        .catch(() => false);
      if (ok === false) return fail("pad-x");
    }
    target.refresh();
  };
  const styleClipRow = () => (
    <div className="v-sec ed-insp-actions" data-testid="editor-design-clip">
      <button type="button" className="ip-kit-btn ip-kit-btn--sm" data-testid="editor-style-copy" onClick={copyStyle}>
        Copy style
      </button>
      <button
        type="button"
        className="ip-kit-btn ip-kit-btn--sm"
        aria-disabled={clip ? undefined : true}
        title={clip ? `Paste the style of ${clip.source}` : "Copy a style first"}
        data-testid="editor-style-paste"
        onClick={() => void pasteStyle()}
      >
        Paste style
      </button>
    </div>
  );
  const sizes = [simpleProp("w", "W", "Width", "width", "raw", NO_TOKENS), simpleProp("h", "H", "Height", "height", "raw", NO_TOKENS)];
  const flex = /flex|grid/.test(first.display ?? "");
  return (
    <>
      {els.length === 1 && <TextSection el={els[0]!} frame={frame} onDone={target.refresh} />}
      <div className="v-sec" data-testid="editor-design-layout">
        <span className="v-sh">Layout</span>
        <div className="v-g2">{sizes.map((s) => field(s, NO_TOKENS))}</div>
        {flex && (
          <div className="v-g3">
            {[
              simpleProp("dir", "Dir", "Direction", "flex-direction", "raw", NO_TOKENS),
              simpleProp("align", "Al", "Align", "align-items", "raw", NO_TOKENS),
              simpleProp("justify", "Ju", "Justify", "justify-content", "raw", NO_TOKENS),
            ].map((s) => field(s, NO_TOKENS))}
          </div>
        )}
      </div>
      <div className="v-sec" data-testid="editor-design-spacing">
        <span className="v-sh">
          Spacing
          {!unevenPad && (
            <button type="button" className="n" aria-pressed={fourOpen} onClick={() => setFour(!fourOpen)} data-testid="editor-design-sides">
              {fourOpen ? "X and Y" : "4 sides"}
            </button>
          )}
        </span>
        {fourOpen ? (
          // Two to a row (T R, B L): four to a row cuts a token's name to "--spa".
          <div className="v-g2" data-testid="editor-design-padding-sides">
            {SIDES.map((k) => field(sideSpec("padding", k), space))}
          </div>
        ) : (
          <div className="v-g2">
            {field(pad("x"), space)}
            {field(pad("y"), space)}
          </div>
        )}
        {flex && <div className="v-g2">{field(simpleProp("gap", "Gap", "Gap", "gap", "space", space), space)}</div>}
      </div>
      <div className="v-sec" data-testid="editor-design-margin" data-open={marginOpen ? "" : undefined}>
        <button type="button" className="v-sh" aria-expanded={marginOpen} onClick={() => setMarginFold(!marginOpen)} data-testid="editor-design-margin-toggle">
          Margin
        </button>
        {marginOpen && <div className="v-g2">{SIDES.map((k) => field(sideSpec("margin", k), space))}</div>}
      </div>
      <div className="v-sec" data-testid="editor-design-type">
        <span className="v-sh">Type</span>
        <div className="v-g2">
          {field({ ...simpleProp("size", "Size", "Font size", "font-size", "space", type), group: "Type" }, type)}
          {field(simpleProp("lh", "LH", "Line height", "line-height", "raw", NO_TOKENS), NO_TOKENS)}
          {field(simpleProp("weight", "Wt", "Weight", "font-weight", "raw", NO_TOKENS), NO_TOKENS)}
          {field(simpleProp("case", "Case", "Case", "text-transform", "raw", NO_TOKENS), NO_TOKENS)}
          {field(simpleProp("align", "Align", "Text align", "text-align", "raw", NO_TOKENS), NO_TOKENS)}
        </div>
      </div>
      <div className="v-sec" data-testid="editor-design-colour">
        <span className="v-sh">
          Colour
          {eyedropper && (
            <button
              type="button"
              className="n"
              title="Pick a colour from the screen into Fill"
              data-testid="editor-design-eyedropper"
              onClick={() => void eyedrop(fillSpec)}
            >
              Pick
            </button>
          )}
        </span>
        <div className="v-g2">
          {field(fillSpec, colour)}
          {field(simpleProp("text", "Text", "Text colour", "color", "colour", colour, true), colour)}
        </div>
      </div>
      <div className="v-sec" data-testid="editor-design-border" data-open={borderOpen ? "" : undefined}>
        <button type="button" className="v-sh" aria-expanded={borderOpen} onClick={() => setFold(!borderOpen)} data-testid="editor-design-border-toggle">
          Border, radius, effects
        </button>
        {borderOpen && (
          <div className="v-g2">
            {field({ ...simpleProp("radius", "R", "Radius", "border-radius", "space", radius, false, "border-top-left-radius"), group: "Radius" }, radius)}
            {field({ ...simpleProp("shadow", "Sh", "Shadow", "box-shadow", "raw", NO_TOKENS), pick: shadow, group: "Shadow" }, NO_TOKENS)}
            {field(simpleProp("opacity", "Op", "Opacity", "opacity", "raw", NO_TOKENS), NO_TOKENS)}
            {field(simpleProp("blur", "Blur", "Blur", "filter", "raw", NO_TOKENS), NO_TOKENS)}
            {field(simpleProp("bw", "B", "Border width", "border-width", "raw", NO_TOKENS, false, "border-top-width"), NO_TOKENS)}
            {field(simpleProp("bs", "Style", "Border style", "border-style", "raw", NO_TOKENS, false, "border-top-style"), NO_TOKENS)}
            {field({ ...simpleProp("bc", "Col", "Border colour", "border-color", "colour", colour, true, "border-top-color"), group: "Colour" }, colour)}
          </div>
        )}
      </div>
      {els.length === 1 && <AccessibilitySection el={els[0]!} frame={frame} a11y={target.a11y} onDone={target.refresh} />}
      {els.length === 1 && <ImageSection el={els[0]!} onDone={target.refresh} />}
      {els.length === 1 && <SwapSection el={els[0]!} frame={frame} onDone={target.refresh} />}
      {styleClipRow()}
      {els.length === 1 && <ElementActions el={els[0]!} frame={frame} onDone={target.refresh} />}
      {picker()}
    </>
  );
}

/** A computed side as CSS for a write: the token it is, else the value. */
function cssOfComputed(v: string, space: readonly Token[]): string {
  return cssOf(asField(v, space, "space"));
}
