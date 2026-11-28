/**
 * Designer controls over the agent (Ink v8, ui-revamp §12.7): what the designer lets the agent change, kept in
 * `.inspa/controls.json` (scratch, never committed: they are one designer's settings for this project).
 *
 *  - `scope`: how far an edit may reach. "element" keeps it to the selected element's own file, "component" lets it
 *    change the component's file so every use updates, "screen" lets it change any file the screen renders.
 *  - `locks`: elements the agent must leave exactly as they are, by source location (`file:line`). An edit whose
 *    selection is locked is refused before the agent starts; every other edit is told to leave them alone.
 *  - `askFirst`: the editor holds each landed change for Keep or Discard (the UI's part; stored here so it sticks).
 *  - `visualOnly` (#239, default true): every edit prompt carries the Visual only rule (`describeHouseRules` in
 *    `rules.ts`), and each step's change is checked for logic (`guardrails/visual-only.ts`). False turns the rule off.
 *
 * Reading never throws: a missing or broken file means the defaults. Writing validates every field.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export const CONTROLS_FILE = ".inspa/controls.json";

export type AgentScope = "element" | "component" | "screen";
export const AGENT_SCOPES: readonly AgentScope[] = ["element", "component", "screen"];

export interface AgentControls {
  scope: AgentScope;
  /** Locked elements, as `file:line` (root-relative, forward slashes). */
  locks: string[];
  askFirst: boolean;
  /** Visual only (#239): agent changes are kept to classNames, styles, tokens and JSX structure. Default true. */
  visualOnly: boolean;
}

export const DEFAULT_CONTROLS: AgentControls = { scope: "component", locks: [], askFirst: false, visualOnly: true };

/** At most this many locks are kept: the prompt names each one. */
export const MAX_LOCKS = 200;

/** `src/a.tsx:12:5` or `src/a.tsx:12` → `src/a.tsx:12`; anything that is not a source location → null. */
export function lockKey(src: string): string | null {
  const m = /^(.+?):(\d+)(?::\d+)?$/.exec(String(src).trim().replace(/\\/g, "/"));
  if (!m || !m[1] || m[1].startsWith("/") || m[1].split("/").includes("..")) return null;
  return `${m[1]}:${Number(m[2])}`;
}

function clean(raw: unknown): AgentControls {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const scope = AGENT_SCOPES.includes(o.scope as AgentScope) ? (o.scope as AgentScope) : DEFAULT_CONTROLS.scope;
  const locks = Array.isArray(o.locks) ? [...new Set(o.locks.map((l) => (typeof l === "string" ? lockKey(l) : null)).filter((l): l is string => !!l))].slice(0, MAX_LOCKS) : [];
  return { scope, locks, askFirst: o.askFirst === true, visualOnly: o.visualOnly !== false };
}

/** The controls for `root`, or the defaults. */
export function readAgentControls(root: string): AgentControls {
  try {
    return clean(JSON.parse(readFileSync(path.join(root, CONTROLS_FILE), "utf8")));
  } catch {
    return { ...DEFAULT_CONTROLS, locks: [] };
  }
}

/**
 * Merge `patch` into the saved controls and write them. Throws on a field of the wrong type or an unknown scope.
 * `lock` / `unlock` add or remove one location without sending the whole list.
 */
export function writeAgentControls(root: string, patch: unknown): AgentControls {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new Error("Controls must be a JSON object");
  const p = patch as Record<string, unknown>;
  const cur = readAgentControls(root);
  const next: AgentControls = { ...cur, locks: [...cur.locks] };
  if ("scope" in p) {
    if (!AGENT_SCOPES.includes(p.scope as AgentScope)) throw new Error(`scope must be one of ${AGENT_SCOPES.join(", ")}`);
    next.scope = p.scope as AgentScope;
  }
  if ("askFirst" in p) {
    if (typeof p.askFirst !== "boolean") throw new Error("askFirst must be true or false");
    next.askFirst = p.askFirst;
  }
  if ("visualOnly" in p) {
    if (typeof p.visualOnly !== "boolean") throw new Error("visualOnly must be true or false");
    next.visualOnly = p.visualOnly;
  }
  if ("locks" in p) {
    if (!Array.isArray(p.locks) || p.locks.some((l) => typeof l !== "string")) throw new Error("locks must be a list of source locations");
    next.locks = (p.locks as string[]).map(lockKey).filter((l): l is string => !!l);
  }
  for (const [key, add] of [["lock", true], ["unlock", false]] as const) {
    if (!(key in p)) continue;
    const k = typeof p[key] === "string" ? lockKey(p[key] as string) : null;
    if (!k) throw new Error(`${key} must be a source location like src/App.tsx:12`);
    next.locks = add ? [...new Set([...next.locks, k])] : next.locks.filter((l) => l !== k);
  }
  const out = clean(next);
  mkdirSync(path.join(root, ".inspa"), { recursive: true });
  writeFileSync(path.join(root, CONTROLS_FILE), `${JSON.stringify(out, null, 2)}\n`, "utf8");
  return out;
}

/** The first of `srcs` that is locked, or null. */
export function lockedAmong(controls: Pick<AgentControls, "locks">, srcs: readonly string[]): string | null {
  const locks = new Set(controls.locks);
  for (const s of srcs) {
    const k = lockKey(s);
    if (k && locks.has(k)) return k;
  }
  return null;
}

const SCOPE_LINE: Record<AgentScope, string> = {
  element: "Change only the selected element, in its own file. Do not change shared components, tokens or other files; if the request needs that, say so in your summary instead.",
  component: "You may change the selected element's component file, so every use of it updates. Do not change unrelated files.",
  screen: "You may change any file the screen renders, as the request needs.",
};

/** The designer controls block of an edit prompt (pure). Empty for the defaults with no locks. */
export function describeControls(controls: AgentControls): string[] {
  const lines: string[] = [];
  if (controls.scope !== DEFAULT_CONTROLS.scope) lines.push(`- Scope: ${SCOPE_LINE[controls.scope]}`);
  if (controls.locks.length) lines.push(`- Locked: leave these elements exactly as they are (markup, classes, styles and text): ${controls.locks.join(", ")}.`);
  if (!lines.length) return [];
  return ["", "Designer controls (set by the designer in Inspa for this project):", ...lines];
}
