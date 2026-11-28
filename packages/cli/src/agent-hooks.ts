/**
 * `inspa hook <event> --agent claude|cursor|codex` (#1380): the commands that
 * `inspa init --agent` wires into a coding agent's hooks (see the hook config writers in
 * init-agent.ts). The agent runs one before or after a tool call, with the call as JSON on
 * stdin; this module reads it, decides, and answers in that agent's protocol.
 *
 * Events:
 *   pre-edit    deny an edit to a file outside the project
 *   pre-shell   deny package installs and dev-server starts, stops and restarts
 *   format      format the edited file with the project's own formatter (Prettier or Biome)
 *   check       run the Design Check on the lines just changed and hand findings to the agent
 *   post-edit   format, then check (one process, for agents with a single after-edit event)
 *
 * It never fails an agent's run over its own trouble: unreadable input, a missing formatter or a
 * check that cannot run all mean "allow, say nothing" (exit 0).
 *
 * The protocols below are written from the vendors' hook documentation as known when this was
 * built, without network access to re-verify them. See https://inspa.app/docs/agents.html, "Not yet trialled".
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { HOUSE_RULES_FILE, isInside } from "@inspa/core";
import { CheckError, checkContents, findingLine, type CheckFinding } from "./check.js";
import { AGENTS, isAgentName, type AgentName } from "./init-agent.js";

export const HOOK_EVENTS = ["pre-edit", "pre-shell", "format", "check", "post-edit"] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number];

export const HOOK_HELP = `Usage: inspa hook <event> --agent claude|cursor|codex

Runs one of Inspa's agent hooks. You don't call this yourself: \`inspa init --agent\` writes it
into your coding agent's hook settings, and the agent runs it with the tool call as JSON on stdin.

Events:
  pre-edit    Deny an edit to a file outside the project
  pre-shell   Deny package installs and dev-server starts, stops and restarts
  format      Format the edited file with the project's formatter (Prettier or Biome)
  check       Design Check on the lines just changed; findings go back to the agent
  post-edit   format, then check

Options:
      --agent <name>  Which agent is calling: claude, cursor or codex (sets the answer's format)
  -h, --help          Show this help
`;

// ---------------------------------------------------------------------------------------------
// Reading what the agent sent
// ---------------------------------------------------------------------------------------------

/** What a hook needs from the agent's JSON, whichever agent sent it. */
export interface HookInput {
  /** Absolute project root: the folder the hooks were installed in. */
  root: string;
  /** Files the tool call writes, absolute. */
  files: string[];
  /** The shell command, for `pre-shell`. */
  command?: string;
  /** The text replaced and its replacement, when the agent says (Claude's Edit, Cursor's `edits`). */
  edits: Array<{ old: string; new: string }>;
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
const obj = (v: unknown): Record<string, unknown> => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** File names in a Codex `apply_patch` body: `*** Add File: x`, `*** Update File: x`, `*** Delete File: x`, `*** Move to: x`. */
export function patchFiles(patch: string): string[] {
  const out: string[] = [];
  for (const m of patch.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm)) out.push(m[1]!.trim());
  return out;
}

/**
 * Normalise the agent's JSON. Shapes read (all optional, unknown keys ignored):
 *  - Claude Code and Codex: `{ cwd, tool_name, tool_input: { file_path | path | notebook_path, command, old_string, new_string, edits: [{ old_string, new_string }] } }`.
 *    Codex's `apply_patch` puts the patch text in `tool_input.command` (or `.patch` / `.input`).
 *  - Cursor: `{ workspace_roots: [root], command }` for a shell call, `{ file_path, edits: [{ old_string, new_string }] }`
 *    for a file edit, and `{ tool_name, tool_input }` for the tool events.
 * The project root is `CLAUDE_PROJECT_DIR` / `CURSOR_PROJECT_DIR` when the agent sets one, else the
 * first workspace root, else the folder the hook runs in.
 */
