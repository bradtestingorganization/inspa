/**
 * The Design tab's first sections (#547, master doc › E09 Inspector): IN-6 Layout, IN-7 Spacing and IN-9 Colour, each
 * made of IN-13 fields fed by the selected elements' computed values (./designModel.ts) and the project's tokens. Every
 * field previews on the frame as it changes (`inspa:style-preview`) and writes through the host's `writeStyle`; a
 * write that fails springs the field back. Several things selected (IN-15): a value they share, "Mixed" for the rest,
 * and an edit writes to every one. Simple: Layout shows the size only, Spacing Tight / Normal / Roomy, Colour swatches.
 *
 * Still to come (#547): IN-4 Applies to, IN-5 Props, IN-8 Type, IN-10 Border, IN-14 the token picker, and the scope
 * chip's prefixes on writes (./write.ts has them).
 */
import { useEffect, useState } from "react";
import type { Frame } from "../doc.js";
import type { ElementRef } from "../overlay/selection.js";
import { useCommands } from "../stores.js";
import type { DesignChange } from "./commands.js";
import { asField, boxSides, cssOf, paddingFrom, previewOf, sharedStyles, tokensOf, useDesignTarget } from "./designModel.js";
import { Field } from "./Field.js";
import { fieldText, isMixed, MIXED, scaleOf, type FieldValue, type Token } from "./fieldModel.js";

const NO_TOKENS: readonly Token[] = [];

/** The project's tokens, once per inspector (the host reads `/api/tokens`). */
function useTokens(): readonly Token[] {
  const commands = useCommands();
  const [tokens, setTokens] = useState<readonly Token[]>(NO_TOKENS);
  useEffect(() => {
    let live = true;
    commands.getTokens?.().then(
      (t) => live && setTokens(t),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [commands]);
  return tokens;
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
}

export function DesignSections({ frame, els, simple }: { frame: Frame | null; els: readonly ElementRef[]; simple: boolean }) {
  const commands = useCommands();
  const tokens = useTokens();
  const target = useDesignTarget(frame, els);
  const space = tokensOf("space", tokens);
  const colour = tokensOf("colour", tokens);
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
  const simpleProp = (id: string, label: string, name: string, prop: string, kind: FieldSpec["kind"], list: readonly Token[], swatch = false): FieldSpec => ({
    id,
    label,
    name,
    kind,
    swatch,
    read: (s) => asField(s[prop], list, kind),
    change: (v, s) => ({ prop, value: cssOf(v), from: s[prop] ?? "", preview: previewOf(v) }),
  });

  const write = async (spec: FieldSpec, v: FieldValue) => {
    if (!commands.writeStyle) return false;
    const bySrc = new Map<string, { change: DesignChange }>();
    els.forEach((e, i) => {
      if (bySrc.has(e.src)) return;
      const c = spec.change(v, all[i] ?? {});
      bySrc.set(e.src, { change: { prop: c.prop, value: c.value, from: c.from, ...(!isMixed(v) && "token" in v ? { token: v.token.name } : {}) } });
    });
    for (const [src, { change }] of bySrc) {
      const ok = await commands.writeStyle({ src, changes: [change], ...(frame?.route ? { route: frame.route } : {}) });
      if (ok === false) return false;
    }
    target.refresh();
    return true;
  };

  const field = (spec: FieldSpec, list: readonly Token[]) => {
    const value = sharedStyles(all, spec.read);
    const swatch = spec.swatch && !isMixed(value) ? previewOf(value) : null;
    return (
      <div className="ed-design-field" key={spec.id}>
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
        />
      </div>
    );
  };

  const first = all[0] ?? {};
  const sizes = [simpleProp("w", "W", "Width", "width", "raw", NO_TOKENS), simpleProp("h", "H", "Height", "height", "raw", NO_TOKENS)];
  const flex = /flex|grid/.test(first.display ?? "");
  return (
    <>
      <div className="v-sec" data-testid="editor-design-layout">
        <span className="v-sh">Layout</span>
        <div className="v-g2">{sizes.map((s) => field(s, NO_TOKENS))}</div>
        {!simple && flex && (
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
        <span className="v-sh">Spacing</span>
        {simple ? (
          <SpacingPreset value={sharedStyles(all, pad("x").read)} space={space} onPick={(v) => void write(pad("x"), v)} />
        ) : (
          <div className="v-g2">
            {field(pad("x"), space)}
            {field(pad("y"), space)}
            {flex && field(simpleProp("gap", "Gap", "Gap", "gap", "space", space), space)}
          </div>
        )}
      </div>
      <div className="v-sec" data-testid="editor-design-colour">
        <span className="v-sh">Colour</span>
        <div className="v-g2">
          {field(simpleProp("fill", "Fill", "Fill", "background-color", "colour", colour, true), colour)}
          {field(simpleProp("text", "Text", "Text colour", "color", "colour", colour, true), colour)}
        </div>
      </div>
    </>
  );
}

/** A computed side as CSS for a write: the token it is, else the value. */
function cssOfComputed(v: string, space: readonly Token[]): string {
  return cssOf(asField(v, space, "space"));
}

/** IN-7 Simple: Tight, Normal, Roomy, the space scale's low, middle and high steps. */
function SpacingPreset({ value, space, onPick }: { value: FieldValue; space: readonly Token[]; onPick: (v: FieldValue) => void }) {
  const scale = scaleOf(space);
  if (scale.length < 3) return null;
  const steps: Array<[string, Token]> = [
    ["Tight", scale[0]!],
    ["Normal", scale[Math.floor((scale.length - 1) / 2)]!],
    ["Roomy", scale[scale.length - 1]!],
  ];
  const at = value === MIXED ? null : fieldText(value);
  return (
    <div className="v-iseg" role="radiogroup" aria-label="Spacing" data-testid="editor-spacing-preset">
      {steps.map(([label, t]) => (
        <button
          key={label}
          type="button"
          role="radio"
          aria-checked={at === t.name}
          onClick={() => onPick({ token: space.find((s) => s.name === t.name) ?? t })}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
