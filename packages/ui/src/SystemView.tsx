/**
 * The System view: the design system as one view, the same in the canvas home's left bar and the editor's left
 * panel (its System tab).
 *
 * - **Overview**: how many components and tokens, and the design-system health (the design check's off-system count),
 *   which opens the check.
 * - **Tokens** by what they are: colours as a swatch grid (light and dark split when the tokens have a dark value),
 *   type as live samples, spacing and radius as small scales. Click one for its value, where it is used (outlined on
 *   the page, and the source lines), Select all, Change this token and Rename.
 * - **Components** by folder: icon, name, uses. Hover shows one live thumbnail at a time; click opens the component;
 *   the ⋯ menu has what else can be done with it; a row drags onto the canvas.
 * - **Search** across both (one field); the arrow keys walk the results.
 *
 * Performance: a section renders its rows only while it is open (the first is open, the rest shut), rows are memoised,
 * and there is never more than one thumbnail frame, on hover.
 */
import { type KeyboardEvent, memo, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AppRoute } from "./api.js";
import { COMPONENT_DRAG_TYPE } from "./CanvasComponentNode.js";
import type { CanvasShotQuery } from "./CanvasShot.js";
import { ComponentDetailView, type ComponentsPanelProps } from "./ComponentsPanel.js";
import { type CatalogComponent, componentId, usesText } from "./components.js";
import { Icon } from "./Icon.js";
import { initialProps, libraryUrl } from "./library.js";
import { cellShotQuery, rendered } from "./renderOnce.js";
import { SystemHealth } from "./SystemHealth.js";
import { byUsage, componentsIn, healthIssues, screenContext, splitUnused, type SystemAudit, type SystemFix, type SystemFixPlan, tokensIn, usesOf } from "./systemHealthModel.js";
import {
  darkValue,
  folderKey,
  healthText,
  overviewText,
  refUses,
  SECTION_LABELS,
  sectionTokenKind,
  swatchBackground,
  swatchTitle,
  systemContents,
  type TokenSection,
  tokenKey,
  usesLabel,
} from "./systemViewModel.js";
import { TokenPreview } from "./TokenPreview.js";
import { editDisabledReason, editKind, NewToken, TokenEditor, type TokensPanelProps, WhereUsed } from "./TokensPanel.js";
import { TokenRename } from "./TokenRename.js";
import { KIND_LABELS, newTokenStart, type Token, tokenKind, tokenReference } from "./tokens.js";
import type { TokenRef } from "./tokenUsage.js";

type Load<T> = { kind: "loading" } | { kind: "ok"; value: T } | { kind: "error"; message: string };
type Refs = { kind: "loading" } | { kind: "ok"; refs: TokenRef[]; truncated: boolean } | { kind: "error"; message: string };
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** One thing the ⋯ menu offers for a component. */
export interface ComponentAction {
  id: string;
  label: string;
  run: (c: CatalogComponent, id: string) => void;
}

export interface SystemViewProps {
  /** The component catalog; null when the server has none. */
  loadComponents: (() => Promise<CatalogComponent[]>) | null;
  /** The project's tokens; null when the server has none. */
  loadTokens: (() => Promise<Token[]>) | null;
  /** The app's dev server, for the hover thumbnail (the harness page); null or `thumbnails: false` = no thumbnail. */
  appUrl?: string | null;
  thumbnails?: boolean;
  /** The design check (off-system values). `off: null` = not checked yet; no `onOpen` = the summary is not a button. */
  health?: { off: number | null; title?: string; onOpen?: () => void } | null;
  /** The Library (the editor's second view): with it, a segmented control switches System | Library. */
  library?: ReactNode;
  view?: "system" | "library";
  onView?: (v: "system" | "library") => void;
  /** Click a component (the canvas: open its component view in the editor). */
  onOpenComponent?: (c: CatalogComponent, id: string) => void;
  /** Click a component in the editor: its props and uses here, and the component on the canvas. Wins over onOpenComponent. */
  detail?: Pick<ComponentsPanelProps, "loadDetail" | "onSelectSite" | "missing" | "onView" | "viewing">;
  /** The ⋯ menu's actions (Copy path is always there). */
  componentActions?: readonly ComponentAction[];
  /** Rows drag onto the canvas (a component node, #1377). */
  dragComponents?: boolean;
  /** Token actions, as on the Tokens list. Each one left out is not offered. */
  onPickToken?: (reference: string) => void;
  tokenFocus?: TokensPanelProps["focus"];
  onWhereUsed?: TokensPanelProps["onWhereUsed"];
  usage?: TokensPanelProps["usage"];
  onSelectTokenUses?: TokensPanelProps["onSelectAll"];
  loadRefs?: TokensPanelProps["loadRefs"];
  onPreview?: TokensPanelProps["onPreview"];
  onKeep?: TokensPanelProps["onKeep"];
  planRename?: TokensPanelProps["planRename"];
  onRename?: TokensPanelProps["onRename"];
  onAdd?: TokensPanelProps["onAdd"];
  /** The design system in one read (`GET /api/system/audit`): uses for every row, health, and what is on a screen. */
  loadAudit?: (() => Promise<SystemAudit>) | null;
  /** One-click fixes (`POST /api/system/fix`): previewed, then one undoable step. */
  fixSystem?: ((fix: SystemFix, dryRun?: boolean) => Promise<SystemFixPlan>) | undefined;
  /** The screen being looked at: the view leads with the tokens and components on it. */
  context?: { route: AppRoute; routes: readonly AppRoute[] } | null;
  /** The shot service: the hover card is a picture taken once, not a live frame. */
  shotUrl?: ((q: CanvasShotQuery) => string) | undefined;
}

