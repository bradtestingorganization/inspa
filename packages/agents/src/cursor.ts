/**
 * CursorAgent (#597): drives Cursor's headless CLI on the user's own Cursor plan
 * (`cursor-agent login`, or `CURSOR_API_KEY`). No key lives in this repo, and the CLI is
 * not bundled: the designer installs it from https://cursor.com/cli.
 *
 * Transport: `cursor-agent -p --output-format stream-json --force --trust --sandbox enabled
 * --workspace <cwd> [--model <id>] <prompt>`, run in `cwd` (flags per Cursor's CLI docs,
 * cursor.com/docs/cli/reference/parameters). Newer installs name the binary `agent`; it is
 * tried when `cursor-agent` is missing, and `INSPA_CURSOR_BIN` overrides both. The CLI
 * prints NDJSON (`system`, `user`, `assistant`, `tool_call` started/completed, `result`),
 * read here into the same progress events and `EditResult` as the other adapters.
 *
 * Same contract as `ClaudeAgent`: the same prompt (`buildClaudePrompt`), the headline via
 * `splitHeadline`, a `maxTurns` guard (tool calls), a timeout that kills the child, and
 * planning (`--mode ask`, read-only, no `--force`) that returns the same JSON directions
 * answer for `parsePlan`.
 *
 * Confinement: Cursor has no per-tool permission callback, so the run uses Cursor's own
 * sandbox (`--sandbox enabled`) with the workspace set to `cwd`. On top of that every file
 * write the CLI reports is checked against `cwd` (a write outside it kills the run), and the
 * changed files are the git snapshot diff `runEdit` uses (`snapshotTree`/`diffSnapshots`)
 * plus the writes the CLI reported, so edits made any other way still show up.
 *
 * Guest runs (#240, guest-sandbox.ts) are refused before they start, on every platform (`SandboxUnavailable`):
 * the CLI reports a tool call as it starts it, so a guest's shell or read of `.env` has already run when Inspa
 * hears of it. The pieces for a later guest mode stay, unit-tested: `cursorEnv(env, "guest")` (`guestEnv`, with
 * the usual `--sandbox enabled`) and `cursorGuestRefusal` (what a guest's run may not do). Turn guest runs on only
 * once there is a gate before each call (for example Cursor's `beforeShellExecution`/`beforeReadFile` hooks) and a
 * restore of the files when a guest's run is stopped.
 *
 * Reference images (#269, #1080): the CLI takes no image input, so `task.images` are written
 * to a fresh temp folder outside the project (never into `cwd`, removed after the run on
 * success, failure and abort) and the prompt lists their absolute paths for the agent to open.
 * Reads (never writes) of that folder are allowed past the outside-the-project check.
 *
 * Tests inject a `spawn` stub (see `CursorAgentOptions.spawn`), so they never run the CLI.
 */
import { spawn as nodeSpawn } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { diffSnapshots, snapshotTree, type TreeSnapshot } from "./git.js";
import { formatSourceLabel } from "@inspa/protocol";
import { buildPlanPrompt } from "./plan.js";
import type { PlanRequest } from "./plan-requests.js";
import { buildClaudePrompt } from "./claude.js";
import { withoutFigmaMcp, type EditPromptOptions } from "./prompt.js";
import { splitHeadline } from "./headline.js";
import { isInside, resolveInside } from "./paths.js";
import { CURSOR_INSTALL_HINT, withAgentErrors } from "./errors.js";
import { OPEN_MAX_TURNS, runWithModes, SCOPED_MAX_TURNS, ScopedRunIncomplete, type ModeAttempt } from "./mode.js";
import { throwIfAborted } from "./adapter.js";
import { cursorUsage } from "./usage.js";
import { assertKnownSandbox, guestEnv, guestToolRefusal, SandboxUnavailable, type RunSandbox } from "./guest-sandbox.js";
import { OPEN_PLAN_GUEST_UNAVAILABLE } from "./open-run.js";
import type { AgentAdapter, AgentEvent, EditResult, EditTask, RunOptions } from "./adapter.js";

