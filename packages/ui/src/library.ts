/**
 * Component library (#338): the model behind the Library tab. Which components it
 * lists, the variant controls a component's props give (union-typed props, booleans),
 * the props a standalone render starts from, the URL of that render (the Vite plugin's
 * single harness page), and the tokens it uses (from its source and from the rules
 * that really style the render). Pure, so it is unit tested without a browser.
 */
import type { CatalogCallSite, CatalogComponent, CatalogProp, ComponentView } from "./components.js";
import { HARNESS_PATH } from "./components.js";
import { type Token, type TokenKind, tokenKind } from "./tokens.js";

/** Interaction states the preview can force (the canvas States row, #265). */
export type LibraryState = "hover" | "focus-visible" | "active" | "disabled";
export const LIBRARY_STATES: ReadonlyArray<{ id: LibraryState | null; label: string }> = [
  { id: null, label: "Default" },
  { id: "hover", label: "Hover" },
  { id: "focus-visible", label: "Focus" },
  { id: "active", label: "Active" },
  { id: "disabled", label: "Disabled" },
];

/** `postMessage` type the single render posts (see @inspa/vite-plugin `LIBRARY_MESSAGE`). */
export const LIBRARY_MESSAGE = "inspa-library:render";

export type LibraryPropValue = string | number | boolean;
export type LibraryProps = Record<string, LibraryPropValue>;

/** One switchable variant axis of a component. */
export interface VariantControl {
  name: string;
  kind: "choice" | "boolean";
  /** Choice values (as written in the type, or seen as literals at call sites). */
  values: string[];
  /** The destructuring default, if any. */
  default?: string;
  optional: boolean;
  /** Where the values came from: the prop's type, or the call sites (no union declared). */
  from: "type" | "uses";
}

/** Props that are not a look: content, styling hooks, handlers. */
const NOT_A_VARIANT = new Set(["children", "className", "style", "key", "ref", "id", "as"]);
const isHandler = (n: string) => /^on[A-Z]/.test(n);
const isBooleanValues = (v: readonly string[]) => v.length > 0 && v.every((x) => x === "true" || x === "false");

/** Distinct literal values a prop is given at call sites, in order. */
function literalUses(name: string, sites: readonly CatalogCallSite[]): string[] {
  const out: string[] = [];
  for (const s of sites) for (const p of s.props) if (p.name === name && p.literal && !out.includes(p.value)) out.push(p.value);
  return out;
}

/**
 * The variant controls of a component: every union-typed prop (`variant: "primary" |
 * "secondary"`) is a choice, every boolean prop (`disabled?: boolean`) a toggle. A prop
 * with no declared union that call sites give two or more different string literals
 * becomes a choice of those. Content, handlers and inherited props are skipped.
 */
export function variantControls(c: Pick<CatalogComponent, "props">, sites: readonly CatalogCallSite[] = []): VariantControl[] {
  const out: VariantControl[] = [];
  for (const p of c.props) {
    if (NOT_A_VARIANT.has(p.name) || isHandler(p.name) || p.inherited) continue;
    const base = { name: p.name, optional: p.optional, ...(p.default !== undefined ? { default: p.default } : {}) };
    if (p.values && isBooleanValues(p.values)) out.push({ ...base, kind: "boolean", values: [], from: "type" });
    else if (p.values?.length) out.push({ ...base, kind: "choice", values: p.values, from: "type" });
    else if (/^\s*boolean\s*$/.test(p.type)) out.push({ ...base, kind: "boolean", values: [], from: "type" });
    else if (/\bstring\b/.test(p.type)) {
      const seen = literalUses(p.name, sites).filter((v) => v !== "true");
      if (seen.length >= 2) out.push({ ...base, kind: "choice", values: seen, from: "uses" });
    }
  }
  return out;
}

/** `title` → `Title`, `emptyLabel` → `Empty label`: stand-in text for a required string prop. */
export function placeholderText(name: string): string {
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim().toLowerCase();
  return words ? words[0]!.toUpperCase() + words.slice(1) : name;
}

const isTextType = (p: CatalogProp) => /\bstring\b|ReactNode|ReactChild|JSX\.Element/.test(p.type);

/**
 * The props a standalone render starts from: each choice at its default (or its first
 * value when the prop is required), and stand-ins for required text props (a literal
 * from a call site, else the prop name as words). Everything else is left to the
 * component's own defaults.
 */
