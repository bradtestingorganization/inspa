/**
 * The Design system (master doc, DS boards and E08 PN-5, PN-6; classic SystemView and SystemCanvas): a Large sheet
 * with three tabs. It is a sheet, not a second canvas page: the boards are read and edited one thing at a time (a
 * token's modes, a component's variants, a fix's preview), which is what a sheet's header, body and footer are for,
 * and it keeps one camera and one set of frames on the canvas. Opened from the mark's menu or the Library panel.
 *
 * - Tokens: grouped by kind, light and dark side by side with their uses; select one to edit each mode in place
 *   (the swatch previews as you type; Keep writes the tokens file as one step, Revert drops it) and read where it's used.
 * - Components: every shared component, with a live grid of its variants (rows) by state (columns), drawn by the app's
 *   harness page; Add to canvas puts it on the canvas as a frame. "Not in Next yet" when the app has no harness page.
 * - Health: values written by hand (with the token they equal, Snap), unused tokens (Remove), each previewed before it
 *   is written.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import type { LibComponent, LibToken, LibTokenDefinition, LibTokenRef, SystemAuditLite } from "../panels/commands.js";
import {
  filterComponents,
  filterTokens,
  groupByFolder,
  groupTokens,
  KIND_LABELS,
  resolveValue,
  swatches,
  tokenKind,
  tokenLabel,
  variantLine,
} from "../panels/library.js";
import { Sheet } from "../sheets/Sheet.js";
import { useCommands } from "../stores.js";
import type { SystemFix, SystemFixPlan } from "./commands.js";
import {
  cellProps,
  healthLabel,
  heat,
  KIND_WORDS,
  aliasOf,
  editTarget,
  editTargetLine,
  modesOf,
  newTokenName,
  PICKER_FALLBACK,
  pickerHex,
  rawGroups,
  snapFix,
  unusedTokens,
  usesOf,
  variantColumns,
  variantRows,
  type RawGroup,
} from "./model.js";
import { useLiveTokenPreview } from "./livePreview.js";
import "./system.css";

type Tab = "tokens" | "components" | "health";
type Load<T> = { s: "loading" } | { s: "failed"; why: string } | { s: "ready"; v: T };
const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

interface Data {
  tokens: LibToken[];
  components: LibComponent[];
  harness: boolean;
  audit: SystemAuditLite | null;
  /** Each token's definitions (TK-4 model): where an edit goes, or why it is refused. Null when the host can't say. */
  model: Record<string, LibTokenDefinition[]> | null;
}

export function SystemSheet({ onClose, closing }: { onClose: () => void; closing: boolean }) {
  const { panels } = useCommands();
  const [tab, setTab] = useState<Tab>("tokens");
  const [load, setLoad] = useState<Load<Data>>({ s: "loading" });

  const read = useCallback(async () => {
    if (!panels?.loadTokens && !panels?.loadComponents) throw new Error("The design system isn't available here.");
    const [t, c, audit, model] = await Promise.all([
      panels.loadTokens?.() ?? { tokens: [], files: [] },
      panels.loadComponents?.() ?? { components: [], harness: true },
      panels.loadAudit?.().catch(() => null) ?? null,
      panels.loadTokenModel?.().catch(() => null) ?? null,
    ]);
    return { tokens: t.tokens, components: c.components, harness: c.harness, audit, model } satisfies Data;
  }, [panels]);

  const refresh = useCallback(() => {
    read().then(
      (v) => setLoad({ s: "ready", v }),
      (e) => setLoad((cur) => (cur.s === "ready" ? cur : { s: "failed", why: why(e) })),
    );
  }, [read]);
  useEffect(refresh, [refresh]);

  const data = load.s === "ready" ? load.v : null;
  const groups = useMemo(() => (data ? rawGroups(data.audit, data.tokens) : []), [data]);
  const unused = useMemo(() => (data ? unusedTokens(data.tokens, data.audit) : []), [data]);
  const health = data?.audit ? healthLabel(groups, unused) : null;
  const subtitle = data ? `${data.tokens.length} tokens · ${data.components.length} components${health ? ` · ${health}` : ""}` : undefined;

  return (
    <Sheet size="lg" title="Design system" {...(subtitle ? { subtitle } : {})} onClose={onClose} closing={closing} testId="system-sheet">
      <div className="ed-sys">
        <div className="ed-sys-tabs" role="tablist" aria-label="Design system">
          {(["tokens", "components", "health"] as const).map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={tab === t}
              className="ed-sys-tab ed-press"
              data-testid={`system-tab-${t}`}
              onClick={() => setTab(t)}
            >
              {t === "tokens" ? "Tokens" : t === "components" ? "Components" : "Health"}
              {t === "health" && health && health !== "On system" ? <span className="ed-sys-badge">{health.split(" ")[0]}</span> : null}
            </button>
          ))}
        </div>
        {load.s === "loading" ? (
          <p className="ed-empty">Reading your design system…</p>
        ) : load.s === "failed" ? (
          <p className="ed-empty" role="alert">
            {load.why}
          </p>
        ) : tab === "tokens" ? (
          <TokensTab data={load.v} onChanged={refresh} />
        ) : tab === "components" ? (
          <ComponentsTab data={load.v} />
        ) : (
          <HealthTab data={load.v} groups={groups} unused={unused} onChanged={refresh} />
        )}
      </div>
    </Sheet>
  );
}

