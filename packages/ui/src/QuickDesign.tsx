/**
 * The top of the Design tab, as in the canvas prototype (Ink v8, change list B5/B7): the selection's layout, fill and
 * text as the project's own tokens. A pick is a direct edit: it applies at once, with no agent, and lands in Changes
 * like any other step (undo with ⌘Z). Below it, Do more: 3 options, Ticket, Comment.
 * The full set of properties stays under it, in the inspector.
 *
 * One Ink control per property (it used to be a wall of token chips): a field that shows the current value (the
 * token's swatch, name and resolved value, or the raw value with the off-system dot and a ghost "Use <token>"), and
 * whose chevron opens a menu of the tokens, searchable and grouped, with "Custom…" for a raw value. Colours use
 * ColorField. Padding shows one field per side, on a 2-column grid, when the sides differ.
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Icon } from "./Icon.js";
import { ColorField } from "./ColorField.js";
import { InkSelect, TokenValue, tokenItems, type SelectItem } from "./InkSelect.js";
import { boxChange, expandSides, setSide, SIDES, type Side } from "./boxSpacing.js";
import { FIELDS, matchToken, offSystem, tokenChange, tokenOf, tokensFor, valueChange, type FieldDef } from "./inspectorModel.js";
import type { StyleChange } from "./protocol.js";
import { tokenReference, type Token } from "./tokens.js";

export interface QuickDesignProps {
  computed: Record<string, string> | null;
  loadTokens: () => Promise<{ tokens: Token[] }>;
  /** Set and apply one property at once (a direct edit). */
  onPick: (change: StyleChange) => void;
  busy?: boolean;
  onOptions?: () => void;
  onTicket?: () => void;
  onComment?: () => void;
  /** Spacing handles on the page (the Design canvas mode, B8): drag padding, margin and size; snaps to tokens. */
  handles?: { on: boolean; toggle: () => void };
}

const WEIGHTS = ["400", "500", "600", "700"];
const SIDE_INNER: Record<Side, string> = { top: "T", right: "R", bottom: "B", left: "L" };
const field = (prop: string): FieldDef => FIELDS.find((f) => f.prop === prop)!;

