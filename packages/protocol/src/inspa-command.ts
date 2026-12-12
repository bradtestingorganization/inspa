/**
 * The one place that decides how a line inspa prints names the inspa command (ON-7).
 *
 * P-03 (npm vs the desktop shim, #1397) is the founder's call. Whichever wins, `inspa` ends up on
 * PATH, so {@link INSPA_PUBLISHED_COMMAND} is the single switch: change it here (say to the npx form
 * once the CLI is on npm and that is the form we want to print). Lines built with these helpers
 * follow; a few published-form lines still spell `inspa` literally (the overlay's runtime-source
 * hints, core's source-resolve, cli's hand-off, starter README, no-project-hosting and share help,
 * the skill text): move them onto `inspaCommand` when P-03 changes the form.
 *
 * Two kinds of line use it:
 *  - Lines read on another machine (a PR comment, a hand-off folder, a starter README, the
 *    overlay in the browser) use {@link inspaCommand} with no launcher: the published form.
 *  - Lines read on this machine (terminal output, MCP tool messages, `.mcp.json`, agent hooks)
 *    use the launcher `@inspa/core` resolves (`resolveInspaLauncher`): `inspa` when it is on
 *    PATH, else this Node and the running CLI's own `bin/inspa.js`, which works before anything
 *    is published.
 *
 * Pure: no Node APIs, so the editor and the overlay can import it.
 */

/** P-03's switch: the command a person types once inspa is installed (shim or npm). */
export const INSPA_PUBLISHED_COMMAND = "inspa";

/** How the inspa command is reached on a machine. */
export type InspaLauncher =
  /** `inspa` is on PATH (the desktop shim, or a global npm install). */
  | { kind: "path" }
  /** Nothing on PATH: run this Node with the CLI's `bin/inspa.js`. Both paths absolute. */
  | { kind: "node"; node: string; bin: string };

export const PUBLISHED_LAUNCHER: InspaLauncher = { kind: "path" };

/** The command as `{ command, args }`, for config files that take them apart (`.mcp.json`). */
export function inspaCommandParts(sub: string | readonly string[] = [], launcher: InspaLauncher = PUBLISHED_LAUNCHER): { command: string; args: string[] } {
  const rest = typeof sub === "string" ? sub.split(/\s+/).filter(Boolean) : [...sub];
  if (launcher.kind === "node") return { command: launcher.node, args: [launcher.bin, ...rest] };
  const [command, ...pre] = INSPA_PUBLISHED_COMMAND.split(/\s+/);
  return { command: command!, args: [...pre, ...rest] };
}

/** Quote a word for a POSIX shell (and cmd.exe, for paths with spaces) only when it needs it. */
export function shellWord(word: string): string {
  return /^[\w@%+=:,./\\-]+$/.test(word) ? word : `"${word.replace(/(["\\$`])/g, "\\$1")}"`;
}

/**
 * The command line that runs inspa (with `sub`, e.g. `"mcp"` or `"check --base HEAD"`), ready to
 * paste into a terminal. No launcher: the published form (`inspa mcp`).
 */
export function inspaCommand(sub?: string, launcher: InspaLauncher = PUBLISHED_LAUNCHER): string {
  const { command, args } = inspaCommandParts(sub ?? [], launcher);
  return [command, ...args].map(shellWord).join(" ");
}
