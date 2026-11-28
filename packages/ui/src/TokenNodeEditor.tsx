/**
 * A token edited in place on the Design system canvas (the Design system canvas docs page): the editor that opens on a
 * token node when it is clicked. A colour gets the Ink picker (./ColorPicker.tsx), a length a bar to drag and a value
 * to type, a weight its steps, a shadow or anything else its value. Every change previews live in every app frame on
 * the page; Keep writes it as one Design system step, Cancel (Esc) puts the file's value back. All of it goes through
 * ./tokenEdits.ts.
 */
import { useEffect, useRef, useState } from "react";
import { TOKEN_EDITORS, type TokenGroupKind } from "./canvasModel.js";
import { ColorPicker } from "./ColorPicker.js";
import { contrastImpact, keepLabel } from "./tokenEditImpact.js";
import { formatLength, keepProblem, keepToken, lengthRange, modeValue, parseLength, previewEverywhere, type TokenWriter } from "./tokenEdits.js";
import type { Token } from "./tokens.js";
import { tokenModes } from "./systemCanvasModel.js";

export interface TokenNodeEditorProps {
  token: Token;
  kind: TokenGroupKind;
  /** The theme whose value is edited (`default` = the base value). */
  mode: string;
  tokens: readonly Token[];
  api: TokenWriter;
  /** Closed: `kept` when the value was written. */
  onDone: (kept: boolean) => void;
}

const WEIGHTS = ["100", "200", "300", "400", "500", "600", "700", "800", "900"];
/** How long a kept value's preview stays on, while the app takes the file's new value (hot update), in ms. */
const KEEP_PREVIEW_MS = 1500;