export function QuickDesign({ computed, loadTokens, onPick, busy, onOptions, onTicket, onComment, handles }: QuickDesignProps) {
  const [tokens, setTokens] = useState<Token[] | null>(null);
  useEffect(() => {
    let live = true;
    loadTokens().then(
      (r) => live && setTokens(r.tokens),
      () => live && setTokens([]),
    );
    return () => {
      live = false;
    };
  }, [loadTokens]);
  const all = useMemo(() => tokens ?? [], [tokens]);
  const lists = useMemo(
    () => ({
      space: tokensFor("spacing", all),
      radius: tokensFor("radius", all),
      color: tokensFor("color", all),
      size: tokensFor("font-size", all),
      weight: tokensFor("font-weight", all),
    }),
    [all],
  );
  const get = (prop: string) => computed?.[prop] ?? "";
  const disabled = !!busy;

  const padding = get("padding");
  const sides = expandSides(padding) ?? (SIDES.map((s) => get(`padding-${s}`)) as [string, string, string, string]);
  const uneven = sides.some((v) => v && v !== sides[0]);
  const size = computed ? `${Math.round(parseFloat(computed.width ?? "0"))} × ${Math.round(parseFloat(computed.height ?? "0"))}` : "";

  return (
    <div className="ip-quick" data-testid="quick-design">
      {(lists.space.length > 0 || lists.radius.length > 0 || handles) && (
        <section className="ip-quick-section" aria-label="Layout">
          <h3 className="ip-quick-head">
            Layout
            {handles && (
              <button type="button" className="ip-toggle ip-quick-handles" aria-pressed={handles.on} onClick={handles.toggle} title="Drag handles on the page for padding, margin and size; they snap to your spacing tokens">
                <Icon name="design" />
                <span className="ip-sr-only">Design</span>
                Handles
              </button>
            )}
          </h3>
          {lists.space.length > 0 && (
            <Row label="Padding">
              {uneven ? (
                <div className="ip-grid2" role="group" aria-label="Padding sides">
                  {SIDES.map((side, i) => (
                    <TokenField
                      key={side}
                      label={`Padding ${side}`}
                      inner={SIDE_INNER[side]}
                      align={i % 2 ? "end" : "start"}
                      fieldDef={field("padding")}
                      value={sides[i] ?? ""}
                      options={lists.space}
                      tokens={all}
                      disabled={disabled}
                      testId={`quick-padding-${side}`}
                      onValue={(v) => {
                        const c = boxChange("padding", setSide(padding, side, v), padding, all);
                        if (c) onPick(c);
                      }}
                    />
                  ))}
                </div>
              ) : (
                <TokenField label="Padding" fieldDef={field("padding")} value={sides[0] ?? padding} options={lists.space} tokens={all} disabled={disabled} testId="quick-padding" onValue={(v) => pickValue(onPick, field("padding"), v, all)} />
              )}
            </Row>
          )}
          {lists.radius.length > 0 && (
            <Row label="Radius">
              <TokenField label="Radius" fieldDef={field("border-radius")} value={get("border-radius")} options={lists.radius} tokens={all} disabled={disabled} testId="quick-radius" onValue={(v) => pickValue(onPick, field("border-radius"), v, all)} />
            </Row>
          )}
          {size && <p className="ip-quick-meta">{size}</p>}
        </section>
      )}
      <section className="ip-quick-section" aria-label="Fill">
        <h3>Fill</h3>
        <Row label="Fill">
          <QuickColour label="Fill" prop="background-color" value={get("background-color")} options={lists.color} tokens={all} disabled={disabled} onPick={onPick} />
        </Row>
      </section>
      <section className="ip-quick-section" aria-label="Text">
        <h3>Text</h3>
        <Row label="Colour">
          <QuickColour label="Text colour" prop="color" value={get("color")} options={lists.color} tokens={all} disabled={disabled} onPick={onPick} />
        </Row>
        {lists.size.length > 0 && (
          <Row label="Size">
            <TokenField label="Size" fieldDef={field("font-size")} value={get("font-size")} options={lists.size} tokens={all} disabled={disabled} testId="quick-font-size" onValue={(v) => pickValue(onPick, field("font-size"), v, all)} />
          </Row>
        )}
        <Row label="Weight">
          <Weight value={get("font-weight")} options={lists.weight} tokens={all} disabled={disabled} onPick={onPick} />
        </Row>
      </section>
      {(onOptions || onTicket || onComment) && (
        <section className="ip-quick-section" aria-label="Do more">
          <h3>Do more</h3>
          <div className="ip-quick-more">
            {onOptions && (
              <button type="button" className="ip-toggle" onClick={onOptions} disabled={busy}>
                3 options
              </button>
            )}
            {onTicket && (
              <button type="button" className="ip-toggle" onClick={onTicket}>
                <Icon name="ticket" />
                Ticket
              </button>
            )}
            {onComment && (
              <button type="button" className="ip-toggle" onClick={onComment}>
                <Icon name="comment" />
                Comment
              </button>
            )}
          </div>
        </section>
      )}
    </div>
  );
}

/** A token or a typed raw value as the change it makes (token, or off-system flagged). */
function pickValue(onPick: (c: StyleChange) => void, f: FieldDef, v: string, tokens: readonly Token[]) {
  if (!v.trim()) return;
  onPick(valueChange(f, v, tokens));
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="ip-quick-row">
      <span className="ip-quick-label">{label}</span>
      <div className="ip-quick-control">{children}</div>
    </div>
  );
}

/**
 * One property as an Ink field: the current token (or raw value, off-system dotted, with a ghost "Use <token>"),
 * a menu of the tokens, and "Custom…" that turns the field into a text input (Enter applies, Escape cancels).
 */
