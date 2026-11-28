import { type KeyboardEvent, memo, useEffect, useMemo, useRef, useState } from "react";
import type { TokenRenamePlan } from "./api.js";
import { TokenPreview } from "./TokenPreview.js";
import { TokenImpact } from "./TokenImpact.js";
import { contrastImpact, keepLabel } from "./tokenEditImpact.js";
import { TokenRename } from "./TokenRename.js";
import { groupTokens, KIND_LABELS, newTokenNameProblem, newTokenStart, placementKind, type Token, type TokenKind, tokenReference } from "./tokens.js";
import { BASE_MODE, forceModeTheme, restoreModeTheme, tokenModeColumns, useTokenEditThemes } from "./tokenEdits.js";
import "./token-modes.css";
import { refLocation, type TokenRef, type TokenUsage, usageCountLabel, usagePropertiesLabel } from "./tokenUsage.js";

type Refs = { kind: "loading" } | { kind: "ok"; refs: TokenRef[]; truncated: boolean } | { kind: "error"; message: string };

type Load = { kind: "loading" } | { kind: "ok"; tokens: Token[] } | { kind: "error"; message: string };

export interface TokensPanelProps {
  load: () => Promise<{ tokens: Token[] }>;
  /** Called with `var(--name)` (or the bare name) when a token is clicked. */
  onPick: (reference: string) => void;
  /** Scroll to and highlight this token (the Library's "click a token", #338); `n` changes per request. */
  focus?: { name: string; n: number } | null;
  /**
   * Where used (#356): outline the token's uses on the page (`null`: stop). Without it,
   * the rows have no Where used.
   */
  onWhereUsed?: (token: Token | null) => void;
  /** The overlay's answer for the token being looked up. */
  usage?: TokenUsage | null;
  /** Select every on-page use as one multi-selection (the Library's Find instances path). */
  onSelectAll?: (token: Token) => void;
  /** The source lines that reference a token (`GET /api/tokens/usage`). */
  loadRefs?: (name: string) => Promise<{ refs: TokenRef[]; truncated: boolean }>;
  /**
   * Edit a token's value (#423): preview `value` live on the page's `:root` (`null`: restore).
   * Without it and `onKeep`, the rows have no Edit.
   */
  onPreview?: (name: string, value: string | null) => void;
  /**
   * Keep: write the value into the tokens file (one `tokens` step). With `mode` (`base`, `dark`, …),
   * only that mode's declaration (competitor audit #5). Rejects with why not.
   */
  onKeep?: (token: Token, value: string, mode?: string) => Promise<void>;
  /** Rename a token (#454): the dry run (every file and line that changes). Without it and `onRename`, no Rename…. */
  planRename?: (from: string, to: string) => Promise<TokenRenamePlan>;
  /** Rename the token everywhere (one `tokens` step). Rejects with why not. */
  onRename?: (from: string, to: string) => Promise<void>;
  /**
   * New token (#494): Keep adds it to the tokens file in its group (one `tokens` step). Rejects
   * with why not. Previews through `onPreview`; without both, the groups have no + New token.
   */
  onAdd?: (token: { name: string; value: string; kind?: string }) => Promise<void>;
}

/** `#abc` / `#aabbcc` → `#aabbcc` for `<input type="color">`, else null. */
export function hexForPicker(value: string): string | null {
  const v = value.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(v)) return v;
  if (/^#[0-9a-f]{3}$/.test(v)) return `#${[...v.slice(1)].map((c) => c + c).join("")}`;
  return null;
}

export const LENGTH_UNITS = ["px", "rem", "em", "%"] as const;
/** `16px` → { n: "16", unit: "px" }, else null. */
export function parseLength(value: string): { n: string; unit: string } | null {
  const m = /^(-?\d*\.?\d+)(px|rem|em|%)$/.exec(value.trim());
  return m ? { n: m[1]!, unit: m[2]! } : null;
}

/** Which editor a token gets: a colour, a length, or none (no Edit). */
export function editKind(t: Token, kind: TokenKind): "color" | "length" | null {
  if (kind === "color") return "color";
  if (parseLength(t.value)) return "length";
  return null;
}

