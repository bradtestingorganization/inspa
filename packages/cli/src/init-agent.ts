/**
 * `inspa init --agent [claude|cursor|codex]` (#594, #1380): set up the coding agent the team
 * already uses, in the folder it is run from.
 *
 *  - #594: the Inspa MCP server (`inspa mcp`, as `inspaHere` resolves it) and a short guidance file.
 *  - #1380, the harness pack: hooks (path guard, no installs or dev-server restarts, format the
 *    edited file, Design Check on the lines just changed, see `agent-hooks.ts`) and two skills
 *    (the scoped UI edit, an accessibility review).
 *
 * `--agent` without a name sets up every agent detected in the folder. `--remove` takes all of
 * it out again.
 *
 * Safety rules, unchanged from #594:
 *  - Everything is planned first and shown as a diff; nothing is written until it is confirmed
 *    (`--yes` confirms up front, for scripts).
 *  - Idempotent: a second run changes nothing.
 *  - Other servers, hooks and keys in an existing JSON file are kept; malformed JSON is refused
 *    (never overwritten), and then nothing at all is written.
 *  - Files the user already has (or has edited) are left alone, on install and on remove.
 *  - Nothing outside `cwd` is written: codex's config lives in the home folder, so its snippet
 *    is only printed.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative } from "node:path";
import type { CliIO } from "./index.js";
import { inspaHere, inspaHereParts } from "./inspa-command.js";

export const AGENTS = ["claude", "cursor", "codex"] as const;
export type AgentName = (typeof AGENTS)[number];

export const isAgentName = (v: string): v is AgentName => (AGENTS as readonly string[]).includes(v);

/** The MCP server entry every agent gets: the inspa command that runs on this machine now (ON-7). */
export function mcpServerEntry(): { command: string; args: string[] } {
  return inspaHereParts("mcp");
}

/**
 * Whether an `mcpServers.inspa` entry is one Inspa wrote, in this or an earlier form (the npx
 * form, `inspa mcp`, `<node> <…>/bin/inspa.js mcp`): such an entry is brought up to date on
 * install and taken out on remove. Anything else is the user's and is kept.
 */
export function isInspaMcpEntry(entry: unknown): boolean {
  if (!isObject(entry) || typeof entry.command !== "string" || !Array.isArray(entry.args)) return false;
  if (Object.keys(entry).some((k) => k !== "command" && k !== "args")) return false;
  const words = [entry.command, ...entry.args];
  if (!words.every((w) => typeof w === "string")) return false;
  const last = words.at(-1);
  const head = words.slice(0, -1) as string[];
  if (last !== "mcp") return false;
  if (head.length === 2 && head[0] === "npx" && head[1] === "inspa") return true;
  if (head.length === 1 && /(^|[/\\])inspa(\.cmd|\.exe)?$/.test(head[0]!)) return true;
  return head.length === 2 && /(^|[/\\])node(\.exe)?$/i.test(head[0]!) && /[/\\]bin[/\\]inspa\.js$/.test(head[1]!);
}

/** TOML string: JSON's escaping is valid TOML for basic strings. */
const tomlString = (s: string) => JSON.stringify(s);

/** Codex's MCP config, which lives in the home folder: printed, never written. */
export function codexToml(): string {
  const { command, args } = mcpServerEntry();
  return `[mcp_servers.inspa]\ncommand = ${tomlString(command)}\nargs = [${args.map(tomlString).join(", ")}]\n`;
}

/** Codex only runs hooks when the feature is on; it lives in the home folder, so it is only printed. */
export const CODEX_HOOKS_TOML = `[features]
codex_hooks = true
`;

/** What the agent should know about the Inspa tools. Shared by every agent's guidance file. */
export const GUIDANCE = `Inspa is connected as an MCP server (\`inspa\`). It knows this app's UI, design tokens and components.

- **resolve_element**: when the user points at something on screen (a selector, a component name, "the header button"), call it first to find the source file and line to edit instead of guessing.
- **list_tokens** / **list_components**: before adding a colour, spacing value or new component, look up the design system's tokens and existing components and reuse them.
- **screenshot**: after a visual change, screenshot the page (or one element) on the local dev server to see the result.
- **check**: run Design Check on your changes; fix hard-coded colours/spacing it flags by using the suggested tokens.
- **handoff**: when the change is done, hand it off. Always run \`check\` before \`handoff\`, and fix its errors first.
`;

const CLAUDE_SKILL = `---
name: inspa
description: Use the Inspa MCP tools when editing this app's UI - find the code behind an on-screen element, reuse design tokens and components, screenshot the result, and run Design Check before handoff.
---

# Inspa

${GUIDANCE}`;

const CURSOR_RULE = `---
description: Use the Inspa MCP tools when editing this app's UI
alwaysApply: false
---

# Inspa

${GUIDANCE}`;

/** Marker that makes the AGENTS.md section idempotent. */
const AGENTS_MD_MARKER = "<!-- inspa:agent-guidance -->";
const AGENTS_MD_SECTION = `${AGENTS_MD_MARKER}
## Inspa

${GUIDANCE}`;