function TokenField({
  label,
  inner,
  align,
  fieldDef,
  value,
  options,
  tokens,
  disabled,
  testId,
  onValue,
}: {
  label: string;
  inner?: string;
  align?: "start" | "end";
  fieldDef: FieldDef;
  value: string;
  options: readonly Token[];
  tokens: readonly Token[];
  disabled: boolean;
  testId: string;
  onValue: (value: string) => void;
}) {
  const [typing, setTyping] = useState<string | null>(null);
  const ref = tokenOf(value);
  const bound = ref && options.some((t) => t.name === ref) ? options.find((t) => t.name === ref) : matchToken(fieldDef.kind, value, options, { prop: fieldDef.prop });
  const off = !bound && value ? offSystem(fieldDef, value, tokens) : null;
  const items = useMemo(() => tokenItems(options), [options]);
  if (typing !== null) {
    const done = () => {
      const v = typing.trim();
      setTyping(null);
      if (v && v !== value) onValue(v);
    };
    return (
      <label className="ip-field ip-field--sm ip-field--mono ip-fsel-input">
        {inner && <span className="ip-field-label">{inner}</span>}
        <input
          aria-label={`${label} custom value`}
          data-testid={`${testId}-custom`}
          value={typing}
          autoFocus
          spellCheck={false}
          onChange={(e) => setTyping(e.target.value)}
          onBlur={done}
          onKeyDown={(e) => {
            if (e.key === "Enter") done();
            if (e.key === "Escape") {
              e.stopPropagation();
              setTyping(null);
            }
          }}
        />
      </label>
    );
  }
  return (
    <span className="ip-quick-field">
      <InkSelect
        label={label}
        {...(inner ? { inner } : {})}
        {...(align ? { align } : {})}
        items={items}
        value={bound?.name ?? null}
        display={<TokenValue token={bound?.name} value={bound ? bound.value : value} off={!!off} />}
        onSelect={(name) => onValue(tokenReference(name))}
        onCustom={() => setTyping(value)}
        disabled={disabled}
        testId={testId}
        title={bound ? `${fieldDef.prop}: var(${bound.name}) (${bound.value})` : value ? `${fieldDef.prop}: ${value}${off ? " (off-system)" : ""}` : fieldDef.prop}
      />
      {off?.suggestion && !inner && (
        <button type="button" className="ip-fsel-ghost" disabled={disabled} title={`Use the ${off.suggestion} token instead`} onClick={() => onValue(tokenReference(off.suggestion!))}>
          Use {off.suggestion.replace(/^--/, "")}
        </button>
      )}
    </span>
  );
}

/** Fill / Text colour: ColorField drawn as a field, with the ghost "Use <token>" when the colour is off-system. */
function QuickColour({ label, prop, value, options, tokens, disabled, onPick }: { label: string; prop: string; value: string; options: readonly Token[]; tokens: readonly Token[]; disabled: boolean; onPick: (c: StyleChange) => void }) {
  const f = field(prop);
  const bound = matchToken("color", value, options, { prop });
  const off = !bound && value ? offSystem(f, value, tokens) : null;
  return (
    <span className="ip-quick-field">
      <ColorField
        field
        label={label}
        value={bound ? bound.value : value}
        options={options}
        token={bound?.name ?? null}
        off={!!off}
        disabled={disabled}
        onToken={(name) => onPick(tokenChange(prop, name))}
        onCustom={(v) => onPick(valueChange(f, v, tokens))}
      />
      {off?.suggestion && (
        <button type="button" className="ip-fsel-ghost" disabled={disabled} title={`Use the ${off.suggestion} token instead`} onClick={() => onPick(tokenChange(prop, off.suggestion!))}>
          Use {off.suggestion.replace(/^--/, "")}
        </button>
      )}
    </span>
  );
}

/** Weight: the project's weight tokens, then the plain weights, in one menu. */
function Weight({ value, options, tokens, disabled, onPick }: { value: string; options: readonly Token[]; tokens: readonly Token[]; disabled: boolean; onPick: (c: StyleChange) => void }) {
  const f = field("font-weight");
  const bound = matchToken("font-weight", value, options);
  const items: SelectItem[] = [
    ...options.map((t) => ({ value: t.name, label: t.name, detail: t.value, mono: true, group: "Tokens" })),
    ...WEIGHTS.map((w) => ({ value: w, label: w, ...(options.length ? { group: "Weights" } : {}) })),
  ];
  return (
    <InkSelect
      label="Weight"
      items={items}
      value={bound?.name ?? (WEIGHTS.includes(value) ? value : null)}
      display={<TokenValue token={bound?.name} value={bound ? bound.value : value} />}
      onSelect={(v) => onPick(v.startsWith("--") ? tokenChange("font-weight", v) : options.length ? valueChange(f, v, tokens) : { prop: "font-weight", value: v })}
      disabled={disabled}
      testId="quick-font-weight"
    />
  );
}
