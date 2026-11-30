/**
 * Direct write (#1373): plain typed requests ("bigger", "more padding", "use color-danger",
 * "padding space-3") become one token change that Inspa writes itself, with no agent.
 *
 * Two pure steps, no React and no DOM:
 *
 * 1. `parseDirect(text)` reads the words. It knows a small, closed grammar and matches the
 *    whole request or nothing: one extra word ("bigger on mobile", "more padding and bolder")
 *    and it returns null, so the request goes to the agent as before. It never picks between
 *    two readings: "lighter" (weight or colour?), "more space" (padding, margin or gap?) and
 *    "much bigger" (how many steps?) are not matched.
 * 2. `planDirect(text, ctx)` turns the reading into a change for the selected element: a
 *    relative word steps along the project's token scale for that property from the element's
 *    computed value (the Inspector's − / + buttons, `stepValue`); a named token is looked up in
 *    the project's tokens. Where the property isn't said ("bigger", "use space-3"), it is taken
 *    from the element only when one reading is possible, else null.
 *
 * The plan carries the `StyleChange` the Inspector would make, the computed value it started
 * from (the server checks it against the source) and the chip's label ("padding: space-2 → space-3").
 */
import { FIELDS, matchToken, stepValue, tokenChange, tokenOf, tokensFor, valueParts, type FieldKind } from "./inspectorModel.js";
import type { StyleChange } from "./protocol.js";
import type { Token } from "./tokens.js";

/** The properties a direct write can change. */
export type DirectProp =
  | "font-size"
  | "font-weight"
  | "padding"
  | "margin"
  | "gap"
  | "border-radius"
  | "color"
  | "background-color"
  | "line-height"
  | "letter-spacing"
  | "box-shadow"
  | "font-family";

/** What the words say, before the element and the tokens are looked at. */
export type DirectRequest =
  /** One step up or down a scale. `size` is a bare "bigger" / "smaller": the type size of a text element. */
  | { kind: "step"; prop: DirectProp | "size"; dir: 1 | -1 }
  /** A token by name; `prop` is null when the request doesn't say what it is for ("use space-3"). */
  | { kind: "token"; prop: DirectProp | null; name: string };

/** Words for "one step": they change nothing, so they are dropped. "much", "a lot", "way" are not here: how far is a guess. */
const AMOUNT = "(?:just )?(?:a (?:little |tiny |wee )?bit|a little|a tad|a touch|slightly|a notch|one step|a step|one notch)";

/** Nouns for the scales a relative word can step. `text` / `font` only take a size word ("bigger text"), never "more". */
const STEP_NOUNS: Array<[RegExp, DirectProp, "any" | "size-words"]> = [
  [/^padding$/, "padding", "any"],
  [/^margins?$/, "margin", "any"],
  [/^gap$/, "gap", "any"],
  [/^(?:font[- ]size|text size|type size)$/, "font-size", "any"],
  [/^(?:text|font|type)$/, "font-size", "size-words"],
  [/^(?:font[- ])?weight$/, "font-weight", "any"],
  [/^(?:(?:border|corner)[- ])?radius$|^rounding$/, "border-radius", "any"],
];

/** Nouns a named token can be set on. */
const TOKEN_NOUNS: Array<[RegExp, DirectProp]> = [
  [/^padding$/, "padding"],
  [/^margins?$/, "margin"],
  [/^gap$/, "gap"],
  [/^(?:font[- ]size|text size|type size)$/, "font-size"],
  [/^(?:font[- ])?weight$/, "font-weight"],
  [/^(?:(?:border|corner)[- ])?radius$|^corners$|^rounding$/, "border-radius"],
  [/^(?:(?:text|font) )?color$|^text$/, "color"],
  [/^(?:background|bg)(?:[- ]color)?$|^fill$/, "background-color"],
  [/^line[- ]height$|^leading$/, "line-height"],
  [/^letter[- ]spacing$|^tracking$/, "letter-spacing"],
  [/^(?:box[- ])?shadow$/, "box-shadow"],
  [/^font(?:[- ]family)?$|^typeface$/, "font-family"],
];

const UP = /^(?:more|bigger|larger|increase|bump up)$/;
const DOWN = /^(?:less|smaller|decrease|reduce)$/;
const SIZE_WORDS = /^(?:bigger|larger|smaller)$/;