// ---------------------------------------------------------------------------------------------
// The two skills (#1380)
// ---------------------------------------------------------------------------------------------

/** A skill the harness pack installs: its folder/file name, when to use it, and its body. */
export interface HarnessSkill {
  name: string;
  description: string;
  body: string;
}

export const UI_EDIT_SKILL: HarnessSkill = {
  name: "inspa-ui-edit",
  description:
    "Make a scoped UI change in this app - find the element's source, change only that element or component, use design tokens and shared components, then run the Design Check. Use for any request to restyle, re-space, reword or rearrange something on screen.",
  body: `# Scoped UI edit

Change what was asked, where it lives, with the design system. Nothing else.

1. **Find it.** Call \`inspa.resolve_element\` with what the user pointed at (a selector, a component name, "the header button") to get its file, line and component. Do not guess from class names.
2. **Name the scope before you edit.** Either this instance (its props or className at the call site) or the shared component (every use changes). When the user did not say, change the instance, and ask before changing a shared component that has several uses.
3. **Stay in scope.** Edit the file the element lives in and the stylesheet that styles it. No refactors, renames, dependency changes or unrelated formatting. Do not install packages and do not start, stop or restart the dev server: it hot-reloads your edits.
4. **Use the system.** Call \`list_tokens\` and \`list_components\` before you write a colour, spacing, font size, radius or new markup. Use the token (\`var(--name)\`) or the shared component. Never write a raw hex or px value where a token exists.
5. **House rules.** When \`.inspa/rules.md\` exists, read it first and follow it.
6. **Check.** Run \`inspa.check\` (or \`inspa check --base HEAD\` in a terminal) and fix every finding on lines you changed. A hook may hand you findings right after an edit: fix those before you finish.
7. **Look.** Take a \`screenshot\` of the element and compare it with the request.
8. **Report** in one or two plain sentences: what changed, at which scope, and any finding you left with the reason.
`,
};

export const A11Y_REVIEW_SKILL: HarnessSkill = {
  name: "inspa-a11y-review",
  description:
    "Review a screen or component of this app for accessibility (WCAG 2.2 AA) and report findings with file and line, without changing code unless asked. Use when asked to check, audit or review accessibility, contrast, keyboard use or screen-reader labels.",
  body: `# Accessibility review

Review and report. Change code only when the user asks for the fixes.

1. **Scope.** Call \`inspa.resolve_element\` for the screen or component under review and read its source. Take a \`screenshot\` to see it.
2. **Check, in this order:**
   - **Names and roles.** Every interactive element is a native control or a shared component with an accessible name. Icon-only buttons have \`aria-label\`. Images have \`alt\` (decorative ones \`alt=""\`). Form fields have a label.
   - **Keyboard.** Everything is reachable with Tab in visual order, focus is visible, nothing traps focus, Esc closes overlays. No click handler on a \`div\` or \`span\` without a role, \`tabIndex\` and key handling.
   - **Contrast.** Text is at least 4.5:1 (3:1 at 24px, or 18.66px bold, and larger). Control boundaries and focus indicators are at least 3:1. Work it out from the token values (\`list_tokens\`), in every theme the project has.
   - **Structure.** One \`h1\`, headings in order, landmarks, and lists and tables marked up as such.
   - **States.** Error messages are tied to their field (\`aria-describedby\`), async status is announced (a live region), and \`disabled\` is used on purpose.
   - **Motion and size.** Animation respects \`prefers-reduced-motion\`. Targets are at least 24 by 24 CSS px.
3. **Report** a list, most severe first. For each: \`file:line\`, what fails, the WCAG criterion, and the fix using this project's tokens and components. Say what you could not verify from the code (real focus order, a screen reader's output) instead of guessing.
4. **When asked to fix,** follow the scoped UI edit skill, one finding at a time, then run \`inspa.check\`.
`,
};

export const HARNESS_SKILLS: readonly HarnessSkill[] = [UI_EDIT_SKILL, A11Y_REVIEW_SKILL];

/** A `SKILL.md` (Claude Code, Codex): YAML front matter with `name` and `description`, then the body. */
export function skillFile(s: HarnessSkill): string {
  return `---\nname: ${s.name}\ndescription: ${s.description}\n---\n\n${s.body}`;
}

/** A Cursor rule (`.mdc`): front matter with `description` and `alwaysApply: false`, so Cursor attaches it when the description fits. */
export function cursorRuleFile(s: HarnessSkill): string {
  return `---\ndescription: ${s.description}\nalwaysApply: false\n---\n\n${s.body}`;
}

// ---------------------------------------------------------------------------------------------
// Planning: every change is worked out first, shown, confirmed, and only then written
// ---------------------------------------------------------------------------------------------