export function readHookInput(payload: unknown, cwd: string, env: Readonly<Record<string, string | undefined>> = {}): HookInput {
  const p = obj(payload);
  const input = obj(p.tool_input);
  const roots = Array.isArray(p.workspace_roots) ? p.workspace_roots.filter((r): r is string => typeof r === "string" && !!r) : [];
  const root = resolve(str(env.CLAUDE_PROJECT_DIR) ?? str(env.CURSOR_PROJECT_DIR) ?? roots[0] ?? cwd);
  // Relative paths are relative to where the agent is working, which may be a subfolder.
  const base = str(p.cwd) ?? root;

  let command: string | undefined;
  const rawCommand = input.command ?? p.command;
  if (typeof rawCommand === "string") command = rawCommand;
  else if (Array.isArray(rawCommand)) command = rawCommand.filter((x) => typeof x === "string").join(" ");

  const names: string[] = [];
  for (const key of ["file_path", "path", "notebook_path"] as const) {
    const v = str(input[key]);
    if (v) names.push(v);
  }
  const top = str(p.file_path);
  if (top) names.push(top);
  for (const candidate of [command, str(input.patch), str(input.input)]) {
    if (candidate?.includes("*** Begin Patch")) names.push(...patchFiles(candidate));
  }
  const files = [...new Set(names.map((n) => resolve(base, n)))];

  const edits: HookInput["edits"] = [];
  const push = (e: unknown) => {
    const o = obj(e);
    if (typeof o.old_string === "string" && typeof o.new_string === "string") edits.push({ old: o.old_string, new: o.new_string });
  };
  push(input);
  for (const list of [input.edits, p.edits]) if (Array.isArray(list)) list.forEach(push);

  return { root, files, edits, ...(command !== undefined && !command.includes("*** Begin Patch") ? { command } : {}) };
}

// ---------------------------------------------------------------------------------------------
// pre-edit: stay inside the project
// ---------------------------------------------------------------------------------------------

/** The reason to deny an edit, or undefined to allow it: every file must be inside the project. */
export function guardPaths(root: string, files: readonly string[]): string | undefined {
  const outside = files.filter((f) => !isInside(root, f));
  if (!outside.length) return undefined;
  return `${outside.join(", ")} ${outside.length === 1 ? "is" : "are"} outside the project (${root}). Edit files inside it only.`;
}

// ---------------------------------------------------------------------------------------------
// pre-shell: no installs, no dev-server restarts
// ---------------------------------------------------------------------------------------------

const INSTALL_REASON =
  "Inspa's hooks do not let an agent install or remove packages: a dependency change is the team's call. Use what the project already has, or say which package you would add and why.";
const SERVER_REASON =
  "Inspa's hooks do not let an agent start, stop or restart the dev server: it is already running and hot-reloads your edits. Leave it as it is.";

/** Words that only wrap the real command. */
const WRAPPERS = new Set(["sudo", "env", "time", "nohup", "exec", "command", "xargs", "npx", "bunx", "pnpx"]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "fish"]);
const PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);
const NODE_INSTALL = new Set(["i", "install", "ci", "add", "update", "upgrade", "up", "uninstall", "remove", "rm", "un", "link", "dedupe"]);
const DEV_SCRIPTS = new Set(["dev", "start", "serve", "preview"]);
/** Package-manager flags that take a value, so the word after them is not the verb. */
const VALUE_FLAGS = new Set(["--prefix", "-C", "--dir", "--cwd", "--filter", "-F", "-w", "--workspace"]);
/** `<tool> <verb>` pairs that install something. */
const OTHER_INSTALLS: Record<string, Set<string>> = {
  pip: new Set(["install", "uninstall"]),
  pip3: new Set(["install", "uninstall"]),
  uv: new Set(["add", "remove", "sync"]),
  poetry: new Set(["add", "remove", "install"]),
  brew: new Set(["install", "uninstall", "upgrade"]),
  apt: new Set(["install", "remove"]),
  "apt-get": new Set(["install", "remove"]),
  gem: new Set(["install", "uninstall"]),
  cargo: new Set(["install", "add", "remove"]),
  go: new Set(["install", "get"]),
  composer: new Set(["require", "install", "remove"]),
};
const KILLERS = new Set(["kill", "pkill", "killall"]);
/** Dev servers by their own binary: `vite`, `next dev`… (`vite build` and `next build` are fine). */
const SERVER_BINARIES: Record<string, (args: string[]) => boolean> = {
  vite: (args) => !["build", "optimize"].includes(args[0] ?? ""),
  next: (args) => ["dev", "start"].includes(args[0] ?? ""),
  astro: (args) => ["dev", "preview"].includes(args[0] ?? ""),
  remix: (args) => args[0] === "dev",
  nuxt: (args) => ["dev", "preview"].includes(args[0] ?? ""),
  "webpack-dev-server": () => true,
  webpack: (args) => args[0] === "serve",
  "react-scripts": (args) => args[0] === "start",
  parcel: (args) => args[0] !== "build",
};

