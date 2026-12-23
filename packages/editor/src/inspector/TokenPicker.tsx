/**
 * IN-14 Token picker (master doc › V3-07 Inspector › Token picker; MO-INS-11 to MO-INS-13; was E09): the kit's
 * `.v-tokpick`, 272 px wide, opened from a field (a click on its token chip, ⌥-click, ⌘⇧T, or a double-click on its
 * token). Its logic is ./tokenPickerModel.ts.
 *
 * - It grows out of the field (liquid.morph from the field's rect, glide) and sits under it with a 6 px gap, or above
 *   it when there is no room below. It leaves on the 120 ms fade (liquid.exit).
 * - A colour field shows its tokens as swatches, 8 to a row: ← → move by one, ↑ ↓ by a row, and one 2-tone focus ring
 *   glides between them (snap); the focused token's name and value read under the grid. Other fields list their
 *   tokens by name and value; ↑ ↓ move.
 * - A search (name or value; a length or a colour lists the nearest first) filters either. Swatches and rows are
 *   `role="option"` with `data-token`; the focused one is `aria-selected` and `data-highlighted`, and focus starts on
 *   the field's current token.
 * - "Make a token from this colour" (or value) and "Use a raw value…" (flagged by Checks) after the tokens.
 * - Hovering or moving to a token previews it on the frame; ↵ or a click applies it; Esc closes and focus goes back to
 *   the field. Applying the value the field already has only closes: no write, no run.
 * - TK-2 (#1534): on a field that holds a token, "Just this one | Edit token" sits on top. Just this one is the picker
 *   above (the element changes). Edit token changes the token's own value (a colour input and its text for a colour, the
 *   value for a length), in the scope chip's mode, so every place that uses it changes; ./tokenEdit.ts.
 */
import "./tokenPicker.css";
import { liquid, prefersReducedMotion } from "@inspa/kit/motion";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { isMixed, resolvedText, sameValue, tokenLabel, type FieldValue, type Token } from "./fieldModel.js";
import { placeThumb } from "./segThumb.js";
import { hexForInput, tokenEditValue, type TokenChange, type TokenEditTarget } from "./tokenEdit.js";
import { canLand, isOwnValue, moveRow, moveSwatch, pickerModel, rowValue, startRow, swatchAt, swatchGrid, type PickerRow } from "./tokenPickerModel.js";

export interface TokenPickerProps {
  /** The field it opened from: the picker grows out of it and focus goes back to it. */
  anchor: HTMLElement | null;
  /** The field's name, for the screen reader ("Fill"). */
  name: string;
  value: FieldValue;
  tokens: readonly Token[];
  /** The group a token without one is listed under ("Colour", "Space"). */
  kind: string;
  /** Show the tokens as colour swatches. */
  swatches?: boolean;
  /** Leaving: the 120 ms fade, then the caller unmounts it. */
  closing?: boolean;
  /** Same frame as the focus moves: show this value on the frame. */
  onPreview?: (v: FieldValue) => void;
  /** IN-14 Make a token: adds `name: value` to the project's tokens and applies it. Left out, the row stays disabled. */
  onMake?: (name: string, value: string) => Promise<void>;
  /** Apply it (the field writes it). */
  onPick: (v: FieldValue) => void;
  /** Esc, or a click outside: close, putting the frame back. */
  onClose: () => void;
  /** TK-2: the token the field holds, when its value can be edited (./tokenEdit.ts). */
  edit?: TokenEditTarget | null;
  /** TK-2 Edit token: write the token's new value (in `edit.mode`) as one undoable step. Left out, only Just this one. */
  onEditToken?: (value: string) => Promise<void>;
  /**
   * TK-2 Edit token: show the typed value as the token on every live frame (`null` puts the frames back). The element's
   * own preview from the picker is dropped, so it follows the token.
   */
  onPreviewToken?: (value: string | null) => void;
}

const WIDTH = 272;
const GAP = 6;
const EDGE = 8;

