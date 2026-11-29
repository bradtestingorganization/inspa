// Scratch change to measure affected-only e2e for #322 (PR #345); never merged.
import { useState } from "react";
import { boxChange, boxModel, setSide, SIDES, stepSide, type BoxProp, type Side, type SideLabel } from "./boxSpacing.js";
import { InkSelect, TokenValue, tokenItems } from "./InkSelect.js";
import { tokensFor } from "./inspectorModel.js";
import type { StyleChange } from "./protocol.js";
import { tokenReference, type Token } from "./tokens.js";

export interface BoxModelProps {
  /** Computed values for the selection (padding, margin, border, width, height), or null before they arrive. */
  computed: Record<string, string> | null;
  /** The pending padding / margin changes for the selection (same entries the Padding and Margin fields edit). */
  padding?: StyleChange;
  margin?: StyleChange;
  tokens: Token[];
  disabled?: boolean;
  /** Set (or, with null, drop) the pending change to `padding` or `margin`. */
  onSet: (prop: BoxProp, change: StyleChange | null) => void;
}

const CAP: Record<BoxProp, string> = { padding: "Padding", margin: "Margin" };

/**
 * Box-model diagram (#311): margin, border and padding per side around the
 * content size, each side labelled with its spacing token. Click a side to pick
 * a token for that side alone or step it along the scale; the result is the
 * ordinary pending `padding` / `margin` change, so Apply works as for any field.
 */
export function BoxModel({ computed, padding, margin, tokens, disabled = false, onSet }: BoxModelProps) {
  const [active, setActive] = useState<{ prop: BoxProp; side: Side } | null>(null);
  const values = {
    padding: padding?.value ?? computed?.padding ?? "",
    margin: margin?.value ?? computed?.margin ?? "",
  };
  const view = boxModel(values, computed, tokens);
  const scale = tokensFor("spacing", tokens);

  const commit = (prop: BoxProp, next: string) => onSet(prop, boxChange(prop, next, computed?.[prop] ?? "", tokens));

  const sideButton = (prop: BoxProp, labels: SideLabel[] | null, i: number) => {
    const side = SIDES[i]!;
    const l = labels?.[i];
    const on = active?.prop === prop && active.side === side;
    return (
      <button
        key={`${prop}-${side}`}
        type="button"
        className={`ip-box-side ip-box-side--${side}`}
        aria-label={l ? `${CAP[prop]} ${side} ${l.text}` : `${CAP[prop]} ${side}`}
        aria-pressed={on}
        title={l ? `${prop}-${side}: ${l.token ?? l.value}${l.off ? " (off-system)" : ""}` : `${prop}-${side}`}
        data-testid={`box-${prop}-${side}`}
        data-off={l?.off ? "true" : undefined}
        onClick={() => setActive(on ? null : { prop, side })}
        disabled={disabled || !l}
      >
        {l?.text ?? "—"}
        {l?.off && <span className="ip-box-off" aria-hidden="true">!</span>}
      </button>
    );
  };

  const editor = () => {
    if (!active) return null;
    const { prop, side } = active;
    const labels = view[prop];
    const l = labels?.[SIDES.indexOf(side)];
    if (!l) return null;
    const name = `${CAP[prop]} ${side}`;
    const step = (dir: 1 | -1) => {
      const next = stepSide(values[prop], side, tokens, dir);
      if (next) commit(prop, next);
    };
    return (
      <div className="ip-box-edit" role="group" aria-label={`Edit ${name.toLowerCase()}`}>
        <span className="ip-insp-label">{name}</span>
        <button type="button" className="ip-insp-step" aria-label={`Smaller ${name.toLowerCase()}`} onClick={() => step(-1)} disabled={disabled || !scale.length}>
          −
        </button>
        <InkSelect
          label={`Token for ${name.toLowerCase()}`}
          items={tokenItems(scale)}
          value={l.token && scale.some((t) => t.name === l.token) ? l.token : null}
          display={<TokenValue token={l.token} value={l.token ? (scale.find((t) => t.name === l.token)?.value ?? l.value) : l.value} off={!!l.off} />}
          onSelect={(name) => commit(prop, setSide(values[prop], side, tokenReference(name)))}
          disabled={disabled || !scale.length}
          testId={`box-${prop}-${side}-token`}
        />
        <button type="button" className="ip-insp-step" aria-label={`Larger ${name.toLowerCase()}`} onClick={() => step(1)} disabled={disabled || !scale.length}>
          +
        </button>
        {l.off?.suggestion && (
          <button
            type="button"
            className="ip-insp-suggest"
            onClick={() => commit(prop, setSide(values[prop], side, tokenReference(l.off!.suggestion!)))}
            disabled={disabled}
          >
            use {l.off.suggestion}
          </button>
        )}
      </div>
    );
  };

  return (
    <div className="ip-box" data-testid="box-model">
      <div className="ip-box-margin">
        <span className="ip-box-tag">margin</span>
        {[0, 1, 2, 3].map((i) => sideButton("margin", view.margin, i))}
        <div className="ip-box-border">
          <span className="ip-box-tag">border</span>
          {view.border.map((w, i) => (
            <span key={SIDES[i]} className={`ip-box-side ip-box-side--${SIDES[i]} ip-box-fixed`} title={`border-${SIDES[i]}-width`}>
              {w}
            </span>
          ))}
          <div className="ip-box-padding">
            <span className="ip-box-tag">padding</span>
            {[0, 1, 2, 3].map((i) => sideButton("padding", view.padding, i))}
            <div className="ip-box-content" data-testid="box-content">
              {view.content || "—"}
            </div>
          </div>
        </div>
      </div>
      {editor()}
    </div>
  );
}