export function TokenNodeEditor({ token, kind, mode, tokens, api, onDone }: TokenNodeEditorProps) {
  const start = modeValue(token, mode);
  const [draft, setDraft] = useState(start);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const kept = useRef(false);
  // Live preview in every app frame; the file's value back when the editor closes without Keep.
  useEffect(() => {
    if (draft.trim() && draft.trim() !== start.trim()) previewEverywhere(token.name, draft.trim());
    else previewEverywhere(token.name, null);
  }, [draft, token.name, start]);
  useEffect(
    () => () => {
      if (kept.current) setTimeout(() => previewEverywhere(token.name, null), KEEP_PREVIEW_MS);
      else previewEverywhere(token.name, null);
    },
    [token.name],
  );
  const problem = keepProblem(token, mode, draft);
  const impact = kind === "color" && !problem ? contrastImpact(tokens, token.name, draft.trim()) : null;
  const keep = async () => {
    if (problem || busy) return;
    setBusy(true);
    setError(null);
    try {
      await keepToken(api, token, mode, draft);
      kept.current = true;
      onDone(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };
  const editor = editorFor(kind, token, draft);
  const modes = tokenModes(token);
  return (
    <form
      className="ip-dsc-edit"
      data-testid="token-node-editor"
      data-editor={editor}
      aria-label={`Change ${token.name}`}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onDone(false);
        }
      }}
      onSubmit={(e) => {
        e.preventDefault();
        void keep();
      }}
    >
      <p className="ip-dsc-edit-head">
        <code>{token.name}</code>
        {modes.length > 0 && <span className="ip-muted"> · {mode === "default" ? "default value" : `${mode} value`}</span>}
      </p>
      {modes.length > 0 && (
        <ul className="ip-dsc-modes" aria-label="Values per theme" data-testid="token-node-modes">
          {modes.map((m) => (
            <li key={m.mode} data-active={m.mode === mode || undefined}>
              <span className="ip-dsc-mode-swatch" style={kind === "color" ? { background: m.value } : undefined} aria-hidden="true" />
              <span>{m.mode}</span> <code>{m.value}</code>
            </li>
          ))}
        </ul>
      )}
      {editor === "color" && <ColorPicker label={token.name} value={draft} onChange={setDraft} onCommit={setDraft} />}
      {editor === "length" && <LengthEditor name={token.name} value={draft} onChange={setDraft} />}
      {editor === "unitless" && (
        <label className="ip-dsc-edit-row">
          <input type="range" aria-label={`${token.name} slider`} min={0.8} max={3} step={0.05} value={Number(draft) || 1} onChange={(e) => setDraft(e.target.value)} />
        </label>
      )}
      {editor === "weight" && (
        <div className="ip-seg ip-seg--sm ip-dsc-weights" role="group" aria-label={`${token.name} weight`}>
          {WEIGHTS.map((w) => (
            <button key={w} type="button" aria-pressed={draft.trim() === w} style={{ fontWeight: Number(w) }} onClick={() => setDraft(w)}>
              {w}
            </button>
          ))}
        </div>
      )}
      {editor === "shadow" && <span className="ip-dsc-shadow ip-dsc-edit-sample" style={{ boxShadow: draft }} aria-hidden="true" />}
      <input className="ip-field ip-dsc-edit-value" aria-label={`Value of ${token.name}`} value={draft} spellCheck={false} onChange={(e) => setDraft(e.target.value)} />
      {impact && impact.newlyFailing.length > 0 && (
        <p className="ip-tokens-note ip-tokens-note--error" role="status" data-testid="token-node-failing">
          {impact.newlyFailing.length === 1 ? "1 text/background pair newly fails" : `${impact.newlyFailing.length} text/background pairs newly fail`} WCAG AA
        </p>
      )}
      {problem && draft.trim() !== start.trim() && (
        <p className="ip-muted" data-testid="token-node-problem">
          {problem}
        </p>
      )}
      {error && (
        <p className="ip-tokens-note ip-tokens-note--error" role="alert">
          {error}
        </p>
      )}
      <div className="ip-dsc-edit-foot">
        <button type="button" className="ip-toggle" onClick={() => onDone(false)}>
          Cancel
        </button>
        <button type="submit" className="ip-submit" data-testid="token-node-keep" disabled={!!problem || busy}>
          {busy ? "Keeping…" : keepLabel(impact)}
        </button>
      </div>
      <p className="ip-muted ip-dsc-edit-hint">Previewed on every screen. Keep writes {token.file} as one step you can undo.</p>
    </form>
  );
}

/** Which control a token gets, from its group and its value. */
export function editorFor(kind: TokenGroupKind, token: Pick<Token, "name">, value: string): "color" | "length" | "unitless" | "weight" | "shadow" | "text" {
  const base = TOKEN_EDITORS[kind];
  if (base === "color") return "color";
  if (base === "shadow") return "shadow";
  if (base === "type") {
    if (/weight/i.test(token.name)) return "weight";
    if (parseLength(value)) return "length";
    if (/^\d*\.?\d+$/.test(value.trim())) return "unitless";
    return "text";
  }
  if (base === "length") return parseLength(value) ? "length" : "text";
  return "text";
}

/** A length: drag the bar, or type the number; the unit stays as it was. */
function LengthEditor({ name, value, onChange }: { name: string; value: string; onChange: (v: string) => void }) {
  const l = parseLength(value) ?? { n: 0, unit: "px" };
  const r = lengthRange(l.unit);
  return (
    <div className="ip-dsc-edit-row">
      <input type="range" aria-label={`${name} bar`} data-testid="token-node-bar" min={0} max={Math.max(r.max, l.n)} step={r.step} value={l.n} onChange={(e) => onChange(formatLength({ n: Number(e.target.value), unit: l.unit }))} />
      <input type="number" className="ip-field ip-num" aria-label={`${name} in ${l.unit}`} step={r.step} value={l.n} onChange={(e) => e.target.value !== "" && onChange(formatLength({ n: Number(e.target.value), unit: l.unit }))} />
      <span className="ip-muted">{l.unit}</span>
    </div>
  );
}
