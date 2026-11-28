import { InkSelect, tokenItems } from "./InkSelect.js";
import { matchToken, stepValue, tokenChange, tokenOf, tokensFor, valueChange, type FieldDef } from "./inspectorModel.js";
import type { StyleChange } from "./protocol.js";
import type { Token } from "./tokens.js";
import {
  canConvert,
  clampTracks,
  convertChanges,
  formatSpan,
  formatTemplate,
  isGridDisplay,
  isGridParent,
  parseSpan,
  spanLimits,
  trackCount,
} from "./gridModel.js";

export interface GridControlsProps {
  /** Computed style from the overlay, with the grid facts (`readGridContext`). */
  computed: Record<string, string> | null;
  /** The selection's pending changes in the state being edited. */
  changes: StyleChange[];
  tokens: Token[];
  disabled: boolean;
  onSet: (prop: string, change: StyleChange | null) => void;
}

const GAP_FIELDS: readonly FieldDef[] = [
  { prop: "column-gap", label: "Column gap", kind: "spacing", group: "Layout" },
  { prop: "row-gap", label: "Row gap", kind: "spacing", group: "Layout" },
];

/**
 * Grid controls (#429), in the Inspector's Layout group: for a grid container,
 * Columns / Rows (a count stepper writing `repeat(N, minmax(0, 1fr))`, or a custom
 * template) and Column / Row gap from the spacing tokens; for a block or flex
 * container, **Convert to grid**; for a grid child, its column / row Span. Every
 * change is an ordinary pending Inspector change (live preview, one Apply).
 */
export function GridControls({ computed, changes, tokens, disabled, onSet }: GridControlsProps) {
  if (!computed) return null;
  const pending = (prop: string) => changes.find((c) => c.prop === prop);
  const display = pending("display")?.value ?? computed.display ?? "";
  const grid = isGridDisplay(display);
  const child = isGridParent(computed);
  const convert = !grid && canConvert(display, computed);
  if (!grid && !child && !convert) return null;
  return (
    <div className="ip-insp-grid" data-testid="grid-controls">
      {grid && (
        <>
          <TemplateRow axis="columns" computed={computed} change={pending("grid-template-columns")} disabled={disabled} onSet={onSet} />
          <TemplateRow axis="rows" computed={computed} change={pending("grid-template-rows")} disabled={disabled} onSet={onSet} />
          {GAP_FIELDS.map((f) => (
            <GapField key={f.prop} field={f} current={computed[f.prop] ?? ""} change={pending(f.prop)} tokens={tokens} disabled={disabled} onSet={(c) => onSet(f.prop, c)} />
          ))}
        </>
      )}
      {convert && (
        <div className="ip-insp-row" data-prop="convert-grid">
          <span className="ip-insp-label">Grid</span>
          <div className="ip-insp-control">
            <button
              type="button"
              className="ip-insp-state"
              data-testid="convert-grid"
              disabled={disabled}
              title="Make this a CSS grid with as many equal columns as its children sit in now, keeping the gap"
              onClick={() => {
                for (const c of convertChanges(computed, tokens)) onSet(c.prop, c);
              }}
            >
              Convert to grid
            </button>
          </div>
          <div className="ip-insp-meta" />
        </div>
      )}
      {child && (
        <>
          <SpanRow axis="column" computed={computed} change={pending("grid-column")} disabled={disabled} onSet={onSet} />
          <SpanRow axis="row" computed={computed} change={pending("grid-row")} disabled={disabled} onSet={onSet} />
        </>
      )}
    </div>
  );
}

function TemplateRow({
  axis,
  computed,
  change,
  disabled,
  onSet,
}: {
  axis: "columns" | "rows";
  computed: Record<string, string>;
  change: StyleChange | undefined;
  disabled: boolean;
  onSet: (prop: string, change: StyleChange | null) => void;
}) {
  const prop = `grid-template-${axis}`;
  const label = axis === "columns" ? "Columns" : "Rows";
  const current = computed[prop] ?? "";
  const value = change?.value ?? current;
  const count = trackCount(value);
  const id = `ip-insp-${prop}`;
  const set = (v: string) => {
    if (!v.trim() || (v.trim() === current && !change)) onSet(prop, null);
    else onSet(prop, { prop, value: v.trim() });
  };
  const step = (dir: 1 | -1) => {
    const n = (count ?? 0) + dir;
    // Rows are optional: stepping below one goes back to implicit rows.
    if (axis === "rows" && n < 1) return set("none");
    set(formatTemplate(clampTracks(n)));
  };
  const lower = axis === "columns" ? "columns" : "rows";
  return (
    <div className="ip-insp-row" data-prop={prop} data-changed={change ? "true" : undefined}>
      <label htmlFor={id} className="ip-insp-label">
        {label}
      </label>
      <div className="ip-insp-control">
        <button type="button" className="ip-insp-step" aria-label={`Fewer ${lower}`} onClick={() => step(-1)} disabled={disabled || (count ?? 0) <= (axis === "rows" ? 0 : 1)}>
          −
        </button>
        <span className="ip-insp-grid-n" data-testid={`grid-${axis}-count`} aria-label={`${label} count`}>
          {count === null ? "?" : count === 0 ? "Auto" : count}
        </span>
        <button type="button" className="ip-insp-step" aria-label={`More ${lower}`} onClick={() => step(1)} disabled={disabled || (count ?? 0) >= 12}>
          +
        </button>
        <input
          id={id}
          className="ip-insp-input"
          aria-label={`${label} template`}
          value={value}
          placeholder="none"
          title={`A custom grid-template-${axis}, e.g. 200px 1fr`}
          onChange={(e) => set(e.target.value)}
          disabled={disabled}
          spellCheck={false}
        />
        {change && (
          <button type="button" className="ip-insp-revert" aria-label={`Revert ${lower}`} title="Back to the current template" onClick={() => onSet(prop, null)} disabled={disabled}>
            ↺
          </button>
        )}
      </div>
      <div className="ip-insp-meta" />
    </div>
  );
}