export type CommandVerdict = { deny: false } | { deny: true; kind: "install" | "dev-server"; reason: string };

/**
 * Split a shell command into its simple commands, each a list of words. Quotes group a word and
 * are removed; `&&`, `||`, `;`, `|`, `&`, newlines, `$(` and backticks start a new command, except
 * inside quotes (so a commit message that mentions "npm install" is one word, not a command).
 */
export function splitCommand(command: string): string[][] {
  const commands: string[][] = [];
  let words: string[] = [];
  let word = "";
  let inWord = false;
  let quote: string | null = null;
  const endWord = () => {
    if (inWord) words.push(word);
    word = "";
    inWord = false;
  };
  const endCommand = () => {
    endWord();
    if (words.length) commands.push(words);
    words = [];
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (quote) {
      if (c === quote) quote = null;
      else if (c === "\\" && quote === '"' && i + 1 < command.length) word += command[++i];
      else word += c;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      inWord = true;
    } else if (c === "\\" && i + 1 < command.length) {
      word += command[++i];
      inWord = true;
    } else if (c === "$" && command[i + 1] === "(") {
      endCommand();
      i++;
    } else if (";|&\n`(){}".includes(c)) {
      // `2>&1` and `>&2` are redirections, not a new command.
      if (c === "&" && command[i - 1] === ">") {
        word += c;
        continue;
      }
      endCommand();
    } else if (/\s/.test(c)) endWord();
    else {
      word += c;
      inWord = true;
    }
  }
  endCommand();
  return commands;
}

/** Arguments without flags (and without the values of flags that take one). */
function plainArgs(words: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (!w.startsWith("-")) out.push(w);
    else if (VALUE_FLAGS.has(w)) i++;
  }
  return out;
}

const HELP_FLAGS = ["--help", "-h", "--version", "-v", "-V"];

/**
 * Decide on a shell command. Denied: package installs and removals (npm, pnpm, yarn, bun, pip,
 * brew, …), and starting, stopping or restarting a dev server (`npm run dev`, `vite`, `next dev`,
 * `kill`, `pkill`, …). Builds, tests, linters, git and everything else are allowed. Each part of
 * a `&&`, `||`, `;`, `|` or `&` chain is judged on its own, and so is the script of `sh -c "…"`
 * and `eval`. Pure. It is a guardrail for a cooperative agent, not a sandbox.
 */
