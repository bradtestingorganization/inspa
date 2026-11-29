import type { ReactNode } from "react";
import { formatRatio } from "@inspa/core/contrast";
import { nameText, summarize } from "./a11yModel.js";
import { tokenChange } from "./inspectorModel.js";
import type { A11yFacts, StyleChange } from "./protocol.js";
import type { Token } from "./tokens.js";

export interface AccessibilityProps {
  /** The overlay's facts for the selection (`inspa:a11y`), or null before they arrive. */
  facts: A11yFacts | null;
  tokens: readonly Token[];
  /** Set a pending change (the suggestions go through the Inspector's normal Apply). */
  onSet: (prop: string, change: StyleChange | null) => void;
  disabled?: boolean;
  /** Add label (#505): the form offered under "Missing label" (shown only when the label is missing). */
  addLabel?: ReactNode;
}

function Pass({ ok, testId }: { ok: boolean; testId?: string }) {
  return (
    <span className={ok ? "ip-a11y-pass" : "ip-a11y-fail"} data-testid={testId}>
      {ok ? "pass" : "fail"}
    </span>
  );
}

/**
 * The Inspector's Accessibility section (#281): text/background contrast with WCAG
 * AA/AAA, the colours' tokens and, when it fails, the nearest passing tokens; plus
 * the accessible name, role and whether Tab reaches the element.
 */
export function Accessibility({ facts, tokens, onSet, disabled = false, addLabel }: AccessibilityProps) {
  if (!facts) {
    return (
      <section className="ip-insp-group ip-a11y" aria-label="Accessibility" data-testid="a11y">
        <h3>Accessibility</h3>
        <p className="ip-tokens-note">Reading accessibility…</p>
      </section>
    );
  }
  const s = summarize(facts, tokens);
  const c = s.contrast;
  const tokenList = (names: string[], hex: string | undefined) =>
    names.length ? (
      names.map((n) => (
        <code key={n} className="ip-insp-token">
          {n}
        </code>
      ))
    ) : (
      <span className="ip-insp-off">
        {hex ?? "?"} · off-system
      </span>
    );
  return (
    <section className="ip-insp-group ip-a11y" aria-label="Accessibility" data-testid="a11y">
      <h3>Accessibility</h3>
      {c ? (
        <>
          <div className="ip-a11y-row">
            <span className="ip-insp-label">Contrast</span>
            <strong data-testid="a11y-ratio" className={c.aa ? "ip-a11y-pass" : "ip-a11y-fail"}>
              {formatRatio(c.ratio)}
            </strong>
            <span className="ip-muted">{c.large ? "large text" : "normal text"}</span>
          </div>
          <table className="ip-a11y-table" aria-label="WCAG contrast">
            <thead>
              <tr>
                <th />
                <th scope="col">AA</th>
                <th scope="col">AAA</th>
              </tr>
            </thead>
            <tbody>
              <tr data-current={!c.large ? "true" : undefined}>
                <th scope="row">Normal</th>
                <td>
                  <Pass ok={c.normal.aa} testId="a11y-aa-normal" />
                </td>
                <td>
                  <Pass ok={c.normal.aaa} />
                </td>
              </tr>
              <tr data-current={c.large ? "true" : undefined}>
                <th scope="row">Large</th>
                <td>
                  <Pass ok={c.largeText.aa} />
                </td>
                <td>
                  <Pass ok={c.largeText.aaa} />
                </td>
              </tr>
            </tbody>
          </table>
          <div className="ip-a11y-row" data-testid="a11y-text-token">
            <span className="ip-insp-label">Text</span>
            <span className="ip-a11y-swatch" style={{ background: c.foreground }} aria-hidden="true" />
            {tokenList(s.colorTokens, c.foreground)}
          </div>
          <div className="ip-a11y-row" data-testid="a11y-bg-token">
            <span className="ip-insp-label">Background</span>
            <span className="ip-a11y-swatch" style={{ background: c.background }} aria-hidden="true" />
            {tokenList(s.backgroundTokens, c.background)}
          </div>
          {facts.backgroundImage && (
            <p className="ip-tokens-note">There is a background image behind this text: check the contrast by eye too.</p>
          )}
          {!c.aa && (
            <div className="ip-a11y-suggest" role="alert" data-testid="a11y-suggest">
              <div>Fails WCAG AA for {c.large ? "large" : "normal"} text.</div>
              {s.suggestColor.length + s.suggestBackground.length === 0 ? (
                <div className="ip-muted">No colour token passes here.</div>
              ) : (
                <div className="ip-a11y-suggest-list">
                  {s.suggestColor.map((x) => (
                    <button
                      key={`c${x.token}`}
                      type="button"
                      className="ip-insp-suggest"
                      onClick={() => onSet("color", tokenChange("color", x.token))}
                      disabled={disabled}
                    >
                      text {x.token} ({formatRatio(x.ratio)})
                    </button>
                  ))}
                  {s.suggestBackground.map((x) => (
                    <button
                      key={`b${x.token}`}
                      type="button"
                      className="ip-insp-suggest"
                      onClick={() => onSet("background-color", tokenChange("background-color", x.token))}
                      disabled={disabled}
                    >
                      background {x.token} ({formatRatio(x.ratio)})
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </>
      ) : (
        <p className="ip-tokens-note">Can't read this element's text colour ({facts.color || "none"}).</p>
      )}
      <div className="ip-a11y-row" data-testid="a11y-name">
        <span className="ip-insp-label">Name</span>
        <span className={facts.missingLabel ? "ip-a11y-fail" : undefined}>{nameText(facts)}</span>
        {!facts.missingLabel && facts.name && <span className="ip-muted">from {facts.nameFrom}</span>}
      </div>
      {facts.missingLabel && addLabel}
      <div className="ip-a11y-row" data-testid="a11y-role">
        <span className="ip-insp-label">Role</span>
        <code>{facts.role}</code>
      </div>
      <div className="ip-a11y-row" data-testid="a11y-focusable">
        <span className="ip-insp-label">Keyboard</span>
        <span>{facts.focusable ? `focusable (tabindex ${facts.tabIndex})` : "not focusable"}</span>
      </div>
    </section>
  );
}

// demo for #674 (throwaway draft PR, never merged)