export interface InitAgentOptions {
  /** The agent to set up, or `"detect"` for every agent found in the folder (#1380). */
  agent: AgentName | "detect";
  /** codex only: also write the guidance into AGENTS.md. */
  writeAgentsMd?: boolean | undefined;
  /** Take out what `init --agent` wrote, instead of writing it (#1380). */
  remove?: boolean | undefined;
  /** Confirm up front: show the diff and write without asking (`--yes`). */
  yes?: boolean | undefined;
  /** Asks the question and resolves true to go ahead. Absent (and no `yes`): nothing is written. */
  confirm?: ((question: string) => Promise<boolean>) | undefined;
}

class Refused extends Error {}

type Outcome = "created" | "updated" | "removed" | "unchanged" | "kept" | "absent";

/** One planned change to one file. `after: null` deletes it. */
export interface FileChange {
  path: string;
  /** What the file is, for messages: "inspa MCP server", "hooks", "skill"… */
  what: string;
  outcome: Outcome;
  before: string | null;
  after: string | null;
}

const isWrite = (c: FileChange) => c.outcome === "created" || c.outcome === "updated" || c.outcome === "removed";

const readText = (path: string): string | null => (existsSync(path) ? readFileSync(path, "utf8") : null);
const toJson = (doc: unknown) => `${JSON.stringify(doc, null, 2)}\n`;
const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/** Parse the JSON object in `text` (empty text is `{}`). Throws Refused on anything else. */
function parseJsonObject(path: string, text: string | null, hint: string): Record<string, unknown> {
  if (text === null || text.trim() === "") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new Refused(`${path} isn't valid JSON (${(e as Error).message}); fix it or ${hint} by hand. Not changed.`);
  }
  if (!isObject(parsed)) throw new Refused(`${path} isn't a JSON object; fix it or ${hint} by hand. Not changed.`);
  return parsed;
}

/** The change that turns the JSON file at `path` into `doc`. `removing`: an emptied file is deleted, and "no change" means nothing of ours was there. */
function jsonChange(path: string, what: string, before: string | null, doc: Record<string, unknown>, changed: boolean, removing = false): FileChange {
  if (!changed) return { path, what, outcome: removing || before === null ? "absent" : "unchanged", before, after: before };
  if (removing && Object.keys(doc).length === 0) return { path, what, outcome: "removed", before, after: null };
  return { path, what, outcome: before === null ? "created" : "updated", before, after: toJson(doc) };
}

/** Merge the inspa server into `mcpServers` of the JSON file at `path`. Throws Refused on bad JSON. */
function planMcpJson(path: string): FileChange {
  const what = "inspa MCP server";
  const before = readText(path);
  const doc = parseJsonObject(path, before, "add the server");
  const servers = doc.mcpServers;
  if (servers !== undefined && !isObject(servers)) {
    throw new Refused(`"mcpServers" in ${path} isn't an object; fix it or add the server by hand. Not changed.`);
  }
  const map: Record<string, unknown> = isObject(servers) ? servers : {};
  const entry = mcpServerEntry();
  if (map.inspa !== undefined) {
    // Already there: identical is a no-op; a customised entry is the user's and is kept; one an
    // earlier Inspa wrote (say the npx form, which never ran) is brought up to date.
    if (JSON.stringify(map.inspa) === JSON.stringify(entry)) return { path, what, outcome: "unchanged", before, after: before };
    if (!isInspaMcpEntry(map.inspa)) return { path, what, outcome: "kept", before, after: before };
  }
  doc.mcpServers = { ...map, inspa: entry };
  return jsonChange(path, what, before, doc, true);
}

/** Take the inspa server out of `mcpServers`, when it is still the entry Inspa wrote. */
function planRemoveMcpJson(path: string): FileChange {
  const what = "inspa MCP server";
  const before = readText(path);
  if (before === null) return { path, what, outcome: "absent", before, after: null };
  const doc = parseJsonObject(path, before, "remove the server");
  const servers = doc.mcpServers;
  if (!isObject(servers) || servers.inspa === undefined) return { path, what, outcome: "absent", before, after: before };
  if (!isInspaMcpEntry(servers.inspa)) return { path, what, outcome: "kept", before, after: before };
  const { inspa: _inspa, ...rest } = servers;
  if (Object.keys(rest).length) doc.mcpServers = rest;
  else delete doc.mcpServers;
  return jsonChange(path, what, before, doc, true, true);
}

/** Write `content` to `path` unless a file is already there (the user's copy wins). */
function planFile(path: string, content: string, what: string): FileChange {
  const before = readText(path);
  if (before !== null) return { path, what, outcome: before === content ? "unchanged" : "kept", before, after: before };
  return { path, what, outcome: "created", before, after: content };
}

/** Delete `path` when it still holds exactly what Inspa wrote (an edited copy is the user's). */
function planRemoveFile(path: string, content: string, what: string): FileChange {
  const before = readText(path);
  if (before === null) return { path, what, outcome: "absent", before, after: null };
  if (before !== content) return { path, what, outcome: "kept", before, after: before };
  return { path, what, outcome: "removed", before, after: null };
}