export function guardCommand(command: string, depth = 0): CommandVerdict {
  for (const all of splitCommand(command)) {
    // Drop leading `VAR=value` assignments and wrapper words (with the wrapper's own flags).
    let i = 0;
    let wrapped = false;
    while (i < all.length) {
      const w = all[i]!;
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) i++;
      else if (WRAPPERS.has(w)) {
        wrapped = true;
        i++;
      } else if (wrapped && w.startsWith("-")) i++;
      else break;
    }
    const [cmd, ...rest] = all.slice(i);
    if (!cmd) continue;
    const name = cmd.split("/").pop()!;
    const args = plainArgs(rest);
    const verb = args[0] ?? "";

    // `bash -c "npm install"`, `eval "npm run dev"`: judge the script they run.
    if (depth < 3) {
      const script = SHELLS.has(name) && rest.includes("-c") ? rest[rest.indexOf("-c") + 1] : name === "eval" ? rest.join(" ") : undefined;
      if (script) {
        const inner = guardCommand(script, depth + 1);
        if (inner.deny) return inner;
        continue;
      }
    }
    if (PACKAGE_MANAGERS.has(name)) {
      if (NODE_INSTALL.has(verb) || (name === "yarn" && !verb)) return { deny: true, kind: "install", reason: INSTALL_REASON };
      const script = verb === "run" || verb === "run-script" ? (args[1] ?? "") : verb;
      if (DEV_SCRIPTS.has(script) || /^(dev|start|serve)[:-]/.test(script)) return { deny: true, kind: "dev-server", reason: SERVER_REASON };
      // `pnpm exec vite`, `yarn dlx vite`, `npm exec vite`: judge what they run.
      if (["exec", "dlx", "x"].includes(verb) && args[1] && SERVER_BINARIES[args[1]]?.(args.slice(2))) {
        return { deny: true, kind: "dev-server", reason: SERVER_REASON };
      }
      continue;
    }
    if (OTHER_INSTALLS[name]?.has(verb) || (name === "uv" && verb === "pip" && args[1] === "install")) {
      return { deny: true, kind: "install", reason: INSTALL_REASON };
    }
    if (KILLERS.has(name)) return { deny: true, kind: "dev-server", reason: SERVER_REASON };
    // `vite --version` and `next --help` start nothing.
    if (SERVER_BINARIES[name]?.(args) && !rest.some((w) => HELP_FLAGS.includes(w))) return { deny: true, kind: "dev-server", reason: SERVER_REASON };
  }
  return { deny: false };
}

// ---------------------------------------------------------------------------------------------
// format: the project's own formatter
// ---------------------------------------------------------------------------------------------

export interface Formatter {
  name: "prettier" | "biome";
  /** Absolute path of the project's own binary (`node_modules/.bin/…`). */
  bin: string;
  /** Arguments that format one file in place. */
  args: (file: string) => string[];
}

const PRETTIER_CONFIGS = [".prettierrc", ".prettierrc.json", ".prettierrc.yml", ".prettierrc.yaml", ".prettierrc.js", ".prettierrc.cjs", ".prettierrc.mjs", ".prettierrc.toml", "prettier.config.js", "prettier.config.cjs", "prettier.config.mjs", "prettier.config.ts"];
const BIOME_CONFIGS = ["biome.json", "biome.jsonc"];

function packageUses(dir: string, name: string): boolean {
  try {
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Record<string, unknown>;
    if (name === "prettier" && pkg.prettier !== undefined) return true;
    return [pkg.dependencies, pkg.devDependencies].some((d) => d !== null && typeof d === "object" && name in (d as object));
  } catch {
    return false;
  }
}

/**
 * The formatter this project uses, or undefined. A formatter counts only when the project says
 * so (a config file, or the package in `package.json`) AND its binary is already installed, in
 * `root` or a folder above it (a monorepo). Nothing is ever downloaded. Biome wins over Prettier
 * when a project has both configured.
 */