/** Binaries tried in order when `INSPA_CURSOR_BIN` is not set. */
export const CURSOR_BINS = ["cursor-agent", "agent"] as const;

/** The subset of a child process CursorAgent uses (a real `ChildProcess` fits). */
export interface CursorChild {
  stdout: Readable | null;
  stderr: Readable | null;
  kill(signal?: NodeJS.Signals): boolean;
  on(event: "close", listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  on(event: "error", listener: (err: NodeJS.ErrnoException) => void): unknown;
}

export type CursorSpawner = (command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) => CursorChild;

export interface CursorAgentOptions {
  /** Model id passed as `--model`. Empty or `default` = Cursor's default. */
  model?: string;
  /** Maximum tool calls per run. Default 30 (8 for planning). */
  maxTurns?: number;
  /** Kill the CLI after this long. Default 10 minutes. */
  timeoutMs?: number;
  /** Binary to run. Default `INSPA_CURSOR_BIN`, else `cursor-agent`, then `agent`. */
  bin?: string;
  /** Inject the spawner (tests use a stub). Default `child_process.spawn`. */
  spawn?: CursorSpawner;
  /** Environment for the CLI. Default `process.env`. */
  env?: NodeJS.ProcessEnv;
}

/** Why Cursor refuses a guest's run (#240): what is missing before it can take one. */
export const CURSOR_GUEST_UNAVAILABLE =
  "Cursor runs a tool call before Inspa hears of it, so a guest's run can't be stopped before a shell or file call; use Claude for guests";

/**
 * The environment the CLI is started with: `env` for the host's own run, `guestEnv(env, "cursor")` for a guest's
 * run (#240): PATH, HOME, the locale and Cursor's own sign-in, nothing else. Pure, so it is unit-tested.
 */
export function cursorEnv(env: NodeJS.ProcessEnv, sandbox?: RunSandbox): NodeJS.ProcessEnv {
  return sandbox === "guest" ? guestEnv(env, "cursor") : env;
}

/** Cursor's tool calls a guest's run (#240) may make, as the Claude tool they match. Everything else stops the run. */
const CURSOR_GUEST_CALLS: Readonly<Record<string, string>> = {
  readToolCall: "Read",
  editToolCall: "Edit",
  multiEditToolCall: "MultiEdit",
  writeToolCall: "Write",
};

/**
 * Why a guest's run (#240) must stop at this Cursor tool call, or undefined. Only reads and edits, of files that
 * are not secret (`guestToolRefusal`, the same check Claude's guard runs); a shell, search, web, MCP or delete
 * call never. `readDir` (the reference images) may be read. Pure apart from following symlinks.
 */
export function cursorGuestRefusal(call: { key: string; tool: string; path?: string }, cwd: string, readDir?: string): string | undefined {
  const stopped = "so Inspa stopped the run.";
  const tool = CURSOR_GUEST_CALLS[call.key];
  if (!tool) return `This is a guest's run: it may only read and edit files; Cursor tried ${call.tool}, ${stopped}`;
  if (tool === "Read" && readDir && call.path && isInside(readDir, resolve(cwd, call.path))) return undefined;
  const refusal = guestToolRefusal(tool, call.path !== undefined ? { file_path: call.path } : {}, cwd);
  return refusal ? `${refusal} Cursor tried it, ${stopped}` : undefined;
}

/** `undefined` for "use Cursor's default" (empty, or `default`); otherwise the trimmed id. */
export function cursorModelId(model: string | undefined): string | undefined {
  const id = model?.trim();
  return !id || id.toLowerCase() === "default" ? undefined : id;
}

/** CLI arguments for an edit (writes allowed) or a plan (`--mode ask`, read-only). Pure, so it is unit-tested. */
export function cursorArgs(cwd: string, mode: "edit" | "plan", prompt: string, model?: string): string[] {
  const id = cursorModelId(model);
  return [
    "-p",
    "--output-format",
    "stream-json",
    ...(mode === "edit" ? ["--force"] : ["--mode", "ask"]),
    "--trust",
    "--sandbox",
    "enabled",
    "--workspace",
    cwd,
    ...(id ? ["--model", id] : []),
    prompt,
  ];
}

// ---- stream-json ----

/** One parsed stream-json line (only the fields Inspa reads). */
export interface CursorStreamEvent {
  type: string;
  subtype?: string;
  is_error?: boolean;
  result?: string;
  /** On `result`, in CLI versions that report it (#995): token usage. */
  usage?: unknown;
  call_id?: string;
  message?: { content?: Array<{ type: string; text?: string }> };
  tool_call?: Record<string, { args?: Record<string, unknown>; result?: Record<string, unknown> } | undefined> & {
    function?: { name?: string; arguments?: string };
  };
  timestamp_ms?: number;
  model_call_id?: string;
}

/** Tool-call keys that write files. */
const WRITE_CALLS = new Set(["writeToolCall", "editToolCall", "deleteToolCall", "multiEditToolCall"]);

/** `readToolCall` -> `read`; `function` calls use their own name. */
function toolInfo(ev: CursorStreamEvent): { key: string; tool: string; path?: string } | undefined {
  const call = ev.tool_call;
  if (!call) return undefined;
  if (call.function) return { key: "function", tool: call.function.name ?? "tool" };
  const key = Object.keys(call)[0];
  if (!key) return undefined;
  const args = call[key]?.args ?? {};
  const p = args.path ?? args.filePath ?? args.file_path ?? args.targetFile;
  return { key, tool: key.replace(/ToolCall$/, ""), ...(typeof p === "string" ? { path: p } : {}) };
}

class CursorRunError extends Error {}

/** The run was stopped at its tool-call limit; `wrote` is what the CLI had reported writing by then. */
class CursorStepLimitError extends CursorRunError {
  constructor(
    message: string,
    readonly wrote: string[],
  ) {
    super(message);
  }
}

interface CliOutcome {
  answer: string;
  /** Files the CLI reported writing inside `cwd`. */
  written: Set<string>;
  /** The `result` line's `usage` (#995), when the CLI reported one. */
  usage?: unknown;
}

/** Run the CLI once and read its stream. Rejects on a missing binary, failure, timeout or abort. */
async function runCli(
  spawn: CursorSpawner,
  bins: string[],
  args: string[],
  opts: RunOptions,
  env: NodeJS.ProcessEnv,
  limits: { maxTurns: number; timeoutMs: number },
  what: "run" | "planning",
  readDir?: string,
  sandbox?: RunSandbox,
): Promise<CliOutcome> {
  for (let i = 0; i < bins.length; i++) {
    try {
      return await runOnce(spawn, bins[i]!, args, opts, env, limits, what, readDir, sandbox);
    } catch (err) {
      const missing = (err as NodeJS.ErrnoException).code === "ENOENT";
      if (missing && i < bins.length - 1) continue;
      if (missing) {
        throw new Error(`The Cursor CLI (${bins.join(" or ")}) is not installed or not on PATH.`, { cause: err });
      }
      throw err;
    }
  }
  throw new Error(CURSOR_INSTALL_HINT);
}

function runOnce(
  spawn: CursorSpawner,
  bin: string,
  args: string[],
  opts: RunOptions,
  env: NodeJS.ProcessEnv,
  limits: { maxTurns: number; timeoutMs: number },
  what: "run" | "planning",
  readDir?: string,
  sandbox?: RunSandbox,
): Promise<CliOutcome> {
  const emit: (e: AgentEvent) => void = opts.onEvent ?? (() => {});
  const cwd = opts.cwd;
  return new Promise<CliOutcome>((resolvePromise, reject) => {
    let child: CursorChild;
    try {
      child = spawn(bin, args, { cwd, env });
    } catch (err) {
      reject(err);
      return;
    }
    const written = new Set<string>();
    const tools = new Set<string>();
    let answer = "";
    let resultError: string | undefined;
    let usage: unknown;
    let gotResult = false;
    let failure: Error | undefined;
    let stderr = "";
    let settled = false;
    let killTimer: NodeJS.Timeout | undefined;

    const stop = (err: Error) => {
      if (failure) return;
      failure = err;
      child.kill("SIGTERM");
      killTimer = setTimeout(() => child.kill("SIGKILL"), 3000);
      killTimer.unref?.();
    };
    const timer = setTimeout(
      () => stop(new CursorRunError(`Cursor ${what} timed out after ${Math.round(limits.timeoutMs / 1000)}s; stopped it.`)),
      limits.timeoutMs,
    );
    timer.unref?.();
    const onAbort = () => {
      const err = new Error("The agent run was aborted");
      err.name = "AbortError";
      stop(err);
    };
    if (opts.signal?.aborted) onAbort();
    opts.signal?.addEventListener("abort", onAbort, { once: true });

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      opts.signal?.removeEventListener("abort", onAbort);
      if (err) reject(err);
      else resolvePromise({ answer, written, ...(usage !== undefined ? { usage } : {}) });
    };

    const handle = (ev: CursorStreamEvent) => {
      if (ev.type === "assistant") {
        // With partial output, pre-tool flushes repeat earlier text; skip them.
        if (ev.model_call_id) return;
        const text = (ev.message?.content ?? []).map((c) => (c.type === "text" ? (c.text ?? "") : "")).join("");
        if (text.trim()) emit({ type: "text", message: text });
      } else if (ev.type === "tool_call") {
        const info = toolInfo(ev);
        if (!info) return;
        if (ev.subtype === "started") {
          const id = ev.call_id ?? `${tools.size}`;
          if (!tools.has(id)) {
            tools.add(id);
            if (tools.size > limits.maxTurns) {
              stop(new CursorStepLimitError(`Cursor ${what} failed (error_max_turns): stopped after ${limits.maxTurns} tool calls`, [...written].sort()));
              return;
            }
          }
          // #240: the CLI reports a call as it starts it; a guest's run is stopped at the first one it may not make.
          const refusal = sandbox === "guest" ? cursorGuestRefusal(info, cwd, readDir) : undefined;
          if (refusal) {
            stop(new CursorRunError(refusal));
            return;
          }
          const readable = (p: string) => !!readDir && !WRITE_CALLS.has(info.key) && isInside(readDir, p);
          if (info.path && !isInside(cwd, resolve(cwd, info.path)) && !readable(resolve(cwd, info.path))) {
            stop(new CursorRunError(`Cursor tried to use ${info.path}, which is outside the project (${cwd}); refusing the result.`));
            return;
          }
          if (what === "planning" && WRITE_CALLS.has(info.key)) {
            stop(new CursorRunError(`Cursor tried to change ${info.path ?? "a file"} while planning; planning is read-only.`));
            return;
          }
          emit({ type: "tool", tool: info.tool, message: info.path ? `${info.tool} ${info.path}` : info.tool });
        } else if (ev.subtype === "completed" && WRITE_CALLS.has(info.key) && info.path) {
          const res = ev.tool_call?.[info.key]?.result;
          if (res && !("success" in res)) return;
          const { rel } = resolveInside(cwd, info.path);
          written.add(rel);
          emit({ type: "file-changed", message: `${info.key === "deleteToolCall" ? "Deleting" : "Editing"} ${rel}`, file: rel });
        }
      } else if (ev.type === "result") {
        gotResult = true;
        usage = ev.usage;
        if (ev.subtype === "success" && !ev.is_error) answer = ev.result ?? "";
        else resultError = ev.result || ev.subtype || "error";
      }
    };

    child.on("error", (err) => finish(err));
    child.stderr?.on("data", (d: Buffer | string) => {
      stderr = (stderr + d.toString()).slice(-4000);
    });
    const lines = child.stdout ? createInterface({ input: child.stdout }) : undefined;
    lines?.on("line", (line) => {
      const t = line.trim();
      if (!t.startsWith("{")) return;
      try {
        handle(JSON.parse(t) as CursorStreamEvent);
      } catch (err) {
        if (err instanceof Error && /outside the project/.test(err.message)) stop(new CursorRunError(err.message));
        /* otherwise a non-JSON line: ignore */
      }
    });
    child.on("close", (code, signal) => {
      // Let readline flush the last lines before deciding.
      setImmediate(() => {
        if (failure) return finish(failure);
        if (resultError !== undefined) return finish(new CursorRunError(`Cursor ${what} failed: ${resultError}`));
        if (code !== 0 || !gotResult) {
          const tail = stderr.trim().split(/\r?\n/).slice(-3).join(" ").trim();
          const how = code !== null ? `exited with code ${code}` : `was killed (${signal ?? "unknown signal"})`;
          return finish(new CursorRunError(`Cursor ${what} failed: the CLI ${how}${tail ? `: ${tail}` : " without a result"}.`));
        }
        finish();
      });
    });
  });
}