export function SystemView(p: SystemViewProps) {
  const library = p.library !== undefined && p.library !== null;
  const view = library ? (p.view ?? "system") : "system";
  return (
    <div className="ip-sys" data-testid="system-view">
      {library && (
        <div className="ip-system-views">
          <span className="ip-seg ip-seg--sm" role="group" aria-label="System view">
            <button type="button" className="ip-toggle" aria-pressed={view === "system"} onClick={() => p.onView?.("system")}>
              System
            </button>
            <button type="button" className="ip-toggle" aria-pressed={view === "library"} onClick={() => p.onView?.("library")}>
              Library
            </button>
          </span>
        </div>
      )}
      {view === "library" ? p.library : <SystemBody {...p} />}
    </div>
  );
}

function useLoad<T>(load: (() => Promise<T>) | null, rev = 0): Load<T> | null {
  const [state, setState] = useState<Load<T> | null>(load ? { kind: "loading" } : null);
  useEffect(() => {
    if (!load) {
      setState(null);
      return;
    }
    let live = true;
    load().then(
      (value) => live && setState({ kind: "ok", value }),
      (e: unknown) => live && setState({ kind: "error", message: errText(e) }),
    );
    return () => {
      live = false;
    };
  }, [load, rev]);
  return state;
}

const NO_TOKENS: Token[] = [];
const NO_COMPONENTS: CatalogComponent[] = [];

