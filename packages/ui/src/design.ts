/** Hand edits as one structured instruction (`designPrompt`), for the changes the agent has to make. */
import { type ForcedState, type StateRule, type StyleChange } from "./protocol.js";
import { stateRuleLine, stateTarget } from "./stateScope.js";

/** `:hover`, `:focus-visible`… as CSS writes it (#265). */
export function statePseudo(state: ForcedState): string {
  return `:${state}`;
}

export interface PendingMove {
  /** Call site of the sibling it now sits before / after. */
  beforeSrc?: string;
  afterSrc?: string;
  siblingComponent: string;
}

/** Everything pending for one element. */
export interface PendingGroup {
  /** `src` + `usage`: one element (instance) in the code. */
  key: string;
  src: string;
  usage?: string;
  component: string;
  tag: string;
  changes: StyleChange[];
  /** The latest drag-to-reorder for this element, if any. */
  move?: PendingMove;
}

/** Where the instruction points: the instance's call site for a composite, else the element. */
export function siteOf(t: { src: string; usage?: string }): string {
  return t.usage ?? t.src;
}

function where(src: string): string {
  const m = /^(.+?):(\d+)(?::\d+)?$/.exec(src);
  return m ? `${m[1]}:${m[2]}` : src;
}

function tagName(component: string, fallback: string): string {
  return `<${component || fallback}>`;
}

/** `padding-left: var(--space-5) (token --space-5)` */
export function changeLine(c: StyleChange): string {
  return `${c.state ? `${statePseudo(c.state)} ` : ""}${c.prop}: ${c.value}${c.token ? ` (token ${c.token})` : ""}${c.offSystem ? " (off-system)" : ""}`;
}

/** `move <Button> (src/Page.tsx:32) before <Button> (src/Page.tsx:31)` */
export function moveLine(g: PendingGroup): string | null {
  if (!g.move) return null;
  const sibling = g.move.beforeSrc ?? g.move.afterSrc!;
  const rel = g.move.beforeSrc ? "before" : "after";
  return `move ${tagName(g.component, g.tag)} (${where(siteOf(g))}) ${rel} ${tagName(g.move.siblingComponent, "element")} (${where(sibling)})`;
}

export interface DesignPromptOptions {
  /**
   * The designer chose "the component" for this group's shared component
   * (#118, #189): its block points at the definition (`src`), not the call site.
   */
  component?: { key: string; uses?: number };
  /**
   * States (#265): the stylesheet rules the overlay found styling each forced state,
   * by group key then state. They go into the prompt so the change lands in that rule.
   */
  rules?: Record<string, Partial<Record<ForcedState, StateRule[]>>>;
  /** State-scoped edits (#453): each group's resting class rule, where a missing state rule is added. */
  bases?: Record<string, StateRule | null>;
  /** A first line naming what the step is (paste style, #306); History shows the prompt as the step's headline. */
  lead?: string;
}

/**
 * `- :hover rule: .btn--primary:hover in src/components/Button.css` for each state the
 * group changes (the last matching rule wins the cascade, so it is the one to edit),
 * or a note that there is no such rule yet. The FakeAgent reads these lines.
 */
function stateRuleLines(g: PendingGroup, rules: Partial<Record<ForcedState, StateRule[]>> | undefined, base: StateRule | null | undefined): string[] {
  const states = [...new Set(g.changes.map((c) => c.state).filter((s): s is ForcedState => !!s))];
  // Only the element's own rules: one where it is the ancestor (#368) styles something inside it.
  // With none, a new one beside its resting class rule (#453).
  return states.map((st) => stateRuleLine(statePseudo(st), st, stateTarget(st, rules?.[st], base)));
}

/**
 * The instruction for the agent: one block per element, its call site, the
 * exact CSS values (tokens as `var(--…)`) and any move. The FakeAgent reads
 * the `- prop: value` lines (packages/core/README.md), so keep that shape.
 */
