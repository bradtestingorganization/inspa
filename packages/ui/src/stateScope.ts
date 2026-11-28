/**
 * State-scoped edits (#453): with a state forced in the States row, the Inspector edits
 * that state by default ("Editing: Hover"), or the resting style ("Rest"). A state edit is
 * applied as a real rule in the element's stylesheet: its own state rule when the overlay
 * found one (`.btn--secondary:hover`), else a new one beside its resting class rule
 * (`.btn--secondary:disabled` next to `.btn--secondary`). An element no stylesheet class
 * rule styles (inline styles only) can't have a state rule, so its edits stay on the rest.
 * Pure, so it's unit-tested; the overlay finds the rules (`rules` and `base` on
 * `inspa:computed-style`), and `@inspa/core`'s `applyStateRule` is the FakeAgent's writer.
 */
import { stateCss, type ForcedState, type StateRule } from "./protocol.js";

/** Edit the forced state (the default) or the resting style. */
export type StateScope = "state" | "rest";

/** Where a state edit lands. */
export type StateTarget =
  /** The element's own rule for the state, which the edit extends. */
  | { kind: "existing"; selector: string; file?: string }
  /** A new state rule beside the element's resting class rule. */
  | { kind: "new"; selector: string; file: string; base: string }
  /** No stylesheet class rule styles the element (inline styles only): it can't be scoped to a state. */
  | { kind: "inline" }
  /** Not known yet (or an older overlay): the agent picks where the state is styled. */
  | { kind: "unknown" };

/**
 * A CSS module's dev-hashed class back to the name its file declares, so the rule is
 * written where the module declares it: postcss-modules' `._btn_x1y2z_12` and css-loader's
 * `.Button-module__btn___x1y2z` → `.btn`. Only for `.module.css` files; others unchanged.
 */
export function localSelector(selector: string, file?: string): string {
  if (!file || !/\.module\.(?:css|scss|sass|less)$/.test(file)) return selector;
  return selector.replace(/\.(-?[_a-zA-Z][\w-]*)/g, (whole, cls: string) => {
    const pm = /^_([A-Za-z][\w-]*?)_[A-Za-z0-9-]{5}(?:_\d+)?$/.exec(cls);
    if (pm) return `.${pm[1]}`;
    const cl = /^[\w-]+?__([A-Za-z][\w-]*?)___[\w-]{5}$/.exec(cls);
    if (cl) return `.${cl[1]}`;
    return whole;
  });
}

/**
 * Where an edit of `state` lands, from the overlay's `rules` for it (the element's own
 * last rule wins the cascade) and `base` (its resting class rule; null: none, undefined:
 * not reported).
 */
export function stateTarget(state: ForcedState, rules: readonly StateRule[] | null | undefined, base: StateRule | null | undefined): StateTarget {
  const own = rules?.filter((r) => !r.inside).at(-1);
  if (own) return { kind: "existing", selector: localSelector(own.selector, own.file), ...(own.file ? { file: own.file } : {}) };
  if (base && base.file) {
    const b = localSelector(base.selector, base.file);
    return { kind: "new", selector: `${b}${stateCss(state)}`, file: base.file, base: b };
  }
  if (base === null && rules) return { kind: "inline" };
  return { kind: "unknown" };
}

/** The state the Inspector's edits go to: the forced one in its scope (when it can be scoped), else the rest (null). */
export function editStateOf(forced: ForcedState | null, scope: StateScope, target: StateTarget | null): ForcedState | null {
  if (!forced || scope === "rest" || target?.kind === "inline") return null;
  return forced;
}

/**
 * The prompt's `- :hover rule: <selector> in <file>` line for a state the edit changes. The
 * FakeAgent writes that rule (creating it when missing); the real agent is told the same.
 */
export function stateRuleLine(pseudo: string, state: ForcedState, target: StateTarget): string {
  if (target.kind === "existing") return `- ${pseudo} rule: ${target.selector}${target.file ? ` in ${target.file}` : ""}`;
  if (target.kind === "new") return `- ${pseudo} rule: ${target.selector} in ${target.file}`;
  return `- ${pseudo} rule: none yet (add a ${stateCss(state)} style for this element where it is styled)`;
}