export function detectFormatter(root: string): Formatter | undefined {
  const dirs: string[] = [];
  for (let dir = resolve(root), i = 0; i < 6; i++) {
    dirs.push(dir);
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  const find = (name: "prettier" | "biome", pkg: string, configs: string[]): string | undefined => {
    const wanted = dirs.some((d) => configs.some((c) => existsSync(join(d, c))) || packageUses(d, pkg));
    if (!wanted) return undefined;
    const exe = process.platform === "win32" ? `${name}.cmd` : name;
    return dirs.map((d) => join(d, "node_modules", ".bin", exe)).find((b) => existsSync(b));
  };
  const biome = find("biome", "@biomejs/biome", BIOME_CONFIGS);
  if (biome) return { name: "biome", bin: biome, args: (file) => ["format", "--write", file] };
  const prettier = find("prettier", "prettier", PRETTIER_CONFIGS);
  if (prettier) return { name: "prettier", bin: prettier, args: (file) => ["--write", "--ignore-unknown", "--log-level", "warn", file] };
  return undefined;
}

/** Format `file` in place with the project's formatter. Returns its name, or undefined when there is none or it failed. */
export function formatFile(root: string, file: string): string | undefined {
  const formatter = detectFormatter(root);
  if (!formatter || !existsSync(file)) return undefined;
  const r = spawnSync(formatter.bin, formatter.args(file), {
    cwd: root,
    encoding: "utf8",
    timeout: 20_000,
    windowsHide: true,
    shell: process.platform === "win32",
  });
  return r.status === 0 ? formatter.name : undefined;
}

// ---------------------------------------------------------------------------------------------
// check: the Design Check on the lines just changed
// ---------------------------------------------------------------------------------------------

const CHECKED = /\.(tsx?|jsx|css)$/;

/** The file at HEAD, or undefined when it is new, untracked or this is not a git work tree. */
function headContents(root: string, rel: string): string | undefined {
  const r = spawnSync("git", ["show", `HEAD:./${rel}`], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  return r.status === 0 ? r.stdout : undefined;
}

/**
 * The file as it was before this edit: the edit undone on `current` (each replacement put back),
 * when the agent said what it replaced and every replacement is still there to find. Undefined
 * when that can't be done; the caller then compares with the last commit.
 */
export function undoEdits(current: string, edits: HookInput["edits"]): string | undefined {
  if (!edits.length) return undefined;
  let text = current;
  for (const e of [...edits].reverse()) {
    if (!e.new || e.old === e.new) return undefined;
    const at = text.indexOf(e.new);
    if (at < 0) return undefined;
    text = text.slice(0, at) + e.old + text.slice(at + e.new.length);
  }
  return text;
}

export interface EditedCheck {
  findings: CheckFinding[];
  /** The house rules' text, when the project has `.inspa/rules.md`. */
  rulesText?: string;
}

/**
 * Design Check on the lines an edit just changed in `files` (absolute paths inside `root`).
 * `baselines` holds, per root-relative path, the file as it was before the edit; a file without
 * one is compared with the last commit (a new file: every line counts as changed).
 */
export function checkEdited(root: string, files: readonly string[], baselines: Readonly<Record<string, string>> = {}): EditedCheck {
  const before: Record<string, string> = {};
  const after: Record<string, string> = {};
  for (const abs of files) {
    if (!isInside(root, abs) || !CHECKED.test(abs) || !existsSync(abs)) continue;
    const rel = relative(root, abs).split(sep).join("/");
    after[rel] = readFileSync(abs, "utf8");
    const was = baselines[rel] ?? headContents(root, rel);
    if (was !== undefined) before[rel] = was;
  }
  if (!Object.keys(after).length) return { findings: [] };
  const checked = checkContents(root, { before, after });
  return { findings: checked.findings, ...(checked.rulesText ? { rulesText: checked.rulesText } : {}) };
}

/** What the agent is told when the check finds something. */
export function findingsMessage(check: EditedCheck): string {
  const n = check.findings.length;
  const lines = [
    `Inspa Design Check: ${n} finding${n === 1 ? "" : "s"} on the lines you just changed. Fix ${n === 1 ? "it" : "them"} before you finish:`,
    ...check.findings.map((f) => `- ${findingLine(f)}`),
    "Use the project's design tokens and shared components. If a value is right as written, leave it and say why in your summary" +
      ` (the team can allow it with a line like "- Allow \`1px\`" in ${HOUSE_RULES_FILE}).`,
  ];
  if (check.rulesText) lines.push("", `House rules (${HOUSE_RULES_FILE}):`, check.rulesText);
  return lines.join("\n");
}

// ---------------------------------------------------------------------------------------------
// Answering in the agent's protocol
// ---------------------------------------------------------------------------------------------

export interface HookAnswer {
  code: number;
  stdout: string;
  stderr: string;
}

const SILENT: HookAnswer = { code: 0, stdout: "", stderr: "" };

/**
 * Deny a tool call before it runs.
 *  - Claude Code, Codex: exit code 2, the reason on stderr (the agent reads it and does not run the call).
 *  - Cursor: exit code 0 and JSON on stdout. `beforeShellExecution` reads `permission` with
 *    `user_message` / `agent_message`; `preToolUse` reads `decision` with `reason`. Both are sent,
 *    so one answer fits either event.
 */
export function denyAnswer(agent: AgentName, reason: string): HookAnswer {
  if (agent === "cursor") {
    return { code: 0, stdout: `${JSON.stringify({ permission: "deny", decision: "deny", reason, user_message: reason, agent_message: reason })}\n`, stderr: "" };
  }
  return { code: 2, stdout: "", stderr: `${reason}\n` };
}

/** Let a tool call through. Cursor's before events get an explicit allow; the others need no output. */
export function allowAnswer(agent: AgentName): HookAnswer {
  if (agent === "cursor") return { code: 0, stdout: `${JSON.stringify({ permission: "allow", decision: "allow" })}\n`, stderr: "" };
  return SILENT;
}

/**
 * Hand a message to the agent after a tool call ran.
 *  - Claude Code, Codex: exit code 2, the message on stderr (PostToolUse shows it to the model).
 *  - Cursor: exit code 0 and `{ "additional_context": "…" }` on stdout (`postToolUse`).
 */
export function feedbackAnswer(agent: AgentName, message: string): HookAnswer {
  if (agent === "cursor") return { code: 0, stdout: `${JSON.stringify({ additional_context: message })}\n`, stderr: "" };
  return { code: 2, stdout: "", stderr: `${message}\n` };
}

// ---------------------------------------------------------------------------------------------
// Running one hook
// ---------------------------------------------------------------------------------------------

export interface HookDeps {
  env?: Readonly<Record<string, string | undefined>>;
  /** Formats one file in place; tests inject a fake. Default: the project's formatter. */
  format?: (root: string, file: string) => string | undefined;
}

/** Decide one hook event for `payload` (the agent's parsed JSON). Never throws. */
export function decideHook(event: HookEvent, agent: AgentName, payload: unknown, cwd: string, deps: HookDeps = {}): HookAnswer {
  try {
    const input = readHookInput(payload, cwd, deps.env ?? {});
    if (event === "pre-edit") {
      const reason = guardPaths(input.root, input.files);
      return reason ? denyAnswer(agent, reason) : allowAnswer(agent);
    }
    if (event === "pre-shell") {
      const verdict = input.command ? guardCommand(input.command) : { deny: false as const };
      return verdict.deny ? denyAnswer(agent, verdict.reason) : allowAnswer(agent);
    }
    const inside = input.files.filter((f) => isInside(input.root, f) && existsSync(f));
    // The edit is undone on the file as the agent left it, before the formatter moves anything.
    const baselines: Record<string, string> = {};
    if (event !== "format" && inside.length === 1) {
      const was = undoEdits(readFileSync(inside[0]!, "utf8"), input.edits);
      if (was !== undefined) baselines[relative(input.root, inside[0]!).split(sep).join("/")] = was;
    }
    if (event === "check") {
      const check = checkEdited(input.root, inside, baselines);
      return check.findings.length ? feedbackAnswer(agent, findingsMessage(check)) : SILENT;
    }
    // post-edit: judge the file as the agent wrote it, then format it, then report with the line
    // numbers the agent will see. Formatting may move lines the agent never touched; a finding
    // only counts when the check already had it before the formatter ran.
    let wrote: EditedCheck | undefined;
    if (event === "post-edit") {
      try {
        wrote = checkEdited(input.root, inside, baselines);
      } catch {
        wrote = undefined; // the check can't run (no git, a broken token file): still format
      }
    }
    for (const f of inside) (deps.format ?? formatFile)(input.root, f);
    if (!wrote?.findings.length) return SILENT;
    const left = new Map<string, number>();
    const key = (f: CheckFinding) => `${f.file}\n${f.kind}\n${f.value}`;
    for (const f of wrote.findings) left.set(key(f), (left.get(key(f)) ?? 0) + 1);
    const check = checkEdited(input.root, inside, baselines);
    check.findings = check.findings.filter((f) => {
      const n = left.get(key(f)) ?? 0;
      if (n > 0) left.set(key(f), n - 1);
      return n > 0;
    });
    return check.findings.length ? feedbackAnswer(agent, findingsMessage(check)) : SILENT;
  } catch (e) {
    // Fail open: a broken token file or an odd payload must not stop the agent's work.
    const why = e instanceof CheckError ? e.message : (e as Error).message;
    return { code: 0, stdout: "", stderr: `inspa hook ${event}: skipped (${why})\n` };
  }
}

/** Read all of stdin as text ("" when stdin is a terminal). */
async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return "";
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer));
  return Buffer.concat(chunks).toString("utf8");
}

