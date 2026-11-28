import { mediaQuery, scopeLabel, type ScopeBreakpoint, type ScopeRule, type SizeScope } from "./breakpointScope.js";

/**
 * The Inspector's scope toggle (#395), shown when the canvas is narrower than desktop:
 * **All sizes** (default) or **This size and below (≤ Npx)**, with where the change lands.
 */
export function BreakpointScopeRow({
  scope,
  breakpoint,
  rule,
  onScope,
  disabled = false,
}: {
  scope: SizeScope;
  breakpoint: ScopeBreakpoint;
  rule: ScopeRule | null;
  onScope: (s: SizeScope) => void;
  disabled?: boolean;
}) {
  const label = scopeLabel(breakpoint.width);
  const q = mediaQuery(breakpoint.width);
  return (
    <div className="ip-insp-bpscope" data-testid="breakpoint-scope">
      <div className="ip-insp-states" role="group" aria-label="Apply at">
        <span className="ip-insp-label">Apply at</span>
        <button
          type="button"
          className="ip-insp-state"
          aria-pressed={scope === "all"}
          onClick={() => onScope("all")}
          disabled={disabled}
          title="The change applies at every width"
        >
          All sizes
        </button>
        <button
          type="button"
          className="ip-insp-state"
          aria-pressed={scope === "below"}
          onClick={() => onScope("below")}
          disabled={disabled}
          title={`Apply the change only at ${breakpoint.width}px wide and below, as an @media ${q} rule`}
        >
          This size and below ({label})
        </button>
      </div>
      {scope === "below" && (
        <p className="ip-tokens-note" data-testid="breakpoint-scope-note">
          Goes into <code>@media {q}</code>
          {rule ? (
            <>
              {" "}· <code>{rule.selector}</code> in {rule.file}
            </>
          ) : (
            " · no stylesheet rule found for this element; your agent picks where it's styled"
          )}
          {breakpoint.from
            ? ` · the app's ${breakpoint.from.query === "token" ? "breakpoint token" : "breakpoint"} from ${breakpoint.from.file}`
            : " · the app declares no breakpoint that fits, so this is the canvas width"}
          . Resting styles only; state changes still apply at every size.
        </p>
      )}
    </div>
  );
}