/** Why a token's Edit is disabled, or null when it can be edited. */
export function editDisabledReason(t: Token): string | null {
  return t.file.endsWith(".css") ? null : `${t.name} is defined in ${t.file}, not a CSS tokens file, so Inspa can't edit it. Ask your agent to change it.`;
}

/** The project's tokens: exactly what the agent sees. Colour and length tokens can be edited in place (#423). */
export function TokensPanel({ load, onPick, focus, onWhereUsed, usage, onSelectAll, loadRefs, onPreview, onKeep, planRename, onRename, onAdd }: TokensPanelProps) {
  const [state, setState] = useState<Load>({ kind: "loading" });
  const root = useRef<HTMLElement>(null);
  const [active, setActive] = useState<Token | null>(null);
  const [refs, setRefs] = useState<Refs | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [kept, setKept] = useState<number>(0);
  const canEdit = !!onPreview && !!onKeep;
  const [renaming, setRenaming] = useState<string | null>(null);
  const canRename = !!planRename && !!onRename;
  const [adding, setAdding] = useState<TokenKind | null>(null);
  const canAdd = !!onPreview && !!onAdd;

  useEffect(() => {
    if (!active || !loadRefs) {
      setRefs(null);
      return;
    }
    let live = true;
    setRefs({ kind: "loading" });
    loadRefs(active.name).then(
      (r) => live && setRefs({ kind: "ok", refs: r.refs, truncated: r.truncated }),
      (e: unknown) => live && setRefs({ kind: "error", message: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      live = false;
    };
  }, [active, loadRefs]);

  // Leaving the tab (the panel unmounts) removes the outlines too.
  const stop = useRef<(() => void) | null>(null);
  stop.current = active && onWhereUsed ? () => onWhereUsed(null) : null;
  useEffect(() => () => stop.current?.(), []);

  const whereUsed = (t: Token | null) => {
    const next = t && active?.name === t.name ? null : t;
    setActive(next);
    setCopied(null);
    onWhereUsed?.(next);
  };
  const copy = (loc: string) => {
    setCopied(loc);
    try {
      void navigator.clipboard?.writeText(loc).catch(() => {});
    } catch {
      // no clipboard (insecure context, tests): the location is still shown
    }
  };

  useEffect(() => {
    let live = true;
    load().then(
      (r) => live && setState({ kind: "ok", tokens: r.tokens }),
      (e: unknown) => live && setState({ kind: "error", message: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      live = false;
    };
  }, [load, kept]);

  // Leaving the tab mid-edit restores the live value.
  const editingRef = useRef<string | null>(null);
  editingRef.current = editing;
  useEffect(() => () => {
    if (editingRef.current) onPreview?.(editingRef.current, null);
  }, []);

  useEffect(() => {
    if (!focus || state.kind !== "ok") return;
    const el = [...(root.current?.querySelectorAll<HTMLButtonElement>("[data-token]") ?? [])].find((b) => b.dataset.token === focus.name);
    if (!el) return;
    try {
      el.scrollIntoView({ block: "center" });
    } catch {
      // no layout (tests)
    }
    el.focus();
  }, [focus?.n, state.kind]);

  return (
    <aside className="ip-tokens" aria-label="Tokens" ref={root}>
      <div className="ip-tokens-head">
        <strong>Tokens</strong>
        <span className="ip-tokens-sub">What your agent sees · click to use in the prompt</span>
      </div>
      {state.kind === "loading" && <p className="ip-tokens-note">Loading tokens…</p>}
      {state.kind === "error" && (
        <p className="ip-tokens-note ip-tokens-note--error" role="alert">
          Couldn't load tokens: {state.message}
        </p>
      )}
      {state.kind === "ok" && state.tokens.length === 0 && (
        <p className="ip-tokens-note" data-testid="tokens-empty">
          No tokens found. Add a <code>tokens.css</code> (CSS custom properties) or <code>tokens.json</code>, or list your token
          files under <code>"tokens"</code> in <code>inspa.config.json</code>.
        </p>
      )}
      {state.kind === "ok" &&
        groupTokens(state.tokens).map((g) => (
          <section key={g.kind} className="ip-tokens-group">
            <h3>
              {KIND_LABELS[g.kind]} <span className="ip-tokens-count">{g.tokens.length}</span>
              {canAdd && (
                <button
                  type="button"
                  className="ip-token-where ip-token-new"
                  aria-label={`New ${KIND_LABELS[g.kind].toLowerCase()} token`}
                  aria-expanded={adding === g.kind}
                  aria-disabled={editing || (adding && adding !== g.kind) ? true : undefined}
                  title={`Add a ${KIND_LABELS[g.kind].toLowerCase()} token to your tokens file, previewing it on the page first (one Undo)`}
                  onClick={() => {
                    if (editing || (adding && adding !== g.kind)) return;
                    setAdding(adding === g.kind ? null : g.kind);
                  }}
                >
                  + New token
                </button>
              )}
            </h3>
            {canAdd && adding === g.kind && (
              <NewToken
                kind={g.kind}
                all={state.tokens}
                start={newTokenStart(g.kind, g.tokens)}
                onPreview={onPreview!}
                onAdd={onAdd!}
                onDone={(added) => {
                  setAdding(null);
                  if (added) setKept((n) => n + 1);
                }}
              />
            )}
            <ul>
              {g.tokens.map((t) => (
                <li key={t.name} className="ip-token-row">
                  <button
                    type="button"
                    className="ip-token"
                    data-token={t.name}
                    data-focused={focus?.name === t.name ? "" : undefined}
                    title={`${t.name}: ${t.value}${Object.entries(t.themes ?? {}).map(([m, v]) => ` · ${m}: ${v}`).join("")} (${t.file}) — click to insert ${tokenReference(t.name)}`}
                    onClick={() => onPick(tokenReference(t.name))}
                  >
                    {g.kind === "color" && (
                      <span className="ip-swatch" data-testid="swatch" aria-hidden="true" style={{ background: t.value }} />
                    )}
                    {/* Per mode (competitor audit #5): the token's other modes beside its base swatch (Light | Dark). */}
                    {g.kind === "color" &&
                      Object.entries(t.themes ?? {})
                        .slice(0, 3)
                        .map(([mode, v]) => (
                          <span key={mode} className="ip-swatch ip-swatch--mode" data-testid="swatch-mode" data-mode={mode} aria-hidden="true" style={{ background: v }} />
                        ))}
                    <TokenPreview token={t} tokens={state.tokens} />
                    <span className="ip-token-name">{t.name}</span>
                    <span className="ip-token-value">{t.value}</span>
                  </button>
                  {/* Overlaid on the row's right end on hover/focus, so they never take width from the name (#879). */}
                  {(onWhereUsed || (canEdit && editKind(t, g.kind)) || canRename) && (
                    <span className="ip-token-actions">
                      {onWhereUsed && (
                        <button
                          type="button"
                          className="ip-token-where"
                          aria-label={`Where used: ${t.name}`}
                          aria-expanded={active?.name === t.name}
                          title={`Outline every element on this page that uses ${t.name}, and list the files that reference it`}
                          onClick={() => whereUsed(t)}
                        >
                          <ActionIcon d="M8 1.5v3M8 11.5v3M1.5 8h3M11.5 8h3M8 5.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5z" />
                        </button>
                      )}
                      {canEdit && editKind(t, g.kind) && (
                        <button
                          type="button"
                          className="ip-token-where"
                          aria-label={`Edit ${t.name}`}
                          aria-expanded={editing === t.name}
                          // aria-disabled, not disabled, so the tooltip saying why still shows on hover.
                          aria-disabled={editDisabledReason(t) || (editing && editing !== t.name) || adding ? true : undefined}
                          title={editDisabledReason(t) ?? `Change ${t.name} and preview it on the page; Keep writes it to ${t.file}`}
                          onClick={() => {
                            if (editDisabledReason(t) || (editing && editing !== t.name) || adding) return;
                            if (editing === t.name) onPreview!(t.name, null);
                            setEditing(editing === t.name ? null : t.name);
                          }}
                        >
                          <ActionIcon d="M10.5 2.5l3 3L6 13H3v-3l7.5-7.5zM9 4l3 3" />
                        </button>
                      )}
                      {canRename && (
                        <button
                          type="button"
                          className="ip-token-where"
                          aria-label={`Rename ${t.name}`}
                          aria-expanded={renaming === t.name}
                          title={`Rename ${t.name} in its tokens file and every file that uses it (one Undo)`}
                          onClick={() => setRenaming(renaming === t.name ? null : t.name)}
                        >
                          <ActionIcon d="M2 12.5L5 3.5l3 9M3 9.5h4M10 5.5h4M12 5.5v7M10.5 12.5h3" />
                        </button>
                      )}
                    </span>
                  )}
                  {canRename && renaming === t.name && (
                    <TokenRename
                      token={t}
                      plan={planRename!}
                      onRename={onRename!}
                      onDone={(renamed) => {
                        setRenaming(null);
                        if (renamed) setKept((n) => n + 1);
                      }}
                    />
                  )}
                  {canEdit && editing === t.name && (
                    <TokenEditor
                      token={t}
                      kind={editKind(t, g.kind)!}
                      tokens={state.tokens}
                      loadRefs={loadRefs}
                      onPreview={(v) => onPreview!(t.name, v)}
                      onKeep={(v, mode) => (mode === undefined ? onKeep!(t, v) : onKeep!(t, v, mode))}
                      onDone={(keptIt) => {
                        setEditing(null);
                        if (keptIt) setKept((n) => n + 1);
                      }}
                    />
                  )}
                  {active?.name === t.name && (
                    <WhereUsed
                      token={t}
                      usage={usage?.name === t.name ? usage : null}
                      refs={refs}
                      copied={copied}
                      onCopy={copy}
                      onSelectAll={onSelectAll}
                      onClose={() => whereUsed(null)}
                    />
                  )}
                </li>
              ))}
            </ul>
          </section>
        ))}
    </aside>
  );
}

/** A row action's 14px stroke icon; the button's aria-label and title carry its name (#879: text labels squeezed the token name). */
const ActionIcon = memo(function ActionIcon({ d }: { d: string }) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      <path d={d} />
    </svg>
  );
});

export function WhereUsed({
  token,
  usage,
  refs,
  copied,
  onCopy,
  onSelectAll,
  onClose,
  onPage = true,
}: {
  /** False where no page is open to look on (the canvas home): only the code references show. */
  onPage?: boolean;
  token: Token;
  usage: TokenUsage | null;
  refs: Refs | null;
  copied: string | null;
  onCopy: (loc: string) => void;
  onSelectAll?: (token: Token) => void;
  onClose: () => void;
}) {
  return (
    <div className="ip-token-usage" role="region" aria-label={`Where ${token.name} is used`} data-testid="token-usage">
      <div className="ip-token-usage-head">
        <span data-testid="token-usage-count">
          {!onPage ? "Where it is used in code" : usage ? usageCountLabel(usage.count) : "Looking on this page…"}
          {onPage && usage && usage.count > 0 && <span className="ip-token-usage-props"> {usagePropertiesLabel(usage.properties)}</span>}
        </span>
        {onPage && onSelectAll && (
          <button type="button" disabled={!usage || usage.count === 0} onClick={() => onSelectAll(token)}>
            Select all
          </button>
        )}
        <button type="button" aria-label="Close Where used" onClick={onClose}>
          ×
        </button>
      </div>
      {refs && (
        <div className="ip-token-usage-files">
          <h4>In code</h4>
          {refs.kind === "loading" && <p className="ip-tokens-note">Searching files…</p>}
          {refs.kind === "error" && (
            <p className="ip-tokens-note ip-tokens-note--error" role="alert">
              Couldn't search files: {refs.message}
            </p>
          )}
          {refs.kind === "ok" && refs.refs.length === 0 && <p className="ip-tokens-note">No file references it.</p>}
          {refs.kind === "ok" && refs.refs.length > 0 && (
            <ul>
              {refs.refs.map((r) => {
                const loc = refLocation(r);
                return (
                  <li key={loc}>
                    <button
                      type="button"
                      className="ip-token-ref"
                      data-testid="token-ref"
                      title={`${r.text}\nClick to copy ${loc}`}
                      onClick={() => onCopy(loc)}
                    >
                      <span className="ip-token-ref-loc">{loc}</span>
                      {r.definition && <span className="ip-token-ref-tag">defined</span>}
                      <span className="ip-token-ref-text">{r.text}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {refs.kind === "ok" && refs.truncated && <p className="ip-tokens-note">Showing the first {refs.refs.length}.</p>}
          {copied && (
            <p className="ip-tokens-note" role="status">
              Copied {copied}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

export function TokenEditor({
  token,
  kind,
  tokens,
  loadRefs,
  onPreview,
  onKeep,
  onDone,
}: {
  token: Token;
  kind: "color" | "length";
  /** Every token, for the contrast impact (#751). */
  tokens: readonly Token[];
  loadRefs?: (name: string) => Promise<{ refs: TokenRef[]; truncated: boolean }>;
  onPreview: (value: string | null) => void;
  onKeep: (value: string, mode?: string) => Promise<void>;
  onDone: (kept: boolean) => void;
}) {
  // Per mode (competitor audit #5): one column per mode (Light | Dark …), each with its own draft.
  const appThemes = useTokenEditThemes();
  const [columns] = useState(() => tokenModeColumns(token, appThemes));
  const [activeMode, setActiveMode] = useState(columns[0]?.mode ?? "");
  const active = columns.find((c) => c.mode === activeMode) ?? null;
  const [drafts, setDrafts] = useState<Record<string, string>>(() =>
    Object.fromEntries((columns.length ? columns : [{ mode: "", value: token.value }]).map((c) => [c.mode, c.value])),
  );
  const draft = drafts[activeMode] ?? token.value;
  const original = active?.value ?? token.value;
  const setDraft = (v: string) => setDrafts((d) => ({ ...d, [activeMode]: v }));
  const text = draft;
  const setText = setDraft;
  const len = parseLength(draft);
  // A length's number and unit, kept apart so "1" then "." doesn't lose the unit.
  const [unitPick, setUnitPick] = useState(parseLength(token.value)?.unit ?? "px");
  const [nText, setNText] = useState<Record<string, string>>({});
  const n = nText[activeMode] ?? len?.n ?? "";
  const unit = len?.unit ?? unitPick;
  const setN = (v: string) => {
    setNText((m) => ({ ...m, [activeMode]: v }));
    setDraft(v.trim() ? `${v.trim()}${unit}` : "");
  };
  const setUnit = (u: string) => {
    setUnitPick(u);
    if (n.trim()) setDraft(`${n.trim()}${u}`);
  };
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const okValue = (v: string) => !!v.trim() && !/[;{}]/.test(v) && (kind === "length" ? !!parseLength(v.trim()) : true);
  const value = draft.trim();
  const valid = okValue(value);
  const changed = valid && value !== original.trim();
  // Every mode whose draft is a valid change: what Keep writes.
  const edits = columns.length
    ? columns.filter((c) => okValue(drafts[c.mode] ?? "") && (drafts[c.mode] ?? "").trim() !== c.value.trim()).map((c) => ({ mode: c.mode, value: drafts[c.mode]!.trim() }))
    : changed
      ? [{ mode: undefined, value }]
      : [];
  // The tokens as this mode resolves them, for the contrast impact.
  const modeTokens = useMemo(
    () => (active && active.mode !== BASE_MODE ? tokens.map((t) => ({ ...t, value: t.themes?.[active.mode] ?? t.value })) : tokens),
    [tokens, active],
  );
  // Impact (#751): the text/background pairs this value flips (colour tokens only).
  const impact = useMemo(
    () => (kind === "color" && changed ? contrastImpact(modeTokens, token.name, value) : null),
    [kind, changed, modeTokens, token.name, value],
  );

  // The mode being edited is the one the canvas shows (its theme forced on every screen).
  useEffect(() => {
    if (active) forceModeTheme(active);
  }, [active]);
  // Ending the edit (any way) puts the theme back.
  useEffect(() => () => restoreModeTheme(), []);

  // Live preview: every valid change goes to the page's :root (in the mode's forced theme).
  useEffect(() => {
    if (valid) onPreview(value);
    else if (columns.length) onPreview(null);
  }, [value, valid]);

  const cancel = () => {
    onPreview(null);
    onDone(false);
  };
  const keep = () => {
    if (!edits.length || saving) return;
    setSaving(true);
    setError(null);
    // One write per changed mode, in column order.
    edits
      .reduce<Promise<void>>((p, e) => p.then(() => onKeep(e.value, e.mode)), Promise.resolve())
      .then(
        () => {
          onPreview(null);
          onDone(true);
        },
        (e: unknown) => {
          setSaving(false);
          setError(e instanceof Error ? e.message : String(e));
        },
      );
  };
  const keys = (e: KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      keep();
    } else if (e.key === "Escape") {
      e.preventDefault();
      cancel();
    }
  };

  return (
    <div className="ip-token-edit" role="group" aria-label={`Edit ${token.name}`} data-testid="token-edit" onKeyDown={keys}>
      {columns.length > 0 && (
        <div className="ip-token-modes" role="group" aria-label={`${token.name} modes`} data-testid="token-modes">
          {columns.map((c) => {
            const d = (drafts[c.mode] ?? c.value).trim();
            const edited = okValue(d) && d !== c.value.trim();
            return (
              <button
                key={c.mode}
                type="button"
                className="ip-toggle ip-token-mode"
                data-mode={c.mode}
                aria-pressed={c.mode === activeMode}
                title={`${c.label}: ${d}${c.declared ? "" : " (inherits the base value; Keep adds a " + c.mode + " value)"} · shows this mode on the canvas`}
                onClick={() => setActiveMode(c.mode)}
              >
                {kind === "color" && <span className="ip-swatch" aria-hidden="true" style={{ background: okValue(d) ? d : c.value }} />}
                <span className="ip-token-mode-label">{c.label}</span>
                <span className="ip-token-mode-value">{d}</span>
                {edited && <span className="ip-token-mode-dot" aria-label="changed" />}
              </button>
            );
          })}
        </div>
      )}
      <div className="ip-token-edit-fields">
        {kind === "color" ? (
          <>
            <input
              type="color"
              aria-label={`${token.name} colour`}
              value={hexForPicker(text) ?? "#000000"}
              onChange={(e) => setText(e.target.value)}
            />
            <input type="text" className="ip-input" aria-label={`${token.name} value`} spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} />
          </>
        ) : (
          <>
            <input type="number" className="ip-input" aria-label={`${token.name} number`} step="any" value={n} onChange={(e) => setN(e.target.value)} />
            <select className="ip-input" aria-label={`${token.name} unit`} value={unit} onChange={(e) => setUnit(e.target.value)}>
              {LENGTH_UNITS.map((u) => (
                <option key={u} value={u}>
                  {u}
                </option>
              ))}
            </select>
          </>
        )}
      </div>
      <p className="ip-tokens-note">
        {active ? (
          <>
            Previewing {active.label.toLowerCase()} on the canvas · was <code>{active.value}</code>
            {active.declared ? "" : " (inherited)"}. Keep writes {edits.length > 1 ? `${edits.length} modes` : "it"} to your tokens file (one Undo
            {edits.length > 1 ? " per mode" : ""}).
          </>
        ) : (
          <>
            Previewing on the page · was <code>{token.value}</code>. Keep writes it to <code>{token.file}</code> (one Undo).
          </>
        )}
      </p>
      <TokenImpact name={token.name} loadRefs={loadRefs} impact={impact} />
      {error && (
        <p className="ip-tokens-note ip-tokens-note--error" role="alert">
          Couldn't keep it: {error}
        </p>
      )}
      <div className="ip-token-edit-actions">
        <button type="button" className="ip-submit" disabled={!edits.length || saving} onClick={keep}>
          {saving ? "Keeping…" : keepLabel(impact)}
        </button>
        <button type="button" className="ip-cancel" disabled={saving} onClick={cancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/**
 * + New token (#494): a name that follows the group's naming, a value, a live preview on the
 * page's `:root` (the #423 preview path), then Keep adds it to the tokens file in its group.
 */
export function NewToken({
  kind,
  all,
  start,
  onPreview,
  onAdd,
  onDone,
}: {
  kind: TokenKind;
  all: Token[];
  start: string;
  onPreview: (name: string, value: string | null) => void;
  onAdd: (token: { name: string; value: string; kind?: string }) => Promise<void>;
  onDone: (added: boolean) => void;
}) {
  const label = KIND_LABELS[kind].toLowerCase();
  const length = kind === "spacing" || kind === "radius";
  const [name, setName] = useState(start);
  const [text, setText] = useState("");
  const [n, setN] = useState("");
  const [unit, setUnit] = useState("px");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const to = name.trim();
  const value = length ? (n.trim() ? `${n.trim()}${unit}` : "") : text.trim();
  const valueOk = !!value && value.length <= 200 && !/[;{}]/.test(value) && (!length || !!parseLength(value));
  const problem = newTokenNameProblem(to, value, kind, all);
  const ready = valueOk && !problem;

  useEffect(() => nameRef.current?.focus(), []);

  // Live preview under the new name; a renamed or invalid draft restores the old one.
  const shown = useRef<string | null>(null);
  useEffect(() => {
    if (shown.current && (!ready || shown.current !== to)) {
      onPreview(shown.current, null);
      shown.current = null;
    }
    if (ready) {
      onPreview(to, value);
      shown.current = to;
    }
  }, [to, value, ready]);
  useEffect(() => () => {
    if (shown.current) onPreview(shown.current, null);
  }, []);

  const cancel = () => onDone(false);
  const keep = () => {
    if (!ready || saving) return;
    setSaving(true);
    setError(null);
    const k = placementKind(kind);
    onAdd({ name: to, value, ...(k ? { kind: k } : {}) }).then(
      () => onDone(true),
      (e: unknown) => {
        setSaving(false);
        setError(e instanceof Error ? e.message : String(e));
      },
    );
  };
  const keys = (e: KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      keep();
    } else if (e.key === "Escape") {
      e.preventDefault();
      cancel();
    }
  };

  return (
    <div className="ip-token-edit" role="group" aria-label={`New ${label} token`} data-testid="token-new" onKeyDown={keys}>
      <div className="ip-token-edit-fields">
        <input
          ref={nameRef}
          type="text"
          className="ip-input"
          aria-label="New token name"
          aria-invalid={to !== start && problem ? true : undefined}
          spellCheck={false}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <div className="ip-token-edit-fields">
        {kind === "color" ? (
          <>
            <input type="color" aria-label="New token colour" value={hexForPicker(text) ?? "#000000"} onChange={(e) => setText(e.target.value)} />
            <input type="text" className="ip-input" aria-label="New token value" placeholder="#7c3aed" spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} />
          </>
        ) : length ? (
          <>
            <input type="number" className="ip-input" aria-label="New token number" step="any" value={n} onChange={(e) => setN(e.target.value)} />
            <select className="ip-input" aria-label="New token unit" value={unit} onChange={(e) => setUnit(e.target.value)}>
              {LENGTH_UNITS.map((u) => (
                <option key={u} value={u}>
                  {u}
                </option>
              ))}
            </select>
          </>
        ) : (
          <input type="text" className="ip-input" aria-label="New token value" spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} />
        )}
      </div>
      {to !== start && problem ? (
        <p className="ip-tokens-note ip-tokens-note--error" data-testid="token-new-problem">
          {problem}
        </p>
      ) : (
        <p className="ip-tokens-note">
          {ready ? (
            <>
              Previewing <code>{to}</code> on the page. Keep adds it to your tokens file with the other {label} tokens (one Undo).
            </>
          ) : (
            <>Name it and give it a value to preview it on the page.</>
          )}
        </p>
      )}
      {error && (
        <p className="ip-tokens-note ip-tokens-note--error" role="alert">
          Couldn't add it: {error}
        </p>
      )}
      <div className="ip-token-edit-actions">
        <button type="button" className="ip-submit" disabled={!ready || saving} onClick={keep}>
          {saving ? "Keeping…" : "Keep"}
        </button>
        <button type="button" className="ip-cancel" disabled={saving} onClick={cancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}