/** Append the guidance section to AGENTS.md once. */
function planAgentsMd(path: string): FileChange {
  const what = "Inspa guidance";
  const before = readText(path);
  if (before === null) return { path, what, outcome: "created", before, after: AGENTS_MD_SECTION };
  if (before.includes(AGENTS_MD_MARKER)) return { path, what, outcome: "unchanged", before, after: before };
  const sep = before === "" ? "" : before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
  return { path, what, outcome: "updated", before, after: `${before}${sep}${AGENTS_MD_SECTION}` };
}

/** Take the guidance section out of AGENTS.md, when it is still as written. A file left empty is deleted. */
function planRemoveAgentsMd(path: string): FileChange {
  const what = "Inspa guidance";
  const before = readText(path);
  if (before === null || !before.includes(AGENTS_MD_MARKER)) return { path, what, outcome: "absent", before, after: before };
  const at = before.indexOf(AGENTS_MD_SECTION);
  if (at < 0) return { path, what, outcome: "kept", before, after: before }; // the section was edited
  const head = before.slice(0, at).replace(/\n+$/, "");
  const tail = before.slice(at + AGENTS_MD_SECTION.length).replace(/^\n+/, "");
  const after = [head, tail].filter(Boolean).join("\n\n");
  if (!after.trim()) return { path, what, outcome: "removed", before, after: null };
  return { path, what, outcome: "updated", before, after: after.endsWith("\n") ? after : `${after}\n` };
}

// ---------------------------------------------------------------------------------------------
// Hook config writers (#1380), one per agent
//
// NOT VERIFIED against the vendors' current documentation: this was written without network
// access. Each writer documents the format it assumes; https://inspa.app/docs/agents.html records that a manual
// trial per agent is still to be done. Every hook runs `inspa hook <event> --agent <name>`
// (agent-hooks.ts), which reads the agent's JSON on stdin and answers in that agent's protocol.
// ---------------------------------------------------------------------------------------------

/** The hook command Inspa installs: the inspa command that runs on this machine now (ON-7). */
export const hookCommand = (event: string, agent: AgentName) => inspaHere(`hook ${event} --agent ${agent}`);

/**
 * Whether a hook command is one Inspa installed, in this or an earlier form (the npx form,
 * `inspa hook …`, `<node> <…>/bin/inspa.js hook …`, paths quoted or not): `--remove` finds its
 * hooks by it, and install treats one as already there.
 */
export function isInspaHookCommand(command: unknown): boolean {
  return (
    typeof command === "string" &&
    /^(npx\s+inspa|"?[^"]*?(^|[/\\])inspa(\.cmd|\.exe)?"?|"?[^"]*?node(\.exe)?"? "?[^"]*?[/\\]bin[/\\]inspa\.js"?) hook \S/i.test(command)
  );
}

/** An Inspa hook in a form other than the ones `keep` lists (an earlier one, or another Node path): replaced on install. */
const isStaleHook = (command: unknown, keep: ReadonlySet<string>) => isInspaHookCommand(command) && !keep.has(command as string);

/** Seconds a post-edit hook (formatter plus Design Check) may take before the agent gives up on it. */
const POST_EDIT_TIMEOUT_S = 60;

interface NestedHook {
  event: string;
  matcher: string;
  command: string;
  timeout?: number;
}

/**
 * Merge hooks into the shape Claude Code and Codex share:
 *   { "hooks": { "<Event>": [ { "matcher": "<tool regex>", "hooks": [ { "type": "command", "command": "…", "timeout": 60 } ] } ] } }
 * A hook whose exact command is already listed under its event is left as it is (so a matcher the
 * user tuned survives). Returns true when `doc` changed.
 */
function mergeNestedHooks(path: string, doc: Record<string, unknown>, hooks: readonly NestedHook[]): boolean {
  if (doc.hooks !== undefined && !isObject(doc.hooks)) throw new Refused(`"hooks" in ${path} isn't an object; fix it or add the hooks by hand. Not changed.`);
  let changed = removeNestedHooks(doc, new Set(hooks.map((h) => h.command)));
  const all = (doc.hooks ?? {}) as Record<string, unknown>;
  for (const h of hooks) {
    const list = all[h.event];
    if (list !== undefined && !Array.isArray(list))
      throw new Refused(`"hooks.${h.event}" in ${path} isn't an array; fix it or add the hooks by hand. Not changed.`);
    const entries = (list ?? []) as unknown[];
    const has = entries.some((e) => isObject(e) && Array.isArray(e.hooks) && e.hooks.some((x) => isObject(x) && x.command === h.command));
    if (has) continue;
    all[h.event] = [...entries, { matcher: h.matcher, hooks: [{ type: "command", command: h.command, ...(h.timeout ? { timeout: h.timeout } : {}) }] }];
    changed = true;
  }
  if (changed) doc.hooks = all;
  return changed;
}

