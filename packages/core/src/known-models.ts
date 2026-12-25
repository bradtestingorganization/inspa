/**
 * The models Claude Code and Codex last said they offer (agents `agent-models.ts`), in `<config dir>/agent-models.json`.
 * Kept so that the chat names the model at once: asking takes about half a second, so it is done again beside, for the
 * next time. One list for each agent, cloud account and model the project itself asks for; no key and no path is in it.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { effortsOf, providerEnv, readClaudeModels, readCodexModels, serviceEnv, type AgentModel, type AgentModels } from "@inspa/agents";
import { EFFORTS, type Effort } from "@inspa/protocol";
import { writeFileAtomic } from "./atomic-write.js";
import { readModelService } from "./model-keys.js";
import { readAgentProvider, userConfigDir } from "./user-settings.js";

export const KNOWN_MODELS_FILE = "agent-models.json";
const KEEP = 20;

/** The agents that are asked. `claude-api` is Claude Code on the person's own key. */
export const ASKED_AGENTS = ["claude", "openai", "claude-api"] as const;
export type AskedAgent = (typeof ASKED_AGENTS)[number];
export const isAskedAgent = (v: unknown): v is AskedAgent => (ASKED_AGENTS as readonly unknown[]).includes(v);

export interface KnownModels extends AgentModels {
  /** In ms. */
  readAt: number;
}

const fileOf = (env: NodeJS.ProcessEnv) => path.join(userConfigDir(env), KNOWN_MODELS_FILE);

/** What the project's own Claude Code settings ask for: a run loads them, so it is part of what "nobody picked" means. */
function projectChoice(root: string): { model?: string; effort?: Effort } {
  try {
    const s = JSON.parse(readFileSync(path.join(root, ".claude", "settings.json"), "utf8")) as { model?: unknown; effortLevel?: unknown } | null;
    const effort = EFFORTS.find((e) => e === s?.effortLevel);
    return { ...(typeof s?.model === "string" && s.model ? { model: s.model } : {}), ...(effort ? { effort } : {}) };
  } catch {
    return {};
  }
}

/** The person's cloud account for `agent`; null when it can't be used. */
function cloudOf(agent: AskedAgent, env: NodeJS.ProcessEnv) {
  const p = readAgentProvider({ env });
  if (!p.ok) return null;
  const { kind } = p.provider;
  return (agent === "claude" && (kind === "bedrock" || kind === "vertex")) || (agent === "openai" && kind === "azure-openai") ? p.provider : undefined;
}

const keyOf = (root: string, agent: AskedAgent, env: NodeJS.ProcessEnv): string => {
  const about = [agent, cloudOf(agent, env) ?? "", agent === "openai" ? "" : projectChoice(root), agent === "openai" ? "" : (env.ANTHROPIC_MODEL ?? "")];
  return createHash("sha256").update(JSON.stringify(about)).digest("hex").slice(0, 24);
};

function readAll(env: NodeJS.ProcessEnv): Record<string, KnownModels> {
  try {
    const all = JSON.parse(readFileSync(fileOf(env), "utf8")) as unknown;
    return all && typeof all === "object" && !Array.isArray(all) ? (all as Record<string, KnownModels>) : {};
  } catch {
    return {};
  }
}

const isModel = (v: unknown): v is AgentModel => {
  const x = v as Partial<AgentModel> | null;
  return typeof x?.id === "string" && typeof x.name === "string" && typeof x.hint === "string" && (x.efforts === undefined || !!effortsOf(x.efforts));
};

/** What `agent` last said for a project; undefined when it hasn't been asked. */
export function readKnownModels(root: string, agent: AskedAgent, env: NodeJS.ProcessEnv = process.env): KnownModels | undefined {
  const saved = readAll(env)[keyOf(root, agent, env)];
  if (!saved || !Array.isArray(saved.models)) return undefined;
  const models = saved.models.filter(isModel);
  return models.length ? { models, ...(typeof saved.usual === "string" ? { usual: saved.usual } : {}), readAt: Number(saved.readAt) || 0 } : undefined;
}

/** One write at a time: two at once would each keep only its own change. */
let writing: Promise<unknown> = Promise.resolve();

/** Ask `agent` again and keep the answer. `picked`: the model picked for it in this project. */
export async function refreshKnownModels(
  root: string,
  agent: AskedAgent,
  executable: string,
  picked?: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const key = keyOf(root, agent, env);
  const cloud = cloudOf(agent, env);
  if (cloud === null) return;
  let now: AgentModels;
  if (cloud?.kind === "azure-openai") now = { models: [{ id: "default", name: cloud.deployment, hint: "" }], usual: "default" };
  else if (agent === "openai") now = await readCodexModels({ executable, cwd: root, env });
  else {
    const service = agent === "claude-api" ? readModelService(agent, { env }) : undefined;
    if (agent === "claude-api" && !service) return;
    const its = service ? serviceEnv(service, service.model, env) : cloud ? providerEnv(cloud, env).env : env;
    now = await readClaudeModels({ executable, cwd: root, env: its, project: projectChoice(root), ...(picked ? { picked } : {}) });
  }
  if (!now.models.length) return;
  const next = writing.then(async () => {
    const all = readAll(env);
    const before = all[key];
    // Claude Code tells how much only the model in use thinks: what it said of the others still holds.
    const models = now.models.map((m) => {
      const effort = m.effort ?? before?.models?.find((x) => x.id === m.id)?.effort;
      return effort && m.efforts?.includes(effort) ? { ...m, effort } : m;
    });
    const usual = picked && before?.usual && models.some((m) => m.id === before.usual) ? before.usual : now.usual;
    delete all[key];
    all[key] = { models, ...(usual ? { usual } : {}), readAt: Date.now() };
    const file = fileOf(env);
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await writeFileAtomic(file, `${JSON.stringify(Object.fromEntries(Object.entries(all).slice(-KEEP)))}\n`, "utf8");
  });
  writing = next.catch(() => undefined);
  await next;
}
