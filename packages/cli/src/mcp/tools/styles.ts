/**
 * MCP tool `get_styles` (#1175): an element's **rendered** (computed) styles, each value mapped
 * to the project design token that has it, so an agent asked to "make this denser" changes the
 * right token instead of guessing from source. Opens the page in the screenshot browser
 * (`sharedScreenshotBrowser()`, as `screenshot` does; injectable so unit tests never launch
 * Chromium) and reads `getComputedStyle` of `[data-inspa-src="<src>"]`.
 * `url` defaults to the running Inspa app (`.inspa/server.json`). No MCP SDK import.
 */
import { discoverTokens, elementLocation, loadConfig, SCREENSHOT_BROWSER_FIX, sharedScreenshotBrowser, shortError, srcSelector } from "@inspa/core";
import type { McpTool, McpToolResult } from "../types.js";
import { clip, quote, QUOTE_MAX } from "../quote.js";
import { routeOfSource } from "../route-of-source.js";
import { appPage } from "./screenshot.js";
import { inspaHere } from "../../inspa-command.js";

/** The slice of a Playwright `Locator` this tool uses. */
export interface StyleLocator {
  waitFor(opts: { state: "attached"; timeout: number }): Promise<void>;
  evaluate<R, A>(fn: (el: unknown, arg: A) => R, arg: A): Promise<R>;
}
/** The slice of a Playwright `Page` this tool uses. */
export interface StylePage {
  goto(url: string, opts: { waitUntil: "load"; timeout: number }): Promise<unknown>;
  waitForLoadState(state: "networkidle", opts: { timeout: number }): Promise<void>;
  locator(selector: string): { first(): StyleLocator };
}
/** The slice of a Playwright `Browser` this tool uses. */
export interface StyleBrowser {
  newContext(opts: { viewport: { width: number; height: number } }): Promise<{ newPage(): Promise<StylePage> }>;
  close(): Promise<void>;
}
export interface StylesToolDeps {
  /** Open a browser (the caller closes it). Rejects when none is available. */
  launch(): Promise<StyleBrowser>;
  /** How long to wait for the `src` element (default 5 s). */
  elementTimeoutMs?: number;
  /** Page load timeout (default 30 s). */
  navigationTimeoutMs?: number;
}

export const DEFAULT_PROPERTIES = [
  // box model
  "width",
  "height",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "row-gap",
  "column-gap",
  "border-radius",
  // type
  "font-family",
  "font-size",
  "font-weight",
  "line-height",
  "letter-spacing",
  // colour
  "color",
  "background-color",
  "border-color",
  // layout
  "display",
  "flex-direction",
  "align-items",
  "justify-content",
] as const;

export const MAX_PROPERTIES = 60;

export const NOT_RUNNING = `Inspa isn't running here and no \`url\` was given: run \`${inspaHere()}\`, or pass the dev server \`url\` (localhost only).`;
export const notFoundMessage = (src: string) =>
  `No element with data-inspa-src=${quote(src)} on that page. \`src\` is file:line:col, the column being that of the element's <; pass \`url\` when it is on another page.`;

const error = (text: string): McpToolResult => ({ isError: true, content: [{ type: "text", text }] });

// ---------- value normalisation ----------

const NAMED: Record<string, string> = {
  black: "0,0,0,1",
  white: "255,255,255,1",
  transparent: "0,0,0,0",
  red: "255,0,0,1",
  green: "0,128,0,1",
  blue: "0,0,255,1",
};

const round = (n: number, d = 3) => Math.round(n * 10 ** d) / 10 ** d;

