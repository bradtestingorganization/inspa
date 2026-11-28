/**
 * Design check on the live screen (#1376): the frame header's check chip and its popover.
 *
 * `useDesignCheck` keeps the screen's off-system values (`designCheckModel.ts`, from the page
 * audit's facts and the project's tokens) and what the server says is marked as intentional.
 * While the popover is open it keeps the audit live and sends the open items to the overlay as
 * marks (`inspa:check-marks`): each is outlined on the page with a tag. Closing the popover
 * removes them. Closed, it only refreshes the count: the audit is on for a moment when the screen
 * loads or navigates and when an edit finishes (its hot reload lands inside that moment), and runs
 * once, at most every few seconds, when the page's tree changes. It is never left on.
 *
 * `DesignCheckList` is the popover's body: the same items as the page's tags, **Fix all N** (one
 * edit, one Undo: Page audit's fix path), **Use <token>** and **Mark as intentional** per item,
 * and the intentional ones in a closed group. Pointing at a row or a tag previews the token on
 * the page; the preview is the overlay's (the Inspector's preview sheet), so nothing is written.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError } from "./api/http.js";
import type { IntentionalApi } from "./api/intentional.js";
import { publishLiveCheck, publishLiveFindings } from "./designCheckBus.js";
import { checkFindings } from "./designEmptyModel.js";
import { checkMarks, checkSummary, designCheck, tokenLabel, type CheckItem, type DesignCheckView, type IntentionalMap } from "./designCheckModel.js";
import { fixBatch, isAuditElements, MAX_FIX_ELEMENTS, type AuditFix, type FixBatch } from "./pageAuditModel.js";
import { MAX_CHECK_MARKS, PROTOCOL_VERSION, isInspaMessage, type AuditElement, type UiToOverlayMessage } from "./protocol.js";
import type { Token } from "./tokens.js";

/** How long the audit stays on for a refresh while the popover is closed (an edit's hot reload lands inside it). */
export const CHECK_PULSE_MS = 2500;
/** The page's tree changing refreshes the closed chip at most this often. */
export const CHECK_TREE_GAP_MS = 5000;

export interface UseDesignCheckOptions {
  /** The app's frame is showing. */
  enabled: boolean;
  /** Origin of the app frame (messages from anywhere else are ignored). */
  appOrigin: string | null;
  /** Post to the canvas frame. */
  send: (msg: UiToOverlayMessage) => void;
  /** The project's tokens, in the forced theme when one is; a new function reloads them. */
  loadTokens: () => Promise<{ tokens: Token[] }>;
  api: IntentionalApi;
  /** Page audit or the Contrast matrix is open: they keep the audit on, so this never switches it off. */
  auditElsewhere: boolean;
  /** An edit is running: fixes wait. */
  busy: boolean;
  /** Apply fixes as one code edit (Page audit's path); resolves false when it didn't run. */
  onFix: (batch: FixBatch) => Promise<boolean> | boolean | void;
  /** A Mark as intentional landed as a step. */
  onLanded: (res: { message: string; files: string[]; diffs?: unknown }, at?: string) => void;
  /** The route the designer is on, for the step. */
  route: () => { route?: string };
}

export interface DesignCheckState {
  /** Null until the first audit and the tokens are in, and when the project has no tokens. */
  view: DesignCheckView | null;
  /** The project has no design tokens: there is nothing to check against. */
  noTokens: boolean;
  /** The audit stopped at its element cap. */
  truncated: boolean;
  open: boolean;
  setOpen: (open: boolean) => void;
  /** The item the pointer is on (a row here or its tag on the page). */
  hovered: string | null;
  hover: (id: string | null) => void;
  /** A fix or a mark is being written. */
  running: boolean;
  /** Why the last action didn't happen, if it didn't. */
  note: string | null;
  canMark: boolean;
  fix: (items: readonly CheckItem[]) => void;
  fixAll: () => void;
  mark: (item: CheckItem) => void;
}

