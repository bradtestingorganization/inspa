/**
 * Colour contrast matrix (#506; named `…Sheet` so it never collides with `contrastMatrix.ts` on a
 * case-insensitive file system): a sheet over the canvas, opened from ⌘K "Colour contrast
 * matrix". Rows are the colour tokens as text, columns the same tokens as backgrounds; each cell
 * shows a sample "Aa" and the WCAG ratio with AA / AA large / AAA badges. The math is in
 * `contrastMatrix.ts`.
 *
 * - **Only failing pairs**: cells failing AA normal text.
 * - **Only pairs used on this page**: from the overlay's page audit facts (`inspa:audit`, asked
 *   for while the sheet is open). Hidden until that data arrives.
 * - **Theme** (#289): with themes declared, switching it forces the theme on the canvas and the
 *   matrix recomputes from that theme's token values (`loadTokens` is the themed loader).
 * - Clicking a cell shows both tokens with their values and **Where used** for each (#356's flow:
 *   outlines on the canvas and a count).
 */
import { formatRatio } from "@inspa/core/contrast";
import { useEffect, useMemo, useRef, useState } from "react";
import { contrastMatrix, filterMatrix, pagePairs, type MatrixCell, type MatrixColor, type PageContrastFact } from "./contrastMatrix.js";
import { isAuditElements } from "./pageAuditModel.js";
import { PROTOCOL_VERSION, isInspaMessage, type UiToOverlayMessage } from "./protocol.js";
import type { Token } from "./tokens.js";
import { type TokenUsage, usageCountLabel } from "./tokenUsage.js";

export interface ContrastMatrixProps {
  /** The project's tokens, in the forced theme when one is (#289); a new function recomputes. */
  loadTokens: () => Promise<{ tokens: Token[] }>;
  /** Origin of the app frame (audit messages from anywhere else are ignored). */
  appOrigin?: string | null;
  /** Post to the canvas frame (asks for the page audit facts). Without it, "used on this page" is hidden. */
  send?: (msg: UiToOverlayMessage) => void;
  /** The page audit panel is open too: don't switch its audit off on close. */
  keepAudit?: boolean;
  /** Themes the app declares (empty: no theme switch), the forced one, and how to force one. */
  themes?: readonly string[];
  theme?: string | null;
  onTheme?: (theme: string | null) => void;
  /** Where used (#356): outline a token's uses on the page (null clears), and the overlay's answer. */
  onWhereUsed?: (token: Token | null) => void;
  usage?: TokenUsage | null;
  onClose: () => void;
}

type Load = { kind: "loading" } | { kind: "ok"; tokens: Token[] } | { kind: "error"; message: string };

const short = (name: string) => name.replace(/^--(colou?r-)?/, "");

function Badge({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span className={`ip-cm-badge ${ok ? "is-pass" : "is-fail"}`} title={`${label}: ${ok ? "pass" : "fail"}`}>
      {label}
    </span>
  );
}

