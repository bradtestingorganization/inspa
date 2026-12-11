/**
 * try-agent: a one-command manual trial of an agent adapter on a throwaway
 * copy of the demo app (`examples/ledgerly`). Used to check the real Claude
 * adapter by hand; CI runs it with the FakeAgent. It never edits the real demo.
 *
 * Steps: copy the demo to a temp dir → `git init` + commit → run the adapter on
 * one element → print streamed events and the resulting `git diff` → delete the
 * temp dir (unless `keep`).
 */
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getAgent } from "./agent/index.js";
import type { AgentAdapter, AgentEvent, EditContext, EditResult } from "./agent/types.js";
import { buildContext, toEditContext } from "./context.js";
import { resolveInside } from "@inspa/agents";

/** `product/examples/ledgerly`, resolved from `packages/core/{src,dist}/`. */
export const DEFAULT_DEMO_DIR = fileURLToPath(new URL("../../../examples/ledgerly", import.meta.url));
/** The element tried when no `--file` is given. */
export const DEFAULT_FILE = "src/billing/InvoiceTable.tsx";
/** Never copied into the temp project. */
const SKIP_DIRS = new Set(["node_modules", "dist", ".inspa", ".git"]);

export interface TryAgentOptions {
  prompt: string;
  /** Target file, relative to the demo root. Default `DEFAULT_FILE`. */
  file?: string;
  /** 1-based target line. Default: the first line that starts with a JSX tag. */
  line?: number;
  /** Adapter name (`claude` | `fake`). Default: `INSPA_AGENT`, then `claude`. */
  agentName?: string;
  /** Inject an adapter directly (tests). Overrides `agentName`. */
  agent?: AgentAdapter;
  /** Keep the temp copy instead of deleting it. */
  keep?: boolean;
  /** The project to copy. Default `DEFAULT_DEMO_DIR`. */
  demoDir?: string;
  /** Output sink (default `console.log`). */
  log?: (line: string) => void;
}

export interface TryAgentResult {
  /** The temp copy (already deleted unless `keep`). */
  dir: string;
  agent: string;
  context: EditContext;
  result: EditResult;
  /** `git diff` of the temp copy after the run. */
  diff: string;
}

/** 1-based number of the first line that starts with a JSX opening tag. */
export function firstJsxLine(source: string): number {
  const lines = source.split(/\r?\n/);
  const i = lines.findIndex((l) => /^\s*<[A-Za-z]/.test(l));
  if (i < 0) throw new Error("No line starting with a JSX tag found; pass --line");
  return i + 1;
}

/**
 * The element context from the context builder (#7): target, surrounding
 * source, enclosing component and the project's design tokens.
 */
export async function buildTrialContext(cwd: string, file: string, line?: number): Promise<EditContext> {
  const { abs, rel } = resolveInside(cwd, file);
  const source = await readFile(abs, "utf8");
  const lines = source.split(/\r?\n/);
  const target = line ?? firstJsxLine(source);
  if (!Number.isInteger(target) || target < 1 || target > lines.length) {
    throw new Error(`--line ${target} is outside ${rel} (1-${lines.length})`);
  }
  const ctx = buildContext({ root: cwd, src: `${rel}:${target}` });
  const edit = toEditContext(ctx);
  if (!edit.target.component && ctx.componentSource) edit.target.component = ctx.componentSource.name;
  return edit;
}

function git(cwd: string, args: string[]): string {
  return execFileSync(
    "git",
    ["-c", "user.name=Inspa try-agent", "-c", "user.email=try-agent@inspa.invalid", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...args],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 },
  );
}

/** One line per streamed agent event, e.g. `[tool] Edit src/App.tsx`. */
export function formatEvent(e: AgentEvent): string {
  return `[${e.type}] ${e.message}`;
}

/** Fix-it hint for a failed Claude run (SDK missing, not signed in). */
export function claudeHint(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  const lines = [`Claude run failed: ${msg}`, "", "To fix:"];
  lines.push("  1. Sign in to Claude Code (once):    run `claude` and sign in (or set ANTHROPIC_API_KEY)");
  lines.push("  2. If the SDK failed to load:        npm ci   (in the Inspa folder; it ships with Inspa)");
  lines.push("  Or try offline with the fake agent:  INSPA_AGENT=fake npm run try-agent -w packages/core -- --prompt \"...\"");
  return lines.join("\n");
}

export async function tryAgent(opts: TryAgentOptions): Promise<TryAgentResult> {
  const log = opts.log ?? ((l: string) => console.log(l));
  if (!opts.prompt?.trim()) throw new Error("--prompt is required");
  const agent = opts.agent ?? getAgent(opts.agentName ?? process.env.INSPA_AGENT);
  const demoDir = opts.demoDir ?? DEFAULT_DEMO_DIR;
  const dir = await mkdtemp(join(tmpdir(), "inspa-try-"));
  try {
    await cp(demoDir, dir, { recursive: true, filter: (src) => !SKIP_DIRS.has(basename(src)) });
    git(dir, ["init", "-q"]);
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "demo before agent"]);

    const context = await buildTrialContext(dir, opts.file ?? DEFAULT_FILE, opts.line);
    log(`Copied ${demoDir} → ${dir}`);
    log(`Agent: ${agent.name}`);
    log(`Target: ${context.target.component ? `<${context.target.component}> ` : ""}${context.target.file}:${context.target.line}`);
    log(`Prompt: ${opts.prompt}`);
    log("");

    const result = await agent.run({ prompt: opts.prompt, context }, { cwd: dir, onEvent: (e) => log(formatEvent(e)) });
    git(dir, ["add", "-A"]);
    const diff = git(dir, ["diff", "--cached"]);

    log("");
    log(`Summary: ${result.summary}`);
    log(`Changed files: ${result.changedFiles.join(", ") || "(none)"}`);
    log("");
    log(diff.trim() ? diff.trimEnd() : "(no diff: the agent changed nothing)");
    log("");
    log(opts.keep ? `Kept the temp copy: ${dir}` : "Deleted the temp copy (pass --keep to inspect it).");
    return { dir, agent: agent.name, context, result, diff };
  } finally {
    if (!opts.keep) await rm(dir, { recursive: true, force: true });
  }
}