/** Take Inspa's commands (except those in `keep`) out of a Claude Code / Codex hooks object, dropping what is left empty. */
function removeNestedHooks(doc: Record<string, unknown>, keep: ReadonlySet<string> = new Set()): boolean {
  if (!isObject(doc.hooks)) return false;
  let changed = false;
  for (const [event, list] of Object.entries(doc.hooks)) {
    if (!Array.isArray(list)) continue;
    const kept: unknown[] = [];
    for (const entry of list as unknown[]) {
      if (!isObject(entry) || !Array.isArray(entry.hooks)) {
        kept.push(entry);
        continue;
      }
      const rest = entry.hooks.filter((x) => !(isObject(x) && isStaleHook(x.command, keep)));
      if (rest.length === entry.hooks.length) kept.push(entry);
      else {
        changed = true;
        if (rest.length) kept.push({ ...entry, hooks: rest });
      }
    }
    if (kept.length) doc.hooks[event] = kept;
    else delete doc.hooks[event];
  }
  if (changed && Object.keys(doc.hooks).length === 0) delete doc.hooks;
  return changed;
}

/**
 * Claude Code: project hooks live in `.claude/settings.json` under `hooks`.
 *
 * Assumed format (Claude Code hooks reference; not re-verified, see the note above):
 *   { "hooks": { "PreToolUse":  [ { "matcher": "Edit|MultiEdit|Write|NotebookEdit", "hooks": [ { "type": "command", "command": "…" } ] },
 *                                 { "matcher": "Bash", "hooks": [ … ] } ],
 *                "PostToolUse": [ { "matcher": "Edit|MultiEdit|Write", "hooks": [ { "type": "command", "command": "…", "timeout": 60 } ] } ] } }
 * `matcher` is a regex on the tool name. The command gets the tool call as JSON on stdin
 * (`tool_name`, `tool_input.file_path` / `.command`, `cwd`). Exit code 2 blocks a PreToolUse call
 * and, for both events, hands stderr to Claude; exit 0 with no output lets it through.
 *
 * Inspa's own Claude edits load project settings (`settingSources: ["project"]` in
 * core/src/agent/claude.ts), so these hooks also run for edits started from Inspa.
 */
export function claudeHooksChange(cwd: string, remove = false): FileChange {
  const path = join(cwd, ".claude", "settings.json");
  const before = readText(path);
  if (remove && before === null) return { path, what: "hooks", outcome: "absent", before, after: null };
  const doc = parseJsonObject(path, before, remove ? "remove the hooks" : "add the hooks");
  if (remove) return jsonChange(path, "hooks", before, doc, removeNestedHooks(doc), true);
  const changed = mergeNestedHooks(path, doc, [
    { event: "PreToolUse", matcher: "Edit|MultiEdit|Write|NotebookEdit", command: hookCommand("pre-edit", "claude") },
    { event: "PreToolUse", matcher: "Bash", command: hookCommand("pre-shell", "claude") },
    { event: "PostToolUse", matcher: "Edit|MultiEdit|Write", command: hookCommand("post-edit", "claude"), timeout: POST_EDIT_TIMEOUT_S },
  ]);
  return jsonChange(path, "hooks", before, doc, changed);
}

/**
 * Codex: project hooks live in `.codex/hooks.json`, next to the project's Codex config. Codex
 * only runs hooks with `[features] codex_hooks = true` in `~/.codex/config.toml`, which is in the
 * home folder, so that line is printed, not written.
 *
 * Assumed format (Codex hooks documentation; not re-verified, see the note above): the same
 * nested shape as Claude Code,
 *   { "hooks": { "PreToolUse":  [ { "matcher": "apply_patch|Edit|Write", "hooks": [ { "type": "command", "command": "…" } ] },
 *                                 { "matcher": "Bash", "hooks": [ … ] } ],
 *                "PostToolUse": [ { "matcher": "apply_patch|Edit|Write", "hooks": [ { "type": "command", "command": "…", "timeout": 60 } ] } ] } }
 * Codex edits files with `apply_patch` (the patch text is in `tool_input.command`); the hook
 * reads the file names from the patch's `*** Update File:` lines. Exit code 2 blocks a
 * PreToolUse call and hands stderr to the model.
 */
export function codexHooksChange(cwd: string, remove = false): FileChange {
  const path = join(cwd, ".codex", "hooks.json");
  const before = readText(path);
  if (remove && before === null) return { path, what: "hooks", outcome: "absent", before, after: null };
  const doc = parseJsonObject(path, before, remove ? "remove the hooks" : "add the hooks");
  if (remove) return jsonChange(path, "hooks", before, doc, removeNestedHooks(doc), true);
  const changed = mergeNestedHooks(path, doc, [
    { event: "PreToolUse", matcher: "apply_patch|Edit|Write", command: hookCommand("pre-edit", "codex") },
    { event: "PreToolUse", matcher: "Bash", command: hookCommand("pre-shell", "codex") },
    { event: "PostToolUse", matcher: "apply_patch|Edit|Write", command: hookCommand("post-edit", "codex"), timeout: POST_EDIT_TIMEOUT_S },
  ]);
  return jsonChange(path, "hooks", before, doc, changed);
}