function SystemBody(p: SystemViewProps) {
  const [rev, setRev] = useState(0);
  const tokensState = useLoad(p.loadTokens, rev);
  const compsState = useLoad(p.loadComponents);
  const tokens = tokensState?.kind === "ok" ? tokensState.value : NO_TOKENS;
  const comps = compsState?.kind === "ok" ? compsState.value : NO_COMPONENTS;
  const [query, setQuery] = useState("");
  // The audit: every token's uses (rows lead with the most used), health, and the files each screen is made of.
  const [auditRev, setAuditRev] = useState(0);
  const auditState = useLoad(p.loadAudit ?? null, rev * 1000 + auditRev);
  const audit = auditState?.kind === "ok" ? auditState.value : null;
  const issues = useMemo(() => healthIssues(tokens, audit), [tokens, audit]);
  const ctx = useMemo(() => (p.context && audit ? screenContext(p.context.route, p.context.routes, audit) : null), [p.context, audit]);
  const [scope, setScope] = useState<"screen" | "all">("screen");
  const searchingNow = !!query.trim();
  const onScreen = !!ctx?.specific && scope === "screen" && !searchingNow;
  const contents = useMemo(() => {
    const all = systemContents(tokens, comps, query);
    if (!onScreen || !ctx || !audit) return all;
    const keepT = new Set(tokensIn(ctx.files, tokens, audit));
    const keepC = new Set(componentsIn(ctx.files, comps));
    return {
      tokens: all.tokens.map((g) => ({ ...g, tokens: g.tokens.filter((t) => keepT.has(t)) })).filter((g) => g.tokens.length > 0),
      folders: all.folders.map((g) => ({ ...g, components: g.components.filter((c) => keepC.has(c)) })).filter((g) => g.components.length > 0),
      matches: keepT.size + keepC.size,
    };
  }, [tokens, comps, query, onScreen, ctx, audit]);
  const allContents = useMemo(() => (query || onScreen ? systemContents(tokens, comps, "") : contents), [tokens, comps, query, contents, onScreen]);
  const [showUnused, setShowUnused] = useState<ReadonlySet<string>>(() => new Set());
  const root = useRef<HTMLDivElement>(null);

  // Sections: the first one open, the rest shut until opened. A search opens every section with a match.
  const firstKey = allContents.tokens[0] ? tokenKey(allContents.tokens[0].section) : allContents.folders[0] ? folderKey(allContents.folders[0].folder) : null;
  const [openKeys, setOpenKeys] = useState<ReadonlySet<string> | null>(null);
  const searching = !!query.trim();
  const isOpen = (key: string) => searching || (openKeys ? openKeys.has(key) : key === firstKey);
  const toggle = useCallback(
    (key: string) =>
      setOpenKeys((cur) => {
        const next = new Set(cur ?? (firstKey ? [firstKey] : []));
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      }),
    [firstKey],
  );
  const openSection = (key: string) =>
    setOpenKeys((cur) => {
      const base = cur ?? new Set(firstKey ? [firstKey] : []);
      return base.has(key) ? base : new Set([...base, key]);
    });

  // ---- Tokens: the one being looked at, its references, its uses count, and the edit forms. ----
  const [active, setActive] = useState<Token | null>(null);
  const [refs, setRefs] = useState<Refs | null>(null);
  const [counts, setCounts] = useState<ReadonlyMap<string, { n: number; truncated: boolean }>>(() => new Map());
  const [copied, setCopied] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [adding, setAdding] = useState<TokenSection | null>(null);
  const canEdit = !!p.onPreview && !!p.onKeep;
  const canRename = !!p.planRename && !!p.onRename;
  const canAdd = !!p.onPreview && !!p.onAdd;
  const { loadRefs, onWhereUsed } = p;

  useEffect(() => {
    if (!active || !loadRefs) {
      setRefs(null);
      return;
    }
    let live = true;
    setRefs({ kind: "loading" });
    loadRefs(active.name).then(
      (r) => {
        if (!live) return;
        setRefs({ kind: "ok", refs: r.refs, truncated: r.truncated });
        setCounts((m) => new Map(m).set(active.name, { n: refUses(r.refs), truncated: r.truncated }));
      },
      (e: unknown) => live && setRefs({ kind: "error", message: errText(e) }),
    );
    return () => {
      live = false;
    };
  }, [active, loadRefs]);

  // Leaving the view removes the page's outlines and restores a value being previewed.
  const leaving = useRef<() => void>(() => {});
  leaving.current = () => {
    if (active) onWhereUsed?.(null);
    if (editing) p.onPreview?.(editing, null);
  };
  useEffect(() => () => leaving.current(), []);

  const latest = useRef(p);
  latest.current = p;
  const tokensRef = useRef(tokens);
  tokensRef.current = tokens;
  const activeRef = useRef(active);
  activeRef.current = active;
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const showToken = useCallback(
    (t: Token | null) => {
      const cur = activeRef.current;
      const next = t && cur?.name === t.name ? null : t;
      setActive(next);
      onWhereUsed?.(next);
      setCopied(null);
      if (editingRef.current) latest.current.onPreview?.(editingRef.current, null);
      setEditing(null);
      setRenaming(null);
    },
    [onWhereUsed],
  );
  const pickToken = useCallback(
    (name: string) => {
      const t = tokensRef.current.find((x) => x.name === name);
      if (t) showToken(t);
    },
    [showToken],
  );
  const copy = (text: string) => {
    setCopied(text);
    try {
      void navigator.clipboard?.writeText(text).catch(() => {});
    } catch {
      // no clipboard (insecure context, tests): the text is still shown
    }
  };

  // The Library's "click a token" (#338): open its section, show it, focus it.
  const [focusName, setFocusName] = useState<string | null>(null);
  useEffect(() => {
    const f = p.tokenFocus;
    if (!f || tokensState?.kind !== "ok") return;
    const t = tokens.find((x) => x.name === f.name);
    if (!t) return;
    setQuery("");
    const g = allContents.tokens.find((x) => x.tokens.includes(t));
    if (g) openSection(tokenKey(g.section));
    setFocusName(t.name);
  }, [p.tokenFocus?.n, tokensState?.kind]);
  useLayoutEffect(() => {
    if (!focusName) return;
    const el = [...(root.current?.querySelectorAll<HTMLElement>("[data-token]") ?? [])].find((b) => b.dataset.token === focusName);
    if (!el) return;
    try {
      el.scrollIntoView({ block: "center" });
    } catch {
      // no layout (tests)
    }
    el.focus();
    setFocusName(null);
  });

  // ---- Components: the one open in the editor's detail, the ⋯ menu, the hover thumbnail. ----
  const [openId, setOpenId] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ c: CatalogComponent; id: string; top: number; left: number } | null>(null);
  const menuOpen = useRef(false);
  const [thumb, setThumb] = useState<{ c: CatalogComponent; top: number; left: number } | null>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
  }, []);
  const compsRef = useRef(comps);
  compsRef.current = comps;
  const thumbsOn = !!p.thumbnails && !!p.appUrl;

  const openComponent = useCallback((c: CatalogComponent) => {
    const id = componentId(c, compsRef.current);
    setThumb(null);
    if (latest.current.detail) setOpenId(id);
    else latest.current.onOpenComponent?.(c, id);
  }, []);
  const openMenu = useCallback((c: CatalogComponent, at: DOMRect) => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
    setThumb(null);
    setMenu((cur) => (cur?.c === c ? null : { c, id: componentId(c, compsRef.current), top: at.bottom + 4, left: at.right }));
  }, []);
  const hover = useCallback(
    (c: CatalogComponent | null, at?: DOMRect) => {
      if (hoverTimer.current) clearTimeout(hoverTimer.current);
      hoverTimer.current = null;
      if (!c || !at || !thumbsOn || menuOpen.current) {
        setThumb(null);
        return;
      }
      // A short wait, so moving down the list doesn't load a frame per row. Beside the panel, not over it.
      const edge = root.current?.getBoundingClientRect().right ?? at.right;
      hoverTimer.current = setTimeout(() => setThumb({ c, top: Math.max(8, Math.min(at.top, window.innerHeight - 216)), left: Math.max(edge, at.right) + 8 }), 250);
    },
    [thumbsOn],
  );

  // The ⋯ menu closes on Escape and on a press outside it.
  const menuEl = useRef<HTMLDivElement>(null);
  menuOpen.current = !!menu;
  useEffect(() => {
    if (!menu) return;
    const down = (e: Event) => {
      if (!menuEl.current?.contains(e.target as Node)) setMenu(null);
    };
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setMenu(null);
      }
    };
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("keydown", key, true);
    menuEl.current?.querySelector<HTMLButtonElement>("button")?.focus();
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("keydown", key, true);
    };
  }, [menu]);

  // The arrow keys walk the search field and every visible row and swatch.
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const t = e.target as HTMLElement;
    if (!t.matches("[data-sys-item], .ip-sys-search input")) return;
    const items = [...(root.current?.querySelectorAll<HTMLElement>(".ip-sys-search input, [data-sys-item]") ?? [])];
    const i = items.indexOf(t);
    const next = items[i + (e.key === "ArrowDown" ? 1 : -1)];
    if (!next) return;
    e.preventDefault();
    next.focus();
  };

  if (openId && p.detail) {
    return (
      <div className="ip-sys-body">
        <ComponentDetailView
          id={openId}
          loadDetail={p.detail.loadDetail}
          onBack={() => setOpenId(null)}
          onSelectSite={p.detail.onSelectSite}
          missing={p.detail.missing ?? null}
          {...(p.detail.onView ? { onView: p.detail.onView } : {})}
          viewing={p.detail.viewing ?? null}
        />
      </div>
    );
  }

  const tokenCount = tokensState?.kind === "ok" ? tokens.length : null;
  const compCount = compsState?.kind === "ok" ? comps.length : null;
  const health = p.health ? healthText(p.health.off) : null;
  const loading = tokensState?.kind === "loading" || compsState?.kind === "loading";

  return (
    <div className="ip-sys-body" ref={root} onKeyDown={keys}>
      <div className="ip-sys-overview" data-testid="system-overview">
        <span className="ip-sys-counts ip-num">{loading && tokenCount === null && compCount === null ? "Loading…" : overviewText(compCount, tokenCount)}</span>
        {health &&
          (p.health?.onOpen ? (
            <button
              type="button"
              className="ip-sys-health"
              data-state={p.health.off ? "warn" : "ok"}
              data-testid="system-health"
              title={p.health.title ?? (p.health.off ? "Values that bypass your tokens: open the design check to see and fix them" : "Every value checked uses your tokens")}
              onClick={p.health.onOpen}
            >
              <Icon name={p.health.off ? "warn" : "ok"} />
              {health}
            </button>
          ) : (
            <span className="ip-sys-health" data-state={p.health?.off ? "warn" : "ok"} data-testid="system-health" title={p.health?.title}>
              <Icon name={p.health?.off ? "warn" : "ok"} />
              {health}
            </span>
          ))}
      </div>
      <label className="ip-field ip-field--sm ip-sys-search">
        <Icon name="search" />
        <span className="ip-sr-only">Search tokens and components</span>
        <input
          type="search"
          placeholder="Search tokens and components"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && query) {
              e.preventDefault();
              e.stopPropagation();
              setQuery("");
            }
          }}
        />
      </label>
      {ctx?.specific && p.context && !searching && (
        <span className="ip-seg ip-seg--sm ip-sys-scope" role="group" aria-label="Show">
          <button type="button" className="ip-toggle" aria-pressed={scope === "screen"} data-testid="system-scope-screen" title={`The tokens and components ${p.context.route.path} is made of, most used first`} onClick={() => setScope("screen")}>
            On <code>{p.context.route.path}</code>
          </button>
          <button type="button" className="ip-toggle" aria-pressed={scope === "all"} data-testid="system-scope-all" onClick={() => setScope("all")}>
            All
          </button>
        </span>
      )}
      {p.loadAudit && !searching && (
        <SystemHealth
          issues={issues}
          loading={auditState?.kind === "loading"}
          error={auditState?.kind === "error" ? auditState.message : null}
          fix={p.fixSystem}
          limit={3}
          onApplied={() => {
            setRev((n) => n + 1);
            setAuditRev((n) => n + 1);
          }}
        />
      )}
      {tokensState?.kind === "error" && (
        <p className="ip-tokens-note ip-tokens-note--error" role="alert">
          Couldn't load tokens: {tokensState.message}
        </p>
      )}
      {compsState?.kind === "error" && (
        <p className="ip-tokens-note ip-tokens-note--error" role="alert">
          Couldn't load components: {compsState.message}
        </p>
      )}
      {searching && contents.matches === 0 && <p className="ip-tokens-note" data-testid="system-no-match">Nothing matches “{query.trim()}”.</p>}

      {contents.tokens.length > 0 && <h2 className="ip-sys-title">Tokens</h2>}
      {contents.tokens.map((g) => {
        const key = tokenKey(g.section);
        const open = isOpen(key) || adding === g.section;
        const kind = sectionTokenKind(g.section);
        const label = KIND_LABELS[kind].toLowerCase();
        const shown = active && g.tokens.find((t) => t.name === active.name);
        // Most used first; tokens nothing uses wait behind a toggle (never while searching).
        const ordered = byUsage(g.tokens, audit);
        const split = searching ? { used: ordered, unused: [] as Token[] } : splitUnused(ordered, audit);
        const rows = showUnused.has(key) ? ordered : split.used;
        const usesFor = (t: Token) => {
          const n = usesOf(audit, t.name);
          return n !== null ? { n, truncated: false } : (counts.get(t.name) ?? null);
        };
        return (
          <section key={key} className="ip-sys-section" data-testid="system-section" data-key={key}>
            <h3 className="ip-sys-head">
              <button type="button" className="ip-sys-toggle" aria-expanded={open} data-sys-item onClick={() => toggle(key)}>
                <Icon name={open ? "chevron-down" : "chevron-right"} />
                <span className="ip-sys-name">{SECTION_LABELS[g.section]}</span>
                <span className="ip-sys-meta ip-num">{g.tokens.length}</span>
              </button>
              {canAdd && !searching && (
                <button
                  type="button"
                  className="ip-sys-add"
                  aria-label={`New ${label} token`}
                  aria-expanded={adding === g.section}
                  title={`Add a ${label} token to your tokens file, previewing it on the page first (one Undo)`}
                  onClick={() => setAdding(adding === g.section ? null : g.section)}
                >
                  <Icon name="plus" />
                </button>
              )}
            </h3>
            {canAdd && adding === g.section && (
              <NewToken
                kind={kind}
                all={tokens}
                start={newTokenStart(kind, allContents.tokens.find((x) => x.section === g.section)?.tokens ?? g.tokens)}
                onPreview={p.onPreview!}
                onAdd={p.onAdd!}
                onDone={(added) => {
                  setAdding(null);
                  if (added) setRev((n) => n + 1);
                }}
              />
            )}
            {open && (
              <ul className="ip-sys-rows" aria-label={`${SECTION_LABELS[g.section]} tokens`}>
                {rows.map((t) => (
                  <TokenRow
                    key={t.name}
                    token={t}
                    tokens={tokens}
                    uses={usesFor(t)}
                    swatch={g.section === "color" ? swatchBackground(t, tokens) : null}
                    active={active?.name === t.name}
                    focused={p.tokenFocus?.name === t.name}
                    onPick={pickToken}
                  />
                ))}
              </ul>
            )}
            {open && split.unused.length > 0 && (
              <button
                type="button"
                className="ip-sys-unused"
                data-testid="system-show-unused"
                aria-expanded={showUnused.has(key)}
                onClick={() =>
                  setShowUnused((cur) => {
                    const next = new Set(cur);
                    if (next.has(key)) next.delete(key);
                    else next.add(key);
                    return next;
                  })
                }
              >
                {showUnused.has(key) ? "Hide unused" : `${split.unused.length} unused`}
              </button>
            )}
            {open && shown && (
              <TokenDetail
                token={shown}
                tokens={tokens}
                uses={counts.get(shown.name) ?? null}
                refs={refs}
                copied={copied}
                onCopy={copy}
                p={p}
                editing={editing === shown.name}
                renaming={renaming === shown.name}
                canEdit={canEdit}
                canRename={canRename}
                onEdit={() => {
                  if (editing === shown.name) p.onPreview?.(shown.name, null);
                  setEditing(editing === shown.name ? null : shown.name);
                }}
                onRenameOpen={() => setRenaming(renaming === shown.name ? null : shown.name)}
                onDone={(changed) => {
                  setEditing(null);
                  setRenaming(null);
                  if (changed) {
                    showToken(null);
                    setRev((n) => n + 1);
                  }
                }}
                onClose={() => showToken(null)}
              />
            )}
          </section>
        );
      })}
      {tokensState?.kind === "ok" && tokens.length === 0 && !searching && (
        <p className="ip-tokens-note" data-testid="tokens-empty">
          No tokens found. Add a <code>tokens.css</code> (CSS custom properties) or <code>tokens.json</code>, or list your token files under{" "}
          <code>"tokens"</code> in <code>inspa.config.json</code>.
        </p>
      )}

      {contents.folders.length > 0 && <h2 className="ip-sys-title">Components</h2>}
      {contents.folders.map((f) => {
        const key = folderKey(f.folder);
        const open = isOpen(key);
        return (
          <section key={key} className="ip-sys-section" data-testid="components-group" data-key={key}>
            <h3 className="ip-sys-head">
              <button type="button" className="ip-sys-toggle" aria-expanded={open} data-sys-item onClick={() => toggle(key)} title={f.shared ? "Shared components folder" : undefined}>
                <Icon name={open ? "chevron-down" : "chevron-right"} />
                <code className="ip-sys-name">{f.folder}</code>
                <span className="ip-sys-meta ip-num">{f.components.length}</span>
              </button>
            </h3>
            {open && (
              <ul className="ip-sys-rows">
                {[...f.components].sort((a, b) => b.uses - a.uses).map((c) => (
                  <ComponentRow
                    key={`${c.file}#${c.name}`}
                    c={c}
                    drag={!!p.dragComponents}
                    menuOpen={menu?.c === c}
                    onOpen={openComponent}
                    onMenu={openMenu}
                    onHover={hover}
                  />
                ))}
              </ul>
            )}
          </section>
        );
      })}
      {compsState?.kind === "ok" && comps.length === 0 && !searching && (
        <p className="ip-tokens-note" data-testid="components-empty">
          No components found. Inspa lists exported PascalCase components from your <code>.tsx</code> files; shared ones come from{" "}
          <code>src/components</code> or the <code>"components"</code> folders in <code>inspa.config.json</code>.
        </p>
      )}

      {menu && (
        <div
          ref={menuEl}
          className="ip-sys-menu"
          role="menu"
          aria-label={`${menu.c.name} actions`}
          style={{ top: menu.top, left: menu.left }}
          data-testid="system-component-menu"
        >
          {(p.componentActions ?? []).map((a) => (
            <button
              key={a.id}
              type="button"
              role="menuitem"
              className="ip-sys-menu-item"
              onClick={() => {
                setMenu(null);
                a.run(menu.c, menu.id);
              }}
            >
              {a.label}
            </button>
          ))}
          <button
            type="button"
            role="menuitem"
            className="ip-sys-menu-item"
            title={`Copy ${menu.c.file}:${menu.c.line}`}
            onClick={() => {
              copy(`${menu.c.file}:${menu.c.line}`);
              setMenu(null);
            }}
          >
            Copy file path
          </button>
        </div>
      )}
      {copied && !active && (
        <p className="ip-tokens-note" role="status">
          Copied <code>{copied}</code>
        </p>
      )}
      {thumb && thumbsOn && <Thumbnail appUrl={p.appUrl!} c={thumb.c} top={thumb.top} left={thumb.left} shotUrl={p.shotUrl} />}
    </div>
  );
}

