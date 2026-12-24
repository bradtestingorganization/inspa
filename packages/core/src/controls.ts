/**
 * Designer controls over the agent (Ink v8, ui-revamp §12.7): what the designer lets the agent change, kept in
 * `.inspa/controls.json` (scratch, never committed: they are one designer's settings for this project).
 *
 *  - `scope`: how far an edit may reach. "element" keeps it to the selected element's own file, "component" lets it
 *    change the component's file so every use updates, "screen" lets it change any file the screen renders.
 *  - `locks`: elements the agent must leave exactly as they are, by source location (`file:line`). An edit whose
 *    selection is locked is refused before the agent starts; every other edit is told to leave them alone.
 *  - `askFirst`: the editor holds each landed change for Keep or Discard (the UI's part; stored here so it sticks).
 *    `true` holds everything, as before; old files with only this boolean keep working.
 *  - `visualOnly` (#239, default false): on, every edit prompt carries the Visual only rule (`describeHouseRules` in
 *    `rules.ts`), and each step's change is checked for logic (`guardrails/visual-only.ts`): a step that changes
 *    behaviour is held for approval like an `approval` one (reason `"behaviour"`), and so is a picked option or a kept
 *    component preview that changes behaviour (`edit/hold-step.ts`). Off, there is no rule and
 *    no hold; the step is still flagged "Behaviour change" in the hand-off.
 *  - `approval` (#142, master doc › Ask first): which agent runs stop for approval before they land: more than
 *    `maxFiles` files changed, a new dependency in `package.json`, a change to a locked element, or (with
 *    `visualOnly`) a change to behaviour. Such a run is
 *    kept on its own ref until it is approved or rejected (`guardrails/ask-first.ts`, `session/held-runs.ts`).
 *    Kept apart from `askFirst` so the editor, which reads `askFirst` as a flag, keeps working unchanged.
 *
 * Reading never throws: a missing or broken file means the defaults. Writing validates every field, and replaces the
 * file in one step (`writeFileAtomicSync`), so a reader never sees it half-written and falls back to the defaults.
 */
import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { RunLeashSchema } from "@inspa/protocol";
import { writeFileAtomicSync } from "./atomic-write.js";
import { resolveInsideRoot } from "./context.js";
import { lockAround } from "./guardrails/shared-parts.js";

export const CONTROLS_FILE = ".inspa/controls.json";

export type AgentScope = "element" | "component" | "screen";
export const AGENT_SCOPES: readonly AgentScope[] = ["element", "component", "screen"];

export interface AgentControls {
  scope: AgentScope;
  /** Locked elements, as `file:line` (root-relative, forward slashes). */
  locks: string[];
  askFirst: boolean;
  /** Visual only (#239): agent changes are kept to classNames, styles, tokens and JSX structure. Default false. */
  visualOnly: boolean;
  /** Ask first (#142): when a run stops for approval instead of landing. */
  approval: AskFirstRules;
}

/** Ask first (#142): the rules that stop a run for approval. */
export interface AskFirstRules {
  /** A run that changes more files than this asks first. `0`: every run that changes a file asks. */
  maxFiles: number;
  /** A run that adds an entry to `package.json`'s dependencies asks first. */
  newDependencies: boolean;
  /** A run that changes a locked element asks first (and reports which). */
  lockedElements: boolean;
}

export const DEFAULT_ASK_FIRST: AskFirstRules = { maxFiles: 20, newDependencies: false, lockedElements: true };

/** The highest `maxFiles` a write takes. */
export const MAX_ASK_FIRST_FILES = 1000;

export const DEFAULT_CONTROLS: AgentControls = {
  scope: "component",
  locks: [],
  askFirst: false,
  visualOnly: false,
  approval: { ...DEFAULT_ASK_FIRST },
};

/** A string shaped like a source location: `file:line` or `file:line:column` (as core `parseSourceLocation` reads it). */
const LOCATION = /^(.+?):(\d+)(?::\d+)?$/;

/**
 * The file and line a location names, as one comparable key, resolved the way an edit resolves it: `resolveInsideRoot`,
 * then the real path (a symlink meets its target) relative to the real root, `/`-separated, NFC and case-folded (macOS
 * and Windows hosts open `SRC/App.tsx` as `src/App.tsx`; folding on every host only refuses more). `undefined`: not a
 * location. `null`: a location that does not resolve to a file inside the root.
 */
