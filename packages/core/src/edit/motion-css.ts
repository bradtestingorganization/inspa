/**
 * An element's motion in plain CSS (./motion.ts), written as someone would by hand:
 *
 *   .hero { transition: all 200ms ease-out; }
 *
 *   @media (prefers-reduced-motion: no-preference) {
 *     .hero { animation: appear-slide-up 400ms ease-out backwards; }
 *     .hero:hover { translate: 0 -2px; }
 *     .hero:not([open]) { opacity: 0; transition: opacity 160ms ease-in, display 160ms ease-in allow-discrete; }
 *   }
 *
 *   @keyframes appear-slide-up { from { opacity: 0; translate: 0 16px; } }
 *
 * Whatever moves sits in the media query, so people who asked for less motion get none. `cls` is the class the rules
 * hang on (`hero`, or `btn.btn-motion` for an element with a class of its own). Everything else stays byte for byte.
 */
import {
  type HoverPreset,
  type MotionAnimPatch,
  type MotionEnter,
  type MotionExit,
  type MotionHover,
  type MotionPreset,
  type MotionState,
  type MotionTransition,
  type StyleDecl,
  declsOf,
  dropUnusedKeyframes,
  formatAnimation,
  formatTransition,
  fromDecls,
  keyframesBlock,
  keyframesName,
  MotionError,
  MOTION_EXIT_PRESETS,
  MOTION_PRESETS,
  MOTION_STATES,
  NO_ANIM,
  parseAnimation,
  parseTransition,
  presetOf,
  readKeyframes,
  sameTransitions,
} from "./motion-values.js";
import { appendDeclaration, declarationsOf, mediaBlocks, topLevelRules, type TopRule } from "./style-rule.js";

const GUARD = "(prefers-reduced-motion: no-preference)";
const MOVES = ["transform", "translate", "scale"];

export const STATE_PSEUDO: Record<MotionState, string> = { hover: ":hover", active: ":active", focusVisible: ":focus-visible" };

/** How CSS hides the element: its hidden state's selector, and whether it sits in the top layer (`overlay` transitions too). */
export interface HiddenState {
  selector: string;
  overlay: boolean;
}

const ruleFor = (rules: TopRule[], selector: string): TopRule | undefined => rules.find((r) => r.selector === selector);
const declsIn = (css: string, r: TopRule | undefined) => (r ? declarationsOf(css.slice(r.bodyStart, r.close)) : []);
const valueOf = (decls: readonly StyleDecl[], prop: string) => [...decls].reverse().find((d) => d.prop === prop)?.value;
const guardBlocks = (css: string) => mediaBlocks(css).filter((b) => b.condition === GUARD);
const guarded = (css: string, selector: string) =>
  guardBlocks(css)
    .map((b) => ruleFor(b.rules, selector))
    .find(Boolean);

