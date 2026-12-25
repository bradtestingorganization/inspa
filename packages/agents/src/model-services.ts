/**
 * Model services: other companies' models in the chat, with the person's own API key. Each of these services answers
 * in the format Claude Code speaks, so a run on one is a Claude Code run (`claude.ts`) with another address, key and
 * model. Its tool list, path guard, stop, looking tools and guest sandbox are therefore the same as on Claude.
 *
 * Pure, but for `checkServiceKey` and `fetchServiceModels`, which take the `fetch` to use. The key is only ever put in
 * the Claude Code process's environment and in the header of those two requests.
 */
import { MODEL_SERVICE_NAMES, type Effort, type ModelServiceId } from "@inspa/protocol";
import { effortsOf } from "./agent-models.js";

/** A model as the picker shows it. */
export interface ServiceModel {
  id: string;
  name: string;
  /** What it costs next to the others, or what it can't do. Empty: nothing to say. */
  hint: string;
  /** Offered without searching. */
  pick?: true;
  /** How much it can be asked to think, least first. Left out: it can't be asked. */
  efforts?: Effort[];
}

/** What is saved for a service the person added (core `model-keys.ts`). */
export interface ServiceConnection {
  id: ModelServiceId;
  key: string;
  /** Which of the service's addresses the key works at. Default: the first. */
  address?: number;
}

interface Service {
  /** Where the person gets a key. */
  keyUrl: string;
  /** One line under the name, before it is added. */
  about: string;
  /** Tried in this order with a new key; Claude Code adds `/v1/messages`. */
  addresses: readonly [string, ...string[]];
  /** The list of its models, by address. Left out: `models` is the list. */
  lists?: readonly [string, ...string[]];
  /** Offered until the list has been read; the first is the one a new key starts on. */
  models: readonly [ServiceModel, ...ServiceModel[]];
  /** Which of a long list are offered without searching: the newest of each, in this order. */
  families?: readonly RegExp[];
}

const m = (id: string, name: string, hint = "", efforts: Effort[] = ["low", "high", "max"]): ServiceModel => ({ id, name, hint, pick: true, efforts });
const CLAUDE_EFFORTS: Effort[] = ["low", "medium", "high", "xhigh", "max"];
const FAMILIES = [/^glm-/, /^kimi-/, /^deepseek-/, /^qwen/, /^minimax-/, /^gemini-/, /^gpt-/, /^grok-/, /^claude-sonnet-/, /^claude-haiku-/, /^claude-opus-/];

export const LOW_COST = "Low cost";
export const HIGH_COST = "High cost";
export const NO_PICTURES = "Can't see pictures";

export const MODEL_SERVICES: Readonly<Record<ModelServiceId, Service>> = {
  opencode: {
    keyUrl: "https://opencode.ai/console",
    about: "GLM, Kimi, Qwen, DeepSeek and more with one key",
    // The Go plan, then paying per use: one key can have either.
    addresses: ["https://opencode.ai/inference/go", "https://opencode.ai/inference"],
    lists: ["https://opencode.ai/inference/go/v1/models", "https://opencode.ai/zen/v1/models"],
    models: [m("glm-5.3-flash", "GLM-5.3-Flash", LOW_COST)],
    families: FAMILIES,
  },
  openrouter: {
    keyUrl: "https://openrouter.ai/settings/keys",
    about: "Gemini, GPT, Grok and hundreds more with one key",
    addresses: ["https://openrouter.ai/api"],
    lists: ["https://openrouter.ai/api/v1/models"],
    models: [m("z-ai/glm-5.3-flash", "GLM-5.3-Flash", LOW_COST)],
    families: FAMILIES,
  },
  zai: {
    keyUrl: "https://z.ai/manage-apikey/apikey-list",
    about: "GLM models, from the company that makes them",
    addresses: ["https://api.z.ai/api/anthropic"],
    models: [m("glm-5.4", "GLM-5.4"), m("glm-5.3-flash", "GLM-5.3-Flash", LOW_COST)],
  },
  kimi: {
    keyUrl: "https://platform.kimi.ai/console/api-keys",
    about: "Kimi models, from Moonshot AI",
    addresses: ["https://api.moonshot.ai/anthropic"],
    models: [m("kimi-k3.1-pro", "Kimi K3.1 Pro"), m("kimi-k3.2-flash", "Kimi K3.2 Flash", LOW_COST)],
  },
  deepseek: {
    keyUrl: "https://platform.deepseek.com/api_keys",
    about: "DeepSeek models, at a low cost",
    addresses: ["https://api.deepseek.com/anthropic"],
    models: [m("deepseek-flash", "DeepSeek Flash", LOW_COST)],
  },
  "claude-api": {
    keyUrl: "https://platform.claude.com/settings/keys",
    about: "Claude with an API key, without a Claude plan",
    addresses: ["https://api.anthropic.com"],
    models: [
      m("sonnet", "Claude Sonnet", "", CLAUDE_EFFORTS),
      m("opus", "Claude Opus", HIGH_COST, CLAUDE_EFFORTS),
      m("haiku", "Claude Haiku", LOW_COST, CLAUDE_EFFORTS),
    ],
  },
};

