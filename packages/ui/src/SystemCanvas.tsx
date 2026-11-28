/**
 * The Design system canvas page (the Design system canvas docs page, the Design system UX docs page; model in
 * ./systemCanvasModel.ts and ./systemHealthModel.ts): the app's tokens drawn as calm boards and its shared components
 * as sheets of their variants, on a pannable, zoomable canvas. The top bar's "Screens | Design system" switches
 * between it and the screens (./Canvas.tsx).
 *
 * - **Sections**, top to bottom: Colour, Type, Space & radius, Elevation, Other, then one per component folder. A
 *   section's name stays one size at every zoom; boards carry only what identifies a token (its swatch or sample and
 *   its name) and a usage heat line. Values, modes, uses and actions are in the panel on select.
 * - **The panel**: with nothing selected, the system's health and its one-click fixes (./SystemHealth.tsx); a token:
 *   its values, how much it is used, the screens a change reaches (their pictures), its editor and where it's used; a
 *   component: the screens that use it, Open, Edit and its props.
 * - **Render once**: a sheet's cells are pictures (./renderOnce.ts), taken once by the shot service and kept on disk
 *   until the source changes. Only the selected sheet runs live frames. Without the shot service, cells are live
 *   frames by the lazy rule (mounted near the view, never unmounted, at most `MAX_CELLS_LOADING` loading).
 * - **Perf**: pan and zoom move the layer directly (no React render per frame); the camera React holds settles after
 *   the gesture. Boards and sheets are memoised, so a settle or a selection re-renders almost nothing.
 */
import { memo, type PointerEvent as ReactPointerEvent, type ReactNode, type WheelEvent as ReactWheelEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AppRoute } from "./api.js";
import { type Camera, clampZoom, fitCamera, wheelIntent, wheelZoomFactor, zoomAt } from "./canvasModel.js";
import { cellUrl, harnessNote } from "./canvasComponents.js";
import type { CanvasLibrary } from "./CanvasComponentNode.js";
import type { CanvasShotQuery } from "./CanvasShot.js";
import { type CatalogDetail, usesText } from "./components.js";
import { Icon } from "./Icon.js";
import { cellMode, cellShotQuery, rendered } from "./renderOnce.js";
import { SystemHealth } from "./SystemHealth.js";
import { activeMode } from "./tokenEdits.js";
import { TokenNodeEditor } from "./TokenNodeEditor.js";
import { TokenPreview } from "./TokenPreview.js";
import type { TokenRef } from "./tokenUsage.js";
import type { Token } from "./tokens.js";
import {
  cellKey,
  cellsOf,
  cellsToMount,
  colorLines,
  layoutSystem,
  MAX_CELLS_LOADING,
  nearView,
  routesInFiles,
  SHEET_CELL,
  SHEET_COL_HEAD,
  SHEET_HEAD,
  SHEET_LABEL_W,
  SHEET_PAD,
  type SystemItem,
  type SystemTarget,
  systemComponents,
  targetLabel,
  type TokenBoard,
  tokenBoards,
  tokenModes,
  typeRamp,
} from "./systemCanvasModel.js";
import { affectedRoutes, healthIssues, heat, routesMadeOf, type SystemAudit, type SystemFix, type SystemFixPlan, usesOf } from "./systemHealthModel.js";
import "./system-canvas.css";

/** What the page needs to read and change tokens (Home passes the token API through). */
export interface SystemTokensApi {
  loadTokens?: () => Promise<Token[]>;
  loadRefs?: (name: string) => Promise<{ refs: TokenRef[]; truncated: boolean }>;
  /** Change a token's value in its file (`POST /api/tokens/value`): every screen that uses it updates. */
  setTokenValue?: (name: string, value: string) => Promise<void>;
  /** Ask the agent for a change at the target's definition; resolves with what happened. */
  onAsk?: (target: SystemTarget, text: string) => Promise<{ ok: boolean; message: string }>;
  /** The design system in one read (`GET /api/system/audit`): uses, hand-written values, imports. */
  loadAudit?: () => Promise<SystemAudit>;
  /** A one-click fix: `dryRun` previews it, else it is written as one step (`POST /api/system/fix`). */
  fix?: (fix: SystemFix, dryRun?: boolean) => Promise<SystemFixPlan>;
}

/** An edit asked from the page: running, or what it did. */
export interface SystemRun {
  label: string;
  state: "running" | "ok" | "failed";
  message?: string;
}

export interface SystemCanvasProps {
  appUrl: string | null | undefined;
  library?: CanvasLibrary | undefined;
  api: SystemTokensApi;
  routes: readonly AppRoute[];
  reloadKey: number;
  selected: SystemTarget | null;
  onSelect: (t: SystemTarget | null) => void;
  /** Ask with this target (the panel's Edit, or the omnibar). */
  onAsk?: ((t: SystemTarget, text: string) => void) | undefined;
  run?: SystemRun | null;
  /** Show this route on the Screens page. */
  onShowRoute: (route: string) => void;
  /** The page is hidden (the Screens page is open): it keeps its frames, but asks for nothing. */
  hidden?: boolean;
  /** The theme the app shows by itself (./appTheme.ts): a token with modes is edited in that mode. */
  appTheme?: string | null;
  /** The shot service (`GET /api/canvas/shot`): with it, component cells are pictures taken once. */
  shotUrl?: ((q: CanvasShotQuery) => string) | undefined;
  /** A route's screen as a picture (the one the Screens page keeps), for the panel's "reaches these screens". */
  routeShot?: ((route: string) => string | null) | undefined;
}