export function useDesignCheck(o: UseDesignCheckOptions): DesignCheckState {
  const { enabled, appOrigin, loadTokens, api, auditElsewhere, busy } = o;
  const [elements, setElements] = useState<AuditElement[] | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [tokens, setTokens] = useState<Token[] | null>(null);
  const [intentional, setIntentional] = useState<IntentionalMap>({});
  const [open, setOpen] = useState(false);
  const [hovered, setHovered] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  /** Bumped to read the intentional marks again (the popover opened, an action landed). */
  const [reread, setReread] = useState(0);

  const optsRef = useRef(o);
  optsRef.current = o;
  const openRef = useRef(open);
  openRef.current = open;
  const runningRef = useRef(false);
  const pulseTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastPulse = useRef(0);

  const ask = useCallback((on: boolean) => optsRef.current.send({ type: "inspa:get-audit", version: PROTOCOL_VERSION, on }), []);
  /** Closed: audit now and for a moment after (a hot reload may still be landing), then stop. */
  const pulse = useCallback(() => {
    lastPulse.current = Date.now();
    ask(true);
    if (pulseTimer.current !== undefined) clearTimeout(pulseTimer.current);
    pulseTimer.current = setTimeout(() => {
      pulseTimer.current = undefined;
      if (!openRef.current && !optsRef.current.auditElsewhere) ask(false);
    }, CHECK_PULSE_MS);
  }, [ask]);
  /** Closed: one audit of the page as it is now. */
  const snapshot = useCallback(() => {
    lastPulse.current = Date.now();
    ask(true);
    if (!optsRef.current.auditElsewhere) ask(false);
  }, [ask]);

  const view = useMemo(() => (elements && tokens?.length ? designCheck(elements, tokens, intentional) : null), [elements, tokens, intentional]);
  const viewRef = useRef(view);
  viewRef.current = view;
  const marks = useMemo(() => (view ? checkMarks(view.open) : []), [view]);

  const apply = useCallback(async (fixes: readonly AuditFix[]) => {
    const { onFix, busy: nowBusy, send } = optsRef.current;
    if (!fixes.length) return;
    if (nowBusy || runningRef.current) {
      setNote("Another change is still being written. Try again when it has finished.");
      return;
    }
    runningRef.current = true;
    setRunning(true);
    setNote(null);
    setHovered(null);
    send({ type: "inspa:check-hover", version: PROTOCOL_VERSION, id: null });
    try {
      const ok = await onFix(fixBatch(fixes));
      if (ok === false) setNote("That fix didn't run. Try again when the current edit has finished.");
      else setReread((n) => n + 1);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      runningRef.current = false;
      setRunning(false);
    }
  }, []);
  const applyRef = useRef(apply);
  applyRef.current = apply;

  // The overlay's answers, and a refresh whenever the screen is new.
  useEffect(() => {
    if (!enabled || !appOrigin) return;
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== appOrigin || !isInspaMessage(e.data)) return;
      const msg = e.data;
      if (msg.type === "inspa:audit") {
        if (isAuditElements(msg.elements)) {
          setElements(msg.elements);
          setTruncated(msg.truncated === true);
        }
      } else if (msg.type === "inspa:ready" || msg.type === "inspa:route") {
        if (openRef.current) ask(true);
        else pulse();
      } else if (msg.type === "inspa:tree") {
        // The page re-rendered (a hot reload, an Undo, the app itself): one look, and not too often.
        if (!openRef.current && pulseTimer.current === undefined && Date.now() - lastPulse.current > CHECK_TREE_GAP_MS) snapshot();
      } else if (msg.type === "inspa:check-hover") setHovered(typeof msg.id === "string" ? msg.id : null);
      else if (msg.type === "inspa:check-apply") {
        const fix = viewRef.current?.open.find((i) => i.id === msg.id)?.fix;
        if (fix) void applyRef.current([fix]);
      }
    };
    window.addEventListener("message", onMessage);
    pulse();
    return () => {
      window.removeEventListener("message", onMessage);
      if (pulseTimer.current !== undefined) clearTimeout(pulseTimer.current);
      pulseTimer.current = undefined;
      if (!optsRef.current.auditElsewhere) ask(false);
    };
  }, [enabled, appOrigin, ask, pulse, snapshot]);

  // Open: the audit stays live. (Also after Page audit or the Contrast matrix closed and switched it off.)
  useEffect(() => {
    if (!enabled || !open) return;
    if (pulseTimer.current !== undefined) clearTimeout(pulseTimer.current);
    pulseTimer.current = undefined;
    ask(true);
    return () => {
      if (!optsRef.current.auditElsewhere) ask(false);
    };
  }, [enabled, open, auditElsewhere, ask]);

  // Open: the marks are on the page. Closed: they are gone, and so is any preview.
  useEffect(() => {
    if (!enabled || !open) return;
    setReread((n) => n + 1);
    return () => {
      optsRef.current.send({ type: "inspa:check-marks", version: PROTOCOL_VERSION, marks: null });
      setHovered(null);
      setNote(null);
    };
  }, [enabled, open]);
  useEffect(() => {
    if (enabled && open) optsRef.current.send({ type: "inspa:check-marks", version: PROTOCOL_VERSION, marks });
  }, [enabled, open, marks]);

  // An edit finished while the popover is closed: the count may have changed.
  const wasBusy = useRef(busy);
  useEffect(() => {
    if (wasBusy.current && !busy && enabled && !openRef.current) pulse();
    wasBusy.current = busy;
  }, [busy, enabled, pulse]);

  // The tokens: once there is an audit to judge, again when they may have changed (a forced theme
  // gives a new `loadTokens`) and each time the popover opens.
  const audited = elements !== null;
  const loadedFor = useRef<UseDesignCheckOptions["loadTokens"] | null>(null);
  useEffect(() => {
    if (!enabled || !audited) return;
    if (!open && loadedFor.current === loadTokens) return;
    let live = true;
    const done = (next: Token[] | null) => {
      if (!live) return;
      loadedFor.current = loadTokens;
      setTokens((t) => next ?? t ?? []); // a failed load keeps what it had (none: nothing to be off)
    };
    loadTokens().then(
      (r) => done(r.tokens),
      () => done(null),
    );
    return () => {
      live = false;
    };
  }, [enabled, loadTokens, audited, open]);

  // What is marked as intentional, whenever the set of elements with findings changes.
  const srcKey = view ? view.srcs.join("\n") : "";
  // The values go along so the server can apply the team rules' `allow` list (#1496).
  const valuesKey = view ? JSON.stringify(view.values) : "[]";
  const list = api.listIntentional;
  useEffect(() => {
    if (!list || !srcKey) {
      setIntentional((m) => (Object.keys(m).length ? {} : m));
      return;
    }
    let live = true;
    list(srcKey.split("\n"), JSON.parse(valuesKey) as DesignCheckView["values"]).then(
      // The same answer keeps the same object: the marks on the page are not redrawn for nothing.
      (m) => live && setIntentional((was) => (JSON.stringify(was) === JSON.stringify(m) ? was : m)),
      () => undefined, // an older server: nothing is intentional
    );
    return () => {
      live = false;
    };
  }, [list, srcKey, valuesKey, reread]);

  const hover = useCallback((id: string | null) => {
    setHovered(id);
    optsRef.current.send({ type: "inspa:check-hover", version: PROTOCOL_VERSION, id });
  }, []);

  const mark = useCallback(async (item: CheckItem) => {
    const { api: now, busy: nowBusy, onLanded, route, send } = optsRef.current;
    if (!now.markIntentional || nowBusy || runningRef.current) return;
    runningRef.current = true;
    setRunning(true);
    setNote(null);
    setHovered(null);
    send({ type: "inspa:check-hover", version: PROTOCOL_VERSION, id: null });
    try {
      const res = await now.markIntentional({ target: item.src, kind: item.kind, ...route() });
      // Shown as intentional at once, where the element is now and where the new comment line moves
      // it to; the server's answer replaces this once the page has re-rendered with its new locations.
      setIntentional((m) => ({ ...m, [item.src]: [...(m[item.src] ?? []), item.kind], [res.src]: [...(m[res.src] ?? []), item.kind] }));
      onLanded({ message: res.message, files: res.files, ...(res.diffs !== undefined ? { diffs: res.diffs } : {}) });
    } catch (e) {
      if (e instanceof ApiError && e.reason === "unchanged") setReread((n) => n + 1);
      else setNote(e instanceof Error ? e.message : String(e));
    } finally {
      runningRef.current = false;
      setRunning(false);
    }
  }, []);

  // Changes rows (#1495): "Show on page" on a change's findings opens this check.
  useEffect(() => {
    if (!enabled) return;
    const mine = { show: () => setOpen(true) };
    publishLiveCheck(mine);
    return () => publishLiveCheck(null);
  }, [enabled]);
  // The Design tab with nothing selected (#146): the chip's count, by kind.
  const findings = useMemo(() => (view ? checkFindings(view.open) : null), [view]);
  useEffect(() => {
    if (!enabled) return;
    publishLiveFindings(findings);
    return () => publishLiveFindings(null);
  }, [enabled, findings]);

  return {
    view,
    noTokens: tokens !== null && tokens.length === 0,
    truncated,
    open,
    setOpen,
    hovered,
    hover,
    running,
    note,
    canMark: !!api.markIntentional,
    fix: (items) => void apply(items.flatMap((i) => (i.fix ? [i.fix] : []))),
    fixAll: () => void apply((view?.open ?? []).flatMap((i) => (i.fix && !i.fix.far ? [i.fix] : []))),
    mark: (item) => void mark(item),
  };
}

