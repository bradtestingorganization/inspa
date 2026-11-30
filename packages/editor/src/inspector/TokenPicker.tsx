/**
 * IN-14 Token picker (master doc › E09 Inspector, #547): the kit's `.v-tokpick`, opened from a field (⌥-click, or a
 * double-click on its token). It floats beside the field, left of the inspector. Its logic is ./tokenPickerModel.ts.
 *
 * - A search box (name or value; a length or a colour lists the nearest first), then the tokens that fit the field,
 *   grouped (`.gh`): swatch or size, name, value, and its uses when the host knows them; the current one checked.
 * - An off-token value gets "Suggested: nearest (value)" first.
 * - "Use a raw value…" (flagged by Checks) and "Propose a new token…" (disabled until drafts carry it, MODE-Drafts).
 * - Fully keyboard-driven: focus starts in the search; ↑ ↓ move, ↵ applies, Esc closes, and focus goes back to the
 *   field. Hovering a row previews it on the frame, as the field does.
 * - Applying the value the field already has (the checked token, or the same raw value) only closes: no write, no run.
 */
import "./tokenPicker.css";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { isMixed, sameValue, type FieldValue, type Token } from "./fieldModel.js";
import { canLand, moveRow, pickerModel, rowValue, startRow, type PickerRow } from "./tokenPickerModel.js";

export interface TokenPickerProps {
  /** The field it opened from: the picker sits beside it and focus goes back to it. */
  anchor: HTMLElement | null;
  /** The field's name, for the screen reader ("Fill"). */
  name: string;
  value: FieldValue;
  tokens: readonly Token[];
  /** The group a token without one is listed under ("Colour", "Space"). */
  kind: string;
  /** Show the tokens as colour swatches. */
  swatches?: boolean;
  /** Same frame as the highlight moves: show this value on the frame. */
  onPreview?: (v: FieldValue) => void;
  /** IN-14 Make a token: adds `name: value` to the project's tokens and applies it. Left out, the row stays disabled. */
  onMake?: (name: string, value: string) => Promise<void>;
  /** Apply it (the field writes it). */
  onPick: (v: FieldValue) => void;
  /** Esc, or a click outside: close, putting the frame back. */
  onClose: () => void;
}

const WIDTH = 268;
const GAP = 8;