/** A cell that has not said it loaded by now gives its loading turn to the next one, in ms. */
export const CELL_LOAD_WAIT_MS = 10_000;
/** The first view is never smaller than this. */
const START_ZOOM = 0.35;
/** The camera React holds catches up this long after the last pan or zoom event, in ms. */
export const SETTLE_MS = 140;

type Load<T> = { kind: "loading" } | { kind: "ok"; value: T } | { kind: "error"; message: string };
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const NO_TOKENS: Token[] = [];

export function SystemCanvas({ appUrl, library, api, routes, reloadKey, selected, onSelect, onAsk, run, onShowRoute, hidden, appTheme, shotUrl, routeShot }: SystemCanvasProps) {
  const host = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const zoomText = useRef<HTMLSpanElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [tokens, setTokens] = useState<Load<Token[]>>({ kind: "loading" });
  const [tokensRev, setTokensRev] = useState(0);
  const loadTokens = api.loadTokens;
  useEffect(() => {
    if (!loadTokens) return setTokens({ kind: "ok", value: [] });
    let live = true;
    loadTokens().then(
      (value) => live && setTokens({ kind: "ok", value }),
      (e: unknown) => live && setTokens((cur) => (cur.kind === "ok" ? cur : { kind: "error", message: errorText(e) })),
    );
    return () => {
      live = false;
    };
  }, [loadTokens, reloadKey, tokensRev]);
  const list = tokens.kind === "ok" ? tokens.value : NO_TOKENS;
  const boards = useMemo(() => tokenBoards(list), [list]);
  const components = useMemo(() => systemComponents(library?.list ?? []), [library?.list]);
  const layout = useMemo(() => layoutSystem(boards, components), [boards, components]);

  // ---- The audit: every token's uses, the hand-written values, the imports (one request, not one per token) ----
  const loadAudit = api.loadAudit;
  const [audit, setAudit] = useState<Load<SystemAudit> | null>(null);
  const [auditRev, setAuditRev] = useState(0);
  const auditAsked = useRef<string | null>(null);
  useEffect(() => {
    if (!loadAudit || hidden) return;
    const key = `${reloadKey}|${tokensRev}|${auditRev}`;
    if (auditAsked.current === key) return;
    auditAsked.current = key;
    let live = true;
    setAudit((cur) => (cur?.kind === "ok" ? cur : { kind: "loading" }));
    loadAudit().then(
      (value) => live && setAudit({ kind: "ok", value }),
      (e: unknown) => live && setAudit({ kind: "error", message: errorText(e) }),
    );
    return () => {
      live = false;
    };
  }, [loadAudit, hidden, reloadKey, tokensRev, auditRev]);
  const auditValue = audit?.kind === "ok" ? audit.value : null;
  const issues = useMemo(() => healthIssues(list, auditValue), [list, auditValue]);
  const maxUses = useMemo(() => Math.max(0, ...list.map((t) => usesOf(auditValue, t.name) ?? 0)), [list, auditValue]);

  // ---- The view's size, and the first camera: everything in view, at most 100% ----
  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const measure = () => setSize((s) => (s.w === el.clientWidth && s.h === el.clientHeight ? s : { w: el.clientWidth, h: el.clientHeight }));
    measure();
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    ro?.observe(el);
    return () => ro?.disconnect();
  }, []);
  // Fit the first section's width, from the top: the page reads top down, like a document.
  const fit = useCallback((): Camera => (layout.bounds ? fitCamera([], size.w, size.h, 64, [layout.bounds]) : { x: 64, y: 64, zoom: 1 }), [layout.bounds, size.w, size.h]);
  // The first view: everything, unless that is too small to read; then the top left (the foundations) at a readable size.
  const start = useCallback((): Camera => {
    const f = fit();
    return f.zoom >= START_ZOOM ? f : { x: 80, y: 96, zoom: START_ZOOM };
  }, [fit]);

  // The camera: `cam` is what React renders with (settled); `live` is where the layer is right now, moved directly
  // during a gesture so a pan or a zoom never re-renders the boards.
  const [cam, setCam] = useState<Camera | null>(null);
  const live = useRef<Camera>({ x: 64, y: 64, zoom: 0.5 });
  const settle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const paint = (c: Camera) => {
    const el = layer.current;
    if (el) {
      el.style.transform = `translate(${Math.round(c.x)}px, ${Math.round(c.y)}px) scale(${c.zoom})`;
      el.style.setProperty("--dsc-label-scale", String(Math.min(4, 1 / c.zoom)));
    }
    if (zoomText.current) zoomText.current.textContent = `${Math.round(c.zoom * 100)}%`;
  };
  const moveTo = (c: Camera, now = false) => {
    live.current = c;
    paint(c);
    if (settle.current) clearTimeout(settle.current);
    settle.current = null;
    if (now) setCam(c);
    else settle.current = setTimeout(() => setCam(live.current), SETTLE_MS);
  };
  useEffect(() => () => void (settle.current && clearTimeout(settle.current)), []);
  const fitted = useRef(false);
  useEffect(() => {
    if (fitted.current || size.w <= 0 || size.h <= 0 || !layout.bounds) return;
    fitted.current = true;
    moveTo(start(), true);
  }, [size.w, size.h, layout.bounds]);
  const c: Camera = cam ?? live.current;

  // ---- Pan and zoom: the screens canvas's wheel rules ----
  const lastWheel = useRef<{ kind: "mouse" | "trackpad"; at: number } | null>(null);
  const onWheel = (e: ReactWheelEvent) => {
    const r = host.current!.getBoundingClientRect();
    const now = performance.now();
    const { kind, act } = wheelIntent(e, lastWheel.current, now);
    lastWheel.current = { kind, at: now };
    const cur = live.current;
    if (act === "zoom") moveTo(zoomAt(cur, wheelZoomFactor(e, kind), e.clientX - r.left, e.clientY - r.top));
    else {
      const line = e.deltaMode === 1 ? 33 : 1;
      if (kind === "mouse" && e.shiftKey && !e.deltaX) moveTo({ ...cur, x: cur.x - e.deltaY * line });
      else moveTo({ ...cur, x: cur.x - e.deltaX * line, y: cur.y - e.deltaY * line });
    }
  };
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const stop = (e: WheelEvent) => e.preventDefault();
    el.addEventListener("wheel", stop, { passive: false });
    return () => el.removeEventListener("wheel", stop);
  }, []);
  const pan = useRef<{ sx: number; sy: number; cam: Camera; moved: boolean } | null>(null);
  const onDown = (e: ReactPointerEvent) => {
    if (e.button !== 0 && e.button !== 1) return;
    if ((e.target as HTMLElement).closest("button, input, textarea, a, [data-sys-pick]")) return;
    pan.current = { sx: e.clientX, sy: e.clientY, cam: live.current, moved: false };
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  };
  const onMove = (e: ReactPointerEvent) => {
    const p = pan.current;
    if (!p) return;
    const dx = e.clientX - p.sx;
    const dy = e.clientY - p.sy;
    if (Math.abs(dx) + Math.abs(dy) > 3) p.moved = true;
    if (p.moved) moveTo({ ...p.cam, x: p.cam.x + dx, y: p.cam.y + dy });
  };
  const onUp = () => {
    const p = pan.current;
    pan.current = null;
    // A click on empty canvas (no drag) clears the selection.
    if (p && !p.moved) onSelect(null);
  };
  const zoomBy = (f: number) => moveTo(zoomAt(live.current, f, size.w / 2, size.h / 2), true);
  const onKeyDown = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest("input, textarea, select")) return;
    if (e.key === "Escape") onSelect(null);
    else if (e.shiftKey && e.code === "Digit1") moveTo(fit(), true);
    else if (e.key === "+" || e.key === "=") zoomBy(1.25);
    else if (e.key === "-" || e.key === "_") zoomBy(0.8);
    else if (e.key === "0") moveTo(zoomAt(live.current, clampZoom(1) / live.current.zoom, size.w / 2, size.h / 2), true);
    else return;
    e.preventDefault();
  };

  // ---- Sheets: details near the view (once), then cells ----
  const loadDetail = library?.loadDetail;
  const [details, setDetails] = useState<Record<string, Load<CatalogDetail>>>({});
  const sheets = useMemo(() => layout.items.filter((i) => i.kind === "sheet"), [layout]);
  useEffect(() => {
    if (!loadDetail || size.w <= 0 || hidden) return;
    for (const s of sheets) {
      if (details[s.id] || !nearView(s, c, size.w, size.h)) continue;
      const comp = s.component!;
      setDetails((d) => ({ ...d, [s.id]: { kind: "loading" } }));
      loadDetail(`${comp.file}#${comp.name}`).then(
        (value) => setDetails((d) => ({ ...d, [s.id]: { kind: "ok", value } })),
        (e: unknown) => setDetails((d) => ({ ...d, [s.id]: { kind: "error", message: errorText(e) } })),
      );
    }
  }, [sheets, details, c.x, c.y, c.zoom, size.w, size.h, hidden, loadDetail]);
  const ready = useMemo(() => cellsOf(sheets.filter((s) => details[s.id] && details[s.id]!.kind !== "loading")), [sheets, details]);
  // Cells that may show (a picture or a frame): near the view once, never taken back. Frames load a few at a time;
  // pictures are asked for at once (the shot service queues them, and keeps them on disk).
  const [mounted, setMounted] = useState<ReadonlySet<string>>(() => new Set());
  const [loading, setLoading] = useState<ReadonlySet<string>>(() => new Set());
  const loaded = useCallback((id: string) => setLoading((cur) => (cur.has(id) ? new Set([...cur].filter((x) => x !== id)) : cur)), []);
  const shots = !!shotUrl && !!appUrl;
  useEffect(() => {
    if (hidden || !appUrl || harnessNote(library?.harness)) return;
    const next = cellsToMount(ready, mounted, shots ? 0 : loading.size, c, size.w, size.h, shots ? Number.MAX_SAFE_INTEGER : MAX_CELLS_LOADING);
    if (!next.length) return;
    setMounted((cur) => new Set([...cur, ...next]));
    if (shots) return;
    setLoading((cur) => new Set([...cur, ...next]));
    for (const id of next) setTimeout(() => loaded(id), CELL_LOAD_WAIT_MS);
  }, [ready, mounted, loading, c.x, c.y, c.zoom, size.w, size.h, hidden, appUrl, shots]);
  // A finished edit (the app reloaded): pictures take the new version; frames start again by the same rule.
  const firstKey = useRef(reloadKey);
  useEffect(() => {
    if (reloadKey === firstKey.current) return;
    firstKey.current = reloadKey;
    if (!shots) setMounted(new Set());
    setLoading(new Set());
    setDetails({});
  }, [reloadKey, shots]);
  const version = `sys-${reloadKey}`;

  // ---- A token picked: its editor opens in the panel ----
  const [editing, setEditing] = useState<string | null>(null);
  const pickToken = useCallback(
    (t: Token) => {
      onSelect({ kind: "token", token: t });
      setEditing(t.name);
    },
    [onSelect],
  );
  useEffect(() => {
    if (editing && !(selected?.kind === "token" && selected.token.name === editing)) setEditing(null);
  }, [selected, editing]);
  const pickComponent = useCallback((comp: SystemItem["component"]) => comp && onSelect({ kind: "component", component: comp }), [onSelect]);
  const selName = selected?.kind === "token" ? selected.token.name : null;
  const selSheet = selected?.kind === "component" ? `sheet:${selected.component.file}#${selected.component.name}` : null;
  const note = harnessNote(library?.harness);
  const empty = tokens.kind === "ok" && !list.length && !components.length;
  const editToken = editing ? list.find((t) => t.name === editing) : undefined;
  const editKind = editToken ? boards.find((b) => b.tokens.some((t) => t.name === editToken.name))?.kind : undefined;

  return (
    <div className="ip-dsc" data-testid="system-canvas" hidden={hidden}>
      <div
        ref={host}
        className="ip-dsc-space"
        data-testid="system-space"
        tabIndex={0}
        aria-label="Design system canvas. Drag to pan, Ctrl or Command + scroll to zoom. Click a token or a component to select it."
        onWheel={onWheel}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onKeyDown={onKeyDown}
      >
        {tokens.kind === "loading" && <p className="ip-dsc-empty">Reading your tokens and components…</p>}
        {tokens.kind === "error" && (
          <p className="ip-dsc-empty" role="alert">
            Couldn't read your tokens: {tokens.message}
          </p>
        )}
        {empty && <p className="ip-dsc-empty">No tokens or shared components found. Tokens come from your tokens file (tokens.css); components from src/components.</p>}
        <div
          ref={layer}
          className="ip-dsc-layer"
          data-testid="system-layer"
          style={{ transform: `translate(${Math.round(live.current.x)}px, ${Math.round(live.current.y)}px) scale(${live.current.zoom})`, ["--dsc-label-scale" as string]: String(Math.min(4, 1 / live.current.zoom)) }}
        >
          {layout.groups.map((g) => (
            <section key={g.id} className="ip-dsc-group" data-testid="system-group" data-kind={g.kind} aria-label={g.name} style={{ left: g.x, top: g.y, width: g.w, height: g.h }}>
              <h2 className="ip-dsc-group-label">{g.name}</h2>
            </section>
          ))}
          {layout.items.map((it) =>
            it.kind === "board" ? (
              <Board key={it.id} item={it} board={it.board!} all={list} audit={auditValue} maxUses={maxUses} selected={selName} onPick={pickToken} />
            ) : (
              <Sheet
                key={it.id}
                item={it}
                appUrl={appUrl}
                detail={details[it.id]}
                mounted={mounted}
                note={note}
                selected={selSheet === it.id}
                shotUrl={shots ? shotUrl : undefined}
                version={version}
                onPick={pickComponent}
                onLoaded={loaded}
              />
            ),
          )}
        </div>
        <span className="ip-dsc-zoom" role="group" aria-label="Zoom">
          <button type="button" className="ip-hbtn" aria-label="Zoom out" onClick={() => zoomBy(0.8)}>
            −
          </button>
          <span className="ip-num" data-testid="system-zoom" ref={zoomText}>{`${Math.round(c.zoom * 100)}%`}</span>
          <button type="button" className="ip-hbtn" aria-label="Zoom in" onClick={() => zoomBy(1.25)}>
            +
          </button>
          <button type="button" className="ip-hbtn" onClick={() => moveTo(fit(), true)} title="Zoom to fit (Shift+1)">
            Fit
          </button>
        </span>
      </div>
      <aside className="ip-dsc-panel" data-testid="system-panel" aria-label="Design system">
        {!selected ? (
          <>
            <section className="ip-dsc-section">
              <h2 className="ip-dsc-title">Design system</h2>
              <p className="ip-dsc-muted" data-testid="system-overview">
                {list.length} token{list.length === 1 ? "" : "s"} on {boards.length} board{boards.length === 1 ? "" : "s"} · {components.length} component{components.length === 1 ? "" : "s"} in{" "}
                {layout.groups.filter((g) => g.kind === "components").length} folder{layout.groups.filter((g) => g.kind === "components").length === 1 ? "" : "s"}
              </p>
            </section>
            {loadAudit && (
              <section className="ip-dsc-section">
                <SystemHealth
                  issues={issues}
                  loading={audit?.kind === "loading"}
                  error={audit?.kind === "error" ? audit.message : null}
                  fix={api.fix}
                  onApplied={() => {
                    setTokensRev((n) => n + 1);
                    setAuditRev((n) => n + 1);
                  }}
                />
              </section>
            )}
            <section className="ip-dsc-section">
              <p className="ip-dsc-muted">Click a token or a component to see where it's used and change it: every screen that uses it updates.</p>
            </section>
          </>
        ) : selected.kind === "token" ? (
          <TokenDetail
            key={selected.token.name}
            token={list.find((t) => t.name === selected.token.name) ?? selected.token}
            tokens={list}
            audit={auditValue}
            routes={routes}
            routeShot={routeShot}
            onShowRoute={onShowRoute}
            api={api}
            onAsk={onAsk}
            editor={
              editToken && editKind ? (
                <TokenNodeEditor
                  key={editToken.name}
                  token={editToken}
                  kind={editKind}
                  mode={activeMode(editToken, appTheme)}
                  tokens={list}
                  api={api}
                  onDone={(kept) => {
                    setEditing(null);
                    if (kept) setTokensRev((n) => n + 1);
                  }}
                />
              ) : null
            }
            onEdit={() => setEditing(selected.token.name)}
          />
        ) : (
          <ComponentDetail
            key={`${selected.component.file}#${selected.component.name}`}
            target={selected}
            detail={details[sheets.find((s) => s.component === selected.component)?.id ?? ""]}
            loadDetail={loadDetail}
            routes={routes}
            audit={auditValue}
            routeShot={routeShot}
            onAsk={onAsk}
            onOpen={library ? (v) => library.onOpen(v) : undefined}
            onShowRoute={onShowRoute}
          />
        )}
        {run && (
          <p className="ip-dsc-run" role="status" data-testid="system-run" data-state={run.state}>
            {run.state === "running" ? `Your agent is changing ${run.label}…` : run.state === "ok" ? `Changed ${run.label}${run.message ? ` · ${run.message}` : ""}` : `${run.label} wasn't changed · ${run.message ?? ""}`}
          </p>
        )}
      </aside>
    </div>
  );
}