/**
 * One token row: its preview (a colour chip, split light and dark when it has a dark value; a type sample, a spacing
 * bar, a radius), name, and its uses once known (else its value).
 */
const TokenRow = memo(function TokenRow({
  token,
  tokens,
  uses,
  swatch,
  active,
  focused,
  onPick,
}: {
  token: Token;
  tokens: readonly Token[];
  uses: { n: number; truncated: boolean } | null;
  /** A colour token: what its chip paints. */
  swatch: string | null;
  active: boolean;
  focused: boolean;
  onPick: (name: string) => void;
}) {
  return (
    <li>
      <button
        type="button"
        className="ip-sys-row ip-sys-row--token"
        data-sys-item
        data-token={token.name}
        data-focused={focused ? "" : undefined}
        aria-expanded={active}
        title={swatch ? swatchTitle(token) : `${token.name}: ${token.value} (${token.file})`}
        data-unused={uses?.n === 0 || undefined}
        onClick={() => onPick(token.name)}
      >
        <span className="ip-sys-sample">{swatch ? <span className="ip-sys-chip" style={{ background: swatch }} /> : <TokenPreview token={token} tokens={tokens} />}</span>
        <code className="ip-sys-name">{token.name}</code>
        <span className="ip-sys-meta ip-num">{uses ? usesLabel(uses.n, uses.truncated) : <code>{token.value}</code>}</span>
      </button>
    </li>
  );
});