const addressOf = (c: Pick<ServiceConnection, "id" | "address">): string => {
  const { addresses } = MODEL_SERVICES[c.id];
  return addresses[c.address ?? 0] ?? addresses[0];
};

/** Anything in the environment that would send a run elsewhere, or to another account. */
const ROUTING = /^(ANTHROPIC_|CLAUDE_CODE_USE_|CLAUDE_CODE_OAUTH|CLAUDE_CODE_SUBAGENT_MODEL)/i;

/** What a Claude Code process needs to run on the service. Applied last, over any other environment. */
export function serviceVars(c: ServiceConnection, model: string): Record<string, string> {
  const own = c.id === "claude-api";
  return {
    ANTHROPIC_BASE_URL: addressOf(c),
    ...(own ? { ANTHROPIC_API_KEY: c.key } : { ANTHROPIC_AUTH_TOKEN: c.key, ANTHROPIC_API_KEY: "" }),
    // Claude Code asks for its own models by these names on the side; the service has only the picked one.
    ...(own
      ? {}
      : {
          ANTHROPIC_MODEL: model,
          ANTHROPIC_DEFAULT_OPUS_MODEL: model,
          ANTHROPIC_DEFAULT_SONNET_MODEL: model,
          ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
          ANTHROPIC_DEFAULT_FABLE_MODEL: model,
          CLAUDE_CODE_SUBAGENT_MODEL: model,
          CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: "1",
        }),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    // A project's own .claude/settings.json could name another address, which would then be sent the key.
    CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: "1",
  };
}

/** `env` for a run on the service: the person's own, less every other account, plus {@link serviceVars}. */
export function serviceEnv(c: ServiceConnection, model: string, env: Record<string, string | undefined>): Record<string, string | undefined> {
  return { ...Object.fromEntries(Object.entries(env).filter(([k]) => !ROUTING.test(k))), ...serviceVars(c, model) };
}

/** `text` without the key, however much of it a service repeats back. */
export function withoutKey(text: string, key: string): string {
  return key ? text.split(key).join("…") : text;
}

export type KeyCheck = { ok: true; address: number } | { ok: false; message: string };

/** Ask each of the service's addresses for one word with `key`; the first that answers is the one to use. */
export async function checkServiceKey(
  id: ModelServiceId,
  key: string,
  o: { fetch?: typeof fetch; signal?: AbortSignal; model?: string } = {},
): Promise<KeyCheck> {
  const { addresses, models } = MODEL_SERVICES[id];
  const name = MODEL_SERVICE_NAMES[id];
  // Real ids only: the aliases are Claude Code's.
  const model = id === "claude-api" ? "claude-haiku-4-5" : (o.model ?? models[0].id);
  let last: KeyCheck = { ok: false, message: `${name} couldn't be reached. Check your internet connection, then try again.` };
  for (const [address, url] of addresses.entries()) {
    let status: number;
    let said: string;
    try {
      const res = await (o.fetch ?? fetch)(`${url}/v1/messages`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "anthropic-version": "2023-06-01",
          ...(id === "claude-api" ? { "x-api-key": key } : { authorization: `Bearer ${key}` }),
          ...(id === "opencode" ? { "x-opencode-session": "inspa-key-check" } : {}),
        },
        body: JSON.stringify({ model, max_tokens: 1, messages: [{ role: "user", content: "Say ok" }] }),
        // A key must not follow a redirect to another site.
        redirect: "error",
        ...(o.signal ? { signal: o.signal } : {}),
      });
      status = res.status;
      said = await res.text();
    } catch {
      continue;
    }
    if (status >= 200 && status < 300) return { ok: true, address };
    // Too many requests, or a model it no longer has: the key itself was accepted.
    if (status === 429 || (status === 404 && /model/i.test(said))) return { ok: true, address };
    last = { ok: false, message: refusal(name, status, said) };
    if (status === 401) break;
  }
  return last;
}