export function initialProps(c: Pick<CatalogComponent, "props">, sites: readonly CatalogCallSite[] = []): LibraryProps {
  const out: LibraryProps = {};
  const controls = new Map(variantControls(c, sites).map((v) => [v.name, v]));
  for (const p of c.props) {
    const ctl = controls.get(p.name);
    if (ctl?.kind === "choice") {
      const d = ctl.default !== undefined && ctl.values.includes(ctl.default) ? ctl.default : undefined;
      if (d !== undefined) out[p.name] = d;
      else if (!ctl.optional) out[p.name] = ctl.values[0]!;
      continue;
    }
    if (ctl || p.optional || p.inherited || p.default !== undefined || isHandler(p.name) || p.name === "children") continue;
    if (isTextType(p)) out[p.name] = literalUses(p.name, sites)[0] ?? placeholderText(p.name);
    else if (/^\s*number\s*$/.test(p.type)) {
      const n = Number(literalUses(p.name, sites)[0]);
      out[p.name] = Number.isFinite(n) ? n : 1;
    }
  }
  return out;
}

/** The value a control shows: what is set, else the default, else none (`""` for a choice, `false` for a toggle). */
export function controlValue(ctl: VariantControl, props: LibraryProps): string | boolean {
  const v = props[ctl.name];
  if (ctl.kind === "boolean") return v === true || (v === undefined && ctl.default === "true");
  if (v !== undefined) return String(v);
  return ctl.default !== undefined && ctl.values.includes(ctl.default) ? ctl.default : "";
}

/**
 * What the Library lists: the shared components (`src/components`, or the folders in
 * `inspa.config.json`), then other components the app uses in two or more places.
 */
export function libraryComponents<T extends Pick<CatalogComponent, "shared" | "uses">>(list: readonly T[]): { shared: T[]; reused: T[] } {
  return { shared: list.filter((c) => c.shared), reused: list.filter((c) => !c.shared && c.uses >= 2) };
}

/** The single render of `view` with these props, in this state, on the app's dev server; null without a URL. */
export function libraryUrl(appUrl: string | null, view: ComponentView, props: LibraryProps, state: LibraryState | null): string | null {
  if (!appUrl) return null;
  try {
    const u = new URL(HARNESS_PATH, new URL(appUrl).origin);
    u.searchParams.set("name", view.name);
    u.searchParams.set("file", view.file);
    u.searchParams.set("single", "1");
    if (Object.keys(props).length) u.searchParams.set("props", JSON.stringify(props));
    if (state) u.searchParams.set("state", state);
    return u.toString();
  } catch {
    return null;
  }
}

/** The library entry for a selected element (`<Button>` stamped in `src/components/Button.tsx`), if any. */
export function libraryMatch<T extends Pick<CatalogComponent, "name" | "file">>(
  sel: { src: string; component: string } | null | undefined,
  list: readonly T[],
): T | undefined {
  if (!sel?.component) return undefined;
  const file = sel.src.replace(/:\d+(:\d+)?$/, "");
  return list.find((c) => c.name === sel.component && c.file === file) ?? list.find((c) => c.name === sel.component);
}

/** One `var(--token)` in a rule that styles the render. */
export interface RenderedToken {
  name: string;
  /** The CSS property, e.g. `background`. */
  prop: string;
  /** The rule's selector (a forced state's copy reads `.btn--secondary[data-inspa-force~="hover"]`). */
  selector: string;
}

export interface LibraryRender {
  ok: boolean;
  /** Why it couldn't render (a missing prop, usually). */
  error?: string;
  /** Rendered nothing (the component returned null). */
  empty?: boolean;
  tokens: RenderedToken[];
}

/** A `LIBRARY_MESSAGE` from the single render, or null for anything else. */
export function parseRender(data: unknown): LibraryRender | null {
  if (typeof data !== "object" || data === null || (data as { type?: unknown }).type !== LIBRARY_MESSAGE) return null;
  const d = data as { ok?: unknown; error?: unknown; empty?: unknown; tokens?: unknown };
  const tokens = Array.isArray(d.tokens)
    ? d.tokens
        .filter((t): t is RenderedToken => !!t && typeof t.name === "string" && typeof t.prop === "string" && typeof t.selector === "string")
        .map(({ name, prop, selector }) => ({ name, prop, selector }))
    : [];
  return {
    ok: d.ok === true,
    ...(typeof d.error === "string" ? { error: d.error } : {}),
    ...(d.empty === true ? { empty: true } : {}),
    tokens,
  };
}

/** One row of "Tokens it uses". */
export interface TokenRow {
  name: string;
  /** Its value from the project's tokens, if it is one. */
  value?: string;
  kind: TokenKind;
  /** The CSS properties it sets in this render (empty: only in the source). */
  props: string[];
  inRender: boolean;
}

/**
 * The tokens a component uses: first the ones the current render really applies (in
 * order, with the properties they set), then the rest its source mentions (other
 * variants and states). Values and kinds come from the project's tokens.
 */