/** One component row: caret slot, the component icon, name, uses, and its ⋯ menu. */
const ComponentRow = memo(function ComponentRow({
  c,
  drag,
  menuOpen,
  onOpen,
  onMenu,
  onHover,
}: {
  c: CatalogComponent;
  drag: boolean;
  menuOpen: boolean;
  onOpen: (c: CatalogComponent) => void;
  onMenu: (c: CatalogComponent, at: DOMRect) => void;
  onHover: (c: CatalogComponent | null, at?: DOMRect) => void;
}) {
  return (
    <li
      className="ip-sys-row ip-sys-row--component"
      onPointerEnter={(e) => onHover(c, e.currentTarget.getBoundingClientRect())}
      onPointerLeave={() => onHover(null)}
    >
      <button
        type="button"
        className="ip-sys-row-main"
        data-sys-item
        data-component={c.name}
        title={`${c.file}:${c.line}${c.description ? ` · ${c.description}` : ""}`}
        draggable={drag || undefined}
        onDragStart={
          drag
            ? (e) => {
                onHover(null);
                e.dataTransfer.setData(COMPONENT_DRAG_TYPE, JSON.stringify({ name: c.name, file: c.file }));
                e.dataTransfer.setData("text/plain", c.name);
                e.dataTransfer.effectAllowed = "copy";
              }
            : undefined
        }
        onClick={() => onOpen(c)}
      >
        <span className="ip-sys-caret" aria-hidden="true" />
        <Icon name="component" />
        <span className="ip-sys-name">{c.name}</span>
        <span className="ip-sys-meta ip-num">{usesText(c.uses)}</span>
      </button>
      <button
        type="button"
        className="ip-sys-more"
        aria-label={`More for ${c.name}`}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={(e) => onMenu(c, e.currentTarget.getBoundingClientRect())}
      >
        <Icon name="more" />
      </button>
    </li>
  );
});