/** A colour as "r,g,b,a" (0-255, alpha 0-1), or null when it isn't a colour we can read. */
export function normalizeColor(raw: string): string | null {
  const v = raw.trim().toLowerCase();
  if (v in NAMED) return NAMED[v]!;
  let m = /^#([0-9a-f]{3,8})$/.exec(v);
  if (m) {
    let hex = m[1]!;
    if (hex.length === 3 || hex.length === 4) hex = [...hex].map((c) => c + c).join("");
    if (hex.length !== 6 && hex.length !== 8) return null;
    const n = (i: number) => parseInt(hex.slice(i, i + 2), 16);
    const a = hex.length === 8 ? round(n(6) / 255, 2) : 1;
    return `${n(0)},${n(2)},${n(4)},${a}`;
  }
  m = /^rgba?\(\s*([^)]*)\)$/.exec(v);
  if (m) {
    const parts = m[1]!.split(/[\s,/]+/).filter(Boolean);
    if (parts.length < 3 || parts.length > 4) return null;
    const ch = parts.slice(0, 3).map((p) => (p.endsWith("%") ? (parseFloat(p) * 255) / 100 : parseFloat(p)));
    const aRaw = parts[3];
    const a = aRaw === undefined ? 1 : aRaw.endsWith("%") ? parseFloat(aRaw) / 100 : parseFloat(aRaw);
    if ([...ch, a].some((x) => !Number.isFinite(x))) return null;
    return `${ch.map((c) => Math.round(c)).join(",")},${round(a, 2)}`;
  }
  m = /^hsla?\(\s*([^)]*)\)$/.exec(v);
  if (m) {
    const parts = m[1]!.split(/[\s,/]+/).filter(Boolean);
    if (parts.length < 3 || parts.length > 4) return null;
    const h = (((parseFloat(parts[0]!) % 360) + 360) % 360) / 360;
    const s = parseFloat(parts[1]!) / 100;
    const l = parseFloat(parts[2]!) / 100;
    const aRaw = parts[3];
    const a = aRaw === undefined ? 1 : aRaw.endsWith("%") ? parseFloat(aRaw) / 100 : parseFloat(aRaw);
    if ([h, s, l, a].some((x) => !Number.isFinite(x))) return null;
    const hue = (p: number, q: number, t: number) => {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };
    let r = l,
      g = l,
      b = l;
    if (s !== 0) {
      const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
      const p = 2 * l - q;
      r = hue(p, q, h + 1 / 3);
      g = hue(p, q, h);
      b = hue(p, q, h - 1 / 3);
    }
    return `${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)},${round(a, 2)}`;
  }
  return null;
}

/** A single length in px (px, rem/em at 16px, 0), or null. */
export function lengthPx(raw: string): number | null {
  const v = raw.trim().toLowerCase();
  if (v === "0") return 0;
  const m = /^(-?\d*\.?\d+)(px|rem|em)$/.exec(v);
  if (!m) return null;
  const n = parseFloat(m[1]!);
  return round(m[2] === "px" ? n : n * 16, 2);
}

