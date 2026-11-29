/**
 * Pending design changes (#190): what the overlay's design-mode drags
 * previewed (`inspa:style-preview`, `inspa:reorder-preview`), collected
 * per element until the designer clicks Apply or Discard.
 *
 * Apply turns them into one structured instruction (`designPrompt`) that runs
 * through the normal edit job (diff, undo, guardrail, hot reload). The style
 * inspector (#189) is meant to feed the same list: build a `StyleChange[]`
 * and call `addStyle`.
 */
import {
  shortLocation,
  type ForcedState,
  type ReorderPreviewMessage,
  type Selection,
  type StateRule,
  type StyleChange,
  type StylePreviewMessage,
} from "./protocol.js";
import { stateRuleLine, stateTarget } from "./stateScope.js";

/** `:hover`, `:focus-visible`… as CSS writes it (#265). */
export function statePseudo(state: ForcedState): string {
  return `:${state}`;
}

/** What identifies one pending change: its property, in its state (#265): `background-color`, `hover:background-color`. */
export function changeKey(c: { prop: string; state?: ForcedState | null }): string {
  return c.state ? `${c.state}:${c.prop}` : c.prop;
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

type Target = Pick<StylePreviewMessage, "src" | "usage" | "component" | "tag">;

export function groupKey(t: { src: string; usage?: string }): string {
  return `${t.src}|${t.usage ?? ""}`;
}

/** Where the instruction points: the instance's call site for a composite, else the element. */
export function siteOf(t: { src: string; usage?: string }): string {
  return t.usage ?? t.src;
}

function upsert(groups: PendingGroup[], t: Target, update: (g: PendingGroup) => PendingGroup): PendingGroup[] {
  const key = groupKey(t);
  const i = groups.findIndex((g) => g.key === key);
  const base: PendingGroup =
    i >= 0 ? groups[i]! : { key, src: t.src, ...(t.usage ? { usage: t.usage } : {}), component: t.component, tag: t.tag, changes: [] };
  const next = update(base);
  return i >= 0 ? groups.map((g, j) => (j === i ? next : g)) : [...groups, next];
}

/**
 * Merge style changes into the list. A later change to the same property
 * replaces the earlier one; a shorthand (`padding`) replaces its sides
 * (`padding-left`, …) too.
 */
export function addStyle(groups: PendingGroup[], t: Target, changes: StyleChange[]): PendingGroup[] {
  if (!changes.length) return groups;
  return upsert(groups, t, (g) => {
    let list = g.changes;
    for (const c of changes) {
      // Only within the same state (#265): a hover background doesn't replace the resting one.
      list = list.filter((old) => (old.state ?? null) !== (c.state ?? null) || (old.prop !== c.prop && !old.prop.startsWith(`${c.prop}-`)));
      list = [...list, c];
    }
    return { ...g, changes: list };
  });
}

/** Drop the pending change to `prop` (in `state`, #265) (the inspector's revert, #189). Empty groups are removed. */
export function removeStyle(
  groups: PendingGroup[],
  t: { src: string; usage?: string },
  prop: string,
  state: ForcedState | null = null,
): PendingGroup[] {
  const key = groupKey(t);
  return groups
    .map((g) => (g.key === key ? { ...g, changes: g.changes.filter((c) => c.prop !== prop || (c.state ?? null) !== state) } : g))
    .filter((g) => g.changes.length || g.move);
}

export function addStylePreview(groups: PendingGroup[], msg: StylePreviewMessage): PendingGroup[] {
  return addStyle(groups, msg, msg.changes);
}

export function addReorderPreview(groups: PendingGroup[], msg: ReorderPreviewMessage): PendingGroup[] {
  if (!msg.beforeSrc && !msg.afterSrc) return groups;
  const move: PendingMove = {
    ...(msg.beforeSrc ? { beforeSrc: msg.beforeSrc } : {}),
    ...(msg.afterSrc ? { afterSrc: msg.afterSrc } : {}),
    siblingComponent: msg.siblingComponent,
  };
  return upsert(groups, msg, (g) => ({ ...g, move }));
}

export function pendingCount(groups: PendingGroup[]): number {
  return groups.reduce((n, g) => n + g.changes.length + (g.move ? 1 : 0), 0);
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

/** Short human labels for the pending-changes bar. */
export function pendingLabels(groups: PendingGroup[]): Array<{ key: string; element: string; items: string[] }> {
  return groups.map((g) => ({
    key: g.key,
    element: `${tagName(g.component, g.tag)} ${shortLocation(siteOf(g))}`,
    items: [
      ...g.changes.map((c) => `${c.state ? `${statePseudo(c.state)} ` : ""}${c.prop} ${c.token ?? c.value}${c.offSystem ? " (off-system)" : ""}`),
      ...(g.move ? [`${g.move.beforeSrc ? "before" : "after"} <${g.move.siblingComponent || "element"}> ${shortLocation(g.move.beforeSrc ?? g.move.afterSrc!)}`] : []),
    ],
  }));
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

/** The selection the edit job targets: the first element with changes, at its instance call site. */
export function designSelection(groups: PendingGroup[], current: Selection | null): Selection | null {
  const g = groups.find((x) => x.changes.length || x.move);
  if (!g) return null;
  const base: Selection =
    current && groupKey(current) === g.key
      ? current
      : {
          src: g.src,
          source: parseLoc(g.src),
          component: g.component,
          ...(g.usage ? { usage: g.usage } : {}),
          tag: g.tag,
          props: {},
          rect: { x: 0, y: 0, width: 0, height: 0 },
          label: `${tagName(g.component, g.tag)} ${where(g.src)}`,
          text: "",
        };
  return base;
}

function parseLoc(src: string): Selection["source"] {
  const m = /^(.+?):(\d+)(?::(\d+))?$/.exec(src);
  return m ? { file: m[1]!, line: Number(m[2]), column: m[3] ? Number(m[3]) : 1 } : null;
}

/**
 * Drag to reorder (#340): what `POST /api/move` needs for a reorder preview: the moved
 * element's call site and the sibling it now sits before/after. Null when there's no sibling.
 */
export function moveRequest(msg: ReorderPreviewMessage): { src: string; target: string; where: "before" | "after" } | null {
  const target = msg.beforeSrc ?? msg.afterSrc;
  if (!target) return null;
  // #1754: each place as the page proved it when the move was made, when it could (the server takes the token out).
  const proven = (location: string) => {
    const token = msg.tokens?.[location];
    return typeof token === "string" && token.startsWith(`${location}#`) ? token : location;
  };
  return { src: proven(siteOf(msg)), target: proven(target), where: msg.beforeSrc ? "before" : "after" };
}

/** #340: refusals of `POST /api/move` that the agent can still do; the move stays pending for Apply. */
export function moveNeedsAgent(reason: string | undefined): boolean {
  return reason === "expression" || reason === "scope" || reason === "mixed" || reason === "cross-file";
}

/** #340: the prompt offered for an item rendered from a list: reorder the data, not one JSX node. */
export function listMovePrompt(msg: ReorderPreviewMessage): string {
  const what = tagName(msg.component, msg.tag);
  const rel = msg.beforeSrc ? "before" : "after";
  return `This ${what} is rendered from a list (.map). Reorder the list's data so this item comes ${rel} the item next to it.`;
}