export interface DesignCheckListProps {
  check: DesignCheckState;
  /** An edit is running: the actions wait. */
  busy?: boolean;
}

function Where({ item }: { item: CheckItem }) {
  return (
    <span className="ip-check-where">
      {item.component && <span>{`<${item.component}>`} </span>}
      <code>{item.where}</code>
      {item.count > 1 && <span className="ip-num"> ×{item.count}</span>}
    </span>
  );
}

/**
 * The check popover's body, memoised (perf): it stays mounted in its closed menu, and every render of the editor (each
 * keystroke, each selection) re-rendered all its rows. Its actions are stable (`apply`, `mark` and `hover` read their
 * state through refs; `fix` only calls `apply`; `fixAll` reads `view`, compared here), so only the data is compared.
 */
export const DesignCheckList = memo(DesignCheckListRows, (a, b) => {
  const x = a.check;
  const y = b.check;
  return (
    a.busy === b.busy &&
    x.view === y.view &&
    x.hovered === y.hovered &&
    x.note === y.note &&
    x.running === y.running &&
    x.noTokens === y.noTokens &&
    x.truncated === y.truncated &&
    x.canMark === y.canMark &&
    x.hover === y.hover &&
    x.mark === y.mark
  );
});

/** The check popover's body: the screen's off-system values with their fixes, and the intentional ones apart. */
function DesignCheckListRows({ check, busy = false }: DesignCheckListProps) {
  const { view, hovered } = check;
  const listRef = useRef<HTMLUListElement>(null);
  // The pointer is on a tag on the page: bring its row into view.
  useEffect(() => {
    if (!hovered || !listRef.current) return;
    const row = [...listRef.current.children].find((el) => el.getAttribute("data-check-id") === hovered);
    if (row && !row.matches(":hover")) row.scrollIntoView?.({ block: "nearest" });
  }, [hovered]);
  if (!view) {
    return (
      <p className="ip-menu-note" data-testid="check-summary">
        {check.noTokens ? "No design tokens found, so there is nothing to check this screen against." : "Checking this screen…"}
      </p>
    );
  }
  const disabled = busy || check.running;
  const { fixAll } = view;
  return (
    <div className="ip-check" data-testid="design-check">
      <p className="ip-menu-note" data-testid="check-summary">
        {checkSummary(view)}
      </p>
      {check.note && (
        <p className="ip-check-note" role="status" data-testid="check-note">
          {check.note}
        </p>
      )}
      {fixAll.count > 0 && (
        <div className="ip-check-actions">
          <button type="button" className="ip-check-fix-all" data-testid="check-fix-all" disabled={disabled} title="Write every suggested token as one change (one Undo)" onClick={check.fixAll}>
            Fix all {fixAll.count}
          </button>
          {(view.far > 0 || fixAll.skipped > 0) && (
            <span className="ip-check-aside">
              {view.far > 0 ? `${view.far} far from any token: fix ${view.far === 1 ? "it" : "those"} one at a time. ` : ""}
              {fixAll.skipped > 0 ? `First ${MAX_FIX_ELEMENTS} elements; fix again for the rest.` : ""}
            </span>
          )}
        </div>
      )}
      {view.open.length > 0 && (
        <ul className="ip-check-list" aria-label="Off-system values" ref={listRef}>
          {view.open.map((item) => (
            <li
              key={item.id}
              className="ip-check-row"
              data-testid="check-item"
              data-check-id={item.id}
              data-hot={hovered === item.id ? "true" : undefined}
              onMouseEnter={() => check.hover(item.id)}
              onMouseLeave={() => check.hover(null)}
              onFocus={() => check.hover(item.id)}
              onBlur={() => check.hover(null)}
            >
              <span className="ip-check-what">
                <code>{item.label}</code>
                <span className="ip-check-prop">{item.prop}</span>
                {item.fix?.far && <span className="ip-check-far">far from any token</span>}
              </span>
              <Where item={item} />
              <span className="ip-check-row-actions">
                {item.fix && (
                  <button
                    type="button"
                    data-testid="check-use"
                    disabled={disabled}
                    title={`Set ${item.fix.prop} to var(${item.fix.token}) in ${item.fix.shared ? `the <${item.component}> component (every usage)` : item.where}`}
                    onClick={() => check.fix([item])}
                  >
                    Use {tokenLabel(item.fix.token)}
                  </button>
                )}
                {check.canMark && (
                  <button
                    type="button"
                    className="ip-check-mark"
                    data-testid="check-mark"
                    disabled={disabled}
                    title={`Keep this value: writes an inspa-ignore comment above the element in ${item.where}`}
                    onClick={() => check.mark(item)}
                  >
                    Mark as intentional
                  </button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {(check.truncated || view.open.length > MAX_CHECK_MARKS) && (
        <p className="ip-menu-note">
          {check.truncated ? "Long page: only the first elements were checked. " : ""}
          {view.open.length > MAX_CHECK_MARKS ? `The page shows the first ${MAX_CHECK_MARKS}.` : ""}
        </p>
      )}
      {view.intentional.length > 0 && (
        <details className="ip-check-intentional" data-testid="check-intentional">
          <summary>
            Intentional <span className="ip-num">{view.intentional.length}</span>
          </summary>
          <ul className="ip-check-list" aria-label="Marked as intentional">
            {view.intentional.map((item) => (
              <li key={item.id} className="ip-check-row" data-testid="check-intentional-item">
                <span className="ip-check-what">
                  <code>
                    {item.prop}: {item.value}
                  </code>
                </span>
                <Where item={item} />
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
