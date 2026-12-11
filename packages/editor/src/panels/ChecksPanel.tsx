/**
 * The Checks panel (master doc › E08 Panels, PN-8; ⌘5, Pro): what is off the design system on the selected screen,
 * read from the live page (`inspa:get-audit`, kept on while the panel is open, so it follows hot reloads) and
 * classified against the project's tokens by the host (`panels.auditPage`, the page audit's model).
 *
 * - Off-token: a colour, spacing, font size or radius written by hand where a token is near. A row's click selects the
 *   element on the canvas; Fix writes the nearest token as one step (`writeStyle`); Fix all does every near one, one
 *   step per element. A value further than a snap should take unseen has no Fix: it is for the Inspector.
 * - Contrast: text below WCAG AA, with the colour token that would pass when there is one.
 * - Stress test: long text, right to left, 200% text, empty text and long words, previewed on the page and never
 *   written; what breaks under them lists, and a click selects it.
 *
 * Off-token and contrast count toward the rail's ink badge. Each finding has a × (Dismiss) beside Fix: it hides the
 * finding for this project and takes it off the badge, writing no code (dismissed.ts); "Show dismissed" at the end of
 * the findings lists them greyed, each with Restore (founder, 30 Nov). Empty: "All on-token, all AA" (E08).
 */
import { PROTOCOL_VERSION, type StressBroken } from "@inspa/protocol";
import type { StressMode } from "@inspa/protocol";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "@inspa/kit/inspector.css";
import { useFramesStore } from "../frames/facts.js";
import { useCommands, useDoc, useView, useViewApi } from "../stores.js";
import { useFixedRows, type HeldPhase } from "./fixedRows.js";
import { useRowFlip } from "./rowFlip.js";
import { useLoad } from "./PanelParts.js";
import "./commands.js";
import "./library.css";
import type { CheckRow } from "./commands.js";
import { isLiveFrame, useBridgeFor, useFrameBridge } from "./frameBridge.js";
import type { Frame } from "../doc.js";
import { iframeOf } from "../layers/LayersPanel.js";
import { tip } from "../surfaces/tips.js";
import { railCounts } from "./counts.js";
import { activeRows, dismissedChecks, useDismissed } from "./dismissed.js";
import { forgetHidden, readHidden } from "./screenReader.js";
import { PanelHeader } from "./PanelHeader.js";
import { PanelError, PanelState, Skeleton } from "./PanelParts.js";

const STRESS: readonly { id: StressMode; label: string }[] = [
  { id: "long-text", label: "Long text" },
  { id: "rtl", label: "Right to left" },
  { id: "text-200", label: "Text 200%" },
  { id: "empty-text", label: "Empty text" },
  { id: "long-words", label: "Long words" },
];

type Audit = { status: "waiting" } | { status: "working" } | { status: "error"; message: string } | { status: "ready"; rows: CheckRow[] };

/** The rows a fix can write: a token is near and not too far to take unseen. */
export const fixable = (r: CheckRow): boolean => !!r.token && !r.far;
const rowId = (r: CheckRow): string => r.id;
const groupKey = (g: Group): string => g.key;

/** What counts toward the rail's ink badge: off-token values and text below AA (suggestions don't). */
export const checksCount = (rows: readonly CheckRow[]): number => rows.length;

