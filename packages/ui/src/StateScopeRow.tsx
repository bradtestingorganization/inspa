import { STATE_LABELS } from "./Inspector.js";
import { stateCss, type ForcedState } from "./protocol.js";
import type { StateScope, StateTarget } from "./stateScope.js";

/**
 * The Inspector's state scope (#453), shown while a state is forced: **Editing: Hover**
 * (the default) or **Rest**, with the rule a state edit lands in. An element styled only
 * inline can't be scoped to a state, so its edits go to the rest and the row says why.
 */
export function StateScopeRow({
  state,
  scope,
  target,
  onScope,
  disabled = false,
}: {
  state: ForcedState;
  scope: StateScope;
  target: StateTarget;
  onScope: (s: StateScope) => void;
  disabled?: boolean;
}) {
  const label = STATE_LABELS[state];
  const css = stateCss(state);
  const inline = target.kind === "inline";
  const effective: StateScope = inline ? "rest" : scope;
  return (
    <div className="ip-insp-statescope" data-testid="state-scope">
      <div className="ip-insp-states" role="group" aria-label="Editing">
        <span className="ip-insp-label">Editing</span>
        <button
          type="button"
          className="ip-insp-state"
          aria-pressed={effective === "state"}
          onClick={() => onScope("state")}
          disabled={disabled || inline}
          title={inline ? `This element has no stylesheet rule, so it can't be styled for ${css}` : `Edits write a ${css} rule; the resting style stays as it is`}
        >
          {label}
        </button>
        <button
          type="button"
          className="ip-insp-state"
          aria-pressed={effective === "rest"}
          onClick={() => onScope("rest")}
          disabled={disabled}
          title={`Edits change the resting style while you look at ${label.toLowerCase()}`}
        >
          Rest
        </button>
      </div>
      <p className="ip-tokens-note" data-testid="state-scope-note">
        {inline ? (
          <>
            Can't scope to a state: this element is styled inline, with no stylesheet rule to add <code>{css}</code> to. Edits change
            its resting style.
          </>
        ) : effective === "rest" ? (
          <>
            Editing the resting style; <code>{css}</code> is only being previewed.
          </>
        ) : target.kind === "existing" ? (
          <>
            Goes into <code>{target.selector}</code>
            {target.file ? ` in ${target.file}` : ""}; the resting style is unchanged.
          </>
        ) : target.kind === "new" ? (
          <>
            Adds <code>{target.selector}</code> in {target.file}, next to <code>{target.base}</code>; the resting style is unchanged.
          </>
        ) : (
          <>
            Goes into a <code>{css}</code> style for this element; your agent picks where it's styled.
          </>
        )}
      </p>
    </div>
  );
}