/** The git snapshot of `cwd`, or `undefined` outside a git repo (then only reported writes count). */
async function trySnapshot(cwd: string): Promise<TreeSnapshot | undefined> {
  try {
    return await snapshotTree(cwd);
  } catch {
    return undefined;
  }
}

/**
 * Reference images (#1080): write `task.images` to a fresh temp folder outside the project and
 * append their absolute paths to the prompt; the folder is removed whatever happens. Without
 * images the prompt is `buildClaudePrompt(task)` unchanged and no folder is made.
 */
async function withImageFiles<T>(task: EditTask, promptOpts: EditPromptOptions, fn: (prompt: string, imageDir?: string) => Promise<T>): Promise<T> {
  // #738: Cursor does not load the project's Claude Code MCP servers, so it works from the image.
  const text = buildClaudePrompt(withoutFigmaMcp(task), promptOpts);
  if (!task.images?.length) return fn(text);
  const dir = await realpath(await mkdtemp(join(tmpdir(), "inspa-cursor-img-")));
  try {
    const paths: string[] = [];
    for (const [i, img] of task.images.entries()) {
      const ext = img.mediaType === "image/jpeg" ? "jpg" : img.mediaType.slice("image/".length);
      const path = join(dir, `ref-${i + 1}.${ext}`);
      await writeFile(path, Buffer.from(img.data, "base64"));
      paths.push(path);
    }
    const prompt =
      `${text}\n\nReference images: these are reference images the designer attached; open them and match them; ` +
      `never copy them into the project.\n${paths.map((p) => `- ${p}`).join("\n")}`;
    return await fn(prompt, dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export class CursorAgent implements AgentAdapter {
  readonly name = "cursor";
  constructor(private readonly options: CursorAgentOptions = {}) {}

  /** The model id this agent passes as `--model`, or `undefined` for Cursor's default. */
  get model(): string | undefined {
    return cursorModelId(this.options.model);
  }

  private bins(): string[] {
    const env = this.options.env ?? process.env;
    const bin = this.options.bin ?? env.INSPA_CURSOR_BIN?.trim();
    return bin ? [bin] : [...CURSOR_BINS];
  }

  private spawner(): CursorSpawner {
    return this.options.spawn ?? ((cmd, args, o) => nodeSpawn(cmd, args, { ...o, stdio: ["ignore", "pipe", "pipe"] }));
  }

  /** Failures are classified (#1222): `AgentError` with a kind and a one-line fix. */
  run(task: EditTask, opts: RunOptions): Promise<EditResult> {
    return withAgentErrors("cursor", () => this.runEdit(task, opts));
  }

  /**
   * Scoped mode (#1370): the Cursor CLI has no flag for a tool list or a file list (its sandbox
   * is the whole workspace), so a scoped run is the scoped prompt (the named files, "do not
   * search") and the low tool-call limit; the tool list and the file list are not enforced.
   * Same retry as the open task.
   */
  private async runEdit(task: EditTask, opts: RunOptions): Promise<EditResult> {
    throwIfAborted(opts.signal);
    assertKnownSandbox("Cursor", task.sandbox);
    // #240: Cursor reports a tool call only as it runs it, so a guest's run can't be held to edit tools.
    if (task.sandbox === "guest") throw new SandboxUnavailable("Cursor", "guest", CURSOR_GUEST_UNAVAILABLE);
    return runWithModes(task, opts, (attempt) => this.attempt(task, attempt, opts));
  }

  private async attempt(task: EditTask, attempt: ModeAttempt, opts: RunOptions): Promise<EditResult> {
    throwIfAborted(opts.signal);
    const emit = opts.onEvent ?? (() => {});
    const scoped = attempt.mode === "scoped" && !!attempt.files;
    const maxTurns = scoped ? Math.min(SCOPED_MAX_TURNS, this.options.maxTurns ?? SCOPED_MAX_TURNS) : (this.options.maxTurns ?? OPEN_MAX_TURNS);
    const promptOpts: EditPromptOptions = { ...(scoped ? { scopedFiles: attempt.files! } : {}), ...(attempt.retry ? { retry: attempt.retry } : {}) };
    emit({ type: "status", message: `Cursor: working on ${formatSourceLabel(task.context.target)}` });
    const before = await trySnapshot(opts.cwd);
    const {
      answer,
      written,
      usage: raw,
    } = await withImageFiles(task, promptOpts, async (prompt, imageDir) => {
      if (imageDir) emit({ type: "status", message: `Cursor: passing ${task.images!.length} reference image(s) as files` });
      return runCli(
        this.spawner(),
        this.bins(),
        cursorArgs(opts.cwd, "edit", prompt, this.options.model),
        opts,
        cursorEnv(this.options.env ?? process.env, task.sandbox),
        { maxTurns, timeoutMs: this.options.timeoutMs ?? 600_000 },
        "run",
        imageDir,
        task.sandbox,
      );
    }).catch((err: unknown) => {
      if (scoped && err instanceof CursorStepLimitError) throw new ScopedRunIncomplete(`it hit the limit of ${maxTurns} tool calls`, err.wrote);
      throw err;
    });
    throwIfAborted(opts.signal);
    const after = before ? await trySnapshot(opts.cwd) : undefined;
    const changed = new Set([...(before && after ? diffSnapshots(before, after) : []), ...written]);
    const reply = splitHeadline(answer);
    const usage = cursorUsage(raw, this.model);
    return {
      changedFiles: [...changed].sort(),
      summary: reply.summary || "Cursor finished without a summary.",
      ...(reply.headline ? { headline: reply.headline } : {}),
      ...(usage ? { usage } : {}),
    };
  }

  /** Plan N directions read-only (`--mode ask`); returns Cursor's final answer for `parsePlan`. */
  plan(req: PlanRequest, opts: RunOptions): Promise<string> {
    return withAgentErrors("cursor", () => this.runPlan(req, opts));
  }

  private runPlan(req: PlanRequest, opts: RunOptions): Promise<string> {
    return this.ask(buildPlanPrompt(req), `planning ${req.n} directions`, opts);
  }

  /**
   * Open run (#1133, OP-5 #1448): the same read-only planning run (`--mode ask`), answering open-run.ts's
   * `buildOpenPlanPrompt` with the plan's `PLAN:` lines; `planOpenRun` reads them. A write the CLI reports fails the
   * run. A guest's prompt is refused before it starts: planning does not run in a guest's sandbox yet.
   */
  planOpen(task: EditTask, prompt: string, opts: RunOptions): Promise<string> {
    return withAgentErrors("cursor", async () => {
      assertKnownSandbox("Cursor", task.sandbox);
      if (task.sandbox === "guest") throw new SandboxUnavailable("Cursor", "guest", OPEN_PLAN_GUEST_UNAVAILABLE);
      return this.ask(prompt, "finding what to change", opts);
    });
  }

  /** One read-only CLI run (`--mode ask`, at most 8 tool calls) in `cwd`; returns its final answer. */
  private async ask(prompt: string, what: string, opts: RunOptions): Promise<string> {
    throwIfAborted(opts.signal);
    const emit = opts.onEvent ?? (() => {});
    emit({ type: "status", message: `Cursor: ${what}` });
    const { answer } = await runCli(
      this.spawner(),
      this.bins(),
      cursorArgs(opts.cwd, "plan", prompt, this.options.model),
      opts,
      this.options.env ?? process.env,
      { maxTurns: 8, timeoutMs: this.options.timeoutMs ?? 600_000 },
      "planning",
    );
    throwIfAborted(opts.signal);
    return answer;
  }
}
