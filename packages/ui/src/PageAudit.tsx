/**
 * The page audit panel (#351): every off-token colour, spacing, font size and
 * radius on the page, plus text below WCAG AA, grouped by kind. One row per JSX
 * element (with its instance count); hovering a row outlines the element on the
 * canvas, clicking selects it (scrolled into view) for the Inspector's fixes.
 *
 * It asks the canvas overlay for `inspa:audit` (`inspa:get-audit`, kept on
 * while the panel is open, so it re-runs after hot reloads and route changes)
 * and classifies the facts against the project's tokens in `pageAuditModel.ts`.
 *
 * Fixes (#403): each finding with a nearest token has **Use <token>**, and
 * **Snap all to nearest token** applies every ticked one as one edit (`onFix`, the
 * Inspector's Apply path: one History step, one Undo). Far values start unticked;
 * contrast suggestions are applied one at a time. The audit re-runs on the hot reload.
 */
import { formatRatio } from "@inspa/core/contrast";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  auditPage,
  fixBatch,
  fixesFor,
  isAuditElements,
  isTicked,
  MAX_FIX_ELEMENTS,
  summaryText,
  withoutIntentional,
  type AuditFinding,
  type AuditFix,
  type FixBatch,
  type SnapOptions,
} from "./pageAuditModel.js";
import { PROTOCOL_VERSION, isInspaMessage, type AuditElement, type UiToOverlayMessage } from "./protocol.js";
import type { Token } from "./tokens.js";

export interface PageAuditProps {
  /** Origin of the app frame (messages from anywhere else are ignored). */
  appOrigin: string | null;
  /** Post to the canvas frame the selection lives in. */
  send: (msg: UiToOverlayMessage) => void;
  /** The project's tokens, in the forced theme when one is (#289); a new function re-runs the audit. */
  loadTokens: () => Promise<{ tokens: Token[] }>;
  /** A finding was clicked (after it was selected on the canvas): e.g. open the Inspector. */
  onPick?: (finding: AuditFinding) => void;
  /** Apply fixes as one code edit (#403); resolves false when it didn't run. Without it the panel is view only. */
  onFix?: (batch: FixBatch) => Promise<boolean> | boolean | void;
  /** An edit is running: fixes are disabled. */
  busy?: boolean;
  /** How far off a value may be and still be ticked for Snap all by default. */
  snap?: SnapOptions;
  /** Which kinds are marked as intentional at each element (#1376, `POST /api/intentional/list`); those are left out. */
  listIntentional?: (srcs: readonly string[], values?: readonly { src: string; kind: string; value: string }[]) => Promise<Record<string, string[]>>;
  onClose: () => void;
}

type Load = { kind: "loading" } | { kind: "ok"; tokens: Token[] } | { kind: "error"; message: string };