const isColour = (v: string) => /^(#|rgb|hsl|oklch|color)/i.test(v.trim());

export function ChecksPanel({ title, onClose }: { title: string; onClose: () => void }) {
  const { frame, bridge } = useFrameBridge();
  const frames = useDoc((s) => s.frames);
  const auditPage = useCommands().panels?.auditPage;
  const live = frames.filter(isLiveFrame);
  // Nothing selected: every live screen's findings, the same finding on several screens as one item.
  if (!frame && auditPage && live.length) return <AllChecks title={title} onClose={onClose} live={live} />;
  return <FrameChecks title={title} onClose={onClose} frame={frame} bridge={bridge} />;
}

/** How long a loaded page has to answer before the panel says "No answer from the page". */
const ANSWER_MS = 6000;
/** How long a screen that is still loading may take before the panel gives up on it (its frame shows why). */
const LOADING_MS = 30_000;

/**
 * The page's facts, asked on and kept current while the panel is open. Asked again whenever the screen's frame
 * loads or its page says `inspa:ready` (#1343): an ask sent while the frame is still loading goes to a page that is
 * about to be replaced, and a full reload starts a page that was never asked. Each ask restarts the wait for an
 * answer, and a screen still loading gets its load's time before the panel says it has no answer.
 */
function useAuditRows(
  frameId: string | null,
  bridge: ReturnType<typeof useBridgeFor>,
  auditPage: ((elements: unknown[]) => Promise<CheckRow[]>) | undefined,
  attempt: number,
  onStress?: (modes: readonly StressMode[], broken: readonly StressBroken[]) => void,
): Audit {
  const [audit, setAudit] = useState<Audit>({ status: "waiting" });
  useEffect(() => {
    if (!bridge || !auditPage) return setAudit({ status: "waiting" });
    let live = true;
    let answered = false;
    let stuck: ReturnType<typeof setTimeout> | undefined;
    setAudit((a) => (a.status === "ready" ? a : { status: "working" }));
    const ask = () => {
      bridge.post({ type: "inspa:get-audit", version: PROTOCOL_VERSION, on: true });
      if (answered) return;
      // A page that went quiet then reloaded gets its chance again: the error gives way to the skeleton.
      setAudit((a) => (a.status === "error" ? { status: "working" } : a));
      clearTimeout(stuck);
      const frame = frameId ? iframeOf(frameId) : null;
      const loading = !!frame && !frame.hasAttribute("data-loaded");
      stuck = setTimeout(
        () => live && !answered && setAudit((a) => (a.status === "ready" ? a : { status: "error", message: "No answer from the page" })),
        loading ? LOADING_MS : ANSWER_MS,
      );
    };
    const off = bridge.onMessage((m) => {
      if (m.type === "inspa:audit") {
        answered = true;
        clearTimeout(stuck);
        auditPage(m.elements).then(
          (rows) => live && setAudit({ status: "ready", rows }),
          (e: unknown) => live && setAudit({ status: "error", message: e instanceof Error ? e.message : String(e) }),
        );
      } else if (m.type === "inspa:ready") ask();
      else if (m.type === "inspa:stress-result") onStress?.(m.modes, m.broken);
    });
    const onLoad = (e: Event) => {
      if (frameId && e.target instanceof HTMLIFrameElement && e.target === iframeOf(frameId)) ask();
    };
    document.addEventListener("load", onLoad, true);
    ask();
    return () => {
      live = false;
      clearTimeout(stuck);
      document.removeEventListener("load", onLoad, true);
      off();
      bridge.post({ type: "inspa:get-audit", version: PROTOCOL_VERSION, on: false });
      bridge.post({ type: "inspa:stress", version: PROTOCOL_VERSION, modes: [] });
    };
  }, [frameId, bridge, auditPage, attempt]);
  return audit;
}

type Report = (id: string, audit: Audit, bridge: ReturnType<typeof useBridgeFor>) => void;

/**
 * One screen's audit, reported up; draws nothing. A screen running live is asked on its own frame and kept current; a
 * snapshot (every frame at the zoom the first open fits to) has no page to ask, so its page is read hidden (#1225).
 */
function Collect({ frame, report }: { frame: Frame; report: Report }) {
  const [live] = useState(() => !!iframeOf(frame.id));
  return live ? <CollectLive frame={frame} report={report} /> : <CollectHidden frame={frame} report={report} />;
}

function CollectLive({ frame, report }: { frame: Frame; report: Report }) {
  const bridge = useBridgeFor(frame);
  const audit = useAuditRows(frame.id, bridge, useCommands().panels?.auditPage, 0);
  useEffect(() => report(frame.id, audit, bridge), [report, frame.id, audit, bridge]);
  return null;
}

function CollectHidden({ frame, report }: { frame: Frame; report: Report }) {
  const auditPage = useCommands().panels?.auditPage;
  const [audit, setAudit] = useState<Audit>({ status: "working" });
  useEffect(() => {
    if (!auditPage) return;
    let on = true;
    readHidden(frame)
      .then((els) => (els ? auditPage(els) : Promise.reject(new Error("No answer from the page"))))
      .then(
        (rows) => on && setAudit({ status: "ready", rows }),
        (e: unknown) => on && setAudit({ status: "error", message: e instanceof Error ? e.message : String(e) }),
      );
    return () => {
      on = false;
    };
  }, [frame, auditPage]);
  useEffect(() => report(frame.id, audit, null), [report, frame.id, audit]);
  return null;
}

/** One finding as it reads across screens: the same kind, source and property is one item listing its screens. */
interface Group {
  key: string;
  row: CheckRow;
  rows: CheckRow[];
  screens: string[];
  frameId: string;
}

function AllChecks({ title, onClose, live }: { title: string; onClose: () => void; live: Frame[] }) {
  const writeStyle = useCommands().writeStyle;
  const [audits, setAudits] = useState<Record<string, { audit: Audit; bridge: ReturnType<typeof useBridgeFor> }>>({});
  const report = useCallback(
    (id: string, audit: Audit, bridge: ReturnType<typeof useBridgeFor>) =>
      setAudits((a) => (a[id]?.audit === audit && a[id]?.bridge === bridge ? a : { ...a, [id]: { audit, bridge } })),
    [],
  );
  const dismissed = useDismissed();
  const [showDismissed, setShowDismissed] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const groups = useMemo(() => {
    const by = new Map<string, Group>();
    for (const fr of live) {
      const a = audits[fr.id]?.audit;
      if (a?.status !== "ready") continue;
      for (const r of a.rows) {
        // A finding's id (kind, source, property) is the same on every screen, and is what the rail counts (#1225).
        const key = r.id;
        const g = by.get(key) ?? { key, row: r, rows: [], screens: [], frameId: fr.id };
        g.rows.push(r);
        if (!g.screens.includes(fr.name)) g.screens.push(fr.name);
        by.set(key, g);
      }
    }
    return [...by.values()];
  }, [audits, live]);
  const ready = live.some((fr) => audits[fr.id]?.audit.status === "ready");
  const isHidden = (g: Group) => g.rows.every((r) => dismissed.has(r.id));
  const active = groups.filter((g) => !isHidden(g));
  const hidden = groups.filter(isHidden);
  const off = active.filter((g) => g.row.kind === "off-token");
  const contrast = active.filter((g) => g.row.kind === "contrast");
  const fixes = off.filter((g) => fixable(g.row));
  // MO-LS-12: a fixed or dismissed finding shows its check, then leaves; the rows below move up.
  const reduced = useView((s) => s.reducedMotion);
  const offHeld = useFixedRows(off, groupKey, reduced);
  const contrastHeld = useFixedRows(contrast, groupKey, reduced);
  const listRef = useRef<HTMLDivElement>(null);
  // A row put back (⌘Z after a Fix) comes in from 8 px left, where it left.
  useRowFlip(listRef, "[data-row-key]", "row-key", "translateX(-8px)");
  const viewApi = useViewApi();
  const select = (g: Group) => {
    const bridge = audits[g.frameId]?.bridge;
    // A screen read hidden has no page on the canvas to select in: select the screen, so the camera brings it live.
    if (bridge) bridge.post({ type: "inspa:select-src", version: PROTOCOL_VERSION, src: g.row.src });
    else viewApi.getState().select(g.frameId);
  };
  const writeFixes = async (gs: readonly Group[]): Promise<boolean> => {
    if (!writeStyle) return false;
    setBusy(true);
    setNote(null);
    try {
      // One write per element: the same source is the same element on every screen.
      const bySrc = new Map<string, Map<string, CheckRow>>();
      for (const g of gs) {
        const props = bySrc.get(g.row.src) ?? new Map<string, CheckRow>();
        props.set(g.row.prop, g.row);
        bySrc.set(g.row.src, props);
      }
      for (const [src, props] of bySrc) {
        const ok = await writeStyle({
          src,
          changes: [...props.values()].map((r) => ({ prop: r.prop, value: `var(${r.token})`, token: r.token!, from: r.from })),
        });
        if (ok === false) throw new Error("This element's style can't be changed from here.");
        railCounts.getState().clearChecks(gs.filter((g) => g.row.src === src).flatMap((g) => g.rows.map(rowId)));
        forgetHidden();
      }
      setNote(gs.length === 1 ? `Used ${gs[0]!.row.token}` : `Fixed ${gs.length} values`);
      return true;
    } catch (e) {
      setNote(e instanceof Error ? e.message : "Couldn't write the fix");
      return false;
    } finally {
      setBusy(false);
    }
  };
  const item = (g: Group, isDismissed = false, held?: ReturnType<typeof useFixedRows<Group>>) => (
    <CheckItem
      key={g.key}
      rowKey={g.key}
      phase={held?.phaseOf(g.key)}
      row={{ ...g.row, count: g.rows.reduce((n, r) => n + r.count, 0) }}
      screen={g.screens.length > 1 ? `${g.screens.length} screens: ${g.screens.join(", ")}` : (g.screens[0] ?? "")}
      busy={busy}
      canFix={!isDismissed && !!writeStyle && g.row.kind === "off-token" && fixable(g.row)}
      dismissed={isDismissed}
      onSelect={() => select(g)}
      onFix={() => {
        held?.fix(g);
        void writeFixes([g]).then((ok) => !ok && held?.restore(g));
      }}
      onDismiss={() => {
        if (!isDismissed) held?.fix(g);
        for (const r of g.rows) (isDismissed ? dismissedChecks.getState().restore : dismissedChecks.getState().dismiss)(r.id);
        setNote(null);
      }}
    />
  );
  return (
    <>
      <header className="v-ph">
        <b>{title}</b>
        {ready && (
          <span className="n" data-testid="editor-panel-count">
            {active.length}
          </span>
        )}
        {fixes.length > 1 && (
          <button type="button" className="v-tb v-tb--sm" disabled={busy || !writeStyle} data-testid="checks-fix-all" onClick={() => void writeFixes(fixes)}>
            Fix all
          </button>
        )}
        <button type="button" className="v-ib" aria-label={`Close ${title}`} {...tip("Close", "\\")} onClick={onClose} data-testid="editor-panel-close">
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      </header>
      {live.map((fr) => (
        <Collect key={fr.id} frame={fr} report={report} />
      ))}
      {!ready ? (
        live.every((fr) => audits[fr.id]?.audit.status === "error") ? (
          <PanelState
            title="No screen answered"
            body="The app's pages didn't load. Check that the app is running, then open Checks again."
            testid="checks-none-live"
          />
        ) : (
          <Skeleton label={title} thumb={false} />
        )
      ) : (
        <div ref={listRef} className="v-list" data-testid="checks-list">
          {!active.length && !offHeld.shown.length && !contrastHeld.shown.length ? (
            <div className="v-pstate" data-testid="checks-clean">
              <b>All on-token, all AA</b>
              <span>Nothing on any screen is off the design system.</span>
            </div>
          ) : (
            <>
              {offHeld.shown.length > 0 && (
                <div className="ed-pan-group" role="group" aria-label="Off-token">
                  <span className="v-gh">
                    Off-token<span className="r">{off.length}</span>
                  </span>
                  {offHeld.shown.map((g) => item(g, false, offHeld))}
                </div>
              )}
              <div className="ed-pan-group" role="group" aria-label="Contrast">
                <span className="v-gh">
                  Contrast
                  {contrast.length === 0 ? <span className="r r--ok">all AA</span> : <span className="r r--err">{contrast.length}</span>}
                </span>
                {contrastHeld.shown.map((g) => item(g, false, contrastHeld))}
              </div>
            </>
          )}
          {hidden.length > 0 && (
            <div className="ed-pan-group" role="group" aria-label="Dismissed">
              <span className="v-gh">
                <button
                  type="button"
                  className="v-tb v-tb--sm"
                  aria-expanded={showDismissed}
                  data-testid="checks-show-dismissed"
                  onClick={() => setShowDismissed((v) => !v)}
                >
                  {showDismissed ? "Hide dismissed" : "Show dismissed"}
                </button>
                <span className="r">{hidden.length}</span>
              </span>
              {showDismissed && hidden.map((g) => item(g, true))}
            </div>
          )}
          <Suggestions />
          <Matrix />
        </div>
      )}
      {note && (
        <div className="ed-lib-note" role="status" data-testid="checks-note">
          {note}
        </div>
      )}
    </>
  );
}

function FrameChecks({ title, onClose, frame, bridge }: { title: string; onClose: () => void; frame: Frame | null; bridge: ReturnType<typeof useBridgeFor> }) {
  const commands = useCommands();
  const auditPage = commands.panels?.auditPage;
  const writeStyle = commands.writeStyle;
  const frames = useDoc((s) => s.frames);
  const [attempt, setAttempt] = useState(0);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [modes, setModes] = useState<readonly StressMode[]>([]);
  const [broken, setBroken] = useState<readonly StressBroken[]>([]);
  const dismissed = useDismissed();
  const [showDismissed, setShowDismissed] = useState(false);
  const onStress = useCallback((m: readonly StressMode[], b: readonly StressBroken[]) => {
    setModes(m);
    setBroken(b);
  }, []);
  const audit = useAuditRows(frame?.id ?? null, bridge, auditPage, attempt, onStress);

  const select = (src: string) => bridge?.post({ type: "inspa:select-src", version: PROTOCOL_VERSION, src });

  const writeFixes = useCallback(
    async (rows: readonly CheckRow[]): Promise<boolean> => {
      if (!writeStyle) return false;
      // One step per element: its fixes go in one write.
      const bySrc = new Map<string, CheckRow[]>();
      for (const r of rows) (bySrc.get(r.src) ?? bySrc.set(r.src, []).get(r.src)!).push(r);
      setBusy(true);
      setNote(null);
      try {
        for (const [src, list] of bySrc) {
          const ok = await writeStyle({ src, changes: list.map((r) => ({ prop: r.prop, value: `var(${r.token})`, token: r.token!, from: r.from })) });
          if (ok === false) throw new Error("This element's style can't be changed from here.");
          // The element is the same on every screen: the rail loses the finding on each (MO-LS-12, the count rolls down).
          railCounts.getState().clearChecks(list.map(rowId));
          forgetHidden();
        }
        setNote(rows.length === 1 ? `Used ${rows[0]!.token}` : `Fixed ${rows.length} values`);
        return true;
      } catch (e) {
        setNote(e instanceof Error ? e.message : "Couldn't write the fix");
        return false;
      } finally {
        setBusy(false);
      }
    },
    [writeStyle],
  );

  const all = audit.status === "ready" ? audit.rows : [];
  const rows = activeRows(all, dismissed);
  const hidden = all.filter((r) => dismissed.has(r.id));
  const off = rows.filter((r) => r.kind === "off-token");
  const contrast = rows.filter((r) => r.kind === "contrast");
  const fixes = useMemo(() => off.filter(fixable), [off]);
  // MO-LS-12: a fixed or dismissed finding shows its check, then leaves; the rows below move up.
  const reduced = useView((s) => s.reducedMotion);
  const offHeld = useFixedRows(off, rowId, reduced);
  const contrastHeld = useFixedRows(contrast, rowId, reduced);
  const listRef = useRef<HTMLDivElement>(null);
  // A row put back (⌘Z after a Fix) comes in from 8 px left, where it left.
  useRowFlip(listRef, "[data-row-key]", "row-key", "translateX(-8px)");
  // The rail keeps every finding's id and leaves the dismissed ones off its badge.
  const ids = audit.status === "ready" ? audit.rows.map((r) => r.id).join("\n") : null;
  const frameId = frame?.id;
  useEffect(() => {
    if (ids !== null && frameId) railCounts.getState().setChecks(frameId, ids ? ids.split("\n") : []);
  }, [ids, frameId]);
  const dismiss = (r: CheckRow) => {
    dismissedChecks.getState().dismiss(r.id);
    setNote(null);
  };
  const screen = frames.find((f) => f.id === frame?.id)?.name ?? "";
  const setStress = (id: StressMode) => {
    const next = modes.includes(id) ? modes.filter((m) => m !== id) : [...modes, id];
    setModes(next);
    bridge?.post({ type: "inspa:stress", version: PROTOCOL_VERSION, modes: [...next] });
  };

  const header = (
    <header className="v-ph">
      <b>{title}</b>
      {audit.status === "ready" && (
        <span className="n" data-testid="editor-panel-count">
          {checksCount(rows)}
        </span>
      )}
      {fixes.length > 1 && (
        <button type="button" className="v-tb v-tb--sm" disabled={busy || !writeStyle} data-testid="checks-fix-all" onClick={() => void writeFixes(fixes)}>
          Fix all
        </button>
      )}
      <button type="button" className="v-ib" aria-label={`Close ${title}`} {...tip("Close", "\\")} onClick={onClose} data-testid="editor-panel-close">
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
          <path d="M4 4l8 8M12 4l-8 8" />
        </svg>
      </button>
    </header>
  );

  if (!auditPage) {
    return (
      <>
        <PanelHeader title={title} onClose={onClose} />
        <PanelState title="Checks aren't available here" body="This project can't read its tokens yet." testid="checks-none" />
      </>
    );
  }
  if (!frame) {
    return (
      <>
        <PanelHeader title={title} onClose={onClose} />
        <PanelState title="Select a screen" body="Its off-token values and contrast show here." testid="checks-empty-select" />
      </>
    );
  }
  return (
    <>
      {header}
      {audit.status === "error" ? (
        <PanelError title="This screen didn't send its values" message={audit.message} onRetry={() => setAttempt((n) => n + 1)} />
      ) : audit.status !== "ready" ? (
        <Skeleton label={title} thumb={false} />
      ) : (
        <div ref={listRef} className="v-list" data-testid="checks-list">
          {!rows.length && !offHeld.shown.length && !contrastHeld.shown.length ? (
            <div className="v-pstate" data-testid="checks-clean">
              <b>All on-token, all AA</b>
              <span>Nothing on {screen || "this screen"} is off the design system.</span>
            </div>
          ) : (
            <>
              {offHeld.shown.length > 0 && (
                <div className="ed-pan-group" role="group" aria-label="Off-token">
                  <span className="v-gh">
                    Off-token<span className="r">{off.length}</span>
                  </span>
                  {offHeld.shown.map((r) => (
                    <CheckItem
                      key={r.id}
                      rowKey={r.id}
                      phase={offHeld.phaseOf(r.id)}
                      row={r}
                      screen={screen}
                      busy={busy}
                      canFix={!!writeStyle && fixable(r)}
                      onSelect={() => select(r.src)}
                      onFix={() => {
                        offHeld.fix(r);
                        void writeFixes([r]).then((ok) => !ok && offHeld.restore(r));
                      }}
                      onDismiss={() => {
                        offHeld.fix(r);
                        dismiss(r);
                      }}
                    />
                  ))}
                </div>
              )}
              <div className="ed-pan-group" role="group" aria-label="Contrast">
                <span className="v-gh">
                  Contrast
                  {contrast.length === 0 ? <span className="r r--ok">all AA</span> : <span className="r r--err">{contrast.length}</span>}
                </span>
                {contrastHeld.shown.map((r) => (
                  <CheckItem
                    key={r.id}
                    rowKey={r.id}
                    phase={contrastHeld.phaseOf(r.id)}
                    row={r}
                    screen={screen}
                    busy={busy}
                    canFix={false}
                    onSelect={() => select(r.src)}
                    onFix={() => undefined}
                    onDismiss={() => {
                      contrastHeld.fix(r);
                      dismiss(r);
                    }}
                  />
                ))}
              </div>
            </>
          )}
          {hidden.length > 0 && (
            <div className="ed-pan-group" role="group" aria-label="Dismissed">
              <span className="v-gh">
                <button
                  type="button"
                  className="v-tb v-tb--sm"
                  aria-expanded={showDismissed}
                  data-testid="checks-show-dismissed"
                  onClick={() => setShowDismissed((v) => !v)}
                >
                  {showDismissed ? "Hide dismissed" : "Show dismissed"}
                </button>
                <span className="r">{hidden.length}</span>
              </span>
              {showDismissed &&
                hidden.map((r) => (
                  <CheckItem
                    key={r.id}
                    row={r}
                    screen={screen}
                    busy={busy}
                    canFix={false}
                    dismissed
                    onSelect={() => select(r.src)}
                    onFix={() => undefined}
                    onDismiss={() => dismissedChecks.getState().restore(r.id)}
                  />
                ))}
            </div>
          )}
          <Suggestions />
          <Matrix />
          {
            <div className="ed-pan-group" role="group" aria-label="Stress test">
              <span className="v-gh">Stress test</span>
              <div className="v-filters" role="group" aria-label="Stress modes">
                {STRESS.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    className="v-filter"
                    aria-pressed={modes.includes(s.id)}
                    data-testid={`checks-stress-${s.id}`}
                    onClick={() => setStress(s.id)}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
              {modes.length > 0 &&
                (broken.length ? (
                  broken.map((b) => (
                    <div
                      key={b.id}
                      className="v-chk"
                      role="option"
                      aria-selected={false}
                      tabIndex={0}
                      onClick={() => bridge?.post({ type: "inspa:stress-select", version: PROTOCOL_VERSION, id: b.id })}
                    >
                      <svg
                        className="v-sev v-sev--warn"
                        viewBox="0 0 16 16"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        strokeLinecap="round"
                        aria-hidden="true"
                      >
                        <path d="M8 3v6M8 12v.5" />
                      </svg>
                      <span className="t">
                        <code>{b.component || b.tag}</code>
                        <span className="m">{b.detail}</span>
                      </span>
                    </div>
                  ))
                ) : (
                  <div className="v-chk" data-testid="checks-stress-ok">
                    <span className="t">
                      <span className="m">Nothing breaks.</span>
                    </span>
                  </div>
                ))}
            </div>
          }
        </div>
      )}
      {note && (
        <div className="ed-lib-note" role="status" data-testid="checks-note">
          {note}
        </div>
      )}
    </>
  );
}

function CheckItem({
  row,
  rowKey,
  phase,
  screen,
  busy,
  canFix,
  dismissed = false,
  onSelect,
  onFix,
  onDismiss,
}: {
  row: CheckRow;
  /** Its key in the list, for the rows' FLIP (MO-LS-12). */
  rowKey?: string;
  /** MO-LS-12: fixed (its check shows), then leaving (it fades and slides out). */
  phase?: HeldPhase | undefined;
  screen: string;
  busy: boolean;
  canFix: boolean;
  /** Listed under Show dismissed: greyed, with Restore in place of Fix and ×. */
  dismissed?: boolean;
  onSelect: () => void;
  onFix: () => void;
  /** × on a listed finding; Restore on a dismissed one. */
  onDismiss: () => void;
}) {
  const on = row.component || row.tag;
  const contrast = row.kind === "contrast";
  const second = contrast
    ? `${row.ratio !== undefined ? `${row.ratio.toFixed(2)}:1, needs ${row.required}:1` : "Below AA"}${row.token ? ` · try ${row.token}` : ""}`
    : `${screen ? `${screen} · ` : ""}${row.token ? `nearest ${row.token.replace(/^--(color|space|radius)-/, "")}${row.far ? " (far)" : ""}` : "no token near"}`;
  return (
    // A focusable row, not an option: it holds its own Fix and × buttons, which an option can't (#1225, axe).
    <div
      className={`v-chk${dismissed ? " ed-chk--dismissed" : ""}`}
      tabIndex={0}
      data-testid={dismissed ? "checks-dismissed-row" : "checks-row"}
      data-kind={row.kind}
      data-row-key={rowKey}
      data-fixed={phase ? "" : undefined}
      data-leaving={phase === "leaving" ? "" : undefined}
      inert={phase ? true : undefined}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          onSelect();
        }
      }}
    >
      {phase ? (
        <svg
          className="ed-chk-ok"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M3.5 8.5l3 3 6-7" />
        </svg>
      ) : isColour(row.from) ? (
        <span className="v-sw" style={{ ["--v-c" as string]: row.from, background: row.from }} aria-hidden="true" />
      ) : (
        <svg className="v-sev v-sev--warn" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
          <path d="M8 3v6M8 12v.5" />
        </svg>
      )}
      <span className="t">
        <code>{row.from}</code>
        {row.kind === "off-token" ? ` ${row.prop}` : ""} on {on}
        {row.count > 1 ? ` ×${row.count}` : ""}
        <span className="m">{second}</span>
      </span>
      <span className="ed-chk-a">
        {dismissed ? (
          <button
            type="button"
            className="v-tb v-tb--sm"
            data-testid="checks-restore"
            onClick={(e) => {
              e.stopPropagation();
              onDismiss();
            }}
          >
            Restore
          </button>
        ) : (
          <>
            {canFix && (
              <button
                type="button"
                className="v-tb v-tb--sm"
                disabled={busy}
                data-testid="checks-fix"
                onClick={(e) => {
                  e.stopPropagation();
                  onFix();
                }}
              >
                Fix
              </button>
            )}
            <button
              type="button"
              className="v-ib ed-chk-x"
              aria-label="Dismiss"
              title="Dismiss"
              data-testid="checks-dismiss"
              onClick={(e) => {
                e.stopPropagation();
                onDismiss();
              }}
            >
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                <path d="M4 4l8 8M12 4l-8 8" />
              </svg>
            </button>
          </>
        )}
      </span>
    </div>
  );
}