/**
 * The one hover card: the component on the harness page with its own defaults, beside the row. With the shot service
 * it is a picture taken once (./renderOnce.ts); without it, or when the picture failed, a live frame.
 */
function Thumbnail({ appUrl, c, top, left, shotUrl }: { appUrl: string; c: CatalogComponent; top: number; left: number; shotUrl?: ((q: CanvasShotQuery) => string) | undefined }) {
  const url = libraryUrl(appUrl, c, initialProps(c), null);
  const [, bump] = useState(0);
  if (!url) return null;
  const q = shotUrl ? cellShotQuery(url, 240, 160, "thumb") : null;
  const src = q && shotUrl ? shotUrl(q) : null;
  const picture = !!src && rendered.get(src) !== "failed";
  return (
    <div className="ip-sys-thumb" style={{ top, left }} data-testid="system-thumb" aria-hidden="true">
      {picture ? (
        <img
          src={src!}
          alt=""
          decoding="async"
          onLoad={() => rendered.set(src!, "loaded")}
          onError={() => {
            rendered.set(src!, "failed");
            bump((n) => n + 1);
          }}
        />
      ) : (
        <iframe src={url} title={`${c.name} preview`} tabIndex={-1} sandbox="allow-scripts allow-same-origin" />
      )}
      <code className="ip-sys-thumb-name">{`<${c.name}>`}</code>
    </div>
  );
}