export function PageAudit({ appOrigin, send, loadTokens, onPick, onFix, busy = false, snap, listIntentional, onClose }: PageAuditProps) {
  const [elements, setElements] = useState<AuditElement[] | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const sendRef = useRef(send);
  sendRef.current = send;

  // Ask the overlay (again after the frame reloads or navigates); stop when the panel closes.
  useEffect(() => {
    const ask = () => sendRef.current({ type: "inspa:get-audit", version: PROTOCOL_VERSION, on: true });
    const onMessage = (e: MessageEvent) => {
      if (!appOrigin || e.origin !== appOrigin || !isInspaMessage(e.data)) return;
      const msg = e.data;
      if (msg.type === "inspa:audit") {
        if (isAuditElements(msg.elements)) {
          setElements(msg.elements);
          setTruncated(msg.truncated === true);
        }
      } else if (msg.type === "inspa:ready" || msg.type === "inspa:route") ask();
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      sendRef.current({ type: "inspa:get-audit", version: PROTOCOL_VERSION, on: false });
      sendRef.current({ type: "inspa:highlight", version: PROTOCOL_VERSION, src: null });
    };
  }, [appOrigin]);

  // On open, and when the tokens change (a theme switch recolours the page too): load them and ask again.
  useEffect(() => {
    let live = true;
    setLoad({ kind: "loading" });
    loadTokens().then(
      (r) => live && setLoad({ kind: "ok", tokens: r.tokens }),
      (e: unknown) => live && setLoad({ kind: "error", message: e instanceof Error ? e.message : String(e) }),
    );
    sendRef.current({ type: "inspa:get-audit", version: PROTOCOL_VERSION, on: true });
    return () => {
      live = false;
    };
  }, [loadTokens]);

  const found = useMemo(() => (elements && load.kind === "ok" ? auditPage(elements, load.tokens) : null), [elements, load]);
  // Values marked as intentional in the source (#1376) are not findings here either.
  const [intentional, setIntentional] = useState<Record<string, string[]>>({});
  const srcKey = found ? [...new Set(found.groups.flatMap((g) => (g.kind === "contrast" ? [] : g.findings.map((f) => f.src))))].sort().join("\n") : "";
  // The values go along so the server can apply the team rules' `allow` list (#1496).
  const valuesKey = useMemo(
    () => JSON.stringify(found ? found.groups.flatMap((g) => (g.kind === "contrast" ? [] : g.findings.flatMap((f) => f.values.map((v) => ({ src: f.src, kind: f.kind, value: v.value }))))) : []),
    [found],
  );
  useEffect(() => {
    if (!listIntentional || !srcKey) return;
    let live = true;
    listIntentional(srcKey.split("\n"), JSON.parse(valuesKey) as { src: string; kind: string; value: string }[]).then(
      (m) => live && setIntentional(m),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [listIntentional, srcKey, valuesKey]);
  const { report, marked } = useMemo(() => (found ? withoutIntentional(found, intentional) : { report: null, marked: 0 }), [found, intentional]);
  const summary = report ? summaryText(report) : null;
  const tokens = load.kind === "ok" ? load.tokens : null;
  const canFix = !!onFix;
  const fixes = useMemo(() => {
    const m = new Map<string, AuditFix[]>();
    if (report && tokens && canFix) for (const g of report.groups) for (const f of g.findings) m.set(f.id, fixesFor(f, tokens, snap));
    return m;
  }, [report, tokens, snap, canFix]);
  // The designer's own ticks; everything else is ticked unless far (`isTicked`).
  const [ticks, setTicks] = useState<Record<string, boolean>>({});
  const [running, setRunning] = useState(false);
  const all = [...fixes.values()].flat();
  const ticked = all.filter((x) => isTicked(x, ticks));
  const snapBatch = fixBatch(ticked);
  const disabled = busy || running;

  const apply = async (list: AuditFix[]) => {
    if (!onFix || disabled || !list.length) return;
    setRunning(true);
    try {
      await onFix(fixBatch(list));
    } finally {
      setRunning(false);
    }
  };

  const hover = (f: AuditFinding | null) =>
    send(
      f
        ? { type: "inspa:highlight", version: PROTOCOL_VERSION, src: f.src, component: f.component, tag: f.tag }
        : { type: "inspa:highlight", version: PROTOCOL_VERSION, src: null },
    );
  const pick = (f: AuditFinding) => {
    send({ type: "inspa:highlight", version: PROTOCOL_VERSION, src: null });
    send({ type: "inspa:select-src", version: PROTOCOL_VERSION, src: f.src });
    onPick?.(f);
  };

  return (
    <section className="ip-audit" aria-label="Page audit" data-testid="page-audit">
      <header className="ip-audit-head">
        <strong>Audit</strong>
        <span className="ip-audit-summary" data-testid="audit-summary">
          {load.kind === "error"
            ? `Couldn't load tokens: ${load.message}`
            : !report
              ? "Auditing this page…"
              : (summary ?? "Everything on this page uses your tokens")}
        </span>
        <button type="button" className="ip-audit-close" aria-label="Close audit" title="Close" onClick={onClose}>
          ×
        </button>
      </header>
      {truncated && <p className="ip-audit-note">Long page: only the first elements were audited.</p>}
      {marked > 0 && (
        <p className="ip-audit-note" data-testid="audit-intentional">
          {marked} {marked === 1 ? "value" : "values"} marked as intentional in the code {marked === 1 ? "is" : "are"} not listed.
        </p>
      )}
      {onFix && all.some((x) => x.snappable) && (
        <div className="ip-audit-snap">
          <button
            type="button"
            className="ip-audit-snap-all"
            data-testid="audit-snap-all"
            disabled={disabled || !ticked.length}
            title="Apply every ticked fix as one edit (one Undo)"
            onClick={() => void apply(ticked)}
          >
            Snap all to nearest token{ticked.length ? ` (${snapBatch.count})` : ""}
          </button>
          {snapBatch.skipped > 0 && (
            <span className="ip-muted">
              {" "}
              First {MAX_FIX_ELEMENTS} elements; snap again for the rest.
            </span>
          )}
        </div>
      )}
      {report && report.groups.length > 0 && (
        <div className="ip-audit-list">
          {report.groups.map((g) => (
            <section key={g.kind} className="ip-audit-group" aria-label={g.label} data-kind={g.kind}>
              <h3 className="ip-audit-group-title">
                {g.label} <span className="ip-muted">{g.findings.length}</span>
              </h3>
              <ul>
                {g.findings.map((f) => (
                  <li key={f.id}>
                    <button
                      type="button"
                      className="ip-audit-row"
                      data-testid="audit-finding"
                      data-src={f.src}
                      title={`Select ${f.component ? `<${f.component}> ` : ""}${f.where}`}
                      onMouseEnter={() => hover(f)}
                      onMouseLeave={() => hover(null)}
                      onFocus={() => hover(f)}
                      onBlur={() => hover(null)}
                      onClick={() => pick(f)}
                    >
                      <span className="ip-audit-what">
                        {f.kind === "contrast" && f.contrast ? (
                          <span>
                            <Swatch color={f.contrast.foreground} /> on <Swatch color={f.contrast.background} />{" "}
                            <code>{formatRatio(f.contrast.ratio)}</code>
                            <span className="ip-muted">
                              {" "}
                              needs {f.contrast.required}:1{f.contrast.approximate ? " (approx., image behind)" : ""}
                              {f.contrast.suggestion ? ` · try ${f.contrast.suggestion}` : ""}
                            </span>
                          </span>
                        ) : (
                          f.values.map((v) => (
                            <span key={`${v.prop}|${v.value}`} className="ip-audit-value">
                              {f.kind === "color" && <Swatch color={v.value} />}
                              <code>
                                {v.prop}: {v.value}
                              </code>
                              {v.nearest && (
                                <span className="ip-muted">
                                  {" "}
                                  → {v.nearest.name} ({v.nearest.distance} off)
                                </span>
                              )}
                            </span>
                          ))
                        )}
                      </span>
                      <span className="ip-audit-where">
                        {f.component && <span>{`<${f.component}>`}</span>} <code>{f.where}</code>
                        {f.count > 1 && <span className="ip-audit-count">×{f.count}</span>}
                      </span>
                    </button>
                    {(fixes.get(f.id)?.length ?? 0) > 0 && (
                      <div className="ip-audit-fixes" data-testid="audit-fixes">
                        {fixes.get(f.id)!.map((x) => (
                          <div key={x.id} className="ip-audit-fix" data-testid="audit-fix" data-far={x.far ? "true" : undefined}>
                            {x.snappable && (
                              <input
                                type="checkbox"
                                aria-label={`Snap ${x.prop} at ${x.where} to ${x.token}`}
                                checked={isTicked(x, ticks)}
                                disabled={disabled}
                                onChange={(e) => setTicks((t) => ({ ...t, [x.id]: e.target.checked }))}
                              />
                            )}
                            <button
                              type="button"
                              className="ip-audit-use"
                              data-testid="audit-use"
                              disabled={disabled}
                              title={`Set ${x.prop} to var(${x.token}) in ${x.shared ? `the <${x.component}> component` : x.where}`}
                              onClick={() => void apply([x])}
                            >
                              Use {x.token}
                            </button>
                            <span className="ip-muted">{x.prop}</span>
                            {x.far && <span className="ip-audit-far">far from any token</span>}
                          </div>
                        ))}
                        {f.usage && (
                          <p className="ip-audit-shared" data-testid="audit-shared">
                            From the <code>{`<${f.component}>`}</code> component&apos;s styles: fixes edit the component (affects every
                            usage), not this instance.
                          </p>
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </section>
  );
}

function Swatch({ color }: { color: string }) {
  return <span className="ip-audit-swatch" style={{ background: color }} aria-hidden="true" />;
}