/** A screen with fixture states but no Empty one: a suggestion (it doesn't count toward the badge). */
export function missingEmpty(states: readonly { id: string; label: string }[]): boolean {
  return states.length > 0 && !states.some((s) => /empty|no data|none/i.test(`${s.id} ${s.label}`));
}

function Suggestions() {
  const view = useViewApi();
  const frames = useDoc((s) => s.frames);
  const facts = useFramesStore();
  const [, tick] = useState(0);
  useEffect(() => facts.subscribe((s, p) => s.frames !== p.frames && tick((n) => n + 1)), [facts]);
  const rows = frames.filter((f) => !f.draft && missingEmpty(facts.getState().frames[f.id]?.states ?? []));
  if (!rows.length) return null;
  return (
    <div className="ed-pan-group" role="group" aria-label="Suggestions">
      <span className="v-gh">
        Suggestions<span className="r">{rows.length}</span>
      </span>
      {rows.map((f) => (
        <div
          key={f.id}
          className="v-chk"
          tabIndex={0}
          data-testid="checks-suggestion"
          onClick={() => view.getState().select(f.id)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              view.getState().select(f.id);
            }
          }}
        >
          <span className="v-sev" aria-hidden="true" />
          <span className="t">
            {f.name} has no Empty state
            <span className="m">Add one so it is designed, not blank</span>
          </span>
        </div>
      ))}
    </div>
  );
}