// ---- Tokens ----

function Swatch({ value, all }: { value: string; all: readonly LibToken[] }) {
  const colour = swatches({ name: "", value, file: "" }, all);
  return <i className="ed-sys-sw" style={colour ? { background: colour.light } : undefined} data-none={colour ? undefined : ""} aria-hidden="true" />;
}

function TokensTab({ data, onChanged }: { data: Data; onChanged: () => void }) {
  const [query, setQuery] = useState("");
  const [name, setName] = useState<string | null>(null);
  const shown = useMemo(() => groupTokens(filterTokens(data.tokens, query), data.tokens), [data.tokens, query]);
  const max = useMemo(() => Math.max(0, ...data.tokens.map((t) => usesOf(data.audit, t.name) ?? 0)), [data]);
  const token = data.tokens.find((t) => t.name === name) ?? null;
  return (
    <div className="ed-sys-split">
      <div className="ed-sys-list">
        <input
          className="ip-kit-input"
          type="search"
          placeholder="Find a token"
          aria-label="Find a token"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <NewToken all={data.tokens} onAdded={(n) => (onChanged(), setName(n))} />
        {!shown.length ? <p className="ed-empty">{query ? `No tokens match “${query}”.` : "No tokens in this project yet."}</p> : null}
        {shown.map((g) => (
          <section key={g.kind} aria-label={KIND_LABELS[g.kind]}>
            <h3 className="ed-sys-h">
              {KIND_LABELS[g.kind]} <span>{g.tokens.length}</span>
            </h3>
            <ul className="ed-sys-rows">
              {g.tokens.map((t) => {
                const sw = swatches(t, data.tokens);
                const n = usesOf(data.audit, t.name);
                return (
                  <li key={t.name}>
                    <button
                      type="button"
                      className="ed-sys-tok ed-press"
                      aria-current={name === t.name ? "true" : undefined}
                      data-testid="system-token"
                      onClick={() => setName(t.name)}
                    >
                      {g.kind === "color" ? (
                        <span className="ed-sys-pair" title={sw ? "Light · dark" : undefined}>
                          <i className="ed-sys-sw" style={sw ? { background: sw.light } : undefined} />
                          <i className="ed-sys-sw" style={sw ? { background: sw.dark } : undefined} />
                        </span>
                      ) : null}
                      <span className="ed-sys-name">{tokenLabel(t.name)}</span>
                      <span className="ed-sys-val">{t.value}</span>
                      {t.themes ? <span className="ed-sys-val ed-sys-val--dark">{Object.values(t.themes)[0]}</span> : null}
                      <span className="ed-sys-uses" title={n === null ? undefined : `${n} uses`}>
                        <b style={{ transform: `scaleX(${heat(n, max)})` }} />
                        <em>{n ?? ""}</em>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
      <aside className="ed-sys-detail" aria-label="Token">
        {token ? (
          <TokenDetail key={token.name} token={token} all={data.tokens} audit={data.audit} defs={data.model?.[token.name]} onChanged={onChanged} />
        ) : (
          <p className="ed-empty">Select a token to edit its values and see where it is used.</p>
        )}
      </aside>
    </div>
  );
}

/** Options for "Alias of": every other token, by name. */
function AliasOptions({ all, except }: { all: readonly LibToken[]; except?: string }) {
  return (
    <>
      {all
        .filter((t) => t.name !== except)
        .map((t) => (
          <option key={t.name} value={t.name}>
            {t.name}
          </option>
        ))}
    </>
  );
}

/** TK-2 Add a token: a name and a value, or an alias of another token (`var(--other)`). One `tokens` step. */
function NewToken({ all, onAdded }: { all: readonly LibToken[]; onAdded: (name: string) => void }) {
  const { panels } = useCommands();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!panels?.addToken) return null;
  const full = newTokenName(name);
  const taken = !!full && all.some((t) => t.name === full);
  const add = async () => {
    if (!full || !value.trim() || taken) return;
    setBusy(true);
    setError(null);
    try {
      await panels.addToken!({ name: full, value: value.trim() });
      setOpen(false);
      setName("");
      setValue("");
      onAdded(full);
    } catch (e) {
      setError(why(e));
    } finally {
      setBusy(false);
    }
  };
  if (!open)
    return (
      <button type="button" className="ip-kit-btn ip-kit-btn--sm ed-sys-new" data-testid="system-token-new" onClick={() => setOpen(true)}>
        + New token
      </button>
    );
  return (
    <form
      className="ed-sys-newform"
      data-testid="system-token-new-form"
      onSubmit={(e) => {
        e.preventDefault();
        void add();
      }}
    >
      <input
        className="ip-kit-input"
        placeholder="--color-brand-700"
        aria-label="New token name"
        spellCheck={false}
        value={name}
        autoFocus
        onChange={(e) => setName(e.target.value)}
      />
      <input
        className="ip-kit-input"
        placeholder="Value"
        aria-label="New token value"
        spellCheck={false}
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      <select
        className="ip-kit-input"
        aria-label="New token alias of"
        value={aliasOf(value) ?? ""}
        onChange={(e) => setValue(e.target.value ? `var(${e.target.value})` : "")}
      >
        <option value="">Alias of…</option>
        <AliasOptions all={all} />
      </select>
      {taken ? <p className="ed-sys-err">{full} already exists.</p> : null}
      {error ? (
        <p className="ed-sys-err" role="alert">
          {error}
        </p>
      ) : null}
      <div className="ed-sys-actions">
        <button
          type="submit"
          className="ip-kit-btn ip-kit-btn--sm ip-kit-btn--primary"
          disabled={!full || !value.trim() || taken || busy}
          data-testid="system-token-add"
        >
          {busy ? "Adding…" : "Add"}
        </button>
        <button type="button" className="ip-kit-btn ip-kit-btn--sm" onClick={() => (setOpen(false), setError(null))}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function TokenDetail({
  token,
  all,
  audit,
  defs,
  onChanged,
}: {
  token: LibToken;
  all: readonly LibToken[];
  audit: SystemAuditLite | null;
  defs: readonly LibTokenDefinition[] | undefined;
  onChanged: () => void;
}) {
  const { panels } = useCommands();
  const modes = modesOf(token);
  // TK-2 line 7 (TK-4 #1693): where each mode's edit lands, said before the edit; a mode the engine refuses says why.
  const targets = modes.map((m) => ({ mode: m.mode, label: m.label, target: editTarget(defs, m.mode) }));
  const refusedIn = (mode: string) => {
    const t = targets.find((x) => x.mode === mode)?.target;
    return t && "refused" in t ? t.refused : null;
  };
  const refusals = [...new Set(targets.flatMap((t) => (t.target && "refused" in t.target ? [t.target.refused] : [])))];
  const where = editTargetLine(targets);
  const showWhere = where !== null && targets.some((t) => t.target && "file" in t.target && t.target.file !== token.file);
  const [notice, setNotice] = useState<string | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refs, setRefs] = useState<Load<{ refs: LibTokenRef[]; truncated: boolean }>>({ s: "loading" });
  const dirty = modes.filter((m) => draft[m.mode] !== undefined && draft[m.mode] !== m.value);
  const colour = tokenKind(token) === "color";
  // TK-2 instant preview: every live frame shows the value as it is typed, before anything is written.
  const preview = useLiveTokenPreview();
  const edit = (mode: string, value: string, was: string) => {
    setNotice(null);
    setDraft((d) => ({ ...d, [mode]: value }));
    preview(token.name, value.trim() && value !== was ? value.trim() : null);
  };
  const [aliasMode, setAliasMode] = useState(modes[0]!.mode);
  const revert = () => {
    setDraft({});
    setError(null);
    preview(token.name, null);
  };

  useEffect(() => {
    let live = true;
    if (!panels?.tokenRefs) return setRefs({ s: "ready", v: { refs: [], truncated: false } });
    panels.tokenRefs(token.name).then(
      (v) => live && setRefs({ s: "ready", v }),
      (e) => live && setRefs({ s: "failed", why: why(e) }),
    );
    return () => {
      live = false;
    };
  }, [panels, token.name]);

  const keep = async () => {
    if (!panels?.setTokenValue) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      let said: string | null = null;
      for (const m of dirty) said = (await panels.setTokenValue(token.name, draft[m.mode]!.trim(), m.mode))?.notice ?? said;
      setDraft({});
      setNotice(said);
      onChanged();
      // The source has the value now; Hot reload brings it in, then the preview steps aside.
      setTimeout(() => preview(token.name, null), 800);
    } catch (e) {
      // Refused or failed: the frames show their real value again, and the sheet says why.
      preview(token.name, null);
      setError(why(e));
    } finally {
      setBusy(false);
    }
  };

  const n = usesOf(audit, token.name);
  return (
    <div className="ed-sys-token" data-testid="system-token-detail">
      <h3 className="ed-sys-title">{token.name}</h3>
      <p className="ed-sys-meta">
        {n === null
          ? "Uses unknown"
          : n === 0
            ? "Not used yet"
            : `${n} use${n === 1 ? "" : "s"}${audit?.uses[token.name] ? ` in ${audit.uses[token.name]!.files.length} file${audit.uses[token.name]!.files.length === 1 ? "" : "s"}` : ""}`}{" "}
        · {token.file}
      </p>
      {showWhere ? (
        <p className="ed-sys-meta" data-testid="system-token-where">
          {where}
        </p>
      ) : null}
      {refusals.map((r) => (
        <p key={r} className="ed-sys-err" data-testid="system-token-refused">
          {r}
        </p>
      ))}
      {modes.map((m) => {
        const v = draft[m.mode] ?? m.value;
        return (
          <label key={m.mode} className="ed-sys-mode">
            <span>{m.label}</span>
            <Swatch value={resolveValue(v, all) ?? v} all={all} />
            <input
              className="ip-kit-input"
              value={v}
              spellCheck={false}
              disabled={!panels?.setTokenValue || busy || refusedIn(m.mode) !== null}
              aria-label={`${token.name} ${m.label}`}
              onFocus={() => setAliasMode(m.mode)}
              onChange={(e) => edit(m.mode, e.target.value, m.value)}
            />
            {colour ? (
              <input
                type="color"
                className="ed-sys-pick"
                value={pickerHex(resolveValue(v, all) ?? v) ?? PICKER_FALLBACK}
                disabled={!panels?.setTokenValue || busy || refusedIn(m.mode) !== null}
                aria-label={`Pick ${token.name} ${m.label}`}
                data-testid="system-token-pick"
                onChange={(e) => edit(m.mode, e.target.value, m.value)}
              />
            ) : null}
          </label>
        );
      })}
      {panels?.setTokenValue ? (
        <label className="ed-sys-mode ed-sys-alias">
          <span>Alias</span>
          <i aria-hidden="true" />
          <select
            className="ip-kit-input"
            aria-label={`${token.name} alias of`}
            data-testid="system-token-alias"
            disabled={busy || refusedIn(aliasMode) !== null}
            value={aliasOf(draft[aliasMode] ?? modes.find((m) => m.mode === aliasMode)?.value ?? "") ?? ""}
            onChange={(e) => {
              const was = modes.find((m) => m.mode === aliasMode)!.value;
              if (e.target.value) edit(aliasMode, `var(${e.target.value})`, was);
            }}
          >
            <option value="">{modes.length > 1 ? `Point ${modes.find((m) => m.mode === aliasMode)!.label} at…` : "Point at…"}</option>
            <AliasOptions all={all} except={token.name} />
          </select>
        </label>
      ) : null}
      {error ? (
        <p className="ed-sys-err" role="alert">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p className="ed-sys-meta" role="status" data-testid="system-token-notice">
          {notice}
        </p>
      ) : null}
      <div className="ed-sys-actions">
        <button
          type="button"
          className="ip-kit-btn ip-kit-btn--sm ip-kit-btn--primary"
          disabled={!dirty.length || busy}
          onClick={keep}
          data-testid="system-token-keep"
        >
          {busy ? "Writing…" : "Keep"}
        </button>
        <button type="button" className="ip-kit-btn ip-kit-btn--sm" disabled={!dirty.length || busy} onClick={revert}>
          Revert
        </button>
        {!panels?.setTokenValue ? <span className="ed-sys-meta">Editing isn't available here.</span> : null}
      </div>
      <h4 className="ed-sys-h">Where it's used</h4>
      {refs.s === "loading" ? (
        <p className="ed-empty">Looking…</p>
      ) : refs.s === "failed" ? (
        <p className="ed-empty">{refs.why}</p>
      ) : !refs.v.refs.length ? (
        <p className="ed-empty">Nothing references it.</p>
      ) : (
        <ul className="ed-sys-refs" data-testid="system-token-refs">
          {refs.v.refs.map((r) => (
            <li key={`${r.file}:${r.line}`}>
              <code>
                {r.file}:{r.line}
              </code>
              {r.definition ? <span className="ed-sys-meta"> definition</span> : null}
              <span className="ed-sys-text">{r.text.trim()}</span>
            </li>
          ))}
          {refs.v.truncated ? <li className="ed-sys-meta">And more.</li> : null}
        </ul>
      )}
    </div>
  );
}

// ---- Components ----

function ComponentsTab({ data }: { data: Data }) {
  const { system } = useCommands();
  const [query, setQuery] = useState("");
  const [pick, setPick] = useState<string | null>(null);
  const [onCanvas, setOnCanvas] = useState<Set<string>>(new Set());
  const [note, setNote] = useState<string | null>(null);
  const groups = useMemo(() => groupByFolder(filterComponents(data.components, query)), [data.components, query]);
  const key = (c: LibComponent) => `${c.file}#${c.name}`;
  const c = data.components.find((x) => key(x) === pick) ?? data.components.find((x) => x.shared) ?? data.components[0] ?? null;

  useEffect(() => {
    system?.onCanvas?.().then(
      (l) => setOnCanvas(new Set(l)),
      () => undefined,
    );
  }, [system]);

  const place = async (comp: LibComponent) => {
    setNote(null);
    try {
      await system!.placeComponent!(comp);
      setOnCanvas((s) => new Set(s).add(key(comp)));
      setNote(`${comp.name} is on the canvas.`);
    } catch (e) {
      setNote(why(e));
    }
  };

  return (
    <div className="ed-sys-split">
      <div className="ed-sys-list">
        <input
          className="ip-kit-input"
          type="search"
          placeholder="Find a component"
          aria-label="Find a component"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {!groups.length ? <p className="ed-empty">{query ? `No components match “${query}”.` : "No components yet."}</p> : null}
        {groups.map((g) => (
          <section key={g.folder} aria-label={g.folder}>
            <h3 className="ed-sys-h">
              {g.folder} <span>{g.components.length}</span>
            </h3>
            <ul className="ed-sys-rows">
              {g.components.map((x) => (
                <li key={key(x)}>
                  <button
                    type="button"
                    className="ed-sys-tok ed-press"
                    aria-current={c && key(c) === key(x) ? "true" : undefined}
                    data-testid="system-component"
                    onClick={() => setPick(key(x))}
                  >
                    <span className="ed-sys-name">{x.name}</span>
                    <span className="ed-sys-val">{variantLine(x)}</span>
                    <span className="ed-sys-uses">
                      <em>{x.uses ? `used ${x.uses}` : ""}</em>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      <div className="ed-sys-detail ed-sys-detail--wide">
        {c ? (
          <>
            <div className="ed-sys-head">
              <div>
                <h3 className="ed-sys-title">{c.name}</h3>
                <p className="ed-sys-meta">
                  {c.file} · {c.uses ? `used ${c.uses} time${c.uses === 1 ? "" : "s"}` : "not used yet"}
                </p>
              </div>
              <button
                type="button"
                className="ip-kit-btn ip-kit-btn--sm"
                disabled={!system?.placeComponent || !data.harness || onCanvas.has(key(c))}
                title={!data.harness ? "Component previews are not in Next yet." : undefined}
                onClick={() => void place(c)}
                data-testid="system-add-to-canvas"
              >
                {onCanvas.has(key(c)) ? "On the canvas" : "Add to canvas"}
              </button>
            </div>
            {note ? (
              <p className="ed-sys-meta" role="status">
                {note}
              </p>
            ) : null}
            {!data.harness ? (
              <p className="ed-empty" data-testid="system-not-in-next">
                Component previews are not in Next yet. They need the component harness, which only Vite projects have for now.
              </p>
            ) : (
              <VariantGrid key={key(c)} c={c} />
            )}
          </>
        ) : (
          <p className="ed-empty">No components to show.</p>
        )}
      </div>
    </div>
  );
}

function VariantGrid({ c }: { c: LibComponent }) {
  const { system } = useCommands();
  const rows = variantRows(c);
  const cols = variantColumns(c);
  return (
    <div className="ed-sys-grid" style={{ gridTemplateColumns: `140px repeat(${cols.length}, minmax(160px, 1fr))` }} data-testid="system-variant-grid">
      <span />
      {cols.map((col) => (
        <span key={col.label} className="ed-sys-colh">
          {col.label}
        </span>
      ))}
      {rows.map((row) => (
        <Row key={row.label} label={row.label}>
          {cols.map((col) => {
            const url = system?.cellUrl?.(c, cellProps(c, row), col.id) ?? null;
            return url ? (
              <iframe
                key={col.label}
                className="ed-sys-cell"
                src={url}
                title={`${c.name} ${row.label} ${col.label}`}
                loading="lazy"
                sandbox="allow-scripts allow-same-origin"
                tabIndex={-1}
              />
            ) : (
              <span key={col.label} className="ed-sys-cell ed-sys-cell--none">
                Start the app to see it
              </span>
            );
          })}
        </Row>
      ))}
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <span className="ed-sys-rowh">{label}</span>
      {children}
    </>
  );
}

// ---- Health ----

function HealthTab({ data, groups, unused, onChanged }: { data: Data; groups: RawGroup[]; unused: LibToken[]; onChanged: () => void }) {
  const { system } = useCommands();
  const [plan, setPlan] = useState<{ title: string; fix: SystemFix; plan: SystemFixPlan } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const snap = snapFix(groups);
  const byKind = (["color", "spacing", "radius", "font-size"] as const)
    .map((k) => ({ k, groups: groups.filter((g) => g.kind === k) }))
    .filter((x) => x.groups.length);

  const preview = async (title: string, fix: SystemFix) => {
    if (!system?.fix) return;
    setBusy(true);
    setError(null);
    try {
      setPlan({ title, fix, plan: await system.fix(fix, true) });
    } catch (e) {
      setError(why(e));
    } finally {
      setBusy(false);
    }
  };
  const apply = async () => {
    if (!plan || !system?.fix) return;
    setBusy(true);
    try {
      await system.fix(plan.fix);
      setPlan(null);
      onChanged();
    } catch (e) {
      setError(why(e));
    } finally {
      setBusy(false);
    }
  };

  if (!data.audit) return <p className="ed-empty">The audit isn't available here.</p>;
  const off = groups.reduce((a, g) => a + g.sites.length, 0);
  return (
    <div className="ed-sys-health" data-testid="system-health">
      <div className="ed-sys-stats">
        <div>
          <b>{off}</b>
          <span>hand-written values{data.audit.rawTruncated ? " (first ones)" : ""}</span>
        </div>
        <div>
          <b>{unused.length}</b>
          <span>unused tokens</span>
        </div>
        <div>
          <b>{data.audit.files}</b>
          <span>files read</span>
        </div>
        <button
          type="button"
          className="ip-kit-btn ip-kit-btn--sm ip-kit-btn--primary"
          disabled={!snap || !system?.fix || busy}
          onClick={() => snap && void preview("Snap every matching value to its token", snap)}
          data-testid="system-snap-all"
        >
          Snap all to tokens
        </button>
      </div>
      {error ? (
        <p className="ed-sys-err" role="alert">
          {error}
        </p>
      ) : null}
      {plan ? (
        <div className="ed-sys-plan" role="group" aria-label="Preview" data-testid="system-fix-plan">
          <b>{plan.title}</b>
          <p className="ed-sys-meta">
            {plan.plan.summary || `${plan.plan.changes.length} lines in ${plan.plan.files.length} files`}
            {plan.plan.stale ? ` · ${plan.plan.stale} changed since the audit and will be skipped` : ""}
          </p>
          <ul className="ed-sys-refs">
            {plan.plan.changes.slice(0, 8).map((c) => (
              <li key={`${c.file}:${c.line}`}>
                <code>
                  {c.file}:{c.line}
                </code>
                <span className="ed-sys-text">
                  {c.before.trim()} → {c.after === null ? "removed" : c.after.trim()}
                </span>
              </li>
            ))}
          </ul>
          <div className="ed-sys-actions">
            <button type="button" className="ip-kit-btn ip-kit-btn--sm ip-kit-btn--primary" disabled={busy} onClick={apply} data-testid="system-fix-apply">
              {busy ? "Writing…" : "Apply"}
            </button>
            <button type="button" className="ip-kit-btn ip-kit-btn--sm" disabled={busy} onClick={() => setPlan(null)}>
              Cancel
            </button>
          </div>
        </div>
      ) : null}
      {!byKind.length && !unused.length ? <p className="ed-empty">On system. Nothing is written by hand, and every token is used.</p> : null}
      {byKind.map(({ k, groups: gs }) => (
        <section key={k} aria-label={KIND_WORDS[k]}>
          <h3 className="ed-sys-h">
            {KIND_WORDS[k]} <span>{gs.reduce((a, g) => a + g.sites.length, 0)}</span>
          </h3>
          <ul className="ed-sys-rows">
            {gs.slice(0, 12).map((g) => (
              <li key={g.value} className="ed-sys-hrow">
                {k === "color" ? <i className="ed-sys-sw" style={{ background: g.value }} aria-hidden="true" /> : null}
                <span className="ed-sys-name">{g.value}</span>
                <span className="ed-sys-meta">
                  {g.sites.length}× · {g.sites[0]!.file.split("/").pop()}
                </span>
                {g.token ? (
                  <button
                    type="button"
                    className="ip-kit-btn ip-kit-btn--sm"
                    disabled={!system?.fix || busy}
                    onClick={() => void preview(`Snap ${g.value} to ${g.token}`, snapFix([g])!)}
                  >
                    Snap to {tokenLabel(g.token)}
                  </button>
                ) : (
                  <span className="ed-sys-meta">no token has this value</span>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {unused.length ? (
        <section aria-label="Unused tokens">
          <h3 className="ed-sys-h">
            Unused tokens <span>{unused.length}</span>
          </h3>
          <ul className="ed-sys-rows">
            {unused.slice(0, 20).map((t) => (
              <li key={t.name} className="ed-sys-hrow">
                <span className="ed-sys-name">{t.name}</span>
                <span className="ed-sys-meta">{t.value}</span>
                <button
                  type="button"
                  className="ip-kit-btn ip-kit-btn--sm"
                  disabled={!system?.fix || busy}
                  onClick={() => void preview(`Remove ${t.name}`, { kind: "remove", name: t.name })}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