/** Cursor's hook list: event name → `[ { "command": "…", "matcher"?: "…" } ]`. */
const cursorHooks = (): ReadonlyArray<{ event: string; command: string; matcher?: string }> => [
  { event: "preToolUse", matcher: "Write|Edit|Delete", command: hookCommand("pre-edit", "cursor") },
  { event: "beforeShellExecution", command: hookCommand("pre-shell", "cursor") },
  { event: "afterFileEdit", command: hookCommand("format", "cursor") },
  { event: "postToolUse", matcher: "Write|Edit", command: hookCommand("check", "cursor") },
];

/**
 * Cursor: project hooks live in `.cursor/hooks.json`.
 *
 * Assumed format (Cursor hooks documentation; not re-verified, see the note above): a flat list
 * per event, with a version,
 *   { "version": 1,
 *     "hooks": { "preToolUse":           [ { "command": "…", "matcher": "Write|Edit|Delete" } ],
 *                "beforeShellExecution": [ { "command": "…" } ],
 *                "afterFileEdit":        [ { "command": "…" } ],
 *                "postToolUse":          [ { "command": "…", "matcher": "Write|Edit" } ] } }
 * The command gets JSON on stdin (`workspace_roots`, and `command` for a shell call, `file_path`
 * and `edits` for a file edit, `tool_name` and `tool_input` for the tool events) and answers with
 * JSON on stdout: `{ "permission": "deny", "agent_message": "…" }` for the before events and
 * `{ "additional_context": "…" }` for postToolUse. `afterFileEdit` cannot answer the agent, so it
 * only formats; the Design Check findings go back through `postToolUse`.
 */
export function cursorHooksChange(cwd: string, remove = false): FileChange {
  const path = join(cwd, ".cursor", "hooks.json");
  const before = readText(path);
  if (remove && before === null) return { path, what: "hooks", outcome: "absent", before, after: null };
  const doc = parseJsonObject(path, before, remove ? "remove the hooks" : "add the hooks");
  if (doc.hooks !== undefined && !isObject(doc.hooks))
    throw new Refused(`"hooks" in ${path} isn't an object; fix it or change the hooks by hand. Not changed.`);
  const all = (doc.hooks ?? {}) as Record<string, unknown>;
  let changed = false;
  if (remove) {
    for (const [event, list] of Object.entries(all)) {
      if (!Array.isArray(list)) continue;
      const rest = (list as unknown[]).filter((x) => !(isObject(x) && isInspaHookCommand(x.command)));
      if (rest.length === list.length) continue;
      changed = true;
      if (rest.length) all[event] = rest;
      else delete all[event];
    }
    if (changed && Object.keys(all).length === 0) delete doc.hooks;
    // A file left with only its version is empty: delete it.
    if (changed && Object.keys(doc).every((k) => k === "version")) return { path, what: "hooks", outcome: "removed", before, after: null };
    return jsonChange(path, "hooks", before, doc, changed, true);
  }
  const want = cursorHooks();
  const keep = new Set(want.map((h) => h.command));
  for (const [event, list] of Object.entries(all)) {
    if (!Array.isArray(list)) continue;
    const rest = (list as unknown[]).filter((x) => !(isObject(x) && isStaleHook(x.command, keep)));
    if (rest.length === list.length) continue;
    changed = true;
    if (rest.length) all[event] = rest;
    else delete all[event];
  }
  for (const h of want) {
    const list = all[h.event];
    if (list !== undefined && !Array.isArray(list))
      throw new Refused(`"hooks.${h.event}" in ${path} isn't an array; fix it or add the hooks by hand. Not changed.`);
    const entries = (list ?? []) as unknown[];
    if (entries.some((x) => isObject(x) && x.command === h.command)) continue;
    all[h.event] = [...entries, { command: h.command, ...(h.matcher ? { matcher: h.matcher } : {}) }];
    changed = true;
  }
  if (!changed) return jsonChange(path, "hooks", before, doc, false);
  const next: Record<string, unknown> = doc.version === undefined ? { version: 1, ...doc } : doc;
  next.hooks = all;
  return jsonChange(path, "hooks", before, next, true);
}

// ---------------------------------------------------------------------------------------------
// The plan per agent
// ---------------------------------------------------------------------------------------------

/** Which agents this folder already uses, by their config files (#1380: `--agent` with no name). */
export function detectAgents(cwd: string): AgentName[] {
  const has = (...names: string[]) => names.some((n) => existsSync(join(cwd, n)));
  const out: AgentName[] = [];
  if (has(".claude", ".mcp.json", "CLAUDE.md")) out.push("claude");
  if (has(".cursor", ".cursorrules")) out.push("cursor");
  if (has(".codex", "AGENTS.md")) out.push("codex");
  return out;
}

/**
 * Whether Inspa's Claude Code plugin is on for this folder: it brings the same server, hooks and skills, so writing them
 * too would run them twice. The nearest settings file that names it decides, as in Claude Code.
 */