function refusal(name: string, status: number, said: string): string {
  if (status === 401) return `${name} didn't accept this key. Copy all of it, or make a new one, then try again.`;
  if (status === 402 || /balance|credit|billing|quota/i.test(said))
    return `${name} accepted the key, but the account has no credit. Add credit or a plan there, then try again.`;
  if (status === 403) return `${name} doesn't let this key run models. Check what the key may do, or make a new one.`;
  return `${name} couldn't check the key just now (${status}). Try again in a minute.`;
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

interface Listed extends ServiceModel {
  released: number;
  pictures: boolean;
}

/** Dollars for a million tokens of answer, as a word. */
const costWord = (output: number): string => (output === 0 ? "Free" : output <= 1.5 ? LOW_COST : output >= 18 ? HIGH_COST : "");

function listed(service: "opencode" | "openrouter", raw: unknown): Listed | null {
  const o = obj(raw);
  if (typeof o.id !== "string" || !/^[A-Za-z0-9][\w.:@/-]{0,99}$/.test(o.id)) return null;
  let inputs: unknown[];
  let output: number;
  let released: number;
  let levels: unknown;
  let name = typeof o.name === "string" ? o.name : o.id;
  if (service === "opencode") {
    if (o.type !== "chat" || obj(obj(o.capabilities).tools).supported !== true) return null;
    inputs = list(obj(o.modalities).input);
    levels = obj(obj(o.capabilities).reasoning).effort;
    output = Number(obj(obj(obj(o.cost).text).output).price);
    released = Date.parse(String(o.release_date)) || 0;
  } else {
    const { input_modalities, output_modalities } = obj(o.architecture);
    // `:free` and the like are the same model on other terms.
    if (o.id.includes(":") || !list(o.supported_parameters).includes("tools") || !list(output_modalities).every((x) => x === "text")) return null;
    if (Array.isArray(o.endpoints) && !o.endpoints.includes("/api/v1/messages")) return null;
    inputs = list(input_modalities);
    levels = obj(o.reasoning).supported_efforts;
    output = Number(obj(o.pricing).completion) * 1e6;
    released = (Number(o.created) || 0) * 1000;
    name = name.replace(/^[^:]{1,30}: /, "");
  }
  const pictures = inputs.some((x) => String(x).startsWith("image"));
  const efforts = effortsOf(levels);
  return { id: o.id, name: name.slice(0, 60), hint: pictures ? costWord(output) : NO_PICTURES, ...(efforts ? { efforts } : {}), released, pictures };
}

/** Faster at a higher price, unfinished, or a cut-down one: found by searching, not offered first. */
const SPECIAL = /(?:^|[-_ ])(?:fast|free|preview|beta|exp|nano|lite|contributor|highspeed|turbo|latest|codex|image|audio|omni)(?:$|[-_ :])/i;

/** The service's reply as the picker's list: the newest of each family first, then the rest by name. */
export function parseServiceModels(id: ModelServiceId, reply: unknown): ServiceModel[] {
  if (id !== "opencode" && id !== "openrouter") return [];
  const all = list(obj(reply).data)
    .map((raw) => listed(id, raw))
    .filter((x): x is Listed => x !== null);
  const short = (x: Listed) => x.id.slice(x.id.lastIndexOf("/") + 1);
  const picks = (MODEL_SERVICES[id].families ?? []).flatMap((family) => {
    const of = all.filter((x) => x.pictures && family.test(short(x)) && !SPECIAL.test(short(x))).sort((a, b) => b.released - a.released);
    // The newest, and the newest cheap one when that isn't it.
    const cheap = of.find((x) => x.hint === LOW_COST);
    return [...new Set([of[0], ...(family.source === "^glm-" ? [cheap] : [])])].filter((x): x is Listed => !!x);
  });
  const rest = all.filter((x) => !picks.includes(x)).sort((a, b) => a.name.localeCompare(b.name));
  const plain = ({ released: _r, pictures: _p, ...x }: Listed): ServiceModel => x;
  return [...picks.map((x) => ({ ...plain(x), pick: true as const })), ...rest.map(plain)];
}

/** The service's models now; undefined when it has no list to read, or it couldn't be read. Sends no key. */
export async function fetchServiceModels(
  id: ModelServiceId,
  address = 0,
  o: { fetch?: typeof fetch; signal?: AbortSignal } = {},
): Promise<ServiceModel[] | undefined> {
  const url = MODEL_SERVICES[id].lists?.[address];
  if (!url) return undefined;
  try {
    const res = await (o.fetch ?? fetch)(url, { redirect: "error", ...(o.signal ? { signal: o.signal } : {}) });
    const models = res.ok ? parseServiceModels(id, await res.json()) : [];
    return models.length ? models : undefined;
  } catch {
    return undefined;
  }
}

/** The model a new key starts on: a known low-cost one the service still has, else the first it offers. */
export function firstModel(id: ModelServiceId, models: readonly ServiceModel[]): string {
  const known = MODEL_SERVICES[id].models[0].id;
  return !models.length || models.some((x) => x.id === known) ? known : (models.find((x) => x.pick) ?? models[0]!).id;
}