export function ContrastMatrix({ loadTokens, appOrigin = null, send, keepAudit = false, themes = [], theme = null, onTheme, onWhereUsed, usage = null, onClose }: ContrastMatrixProps) {
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [onlyFailing, setOnlyFailing] = useState(false);
  const [onlyUsed, setOnlyUsed] = useState(false);
  const [facts, setFacts] = useState<PageContrastFact[] | null>(null);
  const [picked, setPicked] = useState<{ fg: string; bg: string } | null>(null);
  const [looking, setLooking] = useState<string | null>(null);
  const sendRef = useRef(send);
  sendRef.current = send;
  const whereRef = useRef(onWhereUsed);
  whereRef.current = onWhereUsed;
  const keepRef = useRef(keepAudit);
  keepRef.current = keepAudit;
  const lookingRef = useRef(looking);
  lookingRef.current = looking;

  useEffect(() => {
    let live = true;
    setLoad((l) => (l.kind === "ok" ? l : { kind: "loading" }));
    loadTokens().then(
      (r) => live && setLoad({ kind: "ok", tokens: r.tokens }),
      (e: unknown) => live && setLoad({ kind: "error", message: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      live = false;
    };
  }, [loadTokens]);

  // The page's text/background facts, from the overlay's page audit (#351).
  useEffect(() => {
    if (!sendRef.current || !appOrigin) return;
    const ask = () => sendRef.current?.({ type: "inspa:get-audit", version: PROTOCOL_VERSION, on: true });
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== appOrigin || !isInspaMessage(e.data)) return;
      const msg = e.data;
      if (msg.type === "inspa:audit") {
        if (isAuditElements(msg.elements)) setFacts(msg.elements.flatMap((el) => (el.contrast ? [{ color: el.contrast.color, backgrounds: el.contrast.backgrounds }] : [])));
      } else if (msg.type === "inspa:ready" || msg.type === "inspa:route") ask();
    };
    window.addEventListener("message", onMessage);
    ask();
    return () => {
      window.removeEventListener("message", onMessage);
      if (!keepRef.current) sendRef.current?.({ type: "inspa:get-audit", version: PROTOCOL_VERSION, on: false });
    };
  }, [appOrigin]);

  // Leaving clears any Where used outlines this sheet asked for.
  useEffect(
    () => () => {
      if (lookingRef.current) whereRef.current?.(null);
    },
    [],
  );

  const matrix = useMemo(() => (load.kind === "ok" ? contrastMatrix(load.tokens) : null), [load]);
  const used = useMemo(() => (matrix && facts ? pagePairs(facts, matrix.colors) : null), [matrix, facts]);
  const usedAvailable = !!used;
  const view = useMemo(() => (matrix ? filterMatrix(matrix, { onlyFailing, used: onlyUsed && used ? used : null }) : null), [matrix, onlyFailing, onlyUsed, used]);

  const byName = useMemo(() => new Map((matrix?.colors ?? []).map((c) => [c.name, c])), [matrix]);
  const cellOf = (fg: string, bg: string): MatrixCell | undefined => {
    if (!matrix) return undefined;
    const i = matrix.colors.findIndex((c) => c.name === fg);
    const j = matrix.colors.findIndex((c) => c.name === bg);
    return i < 0 || j < 0 ? undefined : matrix.cells[i]![j];
  };
  const pickedCell = picked ? cellOf(picked.fg, picked.bg) : undefined;

  const whereUsed = (c: MatrixColor) => {
    if (!onWhereUsed || load.kind !== "ok") return;
    const t = load.tokens.find((x) => x.name === c.name);
    setLooking(c.name);
    onWhereUsed({ name: c.name, value: c.resolved, file: t?.file ?? "" });
  };

  const summary =
    load.kind === "error"
      ? `Couldn't load tokens: ${load.message}`
      : !matrix || !view
        ? "Loading tokens…"
        : matrix.colors.length === 0
          ? "No colour tokens found"
          : `${matrix.colors.length} colour tokens · ${view.failing} of ${view.shown} pairs fail AA`;

  const detail = (c: MatrixColor, role: string) => (
    <div className="ip-cm-token" data-testid={`contrast-${role}`}>
      <span className="ip-audit-swatch" style={{ background: c.resolved }} aria-hidden="true" />
      <span className="ip-cm-token-text">
        <code>{c.name}</code> <span className="ip-audit-where">{role}</span>
        <br />
        <code className="ip-audit-where">
          {c.value}
          {c.alias ? ` → ${c.resolved}` : ""}
        </code>
      </span>
      {onWhereUsed && (
        <button type="button" className="ip-audit-use" onClick={() => whereUsed(c)} aria-label={`Where used: ${c.name}`}>
          Where used
        </button>
      )}
      {looking === c.name && (
        <span className="ip-audit-where" role="status" data-testid="contrast-usage">
          {usage && usage.name === c.name ? usageCountLabel(usage.count) : "Looking…"}
        </span>
      )}
    </div>
  );

  return (
    <section className="ip-audit ip-cm" aria-label="Colour contrast matrix" data-testid="contrast-matrix">
      <header className="ip-audit-head">
        <strong>Colour contrast</strong>
        <span className="ip-audit-summary" data-testid="contrast-summary">
          {summary}
        </span>
        <button type="button" className="ip-audit-close" aria-label="Close colour contrast matrix" title="Close" onClick={onClose}>
          ×
        </button>
      </header>
      <div className="ip-cm-opts">
        <label>
          <input type="checkbox" checked={onlyFailing} onChange={(e) => setOnlyFailing(e.target.checked)} /> Only failing pairs
        </label>
        {usedAvailable && (
          <label>
            <input type="checkbox" checked={onlyUsed} onChange={(e) => setOnlyUsed(e.target.checked)} /> Only pairs used on this page
          </label>
        )}
        {themes.length > 0 && onTheme && (
          <label className="ip-cm-theme">
            Theme{" "}
            <select aria-label="Theme" value={theme ?? ""} onChange={(e) => onTheme(e.target.value || null)}>
              <option value="">System</option>
              {themes.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {pickedCell && byName.get(pickedCell.fg) && byName.get(pickedCell.bg) && (
        <div className="ip-cm-detail" data-testid="contrast-detail">
          <div className="ip-cm-detail-head">
            <span className="ip-cm-sample" style={{ color: byName.get(pickedCell.fg)!.resolved, background: byName.get(pickedCell.bg)!.resolved }}>
              Aa
            </span>
            <strong>{formatRatio(pickedCell.ratio)}</strong>
            <Badge ok={pickedCell.aa} label="AA" />
            <Badge ok={pickedCell.aaLarge} label="AA large" />
            <Badge ok={pickedCell.aaa} label="AAA" />
          </div>
          {detail(byName.get(pickedCell.fg)!, "text")}
          {detail(byName.get(pickedCell.bg)!, "background")}
        </div>
      )}
      {matrix && view && matrix.colors.length > 0 && (
        <div className="ip-cm-scroll">
          {view.rows.length === 0 ? (
            <p className="ip-replace-done" data-testid="contrast-empty">
              No pairs match these filters.
            </p>
          ) : (
            <table className="ip-cm-table">
              <thead>
                <tr>
                  <th scope="col" className="ip-cm-corner">
                    Text ↓ / Background →
                  </th>
                  {view.cols.map((c) => (
                    <th key={c.name} scope="col" title={`${c.name}: ${c.resolved}`}>
                      <span className="ip-audit-swatch" style={{ background: c.resolved }} aria-hidden="true" /> {short(c.name)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {view.rows.map((fg) => (
                  <tr key={fg.name}>
                    <th scope="row" title={`${fg.name}: ${fg.resolved}`}>
                      <span className="ip-audit-swatch" style={{ background: fg.resolved }} aria-hidden="true" /> {short(fg.name)}
                    </th>
                    {view.cols.map((bg) => {
                      const cell = cellOf(fg.name, bg.name)!;
                      if (!view.visible(fg.name, bg.name)) return <td key={bg.name} className="ip-cm-blank" />;
                      const on = picked?.fg === fg.name && picked.bg === bg.name;
                      return (
                        <td key={bg.name}>
                          <button
                            type="button"
                            className={`ip-cm-cell ${cell.aa ? "is-pass" : "is-fail"}`}
                            aria-pressed={on}
                            aria-label={`${fg.name} on ${bg.name}: ${formatRatio(cell.ratio)}, ${cell.aa ? "passes" : "fails"} AA`}
                            data-pair={`${fg.name}|${bg.name}`}
                            data-pass={cell.aa ? "aa" : "fail"}
                            onClick={() => setPicked(on ? null : { fg: fg.name, bg: bg.name })}
                          >
                            <span className="ip-cm-sample" style={{ color: fg.resolved, background: bg.resolved }}>
                              Aa
                            </span>
                            <span className="ip-cm-ratio">{formatRatio(cell.ratio)}</span>
                            <span className="ip-cm-badges">
                              <Badge ok={cell.aa} label="AA" />
                              <Badge ok={cell.aaLarge} label="AA L" />
                              <Badge ok={cell.aaa} label="AAA" />
                            </span>
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
      {matrix && matrix.unresolvable.length > 0 && (
        <div className="ip-cm-unresolved" data-testid="contrast-unresolvable">
          <strong>Not in the matrix</strong>
          <ul>
            {matrix.unresolvable.map((u) => (
              <li key={u.name}>
                <code>{u.name}</code>: <code>{u.value}</code> <span className="ip-audit-where">({u.reason})</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