export function tokenRows(source: readonly string[], rendered: readonly RenderedToken[], all: readonly Token[]): TokenRow[] {
  const byName = new Map(all.map((t) => [t.name, t]));
  const rows: TokenRow[] = [];
  const row = (name: string, inRender: boolean): TokenRow => {
    let r = rows.find((x) => x.name === name);
    if (!r) {
      const t = byName.get(name);
      r = { name, ...(t ? { value: t.value } : {}), kind: t ? tokenKind(t) : "other", props: [], inRender };
      rows.push(r);
    }
    return r;
  };
  for (const t of rendered) {
    const r = row(t.name, true);
    if (!r.props.includes(t.prop)) r.props.push(t.prop);
  }
  for (const name of source) row(name, false);
  return rows;
}

/** What Insert (#339) writes: `<Name …props>children</Name>`, imported from `file`. */
export interface InsertSpec {
  name: string;
  file: string;
  props: LibraryProps;
  /** Stand-in text for components that show children (`<Button>Button</Button>`). */
  children?: string;
}

/** Does the component render children? A `children` prop, or props that extend HTML attributes / PropsWithChildren. */
export function takesChildren(c: Pick<CatalogComponent, "props" | "extends">): boolean {
  if (c.props.some((p) => p.name === "children")) return true;
  return c.extends.some((t) => /HTMLAttributes|PropsWithChildren|ComponentProps(WithoutRef)?<\s*["'](button|a|div|span|p|label|li|h[1-6])["']/.test(t));
}

/**
 * The element Insert writes for a component with the props chosen in the Library: every
 * chosen prop except those equal to the component's own default (`variant="primary"` when
 * primary is the default adds nothing), and stand-in children when it shows children.
 */
export function insertSpec(c: Pick<CatalogComponent, "name" | "file" | "props" | "extends">, props: LibraryProps): InsertSpec {
  const out: LibraryProps = {};
  for (const [k, v] of Object.entries(props)) {
    const p = c.props.find((x) => x.name === k);
    if (p?.default !== undefined && p.default === String(v)) continue;
    out[k] = v;
  }
  return { name: c.name, file: c.file, props: out, ...(takesChildren(c) ? { children: placeholderText(c.name) } : {}) };
}

/** Refusals of `POST /api/insert` the agent can still do (core's `insertNeedsAgent`). */
export function insertNeedsAgent(reason: string | undefined): boolean {
  return reason === "list" || reason === "inside" || reason === "name-clash";
}

/** The JSX Insert writes, as the agent fallback's prompt shows it: `<Button variant="secondary">Button</Button>`. */
export function insertJsx(spec: Pick<InsertSpec, "name" | "props" | "children">): string {
  let attrs = "";
  for (const [k, v] of Object.entries(spec.props)) {
    if (v === true) attrs += ` ${k}`;
    else if (typeof v === "string" && !/["{}\r\n\\]/.test(v)) attrs += ` ${k}="${v}"`;
    else attrs += ` ${k}={${JSON.stringify(v)}}`;
  }
  return spec.children ? `<${spec.name}${attrs}>${spec.children}</${spec.name}>` : `<${spec.name}${attrs} />`;
}

/** The agent fallback's prompt for an insert Inspa can't write as plain JSX. */
export function insertPrompt(spec: InsertSpec, where: "before" | "after" | "inside"): string {
  const place = where === "inside" ? "inside this element (as its last child)" : `${where} this element`;
  return `Insert ${insertJsx(spec)} ${place}, importing ${spec.name} from ${spec.file} if the file doesn't import it yet. Change nothing else.`;
}

/** Add variant (#455): the choice props a new value can be added to (a union declared in the component's types). */
export function addableControls(controls: readonly VariantControl[]): VariantControl[] {
  return controls.filter((c) => c.kind === "choice" && c.from === "type");
}

/** Why `name` can't be a new value of a prop with these `values`, or null (core's `variantNameProblem`, plus "taken"). */
export function newVariantProblem(name: string, values: readonly string[]): string | null {
  const n = name.trim();
  if (!n) return "Give the new variant a name";
  if (!/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(n)) return "Use letters, digits, - or _ (starting with a letter), up to 40 characters";
  if (values.includes(n)) return `There already is a “${n}” variant`;
  return null;
}

/** Did the edit really add `value` to `prop`? Read from the component as the catalog sees it after the edit. */
export function variantAdded(c: Pick<CatalogComponent, "props">, prop: string, value: string): boolean {
  return c.props.find((p) => p.name === prop)?.values?.includes(value) ?? false;
}
