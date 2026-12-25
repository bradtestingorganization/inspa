import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getAgentFor } from "./agent/index.js";
import { readKnownModels, refreshKnownModels } from "./known-models.js";
import { effortFor, providerCatalog, resolveAgentSettings, writeSettings } from "./settings.js";

let dir: string;
let root: string;
let env: NodeJS.ProcessEnv;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "inspa-known-"));
  root = path.join(dir, "app");
  mkdirSync(root);
  env = { PATH: process.env.PATH, INSPA_CONFIG_DIR: path.join(dir, "config") };
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A stand-in for Codex's app server: answers the three requests Inspa sends. */
function codex(model: string | null): string {
  const file = path.join(dir, "codex.mjs");
  const row = (id: string, efforts: string[], isDefault = false) => ({
    id,
    displayName: id.toUpperCase(),
    isDefault,
    hidden: false,
    supportedReasoningEfforts: efforts.map((reasoningEffort) => ({ reasoningEffort })),
    defaultReasoningEffort: "low",
  });
  const replies = { 1: {}, 2: { data: [row("gpt-9-sol", ["low", "high", "max"], true), row("gpt-9-luna", ["low", "high"])] }, 3: { config: { model } } };
  writeFileSync(
    file,
    `#!${process.execPath}
import { createInterface } from "node:readline";
const replies = ${JSON.stringify(replies)};
createInterface({ input: process.stdin }).on("line", (l) => { const { id } = JSON.parse(l); if (id) console.log(JSON.stringify({ id, result: replies[id] })); });
`,
    { mode: 0o755 },
  );
  return file;
}

describe.skipIf(process.platform === "win32")("the models an agent says it has", () => {
  it("are kept, name the model in use, and settle how much it thinks", async () => {
    const at = { ...env, INSPA_AGENT: "openai" };
    expect(resolveAgentSettings(root, at)).not.toHaveProperty("effort");
    await refreshKnownModels(root, "openai", codex(null), undefined, at);
    expect(readKnownModels(root, "openai", at)?.usual).toBe("gpt-9-sol");
    expect(providerCatalog(root, at).find((p) => p.id === "openai")).toMatchObject({
      usual: "gpt-9-sol",
      models: [{ name: "GPT-9 SOL" }, { name: "GPT-9 LUNA" }],
    });
    expect(resolveAgentSettings(root, at)).toMatchObject({ edit: "default", effort: "low" });

    await writeSettings(root, { effort: "max" });
    expect(resolveAgentSettings(root, at).effort).toBe("max");
    expect((getAgentFor(root, "edit", at) as unknown as { options: object }).options).toMatchObject({ effort: "max" });
    // A model without that step thinks as much as it does on its own.
    await writeSettings(root, { model: "gpt-9-luna" });
    expect(resolveAgentSettings(root, at)).toMatchObject({ edit: "gpt-9-luna", effort: "low" });
    expect(effortFor(root, "openai", "gpt-9-luna", "max", at)).toEqual({ shown: "low" });
  });

  it("stay as they were when the agent can't be asked", async () => {
    await refreshKnownModels(root, "openai", codex(null), undefined, env);
    await expect(refreshKnownModels(root, "openai", path.join(dir, "missing"), undefined, env)).rejects.toThrow();
    expect(readKnownModels(root, "openai", env)?.models).toHaveLength(2);
  });
});

describe("how much a model thinks", () => {
  it("refuses a step there isn't, and passes a saved one to Claude before it was asked", async () => {
    await expect(writeSettings(root, { effort: "lots" })).rejects.toThrow(/effort/);
    await writeSettings(root, { effort: "high" });
    const agent = getAgentFor(root, "edit", { ...env, INSPA_AGENT: "claude" }) as unknown as { options: object };
    expect(agent.options).toMatchObject({ effort: "high" });
    await writeSettings(root, { effort: "" });
    expect(effortFor(root, "claude", "default", undefined, env)).toEqual({});
  });

  it("asks another company's model only for a step it has", () => {
    expect(effortFor(root, "opencode", "glm-5.3-flash", undefined, env)).toEqual({});
    const added = path.join(dir, "config");
    mkdirSync(added);
    const models = [
      { id: "a", name: "A", hint: "", efforts: ["low", "medium", "xhigh"] },
      { id: "b", name: "B", hint: "" },
    ];
    writeFileSync(path.join(added, "model-keys.json"), JSON.stringify({ opencode: { key: "k", model: "a", models } }));
    expect(effortFor(root, "opencode", "a", undefined, env)).toEqual({ run: "medium", shown: "medium" });
    expect(effortFor(root, "opencode", "a", "max", env)).toEqual({ run: "medium", shown: "medium" });
    expect(effortFor(root, "opencode", "a", "low", env)).toEqual({ run: "low", shown: "low" });
    expect(effortFor(root, "opencode", "b", "low", env)).toEqual({});
  });
});