export function TokenPicker({ anchor, name, value, tokens, kind, swatches, onPreview, onPick, onMake, onClose }: TokenPickerProps) {
  const [making, setMaking] = useState(false);
  const [tokenName, setTokenName] = useState("");
  const [makeNote, setMakeNote] = useState<string | null>(null);
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const model = useMemo(() => pickerModel(tokens, value, query, kind), [tokens, value, query, kind]);
  const [at, setAt] = useState(() => startRow(model.rows, value));
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useEffect(() => setAt(startRow(model.rows, query ? { raw: "" } : value)), [model, query, value]);
  useLayoutEffect(() => {
    const r = anchor?.getBoundingClientRect();
    const panel = anchor?.closest<HTMLElement>("[data-testid='editor-inspector']")?.getBoundingClientRect();
    if (!r) return setPos({ left: GAP, top: GAP });
    const right = panel ? panel.left : r.left;
    const top = Math.max(GAP, Math.min(r.top - 8, window.innerHeight - 420));
    setPos({ left: Math.max(GAP, right - WIDTH - GAP), top });
  }, [anchor]);
  // The highlighted row stays in view as ↑ ↓ move it.
  useEffect(() => {
    box.current?.querySelector<HTMLElement>("[data-highlighted]")?.scrollIntoView?.({ block: "nearest" });
  }, [at, pos]);
  // Focus starts in the search once the picker is placed (a hidden input can't take focus).
  const placed = pos !== null;
  useEffect(() => {
    if (placed) search.current?.focus();
  }, [placed]);
  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) onClose();
    };
    document.addEventListener("pointerdown", down, true);
    return () => document.removeEventListener("pointerdown", down, true);
  }, [onClose]);

  // IN-14 Make a token: from the field's own raw value (a stray value, or one just picked from the screen).
  const makeValue = onMake && !isMixed(value) && "raw" in value && value.raw ? value.raw : null;
  const row = model.rows[at];
  const apply = (r: PickerRow | undefined) => {
    const v = r && canLand(r) ? rowValue(r) : null;
    // The value the field already has (the checked row, highlighted on open): nothing to write, so no run; just close.
    if (v && !isMixed(value) && sameValue(v, value)) onClose();
    else if (v) onPick(v);
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = moveRow(model.rows, at, e.key === "ArrowDown" ? 1 : -1);
      setAt(next);
      const v = model.rows[next] ? rowValue(model.rows[next]!) : null;
      if (v) onPreview?.(v);
    } else if (e.key === "Enter") {
      e.preventDefault();
      apply(row);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  };

  let i = 0;
  const option = (r: PickerRow, label: React.ReactNode, right: React.ReactNode, extra: { swatch?: string; dim?: boolean; testId: string }) => {
    const n = i++;
    const current = r.kind === "token" && !r.suggested && !isMixed(value) && "token" in value && value.token.name === r.token.name;
    const disabled = !canLand(r) && !(r.kind === "propose" && makeValue !== null);
    return (
      <div
        key={`${r.kind}-${n}`}
        id={`${id}-o${n}`}
        role="option"
        className={["o", extra.dim && "dim"].filter(Boolean).join(" ")}
        aria-selected={current}
        aria-disabled={disabled || undefined}
        data-highlighted={n === at ? "" : undefined}
        data-testid={extra.testId}
        onPointerEnter={() => {
          if (disabled) return;
          setAt(n);
          const v = rowValue(r);
          if (v) onPreview?.(v);
        }}
        onPointerDown={(e) => e.preventDefault()}
        onClick={() => (r.kind === "propose" ? !disabled && setMaking(true) : !disabled && apply(r))}
      >
        {extra.swatch !== undefined && <span className="v-sw" style={{ background: extra.swatch }} aria-hidden="true" />}
        <span className="n">{label}</span>
        <span className="r">{right}</span>
      </div>
    );
  };
  const tokenRow = (t: Token, suggested = false) =>
    option(
      { kind: "token", token: t, ...(suggested ? { suggested } : {}) },
      suggested ? `Suggested: ${t.name}` : t.name,
      t.uses !== undefined ? `${t.value} · ${t.uses} ${t.uses === 1 ? "use" : "uses"}` : t.value,
      { ...(swatches ? { swatch: t.value } : {}), testId: suggested ? "editor-tokpick-suggested" : "editor-tokpick-token" },
    );

  return (
    <div
      ref={box}
      className="v-tokpick ed-tokpick"
      role="dialog"
      aria-label={`Tokens for ${name}`}
      data-testid="editor-tokpick"
      style={pos ? { left: pos.left, top: pos.top } : { visibility: "hidden" }}
      onKeyDown={onKey}
    >
      <label className="q">
        <input
          ref={search}
          role="combobox"
          aria-expanded="true"
          aria-controls={`${id}-list`}
          aria-activedescendant={`${id}-o${at}`}
          aria-label="Search tokens"
          placeholder="Search tokens"
          spellCheck={false}
          autoComplete="off"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      <div className="ed-tokpick-list" role="listbox" id={`${id}-list`} aria-label={`${kind} tokens`}>
        {model.suggested && tokenRow(model.suggested, true)}
        {model.groups.map((g) => (
          <div key={g.name} role="group" aria-label={g.name}>
            <div className="gh" aria-hidden="true">
              <span>{g.name}</span>
              <span>{g.tokens.length}</span>
            </div>
            {g.tokens.map((t) => tokenRow(t))}
          </div>
        ))}
        {!model.groups.length && <p className="ed-tokpick-none">No tokens match.</p>}
        <div className="sep" aria-hidden="true" />
        {model.raw !== null &&
          option({ kind: "raw", value: model.raw }, "Use a raw value…", `${model.raw} · flagged`, { dim: true, testId: "editor-tokpick-raw" })}
        {making && makeValue !== null ? (
          <form
            className="ed-tokpick-make"
            data-testid="editor-tokpick-make"
            onSubmit={(e) => {
              e.preventDefault();
              if (!tokenName.trim()) return;
              onMake!(tokenName.trim(), makeValue).catch((err: unknown) => setMakeNote(err instanceof Error ? err.message : String(err)));
            }}
          >
            <input
              autoFocus
              aria-label={`Name for the new token (${makeValue})`}
              placeholder="--color-brand"
              spellCheck={false}
              value={tokenName}
              onChange={(e) => setTokenName(e.target.value)}
            />
            {makeNote && (
              <p className="ed-tokpick-none" role="status">
                {makeNote}
              </p>
            )}
          </form>
        ) : (
          option({ kind: "propose" }, makeValue !== null ? "Make a token…" : "Propose a new token…", "", { dim: true, testId: "editor-tokpick-propose" })
        )}
      </div>
      <p className="ed-tokpick-foot" aria-hidden="true">
        ↑ ↓ move · ↵ applies · Esc closes
      </p>
    </div>
  );
}