/** A token as typed: `space-3`, `--space-3`, `var(--space-3)`, `@space-3`. Group 1 is the bare name. */
const TOKEN = "(?:var\\(\\s*)?(?:@|--)?([a-z][a-z0-9]*(?:[-_.][a-z0-9]+)*)\\s*\\)?";

function stepNoun(noun: string, word: string): DirectProp | null {
  for (const [re, prop, takes] of STEP_NOUNS) {
    if (re.test(noun)) return takes === "any" || SIZE_WORDS.test(word) ? prop : null;
  }
  return null;
}

function tokenNoun(noun: string): DirectProp | null {
  return TOKEN_NOUNS.find(([re]) => re.test(noun))?.[1] ?? null;
}

/** Lower case, one space between words, British spelling folded, no end punctuation, no "please" / "make it" / "a bit". */
function normalise(text: string): string {
  let t = text.toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();
  t = t.replace(/[.!]+$/, "").trim();
  t = t.replace(/\bcolour/g, "color");
  t = t.replace(/^please,? /, "").replace(/,? please$/, "");
  t = t.replace(/^(?:make|set) (?:it|this|that) /, "");
  t = t.replace(new RegExp(`^${AMOUNT} `), "").replace(new RegExp(` ${AMOUNT}$`), "");
  return t.trim();
}

/**
 * Read a typed request. Null unless the whole text is one request this grammar knows:
 * anything else is for the agent.
 */
export function parseDirect(text: string): DirectRequest | null {
  if (text.length > 80 || /[\n?]/.test(text)) return null;
  const t = normalise(text);
  if (!t) return null;
  const step = (prop: DirectProp | "size", dir: 1 | -1): DirectRequest => ({ kind: "step", prop, dir });

  // One word (or a fixed pair) that names both the property and the direction.
  if (/^(?:bigger|larger)$/.test(t)) return step("size", 1);
  if (t === "smaller") return step("size", -1);
  if (/^(?:bolder|heavier|more bold)$/.test(t)) return step("font-weight", 1);
  if (/^(?:less bold|thinner)$/.test(t)) return step("font-weight", -1);
  if (/^(?:bolder|heavier) (?:text|font|type)$/.test(t)) return step("font-weight", 1);
  if (/^(?:rounder|more round(?:ed)?)(?: corners)?$/.test(t)) return step("border-radius", 1);
  if (/^(?:less round(?:ed)?|squarer)(?: corners)?$|^sharper corners$/.test(t)) return step("border-radius", -1);

  // "more padding", "increase the gap", "bigger text".
  let m = /^(more|less|bigger|larger|smaller|increase|decrease|reduce|bump up) (?:the |its )?(.+)$/.exec(t);
  if (m) {
    const prop = stepNoun(m[2]!, m[1]!);
    if (prop) return step(prop, UP.test(m[1]!) ? 1 : -1);
  }
  // "padding bigger", "text smaller".
  m = /^(?:the |its )?(.+) (bigger|larger|smaller)$/.exec(t);
  if (m) {
    const prop = stepNoun(m[1]!, m[2]!);
    if (prop) return step(prop, DOWN.test(m[2]!) ? -1 : 1);
  }

  // "use space-3", "use color-danger for the background".
  m = new RegExp(`^use (?:the )?(?:token )?${TOKEN}$`).exec(t);
  if (m) return { kind: "token", prop: null, name: m[1]! };
  m = new RegExp(`^use (?:the )?(?:token )?${TOKEN} (?:for|as|on) (?:the |its )?(.+)$`).exec(t);
  if (m) {
    const prop = tokenNoun(m[2]!);
    return prop ? { kind: "token", prop, name: m[1]! } : null;
  }
  // "padding space-3", "set the background to color-surface", "color: color-danger".
  m = new RegExp(`^(?:(?:set|change|make) )?(?:the |its )?(.+?)(?: to|:| =| as)? ${TOKEN}$`).exec(t);
  if (m) {
    const prop = tokenNoun(m[1]!);
    if (prop) return { kind: "token", prop, name: m[2]! };
  }
  // "space-3 padding": only for something that looks like a token name.
  m = new RegExp(`^${TOKEN} (.+)$`).exec(t);
  if (m && /[-_.\d]/.test(m[1]!)) {
    const prop = tokenNoun(m[2]!);
    if (prop) return { kind: "token", prop, name: m[1]! };
  }
  return null;
}