/** Every colour token as text on every other as background: a cell is AA (4.5:1), AA large only (3:1) or failing. */
export function gradeOf(ratio: number): "aa" | "large" | "fail" {
  return ratio >= 4.5 ? "aa" : ratio >= 3 ? "large" : "fail";
}

const MATRIX_MAX = 14;

function Matrix() {
  const matrix = useCommands().panels?.contrastMatrix;
  const [on, setOn] = useState(false);
  const m = useLoad(on ? matrix : undefined);
  if (!matrix) return null;
  return (
    <div className="ed-pan-group" role="group" aria-label="Contrast matrix">
      <span className="v-gh">
        Contrast matrix
        <button type="button" className="v-tb v-tb--sm" aria-pressed={on} data-testid="checks-matrix-toggle" onClick={() => setOn((v) => !v)}>
          {on ? "Hide" : "Show"}
        </button>
      </span>
      {on && m.state.status === "ready" && (
        <div className="ed-matrix" role="table" aria-label="Contrast of each colour token on each other" data-testid="checks-matrix">
          {m.state.data.names.slice(0, MATRIX_MAX).map((fg, i) => (
            <div key={fg} role="row" className="ed-matrix-row">
              {m.state.status === "ready" &&
                m.state.data.names.slice(0, MATRIX_MAX).map((bg, j) => {
                  const d = m.state.status === "ready" ? m.state.data : null;
                  const r = d?.ratios[i]?.[j] ?? 0;
                  return (
                    <span
                      key={bg}
                      role="cell"
                      className={`ed-matrix-cell ed-matrix-cell--${i === j ? "self" : gradeOf(r)}`}
                      title={`${fg} on ${bg}: ${r.toFixed(2)}:1`}
                      style={{ ["--v-fg" as string]: d?.values[i], ["--v-bg" as string]: d?.values[j] }}
                    >
                      Aa
                    </span>
                  );
                })}
            </div>
          ))}
        </div>
      )}
      {on && m.state.status === "error" && <div className="ed-lib-note ed-lib-note--err">{m.state.message}</div>}
    </div>
  );
}