export function locationKey(root: string, src: string): string | null | undefined {
  const m = LOCATION.exec(src.trim());
  if (!m || !m[1]) return undefined;
  const file = m[1].replace(/\\/g, "/");
  let rel: string;
  try {
    const abs = resolveInsideRoot(root, file);
    if (existsSync(abs)) {
      const real = realpathSync(abs);
      rel = path.relative(realpathSync(root), real);
    } else rel = path.relative(path.resolve(root), abs);
  } catch {
    return null;
  }
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return `${rel.split(path.sep).join("/").normalize("NFC").toLowerCase()}:${Number(m[2])}`;
}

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
  const locks = Array.isArray(o.locks)
    ? [...new Set(o.locks.map((l) => (typeof l === "string" ? lockKey(l) : null)).filter((l): l is string => !!l))].slice(0, MAX_LOCKS)
    : [];
  return {
    scope,
    locks,
    askFirst: o.askFirst === true,
    visualOnly: o.visualOnly === true,
    approval: cleanApproval(o.approval),
  };
}

const isMaxFiles = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= MAX_ASK_FIRST_FILES;

/** The saved rules, a field at a time: a missing or broken one is its default. */
function cleanApproval(raw: unknown): AskFirstRules {
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return {
    maxFiles: isMaxFiles(o.maxFiles) ? o.maxFiles : DEFAULT_ASK_FIRST.maxFiles,
    newDependencies: typeof o.newDependencies === "boolean" ? o.newDependencies : DEFAULT_ASK_FIRST.newDependencies,
    lockedElements: typeof o.lockedElements === "boolean" ? o.lockedElements : DEFAULT_ASK_FIRST.lockedElements,
  };
}