/** A token, opened: its values, where it is used, and what can be done with it. */
function TokenDetail({
  token,
  tokens,
  uses,
  refs,
  copied,
  onCopy,
  p,
  editing,
  renaming,
  canEdit,
  canRename,
  onEdit,
  onRenameOpen,
  onDone,
  onClose,
}: {
  token: Token;
  tokens: Token[];
  uses: { n: number; truncated: boolean } | null;
  refs: Refs | null;
  copied: string | null;
  onCopy: (text: string) => void;
  p: SystemViewProps;
  editing: boolean;
  renaming: boolean;
  canEdit: boolean;
  canRename: boolean;
  onEdit: () => void;
  onRenameOpen: () => void;
  onDone: (changed: boolean) => void;
  onClose: () => void;
}) {
  const kind = tokenKind(token);
  const edit = canEdit ? editKind(token, kind) : null;
  const blocked = edit ? editDisabledReason(token) : null;
  const dark = darkValue(token);
  return (
    <div className="ip-sys-detail" role="region" aria-label={`${token.name} details`} data-testid="system-token-detail">
      <p className="ip-sys-detail-name">
        <code>{token.name}</code>
      </p>
      <dl className="ip-sys-facts">
        <dt>Value</dt>
        <dd>
          <code>{token.value}</code>
        </dd>
        {dark && (
          <>
            <dt>Dark</dt>
            <dd>
              <code>{dark}</code>
            </dd>
          </>
        )}
        <dt>File</dt>
        <dd>
          <code>{token.file}</code>
        </dd>
        {uses && (
          <>
            <dt>In code</dt>
            <dd className="ip-num" data-testid="system-token-uses">
              {usesLabel(uses.n, uses.truncated)}
            </dd>
          </>
        )}
      </dl>
      <div className="ip-sys-actions">
        {p.onPickToken && (
          <button type="button" className="ip-toggle" title={`Insert ${tokenReference(token.name)} in the prompt`} onClick={() => p.onPickToken!(tokenReference(token.name))}>
            Use in prompt
          </button>
        )}
        {edit && (
          <button
            type="button"
            className="ip-toggle"
            aria-expanded={editing}
            aria-disabled={blocked ? true : undefined}
            title={blocked ?? `Change ${token.name} and preview it on the page; Keep writes it to ${token.file}`}
            onClick={() => !blocked && onEdit()}
          >
            Change this token
          </button>
        )}
        {canRename && (
          <button type="button" className="ip-toggle" aria-expanded={renaming} title={`Rename ${token.name} in its tokens file and every file that uses it (one Undo)`} onClick={onRenameOpen}>
            Rename
          </button>
        )}
      </div>
      {edit && editing && (
        <TokenEditor
          token={token}
          kind={edit}
          tokens={tokens}
          loadRefs={p.loadRefs}
          onPreview={(v) => p.onPreview!(token.name, v)}
          onKeep={(v) => p.onKeep!(token, v)}
          onDone={onDone}
        />
      )}
      {canRename && renaming && <TokenRename token={token} plan={p.planRename!} onRename={p.onRename!} onDone={onDone} />}
      {(p.onWhereUsed || p.loadRefs) && (
        <WhereUsed
          token={token}
          onPage={!!p.onWhereUsed}
          usage={p.usage?.name === token.name ? p.usage : null}
          refs={refs}
          copied={copied}
          onCopy={onCopy}
          {...(p.onSelectTokenUses ? { onSelectAll: p.onSelectTokenUses } : {})}
          onClose={onClose}
        />
      )}
      {!p.onWhereUsed && !p.loadRefs && (
        <button type="button" className="ip-toggle" onClick={onClose}>
          Close
        </button>
      )}
    </div>
  );
}