// ---- Token boards ----

interface BoardProps {
  item: SystemItem;
  board: TokenBoard;
  all: readonly Token[];
  audit: SystemAudit | null;
  maxUses: number;
  /** The selected token's name, when it is one. */
  selected: string | null;
  onPick: (t: Token) => void;
}

const Board = memo(function Board({ item, board, all, audit, maxUses, selected, onPick }: BoardProps) {
  const pick = (t: Token, body: ReactNode, cls: string, label?: string) => {
    const n = usesOf(audit, t.name);
    return (
      <button
        key={t.name}
        type="button"
        className={`ip-dsc-token ${cls}`}
        data-testid="system-token"
        data-sys-pick=""
        data-name={t.name}
        data-unused={n === 0 || undefined}
        aria-pressed={selected === t.name}
        aria-label={label ?? `${t.name}, ${t.value}${n === null ? "" : `, ${usesText(n)}`}`}
        title={`${t.name}: ${t.value}${n === null ? "" : ` · ${usesText(n)}`}`}
        onClick={() => onPick(t)}
      >
        {body}
        <span className="ip-dsc-heat" aria-hidden="true">
          <span style={{ width: `${Math.round(heat(n, maxUses) * 100)}%` }} />
        </span>
      </button>
    );
  };
  return (
    <article className="ip-dsc-board" data-testid="system-board" data-kind={board.kind} aria-label={board.title} style={{ left: item.x, top: item.y, width: item.w, height: item.h }}>
      {board.kind !== "color" && <h3 className="ip-dsc-board-title">{board.title === "Type" ? "Type scale" : board.title}</h3>}
      {board.kind === "color" ? (
        <div className="ip-dsc-lines">
          {colorLines(board.families ?? []).map((line, li) => (
            <div key={li} className="ip-dsc-line">
              {line.map((chunk) => (
                <div key={`${chunk.family}-${chunk.tokens[0]?.name}`} className="ip-dsc-family" data-testid={chunk.first ? "system-family" : undefined} data-family={chunk.family}>
                  <h4>{chunk.first ? chunk.family : " "}</h4>
                  <div className="ip-dsc-swatches">
                    {chunk.tokens.map((t) => {
                      const modes = tokenModes(t);
                      return pick(
                        t,
                        <>
                          <span className="ip-dsc-swatch" aria-hidden="true">
                            {modes.length ? modes.map((m) => <span key={m.mode} style={{ background: m.value }} />) : <span style={{ background: t.value }} />}
                          </span>
                          <code className="ip-dsc-token-name">{t.name.replace(/^--(color-|colour-)?/, "")}</code>
                        </>,
                        "ip-dsc-token--color",
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          ))}
        </div>
      ) : board.kind === "type" ? (
        <TypeRamp board={board} all={all} pick={pick} selected={selected} onPick={onPick} />
      ) : (
        <div className="ip-dsc-scale">
          {board.tokens.map((t) =>
            pick(
              t,
              <>
                <span className="ip-dsc-scale-sample">
                  <Sample board={board} token={t} all={all} />
                </span>
                <code className="ip-dsc-token-name">{t.name}</code>
                <code className="ip-dsc-token-value">{t.value}</code>
              </>,
              `ip-dsc-token--${board.kind}`,
            ),
          )}
        </div>
      )}
    </article>
  );
});

/** The type ramp: one specimen per step set in its size, line height, weight and tracking; its values in one quiet line. */
function TypeRamp({ board, all, pick, selected, onPick }: { board: TokenBoard; all: readonly Token[]; pick: (t: Token, body: ReactNode, cls: string, label?: string) => ReactNode; selected: string | null; onPick: (t: Token) => void }) {
  const ramp = typeRamp(board.tokens, all);
  const v = (t: Token | undefined) => (t ? `var(${t.name}, ${t.value})` : undefined);
  return (
    <div className="ip-dsc-ramp" data-testid="system-ramp">
      {ramp.families.map((t) => (
        <div key={t.name} className="ip-dsc-ramp-step">
          {pick(
            t,
            <>
              <span className="ip-dsc-type" style={{ fontFamily: v(t) }}>
                The quick brown fox jumps over the lazy dog
              </span>
              <span className="ip-dsc-ramp-meta">
                <code>{t.name}</code>
              </span>
            </>,
            "ip-dsc-token--type",
          )}
        </div>
      ))}
      {ramp.steps.map((s) => {
        const head = s.size ?? s.lineHeight ?? s.weight ?? s.tracking!;
        const parts: Array<[string, Token]> = [];
        for (const [label, t] of [["line height", s.lineHeight], ["weight", s.weight], ["tracking", s.tracking]] as Array<[string, Token | undefined]>) if (t && t !== head) parts.push([label, t]);
        return (
          <div key={s.step} className="ip-dsc-ramp-step" data-testid="system-ramp-step" data-step={s.step}>
            {pick(
              head,
              <>
                <span className="ip-dsc-type" style={{ fontSize: v(s.size), lineHeight: v(s.lineHeight), fontWeight: v(s.weight), letterSpacing: v(s.tracking) }}>
                  The quick brown fox
                </span>
                <span className="ip-dsc-ramp-meta">
                  <code>{s.step}</code> <code>{head.value}</code>
                </span>
              </>,
              "ip-dsc-token--type",
              `${head.name}, ${head.value}, type step ${s.step}`,
            )}
            {parts.length > 0 && (
              <span className="ip-dsc-ramp-parts">
                {parts.map(([label, t]) => (
                  <button key={t.name} type="button" className="ip-dsc-part" data-sys-pick="" data-testid="system-token" data-name={t.name} aria-pressed={selected === t.name} title={`${t.name}: ${t.value}`} onClick={() => onPick(t)}>
                    {label} <code>{t.value}</code>
                  </button>
                ))}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** A scale token drawn at its real value (spacing as a bar, radius, shadow). */
function Sample({ board, token, all }: { board: TokenBoard; token: Token; all: readonly Token[] }) {
  const v = `var(${token.name}, ${token.value})`;
  if (board.kind === "spacing") return <span className="ip-dsc-bar" style={{ width: v }} />;
  if (board.kind === "radius") return <span className="ip-dsc-radius" style={{ borderRadius: v }} />;
  if (board.kind === "shadow") return <span className="ip-dsc-shadow" style={{ boxShadow: v }} />;
  return <TokenPreview token={token} tokens={all} />;
}

// ---- Component sheets ----

interface SheetProps {
  item: SystemItem;
  appUrl: string | null | undefined;
  detail: Load<CatalogDetail> | undefined;
  mounted: ReadonlySet<string>;
  note: string | null;
  selected: boolean;
  shotUrl: ((q: CanvasShotQuery) => string) | undefined;
  version: string;
  onPick: (c: SystemItem["component"]) => void;
  onLoaded: (id: string) => void;
}

const Sheet = memo(function Sheet({ item, appUrl, detail, mounted, note, selected, shotUrl, version, onPick, onLoaded }: SheetProps) {
  const comp = item.component!;
  const grid = item.grid!;
  const d = detail?.kind === "ok" ? detail.value : null;
  return (
    <article className="ip-dsc-sheet" data-testid="system-sheet" data-name={comp.name} data-selected={selected || undefined} style={{ left: item.x, top: item.y, width: item.w, height: item.h }}>
      <button type="button" className="ip-dsc-sheet-head" data-sys-pick="" aria-pressed={selected} aria-label={`Select <${comp.name}>`} onClick={() => onPick(comp)} style={{ height: SHEET_HEAD, padding: `0 ${SHEET_PAD}px` }}>
        <Icon name="component" />
        <strong>{`<${comp.name}>`}</strong>
        <span className="ip-dsc-muted">{usesText(comp.uses)}</span>
        {selected && <span className="ip-dsc-live">Live</span>}
      </button>
      {note ? (
        <p className="ip-dsc-note">{note}</p>
      ) : (
        <>
          {grid.cols.map((col, ci) => (
            <span key={col.label} className="ip-dsc-col" style={{ left: SHEET_PAD + SHEET_LABEL_W + ci * SHEET_CELL.w, top: SHEET_HEAD, width: SHEET_CELL.w, height: SHEET_COL_HEAD }}>
              {col.label}
            </span>
          ))}
          {grid.rows.map((row, ri) => (
            <span key={row.label} className="ip-dsc-rowlabel" style={{ left: SHEET_PAD, top: SHEET_HEAD + SHEET_COL_HEAD + ri * SHEET_CELL.h, width: SHEET_LABEL_W, height: SHEET_CELL.h }}>
              {row.label}
            </span>
          ))}
          {grid.rows.flatMap((row, ri) =>
            grid.cols.map((col, ci) => {
              const id = cellKey(item.id, ri, ci);
              const url = mounted.has(id) || selected ? cellUrl(appUrl ?? null, comp, d?.callSites ?? [], row, col) : null;
              const q = url && shotUrl ? cellShotQuery(url, SHEET_CELL.w, SHEET_CELL.h, version) : null;
              const src = q && shotUrl ? shotUrl(q) : null;
              const mode = url ? cellMode({ selected, shotSrc: src }) : null;
              return (
                <span
                  key={id}
                  className="ip-dsc-cell"
                  data-testid="system-cell"
                  data-mounted={url ? "" : undefined}
                  data-mode={mode ?? undefined}
                  style={{ left: SHEET_PAD + SHEET_LABEL_W + ci * SHEET_CELL.w, top: SHEET_HEAD + SHEET_COL_HEAD + ri * SHEET_CELL.h, width: SHEET_CELL.w, height: SHEET_CELL.h }}
                >
                  {mode === "image" && src && <CellImage src={src} alt={`${comp.name}, ${row.label}, ${col.label}`} />}
                  {mode === "live" && url && <iframe src={url} title={`${comp.name}, ${row.label}, ${col.label}`} tabIndex={-1} sandbox="allow-scripts allow-same-origin" onLoad={() => onLoaded(id)} />}
                </span>
              );
            }),
          )}
          {detail?.kind === "error" && (
            <p className="ip-dsc-note" role="alert">
              Couldn't read {comp.name}: {detail.message}
            </p>
          )}
        </>
      )}
    </article>
  );
});

/** A cell's picture: shown at once when this UI has loaded it before; a failure hands the cell to a live frame. */
function CellImage({ src, alt }: { src: string; alt: string }) {
  const [, bump] = useState(0);
  const state = rendered.get(src);
  return (
    <img
      className="ip-dsc-cell-shot"
      src={src}
      alt={alt}
      draggable={false}
      decoding="async"
      data-state={state ?? "loading"}
      onLoad={(e) => {
        if (rendered.get(src) !== "loaded") rendered.set(src, "loaded");
        e.currentTarget.dataset.state = "loaded";
      }}
      onError={() => {
        rendered.set(src, "failed");
        bump((n) => n + 1);
      }}
    />
  );
}

// ---- The panel: what is selected, its uses, its actions ----

function AskBox({ target, onAsk }: { target: SystemTarget; onAsk: (t: SystemTarget, text: string) => void }) {
  const [text, setText] = useState("");
  return (
    <form
      className="ip-dsc-ask"
      data-testid="system-ask"
      onSubmit={(e) => {
        e.preventDefault();
        if (!text.trim()) return;
        onAsk(target, text.trim());
        setText("");
      }}
    >
      <textarea aria-label={`Describe a change to ${targetLabel(target)}`} placeholder={`Describe a change to ${targetLabel(target)}`} value={text} onChange={(e) => setText(e.target.value)} rows={3} />
      <button type="submit" className="ip-submit" disabled={!text.trim()}>
        Ask
      </button>
    </form>
  );
}

/** Screens as pictures, each a button that shows it on the Screens page. */
function ScreenStrip({ paths, routeShot, onShowRoute, testid }: { paths: readonly string[]; routeShot: ((route: string) => string | null) | undefined; onShowRoute: (route: string) => void; testid: string }) {
  return (
    <ul className="ip-dsc-screens" data-testid={testid}>
      {paths.slice(0, 6).map((p) => {
        const src = routeShot?.(p) ?? null;
        return (
          <li key={p}>
            <button type="button" className="ip-dsc-screen" onClick={() => onShowRoute(p)} title={`Show ${p} on the Screens page`}>
              {src ? <img src={src} alt="" loading="lazy" decoding="async" /> : <span className="ip-dsc-screen-blank" aria-hidden="true" />}
              <code>{p}</code>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function TokenDetail({
  token,
  tokens,
  audit,
  routes,
  routeShot,
  onShowRoute,
  api,
  onAsk,
  editor,
  onEdit,
}: {
  token: Token;
  tokens: readonly Token[];
  audit: SystemAudit | null;
  routes: readonly AppRoute[];
  routeShot: ((route: string) => string | null) | undefined;
  onShowRoute: (route: string) => void;
  api: SystemTokensApi;
  onAsk: ((t: SystemTarget, text: string) => void) | undefined;
  editor: ReactNode;
  onEdit: () => void;
}) {
  const [refs, setRefs] = useState<Load<{ refs: TokenRef[]; truncated: boolean }> | null>(null);
  const loadRefs = api.loadRefs;
  useEffect(() => {
    if (!loadRefs) return;
    let live = true;
    setRefs({ kind: "loading" });
    loadRefs(token.name).then(
      (value) => live && setRefs({ kind: "ok", value }),
      (e: unknown) => live && setRefs({ kind: "error", message: errorText(e) }),
    );
    return () => {
      live = false;
    };
  }, [loadRefs, token.name]);
  const modes = tokenModes(token);
  const uses = refs?.kind === "ok" ? refs.value.refs.filter((r) => !r.definition) : [];
  const n = usesOf(audit, token.name);
  const reaches = useMemo(() => affectedRoutes(token.name, tokens, audit, routes), [token.name, tokens, audit, routes]);
  return (
    <>
      <section className="ip-dsc-section" data-testid="system-token-detail">
        <h2 className="ip-dsc-title">
          <Icon name="token" />
          <code>{token.name}</code>
        </h2>
        <p className="ip-dsc-file">
          <code>{token.value}</code> · <code>{token.file}</code>
        </p>
        {modes.length > 0 && (
          <ul className="ip-dsc-modes" aria-label="Values per theme">
            {modes.map((m) => (
              <li key={m.mode}>
                <span>{m.mode}</span> <code>{m.value}</code>
              </li>
            ))}
          </ul>
        )}
        {n !== null && (
          <p className="ip-dsc-muted ip-num" data-testid="system-token-count">
            {n ? `${usesText(n)} in ${audit?.uses[token.name]?.files.length ?? 0} ${audit?.uses[token.name]?.files.length === 1 ? "file" : "files"}` : "Not used anywhere: Health offers to remove it"}
          </p>
        )}
        {!editor && (
          <div className="ip-dsc-actions">
            {api.setTokenValue ? (
              <button type="button" className="ip-toggle" data-testid="system-token-change" onClick={onEdit}>
                Change this token
              </button>
            ) : (
              <p className="ip-dsc-muted">This server can't change token values.</p>
            )}
          </div>
        )}
      </section>
      {audit && (
        <section className="ip-dsc-section" data-testid="system-token-reach">
          <h3 className="ip-dsc-subtitle">{reaches.length ? `A change reaches ${reaches.length} ${reaches.length === 1 ? "screen" : "screens"}` : "A change reaches no screen we know of"}</h3>
          {reaches.length > 0 && <ScreenStrip paths={reaches.map((r) => r.path)} routeShot={routeShot} onShowRoute={onShowRoute} testid="system-token-screens" />}
        </section>
      )}
      {editor && <section className="ip-dsc-section">{editor}</section>}
      <section className="ip-dsc-section">
        <details className="ip-dsc-details">
          <summary className="ip-dsc-subtitle">Where it's used{refs?.kind === "ok" ? ` (${uses.length}${refs.value.truncated ? "+" : ""})` : ""}</summary>
          {refs?.kind === "loading" && <p className="ip-dsc-muted">Looking…</p>}
          {refs?.kind === "error" && <p className="ip-dsc-muted">Couldn't look: {refs.message}</p>}
          {refs?.kind === "ok" && !uses.length && <p className="ip-dsc-muted">Not used in any file.</p>}
          <ul className="ip-dsc-refs" data-testid="system-token-uses">
            {uses.slice(0, 30).map((r) => (
              <li key={`${r.file}:${r.line}`} title={r.text}>
                <code>{`${r.file}:${r.line}`}</code>
              </li>
            ))}
          </ul>
          {uses.length > 30 && <p className="ip-dsc-muted">and {uses.length - 30} more</p>}
        </details>
      </section>
      {onAsk && (
        <section className="ip-dsc-section">
          <h3 className="ip-dsc-subtitle">Ask your agent</h3>
          <AskBox target={{ kind: "token", token }} onAsk={onAsk} />
        </section>
      )}
    </>
  );
}

function ComponentDetail({
  target,
  detail,
  loadDetail,
  routes,
  audit,
  routeShot,
  onAsk,
  onOpen,
  onShowRoute,
}: {
  target: Extract<SystemTarget, { kind: "component" }>;
  audit: SystemAudit | null;
  detail: Load<CatalogDetail> | undefined;
  loadDetail: ((id: string) => Promise<CatalogDetail>) | undefined;
  routes: readonly AppRoute[];
  routeShot: ((route: string) => string | null) | undefined;
  onAsk: ((t: SystemTarget, text: string) => void) | undefined;
  onOpen: ((v: { name: string; file: string }) => void) | undefined;
  onShowRoute: (route: string) => void;
}) {
  const c = target.component;
  // The sheet may be off screen (its details not read yet): read them for the panel.
  const [own, setOwn] = useState<Load<CatalogDetail> | null>(null);
  useEffect(() => {
    if (detail || !loadDetail) return;
    let live = true;
    loadDetail(`${c.file}#${c.name}`).then(
      (value) => live && setOwn({ kind: "ok", value }),
      (e: unknown) => live && setOwn({ kind: "error", message: errorText(e) }),
    );
    return () => {
      live = false;
    };
  }, [detail, loadDetail, c.file, c.name]);
  const d = (detail ?? own)?.kind === "ok" ? ((detail ?? own) as { value: CatalogDetail }).value : null;
  const sites = d?.callSites ?? [];
  // The screens made of its file (the audit's imports), else the routes whose page file calls it.
  const onScreens = useMemo(() => (audit ? routesMadeOf(new Set([c.file]), audit, routes) : routesInFiles(routes.filter((r) => !r.dynamic), [...new Set(sites.map((s) => s.file))])), [audit, c.file, routes, sites]);
  const usesRef = useRef<HTMLElement>(null);
  return (
    <>
      <section className="ip-dsc-section" data-testid="system-component-detail">
        <h2 className="ip-dsc-title">
          <Icon name="component" />
          <code>{`<${c.name}>`}</code>
        </h2>
        <p className="ip-dsc-file">
          <code>{`${c.file}:${c.line}`}</code> · {usesText(c.uses)}
        </p>
        {c.description && <p className="ip-dsc-muted">{c.description}</p>}
        <p className="ip-dsc-muted">Its sheet on the canvas is live while it is selected.</p>
        <div className="ip-dsc-actions">
          {onOpen && (
            <button type="button" className="ip-toggle" data-testid="system-open" onClick={() => onOpen({ name: c.name, file: c.file })}>
              <Icon name="open" /> Open
            </button>
          )}
          <button type="button" className="ip-toggle" data-testid="system-uses" onClick={() => usesRef.current?.scrollIntoView?.({ block: "nearest" })}>
            Go to uses
          </button>
        </div>
      </section>
      {onAsk && (
        <section className="ip-dsc-section">
          <h3 className="ip-dsc-subtitle">Edit</h3>
          <p className="ip-dsc-muted">Your agent changes {`<${c.name}>`} itself, so every screen that uses it updates.</p>
          <AskBox target={target} onAsk={onAsk} />
        </section>
      )}
      <section className="ip-dsc-section" ref={usesRef}>
        <h3 className="ip-dsc-subtitle">Used on</h3>
        {!d && <p className="ip-dsc-muted">{(detail ?? own)?.kind === "error" ? "Couldn't read its uses." : "Looking…"}</p>}
        {onScreens.length > 0 && <ScreenStrip paths={onScreens.map((r) => r.path)} routeShot={routeShot} onShowRoute={onShowRoute} testid="system-use-routes" />}
        <details className="ip-dsc-details">
          <summary className="ip-dsc-subtitle">Call sites ({sites.length})</summary>
          <ul className="ip-dsc-refs">
            {sites.slice(0, 30).map((s) => (
              <li key={s.src}>
                <code>{`${s.file}:${s.line}`}</code>
              </li>
            ))}
          </ul>
        </details>
        {d && !sites.length && <p className="ip-dsc-muted">Not used yet.</p>}
      </section>
      <section className="ip-dsc-section">
        <details className="ip-dsc-details">
          <summary className="ip-dsc-subtitle">Props ({c.props.length})</summary>
          {c.props.length ? (
            <ul className="ip-dsc-props" data-testid="system-props">
              {c.props.map((p) => (
                <li key={p.name}>
                  <code>
                    {p.name}
                    {p.optional ? "?" : ""}
                  </code>{" "}
                  <code className="ip-dsc-muted">{p.values?.length ? p.values.map((v) => JSON.stringify(v)).join(" | ") : p.type}</code>
                </li>
              ))}
            </ul>
          ) : (
            <p className="ip-dsc-muted">No props.</p>
          )}
        </details>
      </section>
    </>
  );
}