export interface HookOptions {
  help: boolean;
  event?: HookEvent;
  agent?: AgentName;
}

export class HookUsageError extends Error {}

/** Parse the arguments after `hook`. Throws HookUsageError on bad input. */
export function parseHookArgs(argv: readonly string[]): HookOptions {
  const opts: HookOptions = { help: false };
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i]!;
    const eq = raw.indexOf("=");
    const name = raw.startsWith("--") && eq > 0 ? raw.slice(0, eq) : raw;
    switch (name) {
      case "-h":
      case "--help":
        opts.help = true;
        break;
      case "--agent": {
        const agent = eq > 0 ? raw.slice(eq + 1) : argv[++i];
        if (!agent || !isAgentName(agent)) throw new HookUsageError(`--agent must be one of ${AGENTS.join(", ")}${agent ? ` (got "${agent}")` : ""}`);
        opts.agent = agent;
        break;
      }
      default:
        if (name.startsWith("-") || opts.event) throw new HookUsageError(`unexpected argument ${raw}`);
        if (!(HOOK_EVENTS as readonly string[]).includes(name)) throw new HookUsageError(`the event must be one of ${HOOK_EVENTS.join(", ")} (got "${name}")`);
        opts.event = name as HookEvent;
    }
  }
  if (opts.help) return opts;
  if (!opts.event) throw new HookUsageError(`the event must be one of ${HOOK_EVENTS.join(", ")}`);
  if (!opts.agent) throw new HookUsageError(`--agent must be one of ${AGENTS.join(", ")}`);
  return opts;
}

