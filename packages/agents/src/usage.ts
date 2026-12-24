/**
 * Agent usage per run (#995): tokens, and dollars where the provider reports them.
 *
 * Teams bring their own agent, so a designer or lead wants to see what a prompt or a set of
 * options cost. Each adapter maps what its provider reports onto {@link AgentUsage}; a field the
 * provider did not report stays `undefined` (never a made-up 0). Pure, so it is unit-tested
 * without any SDK.
 *
 * What each provider reports:
 * - Claude Agent SDK: the `result` message's `usage` (`input_tokens`, `output_tokens`, plus the
 *   prompt-cache `cache_creation_input_tokens` / `cache_read_input_tokens`, which count as input)
 *   and `total_cost_usd`.
 * - OpenAI Codex SDK: `turn.completed`'s `usage` (`input_tokens`, which already includes
 *   `cached_input_tokens`, and `output_tokens`). No cost.
 * - Cursor CLI: the stream-json `result` line carries `usage` only in some CLI versions
 *   (`inputTokens` / `outputTokens`, cache fields alike); when it is absent, `usage` stays
 *   undefined. No cost.
 */
import type { AgentUsage } from "./types.js";

/** A finite, non-negative number, else undefined. */
function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;
}

/** Sum of the defined values; undefined when none is defined. */
function add(...vals: Array<number | undefined>): number | undefined {
  const defined = vals.filter((v): v is number => v !== undefined);
  return defined.length ? defined.reduce((a, b) => a + b, 0) : undefined;
}

function record(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

/** Build an AgentUsage from its parts, or undefined when no number was reported. */
export function makeUsage(
  provider: string,
  parts: { inputTokens?: number | undefined; outputTokens?: number | undefined; costUsd?: number | undefined; model?: string | undefined },
): AgentUsage | undefined {
  const { inputTokens, outputTokens, costUsd, model } = parts;
  if (inputTokens === undefined && outputTokens === undefined && costUsd === undefined) return undefined;
  return {
    provider,
    ...(model ? { model } : {}),
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(costUsd !== undefined ? { costUsd } : {}),
  };
}

/** Claude Agent SDK `result` message → usage. `model`: the model asked for, else the only one in `modelUsage`. */
export function claudeUsage(msg: { usage?: unknown; total_cost_usd?: unknown; modelUsage?: unknown }, model?: string): AgentUsage | undefined {
  const u = record(msg.usage);
  const models = Object.keys(record(msg.modelUsage) ?? {});
  return makeUsage("claude", {
    inputTokens: u ? add(num(u.input_tokens), num(u.cache_creation_input_tokens), num(u.cache_read_input_tokens)) : undefined,
    outputTokens: u ? num(u.output_tokens) : undefined,
    costUsd: num(msg.total_cost_usd),
    model: model ?? (models.length === 1 ? models[0] : undefined),
  });
}

/** A Claude Code run on a model service: its own name, and no dollars, since Claude Code reckons them at Claude's prices. */
export function serviceUsage(usage: AgentUsage | undefined, service: string | undefined): AgentUsage | undefined {
  if (!usage || !service) return usage;
  const { costUsd: _claudePrice, ...rest } = usage;
  return makeUsage(service, rest);
}

/** OpenAI Codex SDK `turn.completed` usage → usage. `cached_input_tokens` is part of `input_tokens`. */
export function codexUsage(usage: unknown, model?: string): AgentUsage | undefined {
  const u = record(usage);
  if (!u) return undefined;
  return makeUsage("openai", { inputTokens: num(u.input_tokens), outputTokens: num(u.output_tokens), model });
}

/** Cursor CLI stream-json `result` line's `usage` (camelCase or snake_case) → usage; undefined when absent. */
export function cursorUsage(usage: unknown, model?: string): AgentUsage | undefined {
  const u = record(usage);
  if (!u) return undefined;
  return makeUsage("cursor", {
    inputTokens: add(num(u.inputTokens ?? u.input_tokens), num(u.cacheReadTokens ?? u.cache_read_tokens), num(u.cacheWriteTokens ?? u.cache_write_tokens)),
    outputTokens: num(u.outputTokens ?? u.output_tokens),
    model,
  });
}

/**
 * Total of several runs (e.g. every option of a set, #995). Each field is the sum of the runs
 * that reported it, and undefined when none did. `provider` / `model` are kept when all runs
 * agree, else `provider` lists them joined with `+` and `model` is dropped. Undefined for no usage.
 */
export function sumUsage(list: ReadonlyArray<AgentUsage | undefined>): AgentUsage | undefined {
  const runs = list.filter((u): u is AgentUsage => !!u);
  if (!runs.length) return undefined;
  const providers = [...new Set(runs.map((u) => u.provider))];
  const models = new Set(runs.map((u) => u.model));
  const only = models.size === 1 ? [...models][0] : undefined;
  return makeUsage(providers.join("+"), {
    inputTokens: add(...runs.map((u) => u.inputTokens)),
    outputTokens: add(...runs.map((u) => u.outputTokens)),
    costUsd: add(...runs.map((u) => u.costUsd)),
    model: only,
  });
}

/** True when `u` is undefined or a well-formed AgentUsage (the conformance check, #598). */
export function isWellFormedUsage(u: unknown): boolean {
  if (u === undefined) return true;
  const r = record(u);
  if (!r || typeof r.provider !== "string" || !r.provider) return false;
  if (r.model !== undefined && typeof r.model !== "string") return false;
  for (const k of ["inputTokens", "outputTokens", "costUsd"]) {
    if (r[k] !== undefined && num(r[k]) === undefined) return false;
  }
  return r.inputTokens !== undefined || r.outputTokens !== undefined || r.costUsd !== undefined;
}