const plain = (raw: string) =>
  raw
    .trim()
    .toLowerCase()
    .replace(/["']/g, "")
    .replace(/\s*,\s*/g, ",")
    .replace(/\s+/g, " ");

type Kind = "color" | "length" | "other";
function keyOf(raw: string): { kind: Kind; key: string } {
  const c = normalizeColor(raw);
  if (c) return { kind: "color", key: c };
  const l = lengthPx(raw);
  if (l !== null) return { kind: "length", key: String(l) };
  return { kind: "other", key: plain(raw) };
}

/** Name hints: which token names fit which property, so `padding: 12px` prefers --space-3 over --radius-md. */
function hintFor(prop: string): RegExp | null {
  if (/^(padding|margin|gap|row-gap|column-gap)/.test(prop)) return /space|spacing|gap|pad|margin|size-\d|^--s-/;
  if (prop.includes("radius")) return /radius|round|corner/;
  if (prop === "font-size") return /font-size|text|fs|type|size/;
  if (prop === "font-family") return /font|family|typeface/;
  if (prop === "font-weight") return /weight|fw/;
  if (prop === "line-height") return /line|leading|lh/;
  if (prop === "letter-spacing") return /letter|tracking/;
  if (prop === "color") return /text|fg|foreground|ink|color/;
  if (prop.includes("background")) return /bg|background|surface|fill|color/;
  if (prop.includes("border")) return /border|stroke|line|outline|color/;
  return null;
}

export interface TokenRef {
  name: string;
  value: string;
}

/** Index the project's tokens by normalised (resolved) value. `var(--x)` references are followed. */
export function indexTokens(tokens: TokenRef[]): Map<string, string[]> {
  const byName = new Map(tokens.map((t) => [t.name, t.value]));
  const resolve = (v: string, depth = 0): string => {
    const m = /^var\(\s*(--[\w-]+)\s*(?:,\s*(.*))?\)$/.exec(v.trim());
    if (!m || depth > 10) return v;
    const target = byName.get(m[1]!);
    if (target !== undefined) return resolve(target, depth + 1);
    return m[2] !== undefined ? resolve(m[2], depth + 1) : v;
  };
  const index = new Map<string, string[]>();
  for (const t of tokens) {
    const { kind, key } = keyOf(resolve(t.value));
    const k = `${kind}:${key}`;
    const list = index.get(k) ?? [];
    list.push(t.name);
    index.set(k, list);
  }
  return index;
}

export interface StyleValue {
  value: string;
  token?: string;
  alsoTokens?: string[];
}

/** Map each computed value to the matching token, if any. */
export function matchTokens(computed: Record<string, string>, index: Map<string, string[]>): Record<string, StyleValue> {
  const out: Record<string, StyleValue> = {};
  for (const [prop, value] of Object.entries(computed)) {
    const { kind, key } = keyOf(value);
    // Don't call `0px` margins or `normal` keywords a token match unless a token literally is that.
    const names = index.get(`${kind}:${key}`) ?? [];
    if (names.length === 0 || (kind === "color" && key === "0,0,0,0") || (kind === "length" && key === "0")) {
      out[prop] = { value };
      continue;
    }
    const hint = hintFor(prop);
    const sorted = hint ? [...names].sort((a, b) => Number(hint.test(b)) - Number(hint.test(a))) : names;
    out[prop] = { value, token: sorted[0]!, ...(sorted.length > 1 ? { alsoTokens: sorted.slice(1) } : {}) };
  }
  return out;
}

function propertyList(v: unknown): string[] | string {
  if (v === undefined || v === null) return [...DEFAULT_PROPERTIES];
  if (!Array.isArray(v) || v.length === 0 || v.length > MAX_PROPERTIES || !v.every((p) => typeof p === "string" && p.trim() !== "")) {
    return `\`properties\` must be an array of 1 to ${MAX_PROPERTIES} CSS property names, e.g. ["padding-top", "gap"].`;
  }
  const out: string[] = [];
  for (const p of v as string[]) {
    const name = p.trim();
    if (!/^-{0,2}[a-zA-Z][\w-]*$/.test(name)) return `Not a CSS property name: ${quote(p)}`;
    // camelCase -> kebab-case, so `paddingTop` works too.
    out.push(name.startsWith("--") ? name : name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`));
  }
  return [...new Set(out)];
}

class ElementMissing extends Error {}

/**
 * Open `url` in a browser from `deps` and read the computed value of each of `props` on `[data-inspa-src=<src>]`
 * (shared by `get_styles` and `edit_styles`). A refusal comes back as an error result.
 */
export async function readComputedStyles(
  deps: StylesToolDeps,
  url: URL,
  src: string,
  props: string[],
): Promise<{ computed: Record<string, string> } | { error: McpToolResult }> {
  const elementTimeoutMs = deps.elementTimeoutMs ?? 5_000;
  const navigationTimeoutMs = deps.navigationTimeoutMs ?? 30_000;
  let browser: StyleBrowser;
  try {
    browser = await deps.launch();
  } catch (e) {
    return { error: error(`No browser available to render the page (${clip(shortError(e))}). ${SCREENSHOT_BROWSER_FIX}`) };
  }
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await page.goto(url.href, { waitUntil: "load", timeout: navigationTimeoutMs });
    await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
    const el = page.locator(srcSelector(src)).first();
    try {
      await el.waitFor({ state: "attached", timeout: elementTimeoutMs });
    } catch {
      throw new ElementMissing(notFoundMessage(src));
    }
    const computed = await el.evaluate((node, names: string[]) => {
      // Runs in the page; the CLI's tsconfig has no DOM lib.
      const g = globalThis as unknown as { getComputedStyle(el: unknown): { getPropertyValue(n: string): string } };
      const cs = g.getComputedStyle(node);
      const res: Record<string, string> = {};
      for (const n of names) res[n] = cs.getPropertyValue(n).trim();
      return res;
    }, props);
    return { computed };
  } catch (e) {
    if (e instanceof ElementMissing) return { error: error(e.message) };
    return { error: error(`Couldn't load ${clip(url.href, QUOTE_MAX)}: ${clip(shortError(e))}. Is the dev server running?`) };
  } finally {
    await browser.close().catch(() => undefined);
  }
}

export function createStylesTool(deps: StylesToolDeps): McpTool {
  return {
    name: "get_styles",
    description:
      "Get an element's rendered (computed) styles, each mapped to the project's design token with that value, " +
      'e.g. {"padding-top": {"value": "12px", "token": "--space-3"}}. Use it before changing spacing, type or colour so you ' +
      "edit the right token (styles often come from a parent, class or theme, not the element's own source). " +
      "`src` is a data-inspa-src value (from get_selection / resolve_element); `url` defaults to the running Inspa app and must be local. " +
      "By default returns box model, type, colour and flex layout properties; pass `properties` to ask for others.",
    inputSchema: {
      type: "object",
      properties: {
        src: { type: "string", description: "data-inspa-src value (file:line:col) of the element." },
        url: {
          type: "string",
          description:
            "Page showing the element: its path in the app, or a URL on the local dev server (localhost only). Default: the running Inspa app from .inspa/server.json.",
        },
        properties: {
          type: "array",
          items: { type: "string" },
          minItems: 1,
          maxItems: MAX_PROPERTIES,
          description: 'CSS properties to read instead of the default set, e.g. ["padding-top", "gap", "color"].',
        },
      },
      required: ["src"],
      additionalProperties: false,
    },
    async run(args, ctx) {
      const src = args?.src;
      if (typeof src !== "string" || src.trim() === "") {
        return error('`src` must be a data-inspa-src value, e.g. "src/App.tsx:12:5".');
      }
      const srcValue = elementLocation(ctx.root, src.trim());
      const props = propertyList(args?.properties);
      if (typeof props === "string") return error(props);
      const url = appPage(ctx.root, args?.url ?? routeOfSource(ctx.root, srcValue));
      if (url === undefined) return error(NOT_RUNNING);
      if (typeof url === "string") return error(url);

      let tokens: TokenRef[] = [];
      let tokenNote: string | undefined;
      try {
        tokens = discoverTokens(ctx.root, loadConfig(ctx.root)).tokens.map((t) => ({ name: t.name, value: t.value }));
      } catch (e) {
        tokenNote = `Couldn't read the project's tokens: ${clip(shortError(e))}`;
      }

      const read = await readComputedStyles(deps, url, srcValue, props);
      if ("error" in read) return read.error;

      const styles = matchTokens(read.computed, indexTokens(tokens));
      const result = { src: clip(srcValue, QUOTE_MAX), url: clip(url.href, QUOTE_MAX), styles, ...(tokenNote ? { note: tokenNote } : {}) };
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    },
  };
}

export const tool: McpTool = createStylesTool({
  launch: () => sharedScreenshotBrowser().launch() as unknown as Promise<StyleBrowser>,
});