export function claudePluginOn(cwd: string, home = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude")): boolean {
  for (const file of [join(cwd, ".claude", "settings.local.json"), join(cwd, ".claude", "settings.json"), join(home, "settings.json")]) {
    try {
      const { enabledPlugins } = JSON.parse(readFileSync(file, "utf8")) as { enabledPlugins?: unknown };
      if (!isObject(enabledPlugins)) continue;
      const said = Object.entries(enabledPlugins).filter(([name]) => name.startsWith("inspa@"));
      if (said.length) return said.some(([, on]) => on !== false);
    } catch {
      // Missing or not JSON: it says nothing.
    }
  }
  return false;
}

/** Every change `init --agent <agent>` would make in `cwd` (or, with `remove`, undo). Throws Refused. */
export function planAgent(cwd: string, agent: AgentName, opts: Pick<InitAgentOptions, "writeAgentsMd" | "remove"> = {}): FileChange[] {
  const remove = !!opts.remove;
  const file = (path: string, content: string, what: string) => (remove ? planRemoveFile(path, content, what) : planFile(path, content, what));
  if (agent === "claude") {
    const mcp = join(cwd, ".mcp.json");
    return [
      remove ? planRemoveMcpJson(mcp) : planMcpJson(mcp),
      file(join(cwd, ".claude", "skills", "inspa", "SKILL.md"), CLAUDE_SKILL, "Inspa skill"),
      claudeHooksChange(cwd, remove),
      ...HARNESS_SKILLS.map((s) => file(join(cwd, ".claude", "skills", s.name, "SKILL.md"), skillFile(s), "skill")),
    ];
  }
  if (agent === "cursor") {
    const mcp = join(cwd, ".cursor", "mcp.json");
    return [
      remove ? planRemoveMcpJson(mcp) : planMcpJson(mcp),
      file(join(cwd, ".cursor", "rules", "inspa.mdc"), CURSOR_RULE, "Inspa rule"),
      cursorHooksChange(cwd, remove),
      ...HARNESS_SKILLS.map((s) => file(join(cwd, ".cursor", "rules", `${s.name}.mdc`), cursorRuleFile(s), "rule")),
    ];
  }
  const agentsMd = join(cwd, "AGENTS.md");
  return [
    // Removing always looks for the AGENTS.md section; adding it stays opt-in (--write-agents-md).
    ...(remove ? [planRemoveAgentsMd(agentsMd)] : opts.writeAgentsMd ? [planAgentsMd(agentsMd)] : []),
    codexHooksChange(cwd, remove),
    ...HARNESS_SKILLS.map((s) => file(join(cwd, ".codex", "skills", s.name, "SKILL.md"), skillFile(s), "skill")),
  ];
}

// ---------------------------------------------------------------------------------------------
// Showing the plan
// ---------------------------------------------------------------------------------------------

/** New files are previewed up to this many lines; the rest is counted. */
const PREVIEW_LINES = 12;
const CONTEXT_LINES = 2;

const splitLines = (text: string) => text.replace(/\n$/, "").split("\n");

/**
 * A small diff of one planned change: a new or deleted file as `+` / `-` lines (capped), an
 * updated file as the one changed block with two lines of context either side.
 */
export function renderChange(cwd: string, c: FileChange): string {
  const rel = relative(cwd, c.path) || c.path;
  const verb = c.outcome === "created" ? "create" : c.outcome === "removed" ? "delete" : "update";
  const out = [`  ${verb} ${rel} (${c.what})`];
  const capped = (lines: string[], sign: string) => {
    for (const l of lines.slice(0, PREVIEW_LINES)) out.push(`    ${sign} ${l}`.trimEnd());
    if (lines.length > PREVIEW_LINES) out.push(`    ${sign} … ${lines.length - PREVIEW_LINES} more line${lines.length - PREVIEW_LINES === 1 ? "" : "s"}`);
  };
  if (c.before === null || c.before.trim() === "") capped(splitLines(c.after ?? ""), "+");
  else if (c.after === null) capped(splitLines(c.before), "-");
  else {
    const a = splitLines(c.before);
    const b = splitLines(c.after);
    let start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) start++;
    let endA = a.length;
    let endB = b.length;
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
      endA--;
      endB--;
    }
    const from = Math.max(0, start - CONTEXT_LINES);
    out.push(`    @@ line ${from + 1}`);
    for (const l of a.slice(from, start)) out.push(`      ${l}`.trimEnd());
    for (const l of a.slice(start, endA)) out.push(`    - ${l}`.trimEnd());
    for (const l of b.slice(start, endB)) out.push(`    + ${l}`.trimEnd());
    for (const l of a.slice(endA, endA + CONTEXT_LINES)) out.push(`      ${l}`.trimEnd());
  }
  return `${out.join("\n")}\n`;
}

function describe(cwd: string, c: FileChange): string {
  const rel = relative(cwd, c.path) || c.path;
  switch (c.outcome) {
    case "created":
      return `  - Created ${rel} (${c.what})\n`;
    case "updated":
      return `  - Updated ${rel} (${c.what})\n`;
    case "removed":
      return `  - Removed ${rel} (${c.what})\n`;
    case "unchanged":
      return `  - ${rel} already set up; nothing to change\n`;
    case "absent":
      return `  - ${rel} has no ${c.what} from Inspa; nothing to remove\n`;
    case "kept":
      return `  - ${rel} already has its own ${c.what}; left as is\n`;
  }
}

