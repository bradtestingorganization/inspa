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
 *  - `visualOnly` (#239, default true): every edit prompt carries the Visual only rule (`describeHouseRules` in
 *    `rules.ts`), and each step's change is checked for logic (`guardrails/visual-only.ts`): a step that changes
 *    behaviour is held for approval like an `approval` one (reason `"behaviour"`), and so is a picked option or a kept
 *    component preview that changes behaviour (`edit/hold-step.ts`). False turns the rule and the hold
 *    off; the step is still flagged "Behaviour change" in the hand-off.
 *  - `approval` (#142, master doc › Ask first): which agent runs stop for approval before they land: more than
 *    `maxFiles` files changed, a new dependency in `package.json`, a change to a locked element, or (with
 *    `visualOnly`) a change to behaviour. Such a run is
 *    kept on its own ref until it is approved or rejected (`guardrails/ask-first.ts`, `session/held-runs.ts`).
 *    Kept apart from `askFirst` so the editor, which reads `askFirst` as a flag, keeps working unchanged.
 *  - `guests` (#198, master doc › Guest runs on host files; Decisions › Guest agents): whether editors in a shared
 *    session may prompt their own agents on these files (`allowRuns`, default true), and whether each guest run
 *    waits for the host's approval before it starts (`approveEachRun`, default true). See `guests.ts`.
 *
 * Reading never throws: a missing or broken file means the defaults. Writing validates every field, and replaces the
 * file in one step (`writeFileAtomicSync`), so a reader never sees it half-written and falls back to the defaults.
 */
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { writeFileAtomicSync } from "./atomic-write.js";
import { guestLocationKey } from "./guests.js";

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
  /** Ask first (#142): when a run stops for approval instead of landing. */
  approval: AskFirstRules;
  /** Guests in a shared session (#198). */
  guests: GuestSettings;
}

/** The host's settings for guests in a shared session (#198, protocol `GuestSettingsSchema`). */
export interface GuestSettings {
  /** Editors may prompt their own agents on the host's files. */
  allowRuns: boolean;
  /** Each guest run waits for the host's approval before it starts ("Approval per guest run is on by default"). */
  approveEachRun: boolean;
}

export const DEFAULT_GUEST_SETTINGS: GuestSettings = { allowRuns: true, approveEachRun: true };

/** Ask first (#142): the rules that stop a run for approval. */
export interface AskFirstRules {
  /** A run that changes more files than this asks first. `0`: every run that changes a file asks. */
  maxFiles: number;
  /** A run that adds an entry to `package.json`'s dependencies asks first. */
  newDependencies: boolean;
  /** A run that changes a locked element asks first (and reports which). */
  lockedElements: boolean;
}

export const DEFAULT_ASK_FIRST: AskFirstRules = { maxFiles: 5, newDependencies: true, lockedElements: true };

/** The highest `maxFiles` a write takes. */
export const MAX_ASK_FIRST_FILES = 1000;

export const DEFAULT_CONTROLS: AgentControls = {
  scope: "component",
  locks: [],
  askFirst: false,
  visualOnly: true,
  approval: { ...DEFAULT_ASK_FIRST },
  guests: { ...DEFAULT_GUEST_SETTINGS },
};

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
    visualOnly: o.visualOnly !== false,
    approval: cleanApproval(o.approval),
    guests: cleanGuests(o.guests),
  };
}

const GUEST_KEYS = ["allowRuns", "approveEachRun"] as const;

/** The saved guest settings, a field at a time: a missing or broken one is its default. */
function cleanGuests(raw: unknown): GuestSettings {
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const out = { ...DEFAULT_GUEST_SETTINGS };
  for (const key of GUEST_KEYS) if (typeof o[key] === "boolean") out[key] = o[key];
  return out;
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
    return { ...DEFAULT_CONTROLS, locks: [], approval: { ...DEFAULT_ASK_FIRST }, guests: { ...DEFAULT_GUEST_SETTINGS } };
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
  const next: AgentControls = { ...cur, locks: [...cur.locks], approval: { ...cur.approval }, guests: { ...cur.guests } };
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
  if ("guests" in p) {
    const g = p.guests;
    if (!g || typeof g !== "object" || Array.isArray(g)) throw new Error("guests must be an object: { allowRuns?, approveEachRun? }");
    const r = g as Record<string, unknown>;
    for (const key of GUEST_KEYS) {
      if (!(key in r)) continue;
      if (typeof r[key] !== "boolean") throw new Error(`guests.${key} must be true or false`);
      next.guests[key] = r[key];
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
  approval?: { maxFiles?: number };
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
  if (raw === "ask" || raw === "visual" || raw === "auto") return leashFor(raw);
  const shape = 'mode must be "ask", "visual" or "auto", or { visualOnly?, approval?: { maxFiles? } }';
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error(shape);
  const o = raw as Record<string, unknown>;
  if (Object.keys(o).some((k) => k !== "visualOnly" && k !== "approval")) throw new Error(shape);
  const out: RunLeash = {};
  if ("visualOnly" in o) {
    if (typeof o.visualOnly !== "boolean") throw new Error("mode.visualOnly must be true or false");
    out.visualOnly = o.visualOnly;
  }
  if ("approval" in o) {
    const a = o.approval;
    if (!a || typeof a !== "object" || Array.isArray(a) || Object.keys(a).some((k) => k !== "maxFiles"))
      throw new Error("mode.approval must be an object: { maxFiles? }");
    const max = (a as { maxFiles?: unknown }).maxFiles;
    if (max !== undefined) {
      if (!isMaxFiles(max)) throw new Error(`mode.approval.maxFiles must be a whole number from 0 to ${MAX_ASK_FIRST_FILES}`);
      out.approval = { maxFiles: max };
    }
  }
  return out;
}

/** The controls one run is held by: the project's, with the run's leash over them (pure; nothing is read or written). */
export function applyLeash(controls: AgentControls, leash: RunLeash | undefined): AgentControls {
  if (!leash) return controls;
  return {
    ...controls,
    ...(leash.visualOnly === undefined ? {} : { visualOnly: leash.visualOnly }),
    approval: { ...controls.approval, ...(leash.approval?.maxFiles === undefined ? {} : { maxFiles: leash.approval.maxFiles }) },
  };
}

/**
 * The first lock, as saved, that one of `srcs` meets, or null. Without `root`, a location meets a lock when its
 * {@link lockKey} is the same text. With `root` (#198), also when both resolve to the same file and line the way a
 * guest's command is checked at admission (guests.ts `guestLocationKey`: `./`, `x/../`, an absolute path inside the
 * root, a symlink, case), so the edit path refuses whatever admission would. It only ever refuses more.
 */
export function lockedAmong(controls: Pick<AgentControls, "locks">, srcs: readonly string[], root?: string): string | null {
  const locks = new Set(controls.locks);
  const byKey = new Map<string, string>();
  if (root !== undefined) {
    for (const lock of controls.locks) {
      const k = guestLocationKey(root, lock);
      if (k && !byKey.has(k)) byKey.set(k, lock);
    }
  }
  for (const s of srcs) {
    const k = lockKey(s);
    if (k && locks.has(k)) return k;
    if (root === undefined) continue;
    const resolved = guestLocationKey(root, s);
    const lock = resolved ? byKey.get(resolved) : undefined;
    if (lock) return lock;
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
  if (controls.locks.length) lines.push(`- Locked: leave these elements exactly as they are (markup, classes, styles and text): ${controls.locks.join(", ")}.`);
  if (!lines.length) return [];
  return ["", "Designer controls (set by the designer in Inspa for this project):", ...lines];
}