export function designPrompt(groups: PendingGroup[], opts: DesignPromptOptions = {}): string {
  const blocks = groups
    .filter((g) => g.changes.length || g.move)
    .map((g) => {
      const comp = opts.component && opts.component.key === g.key ? opts.component : null;
      const head = comp
        ? `${tagName(g.component, g.tag)} at ${where(g.src)} (the <${g.component}> component itself${
            typeof comp.uses === "number" ? `, all ${comp.uses} uses` : ""
          }):`
        : `${tagName(g.component, g.tag)} at ${where(siteOf(g))}${g.usage ? " (this instance only, at its call site)" : ""}:`;
      const lines = [...g.changes.map((c) => `- ${changeLine(c)}`), ...stateRuleLines(g, opts.rules?.[g.key], opts.bases?.[g.key])];
      const move = moveLine(g);
      if (move) lines.push(`- ${move}`);
      return [head, ...lines].join("\n");
    });
  const offSystem = groups.some((g) => g.changes.some((c) => c.offSystem));
  return [
    ...(opts.lead ? [opts.lead] : []),
    "Apply these visual changes made on the Inspa design canvas. Change the source code so the element renders this way, " +
      "following how the file already styles things (its CSS file, className or style prop). Use the token given as var(--token). " +
      "Keep everything else the same.",
    ...blocks,
    ...(offSystem ? ["Values marked off-system are not on the spacing scale; the designer chose them on purpose."] : []),
    ...(groups.some((g) => g.changes.some((c) => c.state))
      ? [
          "Lines starting with a state (`:hover`, `:focus-visible`, `:active`, `:disabled`, `:checked`, `:invalid`; " +
            '`:expanded` and `:selected` mean `[aria-expanded="true"]` and `[aria-selected="true"]`) apply only in that state: ' +
            "change the rule named on that state's `rule:` line (add that rule next to the element's resting rule if the file doesn't have it yet; " +
            "or the component's equivalent state variant), not the resting style.",
        ]
      : []),
  ].join("\n\n");
}

const DESIGN_OPENING = "Apply these visual changes";

/** `padding` → `Padding`, `:hover color` → `Hover color`. */
function propWords(prop: string): string {
  const s = prop.replace(/^:/, "");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** `var(--space-3)` → `space-3`; other values as they are. */
function valueWords(value: string): string {
  return value.replace(/var\(--([\w-]+)\)/g, "$1").trim();
}

function andList(items: string[]): string {
  return items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/**
 * A short headline for a step whose prompt is a `designPrompt` (or the page audit's `fixPrompt`), #187:
 * History and the hand-off sheet show it instead of the agent's whole instruction, which names files.
 * `lead` is the prompt's own first line when it has one (paste style, tidy up, page audit);
 * else `text` is built from the blocks: "Padding to space-3 on Button". Null for any other prompt.
 */
export function designHeadline(prompt: string): { lead?: string; text: string } | null {
  const parts = prompt.split(/\n\n/);
  const at = parts.findIndex((p) => p.startsWith(DESIGN_OPENING));
  if (at < 0) return null;
  const lead = parts.slice(0, at).join(" ").trim();
  const elements: string[] = [];
  const changes: Array<{ prop: string; value: string }> = [];
  for (const block of parts.slice(at + 1)) {
    const [head, ...lines] = block.split("\n");
    const el = /^<([^>]+)> at /.exec(head ?? "");
    if (!el) continue;
    if (!elements.includes(el[1]!)) elements.push(el[1]!);
    for (const line of lines) {
      if (/^- move </.test(line)) changes.push({ prop: "move", value: "" });
      // `- :hover rule: …` names the stylesheet rule to edit: not a change.
      const m = /^- ((?::[\w-]+ )?[\w-]+): (.+?)(?: \(token [^)]*\))?(?: \(off-system\))?$/.exec(line);
      if (m && !/(^|\s)rule$/.test(m[1]!)) changes.push({ prop: m[1]!, value: m[2]! });
    }
  }
  if (!elements.length || !changes.length) return lead ? { lead, text: lead } : null;
  const who = `${elements[0]}${elements.length > 1 ? ` and ${elements.length - 1} more` : ""}`;
  let text: string;
  const one = changes.length === 1 ? changes[0]! : null;
  if (one?.prop === "move") text = `Moved ${who}`;
  else if (one) text = `${propWords(one.prop)} to ${valueWords(one.value)} on ${who}`;
  else {
    const props = [...new Set(changes.map((c) => (c.prop === "move" ? "position" : c.prop.replace(/^:/, ""))))];
    text = `${propWords(props.length > 3 ? `${props.slice(0, 2).join(", ")} and ${props.length - 2} more` : andList(props))} on ${who}`;
  }
  return lead ? { lead, text } : { text };
}