/** What `planDirect` needs to know about the selected element and the project. */
export interface DirectContext {
  /** The project's tokens (`GET /api/tokens`). */
  tokens: readonly Token[];
  /** The element's computed style (the overlay's `inspa:computed-style`). */
  style: Readonly<Record<string, string>>;
  /** Its tag (`h2`, `div`) and own text ("" when it has none). */
  tag: string;
  text: string;
  /**
   * The prompt before this one, when the designer is refining (chain editing). After a prompt that
   * isn't a plain request ("add a shadow"), a bare "bigger" may mean "more of that": not a direct write.
   */
  after?: string | null;
}

export interface DirectPlan {
  /** The change, as the Inspector would make it. */
  change: StyleChange;
  /** The element's computed value before the change. */
  from: string;
  /** The chip: `padding: space-2 → space-3`. */
  label: string;
}

/** Elements whose size is their type size: "bigger" on one of these, with text in it, means the font size. */
const TEXT_TAGS = new Set([
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "p",
  "span",
  "a",
  "label",
  "li",
  "strong",
  "em",
  "b",
  "i",
  "small",
  "blockquote",
  "figcaption",
  "caption",
  "legend",
  "dt",
  "dd",
  "td",
  "th",
  "code",
  "time",
  "cite",
  "q",
]);

function isTextElement(ctx: Pick<DirectContext, "tag" | "text">): boolean {
  return TEXT_TAGS.has(ctx.tag.toLowerCase()) && ctx.text.trim().length > 0;
}

const KIND_OF: Record<DirectProp, FieldKind> = Object.fromEntries(
  FIELDS.filter((f) => f.kind !== "enum" && f.kind !== "toggle").map((f) => [f.prop, f.kind]),
) as Record<DirectProp, FieldKind>;

/** Scales a relative word steps. Line height and letter spacing depend on the font size, so they only take a named token. */
const STEPPABLE: ReadonlySet<DirectProp> = new Set(["font-size", "font-weight", "padding", "margin", "gap", "border-radius"]);

/** The kinds a bare token ("use space-3") can be, and the properties each could mean. */
const BARE: Array<[FieldKind, DirectProp[]]> = [
  ["spacing", ["padding", "margin", "gap"]],
  ["radius", ["border-radius"]],
  ["color", ["color", "background-color"]],
  ["font-size", ["font-size"]],
  ["font-weight", ["font-weight"]],
  ["line-height", ["line-height"]],
  ["letter-spacing", ["letter-spacing"]],
  ["shadow", ["box-shadow"]],
  ["font-family", ["font-family"]],
];

const bare = (name: string) => name.replace(/^--/, "");

/**
 * The token a typed name means, among `list`: the exact name (`space-3` = `--space-3`), else the
 * only one that ends with it (`danger` = `--color-danger`). Null when none or several do.
 */
export function findToken(name: string, list: readonly Token[]): Token | null {
  const want = name.toLowerCase();
  const exact = list.filter((t) => bare(t.name).toLowerCase() === want);
  if (exact.length) return exact.length === 1 ? exact[0]! : null;
  if (want.length < 2 || !/[a-z]/.test(want)) return null;
  const ends = list.filter((t) => bare(t.name).toLowerCase().endsWith(`-${want}`));
  return ends.length === 1 ? ends[0]! : null;
}

function transparent(color: string | undefined): boolean {
  const v = (color ?? "").trim().toLowerCase();
  return !v || v === "transparent" || /^rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0\s*\)$/.test(v);
}

/** Role words in a colour token's name: `--color-surface-muted` is a background, `--color-ink` a text colour. */
const BACKGROUND_NAME = /(^|-)(?:surface|background|bg|canvas|fill|page|panel)(-|$)/;
const TEXT_NAME = /(^|-)(?:ink|text|fg|foreground|on)(-|$)/;
const BORDER_NAME = /(^|-)(?:border|divider|outline|stroke|line)(-|$)/;