/** `inspa hook ...`: resolves with the exit code. `stdin` is the agent's JSON (tests pass it in). */
export async function runHook(
  argv: readonly string[],
  io: { out: (t: string) => void; err: (t: string) => void },
  cwd: string,
  deps: HookDeps & { stdin?: string } = {},
): Promise<number> {
  let opts: HookOptions;
  try {
    opts = parseHookArgs(argv);
  } catch (e) {
    if (e instanceof HookUsageError) {
      io.err(`inspa hook: ${e.message}\n\n${HOOK_HELP}`);
      return 1;
    }
    throw e;
  }
  if (opts.help) {
    io.out(HOOK_HELP);
    return 0;
  }
  const event = opts.event!;
  const agent = opts.agent!;
  const text = deps.stdin ?? (await readStdin());
  let payload: unknown = {};
  try {
    if (text.trim()) payload = JSON.parse(text);
  } catch {
    io.err(`inspa hook ${event}: skipped (the agent's input was not JSON)\n`);
    return 0;
  }
  const answer = decideHook(event, agent, payload, isAbsolute(cwd) ? cwd : resolve(cwd), { ...deps, env: deps.env ?? process.env });
  if (answer.stdout) io.out(answer.stdout);
  if (answer.stderr) io.err(answer.stderr);
  return answer.code;
}