export function TokenPicker({
  anchor,
  name,
  value,
  tokens,
  kind,
  swatches,
  closing = false,
  onPreview,
  onPick,
  onMake,
  onClose,
  edit,
  onEditToken,
  onPreviewToken,
}: TokenPickerProps) {
  const editable = !!(edit && onEditToken);
  const [change, setChange] = useState<TokenChange>("one");
  const [editText, setEditText] = useState(edit?.token.value ?? "");
  const [editNote, setEditNote] = useState<string | null>(null);
  const [editBusy, setEditBusy] = useState(false);
  const [making, setMaking] = useState(false);
  const [tokenName, setTokenName] = useState("");
  const [makeNote, setMakeNote] = useState<string | null>(null);
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const reduced = prefersReducedMotion();
  const [query, setQuery] = useState("");
  const model = useMemo(() => pickerModel(tokens, value, query, kind), [tokens, value, query, kind]);
  const sw = useMemo(() => (swatches ? swatchGrid(tokens, query) : null), [swatches, tokens, query]);
  const current = !isMixed(value) && "token" in value ? value.token.name : null;
  // Focus starts on the current token; for an off-token value, on the nearest one (the field says "Nearest is …" too).
  const startSwatch = (g: typeof sw) => Math.max(0, g?.flat.findIndex((t) => t.name === (current ?? model.suggested?.name)) ?? 0);
  const [at, setAt] = useState(() => (sw ? startSwatch(sw) : startRow(model.rows, value)));
  const [pos, setPos] = useState<{ left: number; top: number; above: boolean } | null>(null);

  // A new search or a new set of tokens starts the focus again; a re-render with the same ones (a preview) leaves it.
  const listKey = tokens.map((t) => t.name).join("|");
  const started = useRef<string | null>(null);
  useEffect(() => {
    const key = `${query}\n${listKey}`;
    if (started.current === null) {
      started.current = key;
      return;
    }
    if (started.current === key) return;
    started.current = key;
    const own = isOwnValue(tokens, query);
    // -1: no swatch, the typed value below them.
    if (sw) setAt(own ? -1 : query ? 0 : startSwatch(sw));
    else if (own) setAt(model.rows.findIndex((r) => r.kind === "raw"));
    else setAt(startRow(model.rows, query ? { raw: "" } : value));
  }, [query, listKey]);

  // Under the field (6 px gap), or above it when there is no room below; inside the window.
  useLayoutEffect(() => {
    const r = anchor?.getBoundingClientRect();
    if (!r) return setPos({ left: EDGE, top: EDGE, above: false });
    const h = box.current?.offsetHeight || 360;
    const above = r.bottom + GAP + h > window.innerHeight - EDGE && r.top - GAP - h >= EDGE;
    const left = Math.max(EDGE, Math.min(r.right - WIDTH, window.innerWidth - EDGE - WIDTH));
    setPos({ left, top: above ? r.top - GAP - h : Math.max(EDGE, Math.min(r.bottom + GAP, window.innerHeight - EDGE - h)), above });
  }, [anchor]);

  // MO-INS-11: it grows out of the field (the field's rect FLIPs into the picker's), on glide; it leaves on the fade.
  const placed = pos !== null;
  const grown = useRef(false);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !placed || grown.current) return;
    grown.current = true;
    const r = anchor?.getBoundingClientRect();
    if (r && r.width && r.height) void liquid.morph(el, { left: r.left, top: r.top, width: r.width, height: r.height }, { spring: "glide", radius: 14 });
    else void liquid.enter(el, { spring: "glide" });
  }, [placed, anchor]);
  useLayoutEffect(() => {
    const el = box.current;
    if (el && closing) void liquid.exit(el, { remove: false });
  }, [closing]);

  // Focus starts in the search once the picker is placed (a hidden input can't take focus).
  useEffect(() => {
    if (placed && change === "one") search.current?.focus();
  }, [placed, change]);
  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) onClose();
    };
    document.addEventListener("pointerdown", down, true);
    return () => document.removeEventListener("pointerdown", down, true);
  }, [onClose]);

  // MO-INS-12: the 2-tone ring glides between swatches (snap); it jumps under reduced motion.
  const ringAt = useRef<number | null>(null);
  useLayoutEffect(() => {
    const g = grid.current;
    const ring = g?.querySelector<HTMLElement>('[data-glide="swatch-ring"]');
    const on = g?.querySelectorAll<HTMLElement>('[role="option"]')[at];
    if (ring && at < 0) ring.hidden = true;
    if (!ring || !on) return;
    ring.hidden = false;
    placeThumb(ring, on, ringAt.current !== null && ringAt.current !== at && !reduced, reduced);
    ringAt.current = at;
  }, [at, sw, reduced]);
  // The focused row stays in view as ↑ ↓ move it.
  useEffect(() => {
    box.current?.querySelector<HTMLElement>("[data-highlighted]")?.scrollIntoView?.({ block: "nearest" });
  }, [at, pos]);

  // IN-14 Make a token: from the field's own raw value (a stray value, or one just picked from the screen).
  const makeValue = onMake && !isMixed(value) && "raw" in value && value.raw ? value.raw : null;
  const apply = (v: FieldValue | null) => {
    // The value the field already has (focused on open): nothing to write, so no run; just close.
    if (v && !isMixed(value) && sameValue(v, value)) onClose();
    else if (v) onPick(v);
  };
  const applyRow = (r: PickerRow | undefined) => apply(r && canLand(r) ? rowValue(r) : null);
  const focusSwatch = (i: number) => {
    setAt(i);
    const t = sw ? swatchAt(sw, i) : null;
    if (t) onPreview?.({ token: t });
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement && e.target !== search.current) return;
    // The Just this one | Edit token buttons take ↵ and Space themselves.
    if (e.target instanceof HTMLButtonElement && e.key !== "Escape") return;
    if (sw && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) {
      e.preventDefault();
      focusSwatch(moveSwatch(at, e.key, sw.flat.length));
    } else if (!sw && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      const next = moveRow(model.rows, at, e.key === "ArrowDown" ? 1 : -1);
      setAt(next);
      const v = model.rows[next] ? rowValue(model.rows[next]!) : null;
      if (v) onPreview?.(v);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (sw) {
        const t = swatchAt(sw, at);
        apply(t ? { token: t } : at < 0 && model.raw ? { raw: model.raw } : null);
      } else applyRow(model.rows[at]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  };

  let i = 0;
  const option = (r: PickerRow, label: React.ReactNode, right: React.ReactNode, extra: { swatch?: string; dim?: boolean; testId: string }) => {
    const n = i++;
    const on = sw ? at < 0 && r.kind === "raw" : n === at;
    const disabled = !canLand(r) && !(r.kind === "propose" && makeValue !== null);
    return (
      <div
        key={`${r.kind}-${n}`}
        id={`${id}-o${n}`}
        role="option"
        className={["o", extra.dim && "dim", r.kind === "token" && r.token.name === current && !r.suggested && "on"].filter(Boolean).join(" ")}
        aria-selected={on}
        aria-disabled={disabled || undefined}
        data-highlighted={on ? "" : undefined}
        data-token={r.kind === "token" ? r.token.name : undefined}
        data-testid={extra.testId}
        onPointerMove={() => {
          if (disabled || sw || n === at) return;
          setAt(n);
          const v = rowValue(r);
          if (v) onPreview?.(v);
        }}
        onPointerDown={(e) => e.preventDefault()}
        onClick={() => (r.kind === "propose" ? !disabled && setMaking(true) : !disabled && applyRow(r))}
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
      suggested ? `Suggested: ${tokenLabel(t.name)}` : tokenLabel(t.name),
      t.uses !== undefined ? `${resolvedText({ token: t }) ?? t.value} · ${t.uses} ${t.uses === 1 ? "use" : "uses"}` : (resolvedText({ token: t }) ?? t.value),
      { ...(swatches ? { swatch: t.value } : {}), testId: suggested ? "editor-tokpick-suggested" : "editor-tokpick-token" },
    );
  const focused = sw ? swatchAt(sw, at) : null;

  return (
    <div
      ref={box}
      className="v-tokpick ed-tokpick"
      role="dialog"
      aria-label={`Tokens for ${name}`}
      data-testid="editor-tokpick"
      data-above={pos?.above ? "" : undefined}
      style={pos ? { left: pos.left, top: pos.top, width: WIDTH } : { visibility: "hidden", width: WIDTH }}
      inert={closing}
      onKeyDown={onKey}
    >
      {editable && (
        <div className="v-seg ed-tokpick-seg" role="group" aria-label="What to change" data-testid="editor-tokpick-change">
          <button type="button" aria-pressed={change === "one"} data-testid="editor-tokpick-one" onClick={() => choose("one")}>
            Just this one
          </button>
          <button type="button" aria-pressed={change === "token"} title={edit!.label} data-testid="editor-tokpick-edit" onClick={() => choose("token")}>
            Edit token
          </button>
        </div>
      )}
      {editable && change === "token" ? editForm() : pickerBody()}
    </div>
  );

  /**
   * TK-2: switching puts the frames back as they are: the element's own value, and the token unchanged; typing in
   * Edit token then previews the token itself (every screen), Just this one previews the element.
   */
  function choose(next: TokenChange) {
    if (next === change) return;
    setChange(next);
    if (next === "one") onPreviewToken?.(null);
    else {
      const ok = tokenEditValue(editText, edit!.token, !!swatches);
      onPreviewToken?.(ok);
    }
  }

  /** TK-2 Edit token: the token's value, previewed as the token on every live frame as it is typed; ↵ or Change token writes it. */
  function editForm() {
    const t = edit!.token;
    const next = tokenEditValue(editText, t, !!swatches);
    const hex = hexForInput(next ?? editText) ?? hexForInput(t.value);
    const type = (v: string) => {
      setEditText(v);
      setEditNote(null);
      onPreviewToken?.(tokenEditValue(v, t, !!swatches));
    };
    return (
      <form
        className="ed-tokpick-edit"
        data-testid="editor-tokpick-editform"
        data-mode={edit!.mode ?? "base"}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }}
        onSubmit={(e) => {
          e.preventDefault();
          if (next === null || editBusy) return;
          setEditBusy(true);
          onEditToken!(next).then(
            () => setEditBusy(false),
            (err: unknown) => {
              setEditBusy(false);
              onPreviewToken?.(null);
              setEditNote(err instanceof Error ? err.message : String(err));
            },
          );
        }}
      >
        <p className="ed-tokpick-edit-n">
          {swatches && <span className="v-sw" style={{ background: next ?? t.value }} aria-hidden="true" />}
          <span className="n">{tokenLabel(t.name)}</span>
          {edit!.mode && <span className="r">{edit!.mode}</span>}
        </p>
        <div className="ed-tokpick-edit-row">
          {swatches && hex !== null && (
            <input
              type="color"
              aria-label={`Pick a colour for ${tokenLabel(t.name)}`}
              data-testid="editor-tokpick-edit-colour"
              value={hex}
              onChange={(e) => type(e.target.value)}
            />
          )}
          <input
            autoFocus
            aria-label={`New value for ${tokenLabel(t.name)}`}
            data-testid="editor-tokpick-edit-value"
            spellCheck={false}
            autoComplete="off"
            value={editText}
            aria-invalid={editText.trim() !== t.value.trim() && next === null ? true : undefined}
            onChange={(e) => type(e.target.value)}
          />
        </div>
        <p className="ed-tokpick-none" data-testid="editor-tokpick-edit-says">
          {edit!.says}
        </p>
        {editNote && (
          <p className="ed-tokpick-none" role="status" data-testid="editor-tokpick-edit-note">
            {editNote}
          </p>
        )}
        <button type="submit" className="ip-kit-btn ip-kit-btn--sm" disabled={next === null || editBusy} data-testid="editor-tokpick-edit-apply">
          {editBusy ? "Changing…" : "Change token"}
        </button>
      </form>
    );
  }

  function pickerBody() {
    return (
      <>
        <label className="q">
          <input
            ref={search}
            role="combobox"
            aria-expanded="true"
            aria-controls={`${id}-list`}
            aria-activedescendant={sw && at >= 0 ? `${id}-s${at}` : `${id}-o${Math.max(at, 0)}`}
            aria-label="Search tokens"
            placeholder="Search tokens"
            spellCheck={false}
            autoComplete="off"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        {sw ? (
          <>
            <div ref={grid} className="ed-swatches" role="listbox" id={`${id}-list`} aria-label={`${kind} tokens`}>
              <span className="ed-swatch-ring" data-glide="swatch-ring" aria-hidden="true" hidden />
              {sw.flat.map((t, n) => (
                <div
                  key={t.name}
                  id={`${id}-s${n}`}
                  role="option"
                  className={t.name === current ? "sw on" : "sw"}
                  aria-selected={n === at}
                  aria-label={`${tokenLabel(t.name)}, ${resolvedText({ token: t }) ?? t.value}`}
                  data-highlighted={n === at ? "" : undefined}
                  data-token={t.name}
                  data-testid="editor-tokpick-token"
                  style={{ background: t.value }}
                  // A move, not an enter: the list shifting under a still pointer as you type is not a choice.
                  onPointerMove={() => n !== at && focusSwatch(n)}
                  onPointerDown={(e) => e.preventDefault()}
                  onClick={() => apply({ token: t })}
                >
                  <span className="n">{tokenLabel(t.name)}</span>
                </div>
              ))}
            </div>
            {!sw.flat.length && <p className="ed-tokpick-none">No tokens match.</p>}
            {focused && (
              <p className="ed-tokpick-focus" aria-hidden="true">
                <span className="v-sw" style={{ background: focused.value }} />
                <span className="n">{tokenLabel(focused.name)}</span>
                <span className="r">{resolvedText({ token: focused }) ?? focused.value}</span>
              </p>
            )}
            <div className="ed-tokpick-list" role="listbox" aria-label="More">
              <div className="sep" aria-hidden="true" />
              {model.raw !== null &&
                option({ kind: "raw", value: model.raw }, "Use a raw value…", `${model.raw} · flagged`, { dim: true, testId: "editor-tokpick-raw" })}
              {makeRow()}
            </div>
          </>
        ) : (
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
            {makeRow()}
          </div>
        )}
        <p className="ed-tokpick-foot" aria-hidden="true">
          {sw ? "← → ↑ ↓ move · ↵ applies · Esc closes" : "↑ ↓ move · ↵ applies · Esc closes"}
        </p>
      </>
    );
  }

  function makeRow() {
    if (making && makeValue !== null)
      return (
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
            placeholder={swatches ? "color-brand" : "space-brand"}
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
      );
    const label = makeValue !== null ? (swatches ? "Make a token from this colour" : "Make a token from this value") : "Propose a new token…";
    return option({ kind: "propose" }, label, "", { dim: true, testId: "editor-tokpick-propose" });
  }
}