/** The controls for `root`, or the defaults. */
export function readAgentControls(root: string): AgentControls {
  try {
    return clean(JSON.parse(readFileSync(path.join(root, CONTROLS_FILE), "utf8")));
  } catch {
    return { ...DEFAULT_CONTROLS, locks: [], approval: { ...DEFAULT_ASK_FIRST } };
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
  const next: AgentControls = { ...cur, locks: [...cur.locks], approval: { ...cur.approval } };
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
  if ("approval" in p) {
    const a = p.approval;
    if (!a || typeof a !== "object" || Array.isArray(a)) throw new Error("approval must be an object: { maxFiles?, newDependencies?, lockedElements? }");
    const r = a as Record<string, unknown>;
    if ("maxFiles" in r) {
      if (!isMaxFiles(r.maxFiles)) throw new Error(`approval.maxFiles must be a whole number from 0 to ${MAX_ASK_FIRST_FILES}`);
      next.approval.maxFiles = r.maxFiles;
    }
    for (const key of ["newDependencies", "lockedElements"] as const) {
      if (!(key in r)) continue;
      if (typeof r[key] !== "boolean") throw new Error(`approval.${key} must be true or false`);
      next.approval[key] = r[key];
    }
  }
  if ("locks" in p) {
    if (!Array.isArray(p.locks) || p.locks.some((l) => typeof l !== "string")) throw new Error("locks must be a list of source locations");
    next.locks = (p.locks as string[]).map(lockKey).filter((l): l is string => !!l);
  }
  for (const [key, add] of [
    ["lock", true],
    ["unlock", false],
  ] as const) {
    if (!(key in p)) continue;
    const k = typeof p[key] === "string" ? lockKey(p[key] as string) : null;
    if (!k) throw new Error(`${key} must be a source location like src/App.tsx:12`);
    next.locks = add ? [...new Set([...next.locks, k])] : next.locks.filter((l) => l !== k);
  }
  const out = clean(next);
  mkdirSync(path.join(root, ".inspa"), { recursive: true });
  writeFileAtomicSync(path.join(root, CONTROLS_FILE), `${JSON.stringify(out, null, 2)}\n`, "utf8");
  return out;
}

/** The composer's permission mode (E10 › CM-3e; protocol `RunModeSchema`). */
export type RunMode = "ask" | "visual" | "auto";

/**
 * A run's leash (#1009, E10 › CM-3e; protocol `RunLeashSchema`): the controls one run is held by, over the project's
 * `.inspa/controls.json`. A field left out keeps the project's value. Never written to disk, so two runs with
 * different modes, or a guest's run, never race on the file.
 */
export interface RunLeash {
  visualOnly?: boolean;
  approval?: { maxFiles?: number; newDependencies?: boolean };
}

/**
 * What a mode means (the editor's `modeControls`): Ask holds every run that changes a file; Visual only is the house
 * rules with at most 5 files; Auto drops the behaviour hold.
 */
export function leashFor(mode: RunMode): { visualOnly: boolean; approval: { maxFiles: number } } {
  return { visualOnly: mode !== "auto", approval: { maxFiles: mode === "ask" ? 0 : DEFAULT_ASK_FIRST.maxFiles } };
}

/**
 * Read a request's `mode` (protocol `RunLeashSchema`): undefined when absent, else the leash. Throws with the reason
 * for anything else (the route answers 400).
 */
export function parseRunLeash(raw: unknown): RunLeash | undefined {
  if (raw === undefined || raw === null) return undefined;
  const parsed = RunLeashSchema.safeParse(raw);
  if (!parsed.success) throw new Error('mode must be "ask", "visual" or "auto", or { visualOnly?, approval?: { maxFiles } } (maxFiles 0 to 1000)');
  const v = parsed.data;
  if (typeof v === "string") return leashFor(v);
  return {
    ...(v.visualOnly === undefined ? {} : { visualOnly: v.visualOnly }),
    ...(v.approval === undefined ? {} : { approval: { maxFiles: v.approval.maxFiles } }),
  };
}

/** The controls one run is held by: the project's, with the run's leash over them (pure; nothing is read or written). */
export function applyLeash(controls: AgentControls, leash: RunLeash | undefined): AgentControls {
  if (!leash) return controls;
  return {
    ...controls,
    ...(leash.visualOnly === undefined ? {} : { visualOnly: leash.visualOnly }),
    approval: { ...controls.approval, ...leash.approval },
  };
}

/**
 * The first lock, as saved, that one of `srcs` meets, or null. Without `root`, a location meets a lock when its
 * {@link lockKey} is the same text. With `root`, also when both resolve to the same file and line (`locationKey`:
 * `./`, `x/../`, an absolute path inside the root, a symlink, case), so the edit path refuses whatever an admission
 * check would, and when the location is inside a locked element ({@link lockAround}). It only ever refuses more.
 */
export function lockedAmong(controls: Pick<AgentControls, "locks">, srcs: readonly string[], root?: string): string | null {
  const locks = new Set(controls.locks);
  const byKey = new Map<string, string>();
  if (root !== undefined) {
    for (const lock of controls.locks) {
      const k = locationKey(root, lock);
      if (k && !byKey.has(k)) byKey.set(k, lock);
    }
  }
  for (const s of srcs) {
    const k = lockKey(s);
    if (k && locks.has(k)) return k;
    if (root === undefined) continue;
    const resolved = locationKey(root, s);
    const lock = resolved ? byKey.get(resolved) : undefined;
    if (lock) return lock;
    const around = controls.locks.length ? lockAround(root, controls.locks, k ?? s) : null;
    if (around) return around;
  }
  return null;
}

const SCOPE_LINE: Record<AgentScope, string> = {
  element:
    "Change only the selected element, in its own file. Do not change shared components, tokens or other files; if the request needs that, say so in your summary instead.",
  component: "You may change the selected element's component file, so every use of it updates. Do not change unrelated files.",
  screen: "You may change any file the screen renders, as the request needs.",
};

/** The designer controls block of an edit prompt (pure). Empty for the defaults with no locks. */
export function describeControls(controls: AgentControls): string[] {
  const lines: string[] = [];
  if (controls.scope !== DEFAULT_CONTROLS.scope) lines.push(`- Scope: ${SCOPE_LINE[controls.scope]}`);
  if (controls.locks.length)
    lines.push(
      `- Locked: leave these elements and everything inside them exactly as they are (markup, classes, styles and text), the components that only they show too: ${controls.locks.join(", ")}.`,
    );
  if (!lines.length) return [];
  return ["", "Designer controls (set by the designer in Inspa for this project):", ...lines];
}
