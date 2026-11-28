/**
 * Design check in the Hand off sheet (#452). Before handing off, the sheet shows the same
 * design-system check the PR body's "Design-system check" section will carry for the
 * ticked steps (`GET /api/session/check?exclude=…`): how many hard-coded values were added
 * instead of tokens, each with `file:line`, the value and the suggested token.
 *
 * Unticking or re-ticking a step re-runs the check for the remaining steps (stale answers
 * are dropped). Findings never block the handoff: designers propose, engineers decide, so
 * the section says they go into the PR.
 *
 * A finding in a JSX file carries the `src` of the element it sits in; clicking it closes
 * the sheet and selects that element on the canvas (`onSelect`). CSS findings have no
 * element and aren't clickable.
 *
 * Contrast (#466): text/background pairs in the changed code that fail WCAG AA, with the
 * ratio and the nearest passing token, in the same words as the PR body (core's
 * `contrastFindingText`). Only pairs that resolve statically are checked.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { contrastFindingText } from "@inspa/core/contrast";
import type { SessionCheck, SessionCheckFinding, SessionContrastFinding } from "./api.js";
import { findingKinds } from "./diff.js";

export interface HandoffCheckProps {
  /** Unticked steps, sorted; the check covers the rest. */
  exclude: number[];
  /** Runs the check (`api.sessionCheck`). */
  onLoad: (exclude: number[]) => Promise<SessionCheck>;
  /** Select the finding's element on the canvas; without it findings aren't clickable. */
  onSelect?: (src: string) => void;
}

type State = { kind: "loading" } | { kind: "error"; message: string } | { kind: "done"; check: SessionCheck };

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** `3 off-system values (1 colour, 1 spacing, 1 font size)`, or `No off-system values`; plus `, 1 contrast failure`. */
export function checkSummary(findings: readonly SessionCheckFinding[], contrast: readonly SessionContrastFinding[] = []): string {
  const tail = contrast.length ? `, ${plural(contrast.length, "contrast failure")}` : "";
  return offSystemSummary(findings) + tail;
}

function offSystemSummary(findings: readonly SessionCheckFinding[]): string {
  if (findings.length === 0) return "No off-system values";
  const kinds = findingKinds(findings);
  return `${plural(findings.length, "off-system value")}${kinds ? ` (${kinds})` : ""}`;
}

function FindingLine({ f }: { f: SessionCheckFinding }) {
  return (
    <>
      <code>
        {f.file}:{f.line}
      </code>{" "}
      {f.kind === "color" ? "colour" : f.kind === "font-size" ? "font size" : f.kind === "rebuilt-component" ? "rebuilt component" : f.kind} <code>{f.value}</code>
      {f.suggestion ? (
        <>
          {" "}
          → use <code>{f.suggestion}</code>
        </>
      ) : (
        " (no matching token)"
      )}
    </>
  );
}

function ContrastLine({ f }: { f: SessionContrastFinding }) {
  return (
    <>
      <code>
        {f.file}:{f.line}
      </code>{" "}
      contrast {contrastFindingText(f, (x) => x)}
    </>
  );
}

function Clickable({ src, onSelect, children }: { src: string | undefined; onSelect: ((src: string) => void) | undefined; children: ReactNode }) {
  return src && onSelect ? (
    <button type="button" className="ip-sheet-check-item" title="Select it on the canvas" onClick={() => onSelect(src)}>
      {children}
    </button>
  ) : (
    <>{children}</>
  );
}

export function HandoffCheck({ exclude, onLoad, onSelect }: HandoffCheckProps) {
  const key = exclude.join(",");
  const [state, setState] = useState<State>({ kind: "loading" });
  // The parent passes a new function each render; only the ticked steps re-run the check.
  const load = useRef(onLoad);
  load.current = onLoad;

  useEffect(() => {
    let live = true;
    setState({ kind: "loading" });
    load.current(key ? key.split(",").map(Number) : []).then(
      (check) => live && setState({ kind: "done", check }),
      (e: unknown) => live && setState({ kind: "error", message: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      live = false;
    };
  }, [key]);

  const findings = state.kind === "done" && "findings" in state.check ? state.check.findings : undefined;
  const contrast = state.kind === "done" && "findings" in state.check ? (state.check.contrast ?? []) : [];
  return (
    <section className="ip-sheet-check" data-testid="handoff-check" data-state={state.kind} aria-label="Design check" aria-busy={state.kind === "loading"}>
      <div className="ip-sheet-files-head">
        <strong>Design check</strong>
        {findings && (
          <span className={findings.length || contrast.length ? "ip-guard-warn-text" : "ip-guard-ok"} data-testid="handoff-check-summary">
            {checkSummary(findings, contrast)}
          </span>
        )}
      </div>
      {state.kind === "loading" && <p className="ip-note">Checking the ticked steps…</p>}
      {state.kind === "error" && (
        <p className="ip-note" data-testid="handoff-check-error">
          The check could not run: {state.message}
        </p>
      )}
      {state.kind === "done" && "error" in state.check && (
        <p className="ip-note" data-testid="handoff-check-error">
          The check could not run: {state.check.error}
        </p>
      )}
      {findings && findings.length > 0 && (
        <ul className="ip-sheet-check-list" aria-label="Off-system values">
          {findings.map((f, i) => (
            <li key={i} data-testid={`handoff-finding-${i}`}>
              <Clickable src={f.src} onSelect={onSelect}>
                <FindingLine f={f} />
              </Clickable>
            </li>
          ))}
        </ul>
      )}
      {contrast.length > 0 && (
        <ul className="ip-sheet-check-list" aria-label="Contrast below WCAG AA">
          {contrast.map((f, i) => (
            <li key={i} data-testid={`handoff-contrast-${i}`}>
              <Clickable src={f.src} onSelect={onSelect}>
                <ContrastLine f={f} />
              </Clickable>
            </li>
          ))}
        </ul>
      )}
      {findings && (findings.length > 0 || contrast.length > 0) && (
        <p className="ip-note">These don’t block the handoff: they go into the PR’s design-system check for the engineer.</p>
      )}
    </section>
  );
}
