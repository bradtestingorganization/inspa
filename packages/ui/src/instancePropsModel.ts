/**
 * Instance props panel (#212): which control each prop of a selected call site gets,
 * from the component catalog's prop types (#210) and what the call site writes today.
 * Pure, so it is unit-tested without React.
 */
import type { CallSiteProp, PropValue } from "./api.js";
import type { CatalogProp } from "./components.js";

export type PropControlKind = "select" | "toggle" | "text" | "number" | "code";

export interface PropControl {
  name: string;
  kind: PropControlKind;
  /** The type as written in the component (empty for props only seen at the call site). */
  type: string;
  /** For `select`: the literal options. */
  values?: string[];
  /** The component's default, as written. */
  default?: string;
  description?: string;
  /** What the call site writes now, or undefined when the prop isn't set there. */
  current?: CallSiteProp;
  /** Offer the design tokens (the type or name mentions a token, a color or a CSS value). */
  tokens?: boolean;
  /** Not in the component's declared props (set on this instance only, e.g. `className`). */
  extra?: boolean;
}

/** Types a control can't set: render props, nodes, objects, callbacks. */
const UNSETTABLE = /=>|ReactNode|ReactElement|JSX\.Element|^\s*\{|\[\]|Array<|Record<|CSSProperties|Ref<|^children$/;

function kindFor(p: CatalogProp): PropControlKind | null {
  if (p.values?.length) return "select";
  const t = p.type.replace(/\s+/g, " ").trim();
  if (UNSETTABLE.test(t)) return null;
  if (/^boolean$/.test(t)) return "toggle";
  if (/^number$/.test(t)) return "number";
  if (/(^|\| ?)string( ?\||$)/.test(t)) return "text";
  return null;
}

/** The controls for a call site, in the component's declaration order, then extra props. */
export function propControls(declared: CatalogProp[], site: CallSiteProp[]): PropControl[] {
  const out: PropControl[] = [];
  const seen = new Set<string>();
  for (const p of declared) {
    if (p.name === "children" || p.inherited) continue;
    // Slots (JSX-valued props) have their own section, so they aren't listed again as code here.
    if (p.slot) {
      seen.add(p.name);
      continue;
    }
    const kind = kindFor(p);
    if (!kind) continue;
    seen.add(p.name);
    const current = site.find((s) => s.name === p.name);
    out.push({
      name: p.name,
      kind: current?.kind === "expression" ? "code" : kind,
      type: p.type,
      ...(p.values?.length ? { values: p.values } : {}),
      ...(p.default !== undefined ? { default: p.default } : {}),
      ...(p.description ? { description: p.description } : {}),
      ...(current ? { current } : {}),
      ...(kind === "text" && /token|color|colour|tone|space|radius/i.test(`${p.type} ${p.name}`) ? { tokens: true } : {}),
    });
  }
  for (const s of site) {
    if (seen.has(s.name) || s.name === "children" || s.name === "key" || s.name === "ref") continue;
    out.push({
      name: s.name,
      kind: s.kind === "string" ? "text" : s.kind === "boolean" ? "toggle" : s.kind === "number" ? "number" : "code",
      type: "",
      current: s,
      extra: true,
    });
  }
  return out;
}

/** The value the toggle shows: the call site's, else the component's default. */
export function toggleOn(c: PropControl): boolean {
  if (c.current) return c.current.value === "true";
  return c.default === "true";
}

/** What turning a toggle on/off writes: bare `x` / `x={false}`, or removing it when that's the default anyway. */
export function toggleValue(c: PropControl, on: boolean): PropValue {
  const def = c.default === "true";
  if (on === def && !c.extra) return { kind: "remove" };
  return { kind: "boolean", value: on };
}

/** What picking `choice` in a select writes ("" = the component's default, i.e. remove the attribute). */
export function selectValue(choice: string): PropValue {
  return choice === "" ? { kind: "remove" } : { kind: "string", value: choice };
}

/** What committing a text field writes (an empty field removes the attribute). */
export function textValue(text: string): PropValue {
  return text === "" ? { kind: "remove" } : { kind: "string", value: text };
}

/** What committing a number field writes, or null when it isn't a number. */
export function numberValue(text: string): PropValue | null {
  const t = text.trim();
  if (t === "") return { kind: "remove" };
  const n = Number(t);
  return Number.isFinite(n) ? { kind: "number", value: n } : null;
}

/** `expect` for the edit: the value the designer saw, or null for "not set". */
export function expectOf(c: PropControl): string | null {
  return c.current ? c.current.value : null;
}

/** Whether `value` would change what the call site has. */
export function changes(c: PropControl, value: PropValue): boolean {
  const cur = c.current;
  if (value.kind === "remove") return !!cur;
  if (!cur) return true;
  if (value.kind === "string") return !(cur.kind === "string" && cur.value === value.value);
  if (value.kind === "boolean") return !(cur.kind === "boolean" && cur.value === String(value.value));
  if (value.kind === "number") return !(cur.kind === "number" && Number(cur.value) === value.value);
  return cur.value !== value.code.trim();
}
