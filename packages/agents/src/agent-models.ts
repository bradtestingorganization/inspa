/**
 * The models Claude Code and Codex offer this person right now, and which one they use when nobody picked: asked of
 * the programs themselves, so the chat shows "Opus 5.5" rather than a guess that ages. Asking starts the program,
 * reads its list and stops it. No prompt is sent, so it costs nothing and works signed out.
 *
 * How much a model thinks before it answers is the same five steps for both (`Effort`), of which a model takes some.
 */
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { EFFORTS, type Effort } from "@inspa/protocol";
import type { SdkMessage } from "./claude-sdk.js";

export interface AgentModel {
  /** What a run passes on. `default`: nothing, the program's own choice. */
  id: string;
  name: string;
  hint: string;
  /** Offered without searching, when the list is long. */
  pick?: true;
  /** How much it can be asked to think, least first. Left out: it can't be asked. */
  efforts?: Effort[];
  /** How much it thinks when nobody picked. */
  effort?: Effort;
}

export interface AgentModels {
  models: AgentModel[];
  /** The one in `models` that runs when nobody picked. */
  usual?: string;
}

const READ_MS = 15_000;
/** A longer list is searched, with the newest of each kind offered first. */
const LONG = 8;
const ID = /^[A-Za-z0-9][\w.:@/-]{0,99}$/;

/** The steps Inspa offers of those a program or service lists, least first; undefined when there is no choice. */
export function effortsOf(v: unknown): Effort[] | undefined {
  const of = Array.isArray(v) ? EFFORTS.filter((e) => v.includes(e)) : [];
  return of.length > 1 ? of : undefined;
}
const effortOf = (v: unknown): Effort | undefined => EFFORTS.find((e) => e === v);

const CLAUDE = /claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?!\d)/;
/** "Opus 5.5" for `claude-opus-5-5`, `us.anthropic.claude-opus-5-5-v1:0` and the like. */
export function claudeModelName(id: string): string | undefined {
  const [, family, major, minor] = CLAUDE.exec(id) ?? [];
  return family && `${family[0]!.toUpperCase()}${family.slice(1)} ${major}${minor ? `.${minor}` : ""}`;
}
/** "GPT-6.1 Sol" for "GPT-6.1-Sol". */
const codexModelName = (name: string): string => name.replace(/^(GPT-[\d.]+)-/i, "$1 ").slice(0, 60);

const HINTS: ReadonlyArray<[RegExp, string]> = [
  [/fable|astra/i, "Most capable"],
  [/opus/i, "Complex work"],
  [/sonnet|sol\b/i, "Everyday work"],
  [/haiku|luna/i, "Fastest"],
];
const hintOf = (id: string): string => HINTS.find(([of]) => of.test(id))?.[1] ?? "";