function SpanRow({
  axis,
  computed,
  change,
  disabled,
  onSet,
}: {
  axis: "column" | "row";
  computed: Record<string, string>;
  change: StyleChange | undefined;
  disabled: boolean;
  onSet: (prop: string, change: StyleChange | null) => void;
}) {
  const prop = `grid-${axis}`;
  const limit = spanLimits(computed)[axis === "column" ? "columns" : "rows"];
  const span = parseSpan(change?.value ?? computed[prop]);
  const label = axis === "column" ? "Column span" : "Row span";
  const set = (n: number) => {
    const next = Math.max(1, Math.min(limit, n));
    // Back to one track with only our pending span: drop it instead of writing `span 1`.
    if (next === 1 && change) onSet(prop, null);
    else onSet(prop, { prop, value: formatSpan(next) });
  };
  return (
    <div className="ip-insp-row" data-prop={prop} data-changed={change ? "true" : undefined}>
      <span className="ip-insp-label">{label}</span>
      <div className="ip-insp-control">
        <button type="button" className="ip-insp-step" aria-label={`Smaller ${label.toLowerCase()}`} onClick={() => set(span - 1)} disabled={disabled || span <= 1}>
          −
        </button>
        <span className="ip-insp-grid-n" data-testid={`grid-${axis}-span`} aria-label={label}>
          {span}
        </span>
        <button type="button" className="ip-insp-step" aria-label={`Larger ${label.toLowerCase()}`} onClick={() => set(span + 1)} disabled={disabled || span >= limit}>
          +
        </button>
        <span className="ip-insp-was">of {limit}</span>
        {change && (
          <button type="button" className="ip-insp-revert" aria-label={`Revert ${label.toLowerCase()}`} title="Back to the current span" onClick={() => onSet(prop, null)} disabled={disabled}>
            ↺
          </button>
        )}
      </div>
      <div className="ip-insp-meta">{change && <span className="ip-insp-was">{`${prop}: ${change.value}`}</span>}</div>
    </div>
  );
}

/** Column / Row gap: the same token-first stepper and token menu as the Inspector's Gap field. */
function GapField({
  field,
  current,
  change,
  tokens,
  disabled,
  onSet,
}: {
  field: FieldDef;
  current: string;
  change: StyleChange | undefined;
  tokens: Token[];
  disabled: boolean;
  onSet: (change: StyleChange | null) => void;
}) {
  const id = `ip-insp-${field.prop}`;
  const value = change?.value ?? current;
  const options = tokensFor("spacing", tokens);
  const token = change ? (tokenOf(change.value) ?? undefined) : matchToken("spacing", current, tokens)?.name;
  const typed = (v: string) => {
    if (!v.trim() || v.trim() === current) onSet(null);
    else onSet(valueChange(field, v, tokens));
  };
  const step = (dir: 1 | -1) => {
    const next = stepValue("spacing", value, tokens, dir);
    if (next?.token) onSet(tokenChange(field.prop, next.token));
    else if (next) onSet({ prop: field.prop, value: next.value });
  };
  return (
    <div className="ip-insp-row" data-prop={field.prop} data-changed={change ? "true" : undefined}>
      <label htmlFor={id} className="ip-insp-label">
        {field.label}
      </label>
      <div className="ip-insp-control">
        {options.length > 0 && (
          <button type="button" className="ip-insp-step" aria-label={`Smaller ${field.label.toLowerCase()}`} onClick={() => step(-1)} disabled={disabled}>
            −
          </button>
        )}
        <input id={id} className="ip-insp-input" value={value} placeholder="—" onChange={(e) => typed(e.target.value)} disabled={disabled} spellCheck={false} />
        {options.length > 0 && (
          <button type="button" className="ip-insp-step" aria-label={`Larger ${field.label.toLowerCase()}`} onClick={() => step(1)} disabled={disabled}>
            +
          </button>
        )}
        {options.length > 0 && (
          <InkSelect
            className="ip-insp-tokens"
            align="end"
            label={`${field.label} token`}
            items={tokenItems(options)}
            value={token ?? null}
            placeholder="Token…"
            onSelect={(name) => onSet(tokenChange(field.prop, name))}
            disabled={disabled}
            testId={`token-select-${field.prop}`}
          />
        )}
        {change && (
          <button type="button" className="ip-insp-revert" aria-label={`Revert ${field.label.toLowerCase()}`} title={`Back to ${current || "the current value"}`} onClick={() => onSet(null)} disabled={disabled}>
            ↺
          </button>
        )}
      </div>
      <div className="ip-insp-meta">
        {token && (
          <span className="ip-insp-token" data-testid={`token-${field.prop}`}>
            {token}
          </span>
        )}
        {change && current && <span className="ip-insp-was">was {current}</span>}
      </div>
    </div>
  );
}
