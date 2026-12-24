import { describe, expect, it } from "vitest";
import { MODEL_SERVICE_IDS } from "@inspa/protocol";
import { checkServiceKey, fetchServiceModels, firstModel, MODEL_SERVICES, parseServiceModels, serviceEnv } from "./model-services.js";

const KEY = ["test", "key", "123456"].join("-");
type Call = { url: string; init: RequestInit };
/** Answers each request in turn, the last one for the rest. */
function site(...answers: Array<[status: number, body?: unknown] | Error>) {
  const calls: Call[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    const a = answers[Math.min(calls.push({ url, init }), answers.length) - 1]!;
    if (a instanceof Error) throw a;
    return new Response(JSON.stringify(a[1] ?? {}), { status: a[0] });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls };
}

describe("a run's environment on a model service", () => {
  it("has the service's address, key and model, and no other account", () => {
    const env = serviceEnv({ id: "opencode", key: KEY, address: 1 }, "glm-5.4", {
      PATH: "/bin",
      ANTHROPIC_API_KEY: "mine",
      ANTHROPIC_CUSTOM_HEADERS: "x: y",
      CLAUDE_CODE_USE_BEDROCK: "1",
      CLAUDE_CODE_OAUTH_TOKEN: "mine",
    });
    expect(env).toMatchObject({
      PATH: "/bin",
      ANTHROPIC_BASE_URL: "https://opencode.ai/inference",
      ANTHROPIC_AUTH_TOKEN: KEY,
      ANTHROPIC_API_KEY: "",
      ANTHROPIC_DEFAULT_HAIKU_MODEL: "glm-5.4",
      // Without it a project's own settings could send the key somewhere else.
      CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: "1",
    });
    expect(Object.values(env)).not.toContain("mine");
    expect(env).not.toHaveProperty("CLAUDE_CODE_USE_BEDROCK");
    expect(env).not.toHaveProperty("ANTHROPIC_CUSTOM_HEADERS");
  });

  it("Claude with a key uses Claude's own models by name", () => {
    const env = serviceEnv({ id: "claude-api", key: KEY }, "sonnet", {});
    expect(env).toMatchObject({ ANTHROPIC_API_KEY: KEY, ANTHROPIC_BASE_URL: "https://api.anthropic.com" });
    expect(env).not.toHaveProperty("ANTHROPIC_AUTH_TOKEN");
    expect(env).not.toHaveProperty("ANTHROPIC_DEFAULT_OPUS_MODEL");
  });

  it("every address is https, and none ends in a slash", () => {
    for (const id of MODEL_SERVICE_IDS) for (const a of MODEL_SERVICES[id].addresses) expect(a).toMatch(/^https:\/\/.*[^/]$/);
  });
});

describe("checking a key", () => {
  it("goes on to the second address when the first has no plan for it", async () => {
    const { fetch, calls } = site([402, { error: { message: "no plan" } }], [200]);
    expect(await checkServiceKey("opencode", KEY, { fetch })).toEqual({ ok: true, address: 1 });
    expect(calls.map((c) => c.url)).toEqual(["https://opencode.ai/inference/go/v1/messages", "https://opencode.ai/inference/v1/messages"]);
    expect(calls[0]!.init).toMatchObject({ redirect: "error", headers: { authorization: `Bearer ${KEY}` } });
  });

  it("says in words why not, and never repeats the key", async () => {
    const why = async (...a: Parameters<typeof site>) => {
      const r = await checkServiceKey("deepseek", KEY, { fetch: site(...a).fetch });
      return r.ok ? "ok" : r.message;
    };
    expect(await why([401, { error: `bad key ${KEY}` }])).toMatch(/^DeepSeek didn't accept this key/);
    expect(await why([402, { error: "Insufficient Balance" }])).toMatch(/has no credit/);
    expect(await why([500, KEY])).toBe("DeepSeek couldn't check the key just now (500). Try again in a minute.");
    expect(await why(new Error("ENOTFOUND"))).toMatch(/couldn't be reached/);
    // Busy: the key was accepted.
    expect(await why([429])).toBe("ok");
  });
});

describe("a service's models", () => {
  const go = (id: string, released: string, output: number, more: object = {}) => ({
    id,
    name: id.toUpperCase(),
    type: "chat",
    release_date: released,
    modalities: { input: ["text", "image/png"] },
    capabilities: { tools: { supported: true } },
    cost: { text: { output: { price: output } } },
    ...more,
  });
  const reply = {
    data: [
      go("glm-5.3", "2026-08-14", 4.4, { modalities: { input: ["text"] } }),
      go("glm-5.3-flash", "2026-08-26", 0.5),
      go("glm-5.4", "2026-12-03", 4.4),
      go("glm-5.4-fast", "2026-12-20", 9),
      go("kimi-k3", "2026-07-16", 15),
      go("kimi-k3.1", "2026-10-16", 20),
      go("speech-1", "2026-10-16", 1, { type: "audio" }),
      go("no-tools", "2026-10-16", 1, { capabilities: { tools: { supported: false } } }),
      go("bad id\n", "2026-10-16", 1),
      null,
    ],
  };

  it("offers the newest of each family first, then the rest, and only ones that can edit", () => {
    const models = parseServiceModels("opencode", reply);
    expect(models.filter((m) => m.pick).map((m) => [m.id, m.hint])).toEqual([
      ["glm-5.4", ""],
      ["glm-5.3-flash", "Low cost"],
      ["kimi-k3.1", "High cost"],
    ]);
    expect(models.filter((m) => !m.pick).map((m) => m.id)).toEqual(["glm-5.3", "glm-5.4-fast", "kimi-k3"]);
    expect(models.find((m) => m.id === "glm-5.3")?.hint).toBe("Can't see pictures");
  });

  it("reads OpenRouter's list", () => {
    const row = (id: string, more: object = {}) => ({
      id,
      name: "Google: Gemini 4",
      created: 1,
      architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
      pricing: { completion: "0.00002" },
      supported_parameters: ["tools"],
      endpoints: ["/api/v1/messages"],
      ...more,
    });
    const data = [row("google/gemini-4"), row("google/gemini-4:batch"), row("google/embed", { endpoints: ["/api/v1/embeddings"] })];
    expect(parseServiceModels("openrouter", { data })).toEqual([{ id: "google/gemini-4", name: "Gemini 4", hint: "High cost", pick: true }]);
  });

  it("sends no key for the list, and a list that can't be read is left as it was", async () => {
    const { fetch, calls } = site([200, reply]);
    expect(await fetchServiceModels("opencode", 0, { fetch })).toHaveLength(6);
    expect(calls[0]!.init.headers).toBeUndefined();
    expect(await fetchServiceModels("opencode", 0, { fetch: site([500]).fetch })).toBeUndefined();
    expect(await fetchServiceModels("kimi", 0, { fetch })).toBeUndefined();
  });

  it("a new key starts on the low-cost model while the service has it", () => {
    expect(firstModel("opencode", parseServiceModels("opencode", reply))).toBe("glm-5.3-flash");
    expect(
      firstModel("opencode", [
        { id: "a", name: "A", hint: "" },
        { id: "b", name: "B", hint: "", pick: true },
      ]),
    ).toBe("b");
  });
});