/** Inspa's own `@starting-style` entrances, and hand-written ones: the rule for `.cls` in them. */
function startingRule(css: string, cls: string): { rule: TopRule; from: number; to: number; alone: boolean } | null {
  const top = topLevelRules(css);
  for (const m of css.matchAll(/@starting-style\s*\{/g)) {
    if (top.some((r) => m.index > r.bodyStart && m.index < r.close)) continue;
    const start = m.index + m[0].length;
    let depth = 1;
    let i = start;
    for (; i < css.length && depth; i++) depth += css[i] === "{" ? 1 : css[i] === "}" ? -1 : 0;
    const rules = topLevelRules(css.slice(start, i - 1));
    const r = ruleFor(rules, `.${cls}`);
    if (r) return { rule: { ...r, bodyStart: r.bodyStart + start, close: r.close + start }, from: m.index, to: i, alone: rules.length === 1 };
  }
  return null;
}

/** What `.cls` says about each part of its motion; a part it doesn't mention is left out. */
export interface CssFacets {
  transition?: MotionTransition[];
  enter?: Omit<MotionEnter, "writable" | "reason"> & { loops?: boolean };
  exit?: Omit<MotionExit, "writable" | "supported" | "reason">;
  hover?: MotionHover;
}

export function readCssFacets(css: string, cls: string, hidden: HiddenState | null): CssFacets {
  const rules = topLevelRules(css);
  const base = declsIn(css, ruleFor(rules, `.${cls}`));
  const out: CssFacets = {};
  const transition = valueOf(base, "transition");
  if (transition !== undefined) out.transition = parseTransition(transition);

  const animation = valueOf(declsIn(css, guarded(css, `.${cls}`)), "animation") ?? valueOf(base, "animation");
  const a = animation === undefined ? null : parseAnimation(animation);
  if (a) {
    const from = readKeyframes(css, a.name) ?? {};
    out.enter = {
      preset: Object.keys(from).length ? presetOf(from) : "custom",
      from,
      duration: a.durationMs,
      easing: a.easing,
      delay: a.delayMs,
      ...(a.loops ? { loops: true } : {}),
    };
  } else if (animation !== undefined) out.enter = { ...NO_ANIM };
  else {
    const start = startingRule(css, cls);
    const from = start ? fromDecls(declsIn(css, start.rule)) : {};
    if (Object.keys(from).length) out.enter = { preset: presetOf(from), from, ...timing(out.transition ?? [], from) };
  }

  if (hidden) {
    const own = declsIn(css, guarded(css, hidden.selector));
    const decls = own.length ? own : declsIn(css, ruleFor(rules, hidden.selector));
    const list = parseTransition(valueOf(decls, "transition") ?? transition ?? "");
    const from = fromDecls(decls);
    if (Object.keys(from).length && list.some((t) => t.behavior === "allow-discrete"))
      out.exit = { preset: presetOf(from, "exit"), from, ...timing(list, from) };
  }

  const still = declsIn(css, ruleFor(rules, `.${cls}:hover`));
  const hover = [...still, ...declsIn(css, guarded(css, `.${cls}:hover`))];
  if (hover.length) {
    const effect = hover.filter((d) => MOVES.includes(d.prop) || d.prop === "opacity");
    out.hover = { preset: hoverPresetOf(effect), others: hover.length > effect.length };
  }
  return out;
}

function timing(list: readonly MotionTransition[], from: object): { duration: number; easing: string; delay: number } {
  const t = list.find((x) => x.property === "opacity" || MOVES.includes(x.property)) ?? list.find((x) => x.property === "all");
  return t && Object.keys(from).length ? { duration: t.durationMs, easing: t.easing, delay: t.delayMs } : { duration: 0, easing: "ease", delay: 0 };
}

const HOVER: Record<HoverPreset, StyleDecl> = {
  lift: { prop: "translate", value: "0 -2px" },
  grow: { prop: "scale", value: "1.05" },
  shrink: { prop: "scale", value: "0.95" },
  dim: { prop: "opacity", value: "0.8" },
};

function hoverPresetOf(effect: readonly StyleDecl[]): MotionHover["preset"] {
  if (!effect.length) return "none";
  const hit =
    effect.length === 1 && (Object.keys(HOVER) as HoverPreset[]).find((k) => HOVER[k].prop === effect[0]!.prop && HOVER[k].value === effect[0]!.value);
  return hit || "custom";
}

/** The state rules of `.cls`, as written. */
export function readCssStates(css: string, cls: string): Partial<Record<MotionState, StyleDecl[]>> {
  const out: Partial<Record<MotionState, StyleDecl[]>> = {};
  for (const s of MOTION_STATES) {
    const decls = declsIn(css, ruleFor(topLevelRules(css), `.${cls}${STATE_PSEUDO[s]}`)).map(({ prop, value }) => ({ prop, value }));
    if (decls.length) out[s] = decls;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Writing

/** `body` with `prop` set to `value` (replaced in place, added when missing, removed for `null`). */
function setDecl(body: string, prop: string, value: string | null): string {
  const last = declarationsOf(body)
    .filter((d) => d.prop === prop)
    .at(-1);
  if (value !== null) {
    if (!last) return appendDeclaration(body, prop, value);
    return last.value === value ? body : body.slice(0, last.start) + value + body.slice(last.end);
  }
  if (!last) return body;
  let end = last.end;
  if (body[end] === ";") end++;
  const start = body.lastIndexOf(prop, last.start);
  const lineStart = body.lastIndexOf("\n", start) + 1;
  const nl = body.indexOf("\n", end);
  // Alone on its line: the line goes. Else just `prop: value;`.
  if (!body.slice(lineStart, start).trim() && !body.slice(end, nl < 0 ? undefined : nl).trim())
    return body.slice(0, lineStart) + (nl < 0 ? "" : body.slice(nl + 1));
  return body.slice(0, start) + body.slice(end).replace(/^ /, "");
}

function editRule(css: string, r: TopRule, edit: (body: string) => string): string {
  return css.slice(0, r.bodyStart) + edit(css.slice(r.bodyStart, r.close)) + css.slice(r.close);
}

/** `css` without the rule whose body is `r`, and the blank line before it. */
function removeRule(css: string, r: TopRule): string {
  const open = css.lastIndexOf("{", r.bodyStart);
  const start = css.lastIndexOf(r.selector, open);
  return css.slice(0, start).replace(/\s*$/, "\n") + css.slice(r.close + 1).replace(/^[ \t]*\n/, "");
}

/** The end of the last top-level rule about `.cls` (`.cls`, `.cls:hover`, `.cls[hidden]`), where more of it goes. */
function afterRules(css: string, cls: string): number {
  const own = topLevelRules(css).filter(
    (r) => r.selector.startsWith(`.${cls}`) && !/[\w-]/.test(r.selector[cls.length + 1] ?? "") && !/[\s,>+~]/.test(r.selector),
  );
  if (!own.length) throw new MotionError("no-rule", "Nothing styles this by itself yet, so there is nowhere certain to write its motion.");
  return own.at(-1)!.close + 1;
}

const block = (selector: string, decls: readonly StyleDecl[], pad = "") =>
  `${pad}${selector} {\n${decls.map((d) => `${pad}  ${d.prop}: ${d.value};`).join("\n")}\n${pad}}`;

/** Sets (or, for null, removes) the rule for `selector` in the "motion is fine" media query. */
function setGuarded(css: string, cls: string, selector: string, decls: readonly StyleDecl[] | null): string {
  const mine = (sel: string) => sel === `.${cls}` || (sel.startsWith(`.${cls}`) && !/[\w-]/.test(sel[cls.length + 1] ?? ""));
  const b =
    guardBlocks(css).find((x) => ruleFor(x.rules, selector)) ?? guardBlocks(css).find((x) => x.rules.length > 0 && x.rules.every((r) => mine(r.selector)));
  const r = b && ruleFor(b.rules, selector);
  if (decls && r) {
    const body = `\n${decls.map((d) => `    ${d.prop}: ${d.value};`).join("\n")}\n  `;
    return editRule(css, r, () => body);
  }
  if (decls && b) {
    const head = css.slice(0, b.close).replace(/\s*$/, "");
    return `${head}\n\n${block(selector, decls, "  ")}\n${css.slice(b.close)}`;
  }
  if (decls) {
    const at = afterRules(css, cls);
    return `${css.slice(0, at)}\n\n@media ${GUARD} {\n${block(selector, decls, "  ")}\n}${css.slice(at)}`;
  }
  if (!b || !r) return css;
  if (b.rules.length > 1) return removeRule(css, r);
  const start = css.lastIndexOf("@media", b.bodyStart);
  return css.slice(0, start).replace(/\s*$/, "") + css.slice(b.close + 1);
}

export function writeCssTransition(css: string, cls: string, list: readonly MotionTransition[], keepNone = false): string {
  const r = ruleFor(topLevelRules(css), `.${cls}`);
  if (!r) throw new MotionError("no-rule", "Nothing styles this by itself yet, so there is nowhere certain to write its motion.");
  const cur = valueOf(declsIn(css, r), "transition");
  if (cur !== undefined ? list.length > 0 && sameTransitions(parseTransition(cur), list) : !list.length && !keepNone) return css;
  return editRule(css, r, (body) => setDecl(body, "transition", list.length || keepNone ? formatTransition(list) : null));
}

/** `keepNone`: another rule gives it an entrance, so "none" has to be written down. */
export function writeCssEnter(css: string, cls: string, a: MotionAnimPatch | null, keepNone = false): string {
  let out = css;
  const start = startingRule(out, cls);
  const base = () => ruleFor(topLevelRules(out), `.${cls}`);
  const now = valueOf(declsIn(out, guarded(out, `.${cls}`)), "animation") ?? valueOf(declsIn(out, base()), "animation");
  const current = now ? parseAnimation(now) : null;
  const named = a?.preset && a.preset !== "custom" ? (a.preset as MotionPreset) : null;
  if (a && !named && !current?.name) throw new MotionError("unsupported", "This entrance is written in its own way, so its timing can't be changed by hand.");
  if (start) out = start.alone ? out.slice(0, start.from).replace(/\s*$/, "") + out.slice(start.to) : removeRule(out, start.rule);
  const r = base();
  if (r && valueOf(declsIn(out, r), "animation") !== undefined) out = editRule(out, r, (body) => setDecl(body, "animation", null));
  if (!a) {
    out = setGuarded(out, cls, `.${cls}`, null);
    const own = keepNone ? base() : undefined;
    if (own) out = editRule(out, own, (body) => setDecl(body, "animation", "none"));
    return dropUnusedKeyframes(out);
  }
  const name = named ? freeName(out, named) : current!.name;
  out = setGuarded(out, cls, `.${cls}`, [{ prop: "animation", value: formatAnimation(name, a, "enter") }]);
  if (named && !readKeyframes(out, name)) {
    const blk = guardBlocks(out).find((b) => ruleFor(b.rules, `.${cls}`))!;
    out = `${out.slice(0, blk.close + 1)}\n\n${keyframesBlock(name, "enter", MOTION_PRESETS[named])}${out.slice(blk.close + 1)}`;
  }
  return dropUnusedKeyframes(out);
}

/** The preset's keyframes name; another when the file already gives that name to something else. */
function freeName(css: string, preset: MotionPreset): string {
  const base = keyframesName("enter", preset);
  let name = base;
  for (let i = 2; new RegExp(`@keyframes\\s+${name}(?![\\w-])`).test(css) && presetOf(readKeyframes(css, name) ?? {}) !== preset; i++) name = `${base}-${i}`;
  return name;
}

export function writeCssExit(css: string, cls: string, hidden: HiddenState, a: MotionAnimPatch | null): string {
  let out = css;
  const from =
    a?.preset && a.preset !== "custom"
      ? MOTION_EXIT_PRESETS[a.preset]
      : fromDecls(declsIn(out, guarded(out, hidden.selector) ?? ruleFor(topLevelRules(out), hidden.selector)));
  const r = ruleFor(topLevelRules(out), hidden.selector);
  if (r && /allow-discrete/.test(valueOf(declsIn(out, r), "transition") ?? "")) {
    out = editRule(out, r, (body) => ["opacity", ...MOVES, "transition"].reduce((b, p) => setDecl(b, p, null), body));
    const left = ruleFor(topLevelRules(out), hidden.selector)!;
    if (!out.slice(left.bodyStart, left.close).trim()) out = removeRule(out, left);
  }
  if (!a) return setGuarded(out, cls, hidden.selector, null);
  const decls = declsOf(from);
  if (!decls.length) throw new MotionError("unsupported", "This exit is written in its own way, so its timing can't be changed by hand.");
  const t = { durationMs: a.duration, easing: a.easing, delayMs: a.delay ?? 0 };
  const list: MotionTransition[] = [
    ...decls.map((d) => ({ property: d.prop, ...t })),
    ...["display", ...(hidden.overlay ? ["overlay"] : [])].map((property) => ({ property, ...t, behavior: "allow-discrete" as const })),
  ];
  return setGuarded(out, cls, hidden.selector, [...decls, { prop: "transition", value: formatTransition(list) }]);
}

export function writeCssHover(css: string, cls: string, preset: HoverPreset | null): string {
  let out = css;
  const selector = `.${cls}:hover`;
  const r = ruleFor(topLevelRules(out), selector);
  if (r) {
    out = editRule(out, r, (body) => ["opacity", ...MOVES].reduce((b, p) => setDecl(b, p, null), body));
    const left = ruleFor(topLevelRules(out), selector)!;
    if (!out.slice(left.bodyStart, left.close).trim()) out = removeRule(out, left);
  }
  if (preset !== "dim") return setGuarded(out, cls, selector, preset ? [HOVER[preset]] : null);
  return writeCssStates(setGuarded(out, cls, selector, null), cls, { hover: [HOVER.dim] });
}

/** Declarations of the state rules set, or removed for an empty value. */
export function writeCssStates(css: string, cls: string, states: Partial<Record<MotionState, StyleDecl[]>>): string {
  let out = css;
  for (const s of MOTION_STATES) {
    const decls = states[s];
    if (!decls?.length) continue;
    const selector = `.${cls}${STATE_PSEUDO[s]}`;
    const r = ruleFor(topLevelRules(out), selector);
    if (r) {
      out = editRule(out, r, (body) => decls.reduce((b, d) => setDecl(b, d.prop, d.value || null), body));
      const left = ruleFor(topLevelRules(out), selector)!;
      if (!out.slice(left.bodyStart, left.close).trim()) out = removeRule(out, left);
      continue;
    }
    const set = decls.filter((d) => d.value);
    if (!set.length) continue;
    const base = ruleFor(topLevelRules(out), `.${cls}`);
    if (!base) throw new MotionError("no-rule", "Nothing styles this by itself yet, so there is nowhere certain to write its motion.");
    out = `${out.slice(0, base.close + 1)}\n\n${block(selector, set)}${out.slice(base.close + 1)}`;
  }
  return out;
}

/** The hover movement the transition has to cover, so it doesn't jump. */
export const hoverProperty = (preset: HoverPreset): string => HOVER[preset].prop;