/** One of Claude Code's rows (the SDK's `ModelInfo`). */
interface ClaudeRow {
  value?: unknown;
  resolvedModel?: unknown;
  displayName?: unknown;
  supportedEffortLevels?: unknown;
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const plain = (id: string): string => id.replace(/\[.*$/, "");

/** Claude Code's reply as Inspa's list. `applied`: the model and effort a run started like this one would use. */
export function claudeModels(rows: readonly ClaudeRow[], applied: { model?: unknown; effort?: unknown } = {}, picked?: string): AgentModels {
  const at = new Map<string, string>();
  const models = rows
    .filter((r) => str(r.value) !== "default" && ID.test(str(r.value)))
    .map((r): AgentModel => {
      const id = str(r.value);
      const real = str(r.resolvedModel) || id;
      at.set(id, real);
      const efforts = effortsOf(r.supportedEffortLevels);
      return { id, name: claudeModelName(real) ?? (str(r.displayName) || id), hint: hintOf(real), ...(efforts ? { efforts } : {}) };
    });
  // Two ids for one model: the first is the one Claude Code names it by.
  const once = models.filter((m, i) => models.findIndex((x) => x.name === m.name) === i || m.id === picked);
  if (once.length > LONG) for (const m of once) if (once.find((x) => x.name.split(" ")[0] === m.name.split(" ")[0]) === m) m.pick = true;

  const runs = str(applied.model);
  const effort = effortOf(applied.effort);
  const row =
    (picked && once.find((m) => m.id === picked)) || once.find((m) => at.get(m.id) === runs) || once.find((m) => plain(at.get(m.id)!) === plain(runs));
  if (row && effort && row.efforts?.includes(effort)) row.effort = effort;
  const fallback = rows.find((r) => r.value === "default");
  if (picked) {
    const usual = once.find((m) => at.get(m.id) === fallback?.resolvedModel);
    return { models: once, ...(usual ? { usual: usual.id } : {}) };
  }
  if (row) return { models: once, usual: row.id };
  const real = runs || str(fallback?.resolvedModel);
  if (!real) return { models: once };
  // Set in the person's environment or the project's settings, and not on the list.
  const efforts = effortsOf(rows.find((r) => r.resolvedModel === real || r.value === real)?.supportedEffortLevels);
  const own: AgentModel = { id: "default", name: claudeModelName(real) ?? real, hint: "", ...(efforts ? { efforts } : {}), ...(effort ? { effort } : {}) };
  return { models: [own, ...once], usual: "default" };
}

/** The parts of the SDK's `Query` the list is read from. */
interface ListQuery extends AsyncIterable<SdkMessage> {
  supportedModels(): Promise<ClaudeRow[]>;
  getSettings?(): Promise<{ applied?: { model?: unknown; effort?: unknown } }>;
  close(): void;
}

export interface ReadAgentModels {
  /** The program a run would start. */
  executable: string;
  /** Default: this process's. */
  env?: Record<string, string | undefined> | undefined;
  cwd: string;
}

const within = <T>(work: Promise<T>, ms = READ_MS): Promise<T> => {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([work, new Promise<never>((_, no) => (timer = setTimeout(() => no(new Error("No answer in time")), ms)))]).finally(() =>
    clearTimeout(timer),
  );
};

/**
 * Ask Claude Code. `picked`: the model picked in Inspa, whose own effort is then read. `project`: what the project's
 * `.claude/settings.json` sets; the file itself isn't loaded, because its hooks would run.
 */
export async function readClaudeModels(o: ReadAgentModels & { picked?: string; project?: { model?: string; effort?: Effort } }): Promise<AgentModels> {
  const { query } = (await import("@anthropic-ai/claude-agent-sdk")) as unknown as {
    query: (p: { prompt: AsyncIterable<never>; options: object }) => ListQuery;
  };
  let end = (): void => {};
  const never = new Promise<IteratorResult<never>>((done) => (end = () => done({ value: undefined, done: true })));
  const silent: AsyncIterable<never> = { [Symbol.asyncIterator]: () => ({ next: () => never }) };
  const model = o.picked ?? o.project?.model;
  const q = query({
    prompt: silent,
    options: {
      cwd: o.cwd,
      settingSources: [],
      strictMcpConfig: true,
      persistSession: false,
      pathToClaudeCodeExecutable: o.executable,
      ...(o.env ? { env: o.env } : {}),
      ...(model ? { model } : {}),
      ...(o.project?.effort ? { effort: o.project.effort } : {}),
    },
  });
  try {
    const rows = await within(q.supportedModels());
    // Not in every version of Claude Code.
    const applied = (await within(Promise.resolve(q.getSettings?.()), 3000).catch(() => undefined))?.applied;
    return claudeModels(rows, applied, o.picked);
  } finally {
    end();
    q.close();
  }
}

/** Codex's `model/list` and `config/read` replies as Inspa's list. */
export function codexModels(list: unknown, config: unknown): AgentModels {
  const obj = (v: unknown) => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
  const { data } = obj(list);
  const { model, model_reasoning_effort } = obj(obj(config).config);
  const rows = (Array.isArray(data) ? data : []).map(obj);
  const own = str(model);
  const set = effortOf(model_reasoning_effort);
  const usual = own || str(rows.find((r) => r.isDefault === true)?.id);
  const models = rows
    // A model with an `upgrade` is an older one Codex steers people away from.
    .filter((r) => ID.test(str(r.id)) && r.hidden !== true && (!r.upgrade || r.id === usual))
    .map((r): AgentModel => {
      const id = str(r.id);
      const efforts = effortsOf(Array.isArray(r.supportedReasoningEfforts) ? r.supportedReasoningEfforts.map((e) => obj(e).reasoningEffort) : undefined);
      const effort = set && efforts?.includes(set) ? set : effortOf(r.defaultReasoningEffort);
      return {
        id,
        name: codexModelName(str(r.displayName) || id),
        hint: hintOf(id),
        ...(efforts ? { efforts } : {}),
        ...(efforts && effort ? { effort } : {}),
      };
    });
  if (usual && !models.some((m) => m.id === usual)) return { models: [{ id: "default", name: codexModelName(usual), hint: "" }, ...models], usual: "default" };
  return { models, ...(usual ? { usual } : {}) };
}

/** Ask Codex, through its app server. */
export function readCodexModels(o: ReadAgentModels): Promise<AgentModels> {
  const child = spawn(o.executable, ["app-server"], {
    cwd: o.cwd,
    env: (o.env ?? process.env) as NodeJS.ProcessEnv,
    stdio: ["pipe", "pipe", "ignore"],
    windowsHide: true,
  });
  const asked = new Promise<AgentModels>((done, no) => {
    const got = new Map<number, unknown>();
    child.on("error", no);
    child.stdin.on("error", no);
    child.on("exit", () => no(new Error("Codex stopped before it answered")));
    createInterface({ input: child.stdout }).on("line", (line) => {
      let m: { id?: number; result?: unknown };
      try {
        m = JSON.parse(line) as typeof m;
      } catch {
        return;
      }
      if (typeof m?.id !== "number") return;
      got.set(m.id, m.result);
      if (m.id === 1) {
        say({ method: "initialized" });
        say({ id: 2, method: "model/list", params: {} });
        say({ id: 3, method: "config/read", params: { includeLayers: false, cwd: o.cwd } });
      }
      if (got.has(2) && got.has(3)) done(codexModels(got.get(2), got.get(3)));
    });
    const say = (m: object) => child.stdin.write(`${JSON.stringify(m)}\n`);
    say({ id: 1, method: "initialize", params: { clientInfo: { name: "inspa", title: "Inspa", version: "1" } } });
  });
  return within(asked).finally(() => child.kill());
}