/** The property a token with no property word is for, when the element allows one reading only. */
function bareProp(token: Token, ctx: DirectContext): DirectProp | null {
  const kinds = BARE.filter(([kind]) => tokensFor(kind, ctx.tokens).some((t) => t.name === token.name));
  if (kinds.length !== 1) return null;
  const [kind, props] = kinds[0]!;
  if (props.length === 1) return props[0]!;
  if (kind === "spacing") {
    // The one spacing the element has: `padding: 8px`, no margin, no gap → padding.
    const used = props.filter((p) => {
      const v = (ctx.style[p] ?? "").trim();
      return v && !/^(?:0(?:px)?|normal)(?: (?:0(?:px)?|normal))*$/.test(v);
    });
    return used.length === 1 ? used[0]! : null;
  }
  // A colour: its name says (surface / ink), else the element does (text on nothing, or a filled box without text).
  const name = bare(token.name).toLowerCase();
  if (BORDER_NAME.test(name)) return null; // a border colour: not something a direct write sets
  const bg = BACKGROUND_NAME.test(name);
  const fg = TEXT_NAME.test(name);
  if (bg !== fg) return bg ? "background-color" : "color";
  const filled = !transparent(ctx.style["background-color"]);
  if (isTextElement(ctx) && !filled) return "color";
  if (!ctx.text.trim() && filled) return "background-color";
  return null;
}

/** `var(--space-3, 12px)` → `space-3`; a raw value's token name when one matches; else the value. */
function show(part: string, kind: FieldKind, prop: string, ctx: DirectContext): string {
  const ref = tokenOf(part);
  if (ref) return bare(ref);
  const fontSize = ctx.style["font-size"];
  const t = matchToken(kind, part, ctx.tokens, { prop, ...(fontSize ? { fontSize } : {}) });
  return t ? bare(t.name) : part;
}

function showValue(value: string, kind: FieldKind, prop: string, ctx: DirectContext): string {
  if (kind === "color" || kind === "font-family" || kind === "shadow") return show(value, kind, prop, ctx);
  return valueParts(value)
    .map((p) => show(p, kind, prop, ctx))
    .join(" ");
}

/** The change a reading makes on this element, or null when it can't be made with certainty. */
export function resolveDirect(req: DirectRequest, ctx: DirectContext): DirectPlan | null {
  if (req.kind === "step") {
    // A bare "bigger": the type size of a text element, unless it follows a prompt it could refer to.
    const refers = req.prop === "size" && !!ctx.after && !parseDirect(ctx.after);
    const prop = req.prop === "size" ? (isTextElement(ctx) && !refers ? "font-size" : null) : req.prop;
    if (!prop || !STEPPABLE.has(prop)) return null;
    const kind = KIND_OF[prop];
    const from = (ctx.style[prop] ?? "").trim();
    if (!from || !tokensFor(kind, ctx.tokens).length) return null;
    const next = stepValue(kind, from, ctx.tokens, req.dir);
    if (!next) return null;
    const change: StyleChange = { prop, value: next.value, ...(next.token ? { token: next.token } : {}) };
    return { change, from, label: `${prop}: ${showValue(from, kind, prop, ctx)} → ${showValue(next.value, kind, prop, ctx)}` };
  }
  const token = findToken(req.name, req.prop ? tokensFor(KIND_OF[req.prop], ctx.tokens) : ctx.tokens);
  if (!token) return null;
  const prop = req.prop ?? bareProp(token, ctx);
  if (!prop) return null;
  const kind = KIND_OF[prop];
  const from = (ctx.style[prop] ?? "").trim();
  if (!from) return null;
  const fontSize = ctx.style["font-size"];
  // Already that token's value: nothing to write.
  if (matchToken(kind, from, [token], { prop, ...(fontSize ? { fontSize } : {}) })) return null;
  return { change: tokenChange(prop, token.name), from, label: `${prop}: ${showValue(from, kind, prop, ctx)} → ${bare(token.name)}` };
}

/** `parseDirect` then `resolveDirect`: the plan for a typed request on the selected element, or null (the agent does it). */
export function planDirect(text: string, ctx: DirectContext): DirectPlan | null {
  const req = parseDirect(text);
  return req ? resolveDirect(req, ctx) : null;
}

/** Refusals of the direct write that the agent can still do: the typed request goes to it, with the reason as a note. */
export function directNeedsAgent(reason: string | undefined): boolean {
  return (
    reason === "expression" ||
    reason === "no-classname" ||
    reason === "unsupported" ||
    reason === "not-found" ||
    reason === "not-tailwind" ||
    reason === "no-class" ||
    reason === "no-rule" ||
    reason === "ambiguous" ||
    reason === "shared" ||
    reason === "mismatch"
  );
}