function apply(cwd: string, c: FileChange): void {
  if (c.after === null) {
    rmSync(c.path, { force: true });
    // Tidy the folders Inspa made, when they are now empty. Never above (or at) `cwd`.
    for (let dir = dirname(c.path); dir.startsWith(cwd) && dir !== cwd; dir = dirname(dir)) {
      try {
        if (!statSync(dir).isDirectory() || readdirSync(dir).length) break;
        rmdirSync(dir);
      } catch {
        break;
      }
    }
    return;
  }
  mkdirSync(dirname(c.path), { recursive: true });
  writeFileSync(c.path, c.after);
}

/**
 * Set up (or, with `remove`, take out) the agent(s) in `cwd`. Resolves with the exit code:
 * 0 done or nothing to do, 1 refused (malformed file, no agent detected, or not confirmed).
 * Writes only inside `cwd`, and only after the plan was shown and confirmed.
 */
export async function runInitAgent(io: CliIO, cwd: string, opts: InitAgentOptions): Promise<number> {
  let agents: AgentName[];
  if (opts.agent === "detect") {
    agents = detectAgents(cwd);
    if (!agents.length) {
      io.err(
        `inspa init: no coding agent found in ${cwd} (looked for .claude/, .mcp.json, CLAUDE.md, .cursor/, .cursorrules, .codex/, AGENTS.md).\n` +
          `Name one: inspa init --agent ${AGENTS.join("|")}\n`,
      );
      return 1;
    }
  } else agents = [opts.agent];

  const plans: Array<{ agent: AgentName; changes: FileChange[] }> = [];
  try {
    if (!opts.remove && agents.includes("claude") && claudePluginOn(cwd)) {
      agents = agents.filter((a) => a !== "claude");
      io.out("Inspa for claude: the Inspa plugin is on in Claude Code and covers this folder, so nothing was written.\n");
      if (planAgent(cwd, "claude", { remove: true }).some(isWrite))
        io.out("This folder also has files from an earlier `inspa init`, so Claude Code has Inspa twice. Take them out: inspa init --agent claude --remove\n");
    }
    for (const agent of agents) plans.push({ agent, changes: planAgent(cwd, agent, opts) });
  } catch (e) {
    if (e instanceof Refused) {
      io.err(`inspa init: ${e.message}\n`);
      return 1;
    }
    throw e;
  }

  const writes = plans.flatMap((p) => p.changes.filter(isWrite));
  if (writes.length) {
    for (const p of plans) {
      const mine = p.changes.filter(isWrite);
      if (mine.length) io.out(`Inspa for ${p.agent} would ${opts.remove ? "remove" : "write"}:\n${mine.map((c) => renderChange(cwd, c)).join("")}\n`);
    }
    const n = writes.length;
    const question = `${opts.remove ? "Remove Inspa from" : "Write"} ${n === 1 ? "this file" : `these ${n} files`}? [y/N] `;
    const ok = opts.yes ? true : opts.confirm ? await opts.confirm(question) : false;
    if (!ok) {
      io.err(
        opts.yes || opts.confirm
          ? "inspa init: nothing was changed.\n"
          : "inspa init: nothing was changed. This needs a yes: run it in a terminal to be asked, or pass --yes.\n",
      );
      return 1;
    }
    for (const c of writes) apply(cwd, c);
  }

  for (const p of plans) {
    if (p.changes.length) io.out(`Inspa for ${p.agent}:\n${p.changes.map((c) => describe(cwd, c)).join("")}`);
    io.out(opts.remove ? "" : next(p.agent, p.changes.length > 0, opts));
  }
  if (opts.remove)
    io.out("\nInspa's hooks, skills and MCP server are out of this folder. Anything in your home folder (~/.codex/config.toml) is yours to remove.\n");
  return 0;
}

function next(agent: AgentName, wrote: boolean, opts: InitAgentOptions): string {
  const rules = "House rules for every edit go in .inspa/rules.md (plain Markdown; commit it).\n";
  if (agent === "claude") return `\nNext: restart Claude Code in this folder, then ask it to call inspa.resolve_element.\n${rules}`;
  if (agent === "cursor") {
    return `\nNext: restart Cursor (or reload its MCP servers in Settings > MCP), then ask it to call inspa.resolve_element.\n${rules}`;
  }
  return (
    (wrote ? "\n" : "") +
    `Add this to ~/.codex/config.toml (Inspa doesn't edit files in your home folder):\n\n${codexToml()}\n` +
    `and turn Codex's hooks on there, so .codex/hooks.json runs:\n\n${CODEX_HOOKS_TOML}\n` +
    (opts.writeAgentsMd ? "" : "Pass --write-agents-md to also add Inspa guidance to this folder's AGENTS.md.\n") +
    `Next: restart Codex, then ask it to call inspa.resolve_element.\n${rules}`
  );
}
