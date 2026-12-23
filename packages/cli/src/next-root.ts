import { existsSync } from "node:fs";
import path from "node:path";

/** For a folder inside a design's worktree: the user's project, and the top of its repository (in a monorepo the packages can be there). */
export function designHome(dir: string): { project: string; top: string } | undefined {
  const at = path.resolve(dir).split(path.sep);
  const i = at.findIndex((part, n) => part === ".inspa" && at[n + 1] === "worktrees");
  if (i < 0) return undefined;
  const project = at.slice(0, i).join(path.sep);
  let top = project;
  while (!existsSync(path.join(top, ".git"))) {
    const up = path.dirname(top);
    if (up === top) return { project, top: project };
    top = up;
  }
  return { project, top };
}

/**
 * A design has no packages of its own: Node finds the project's by walking up. Next.js on Turbopack looks no higher than
 * the worktree's own folder, and answers every page with an error, unless it is told that the project is the root.
 *
 * shortcut: an app whose next.config sets `turbopack.root` itself keeps its own; read the config if one turns up.
 */
export function nextRootEnv(dir: string): Record<string, string> {
  const home = designHome(dir);
  return home ? { NEXT_PRIVATE_OUTPUT_TRACE_ROOT: home.top } : {};
}

/** What `next dev` takes for "a coding agent runs me" (its detect-agent). It then writes AGENTS.md and CLAUDE.md into the app. */
const AGENT_MARKS = [
  "AI_AGENT",
  "ANTIGRAVITY_AGENT",
  "AUGMENT_AGENT",
  "CLAUDECODE",
  "CLAUDE_CODE",
  "CODEX_CI",
  "CODEX_SANDBOX",
  "CODEX_THREAD_ID",
  "COPILOT_ALLOW_ALL",
  "CURSOR_AGENT",
  "CURSOR_EXTENSION_HOST_ROLE",
  "CURSOR_TRACE_ID",
  "GEMINI_CLI",
  "OPENCODE_CLIENT",
  "REPL_ID",
];

/** What a dev server Inspa starts in `dir` gets on top of `env`: its package root, and no sign of the agent Inspa was opened from. */
export function nextEnv(dir: string, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return { ...Object.fromEntries(AGENT_MARKS.filter((name) => env[name]).map((name) => [name, ""])), ...nextRootEnv(dir) };
}
