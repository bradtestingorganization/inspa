import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CLIENT_WORKSPACE_AGENTS,
  ClientWorkspaceError,
  clientWorkspacesBody,
  clientWorkspacesPath,
  currentClientWorkspace,
  readClientWorkspaces,
  rulesSummary,
  setCurrentClientWorkspace,
} from "./client-workspaces.js";
import { getAgentFor, getGuestAgent } from "./agent/index.js";
import { readHouseRules, readProjectHouseRules } from "./rules.js";
import { PROVIDERS, resolveAgentSettings, writeSettings } from "./settings.js";
import type { ClaudeAgent } from "./agent/claude.js";

let dir: string;
let cfg: string;
let acme: string; // a client's repo
let globex: string; // another client's repo
let env: NodeJS.ProcessEnv;

const store = () => ({
  schemaVersion: 1,
  workspaces: [
    {
      id: "acme",
      name: "Acme",
      provider: "claude",
      model: "opus",
      rules: "- Visual only; no new colours\n- Allow `2px` for optical nudges",
      agentProvider: { kind: "bedrock", region: "eu-west-1", profile: "acme" },
    },
    { id: "globex", name: "Globex", provider: "openai", rules: "# Globex house rules\n\nUse <Button> always." },
    { id: "initech", name: "Initech", provider: "cursor", model: "not a model!" },
    { id: "bad id!", name: "Skipped" },
    { id: "nameless" },
  ],
  projects: {},
  extra: { kept: true },
});

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "inspa-client-ws-"));
  cfg = join(dir, "cfg");
  acme = join(dir, "acme-repo");
  globex = join(dir, "globex-repo");
  await mkdir(join(acme, "inspa"), { recursive: true });
  await mkdir(globex, { recursive: true });
  await writeFile(join(acme, "inspa", "rules.md"), "- Allow `3px`\n");
  await mkdir(cfg, { recursive: true });
  await writeFile(join(cfg, "workspaces.json"), JSON.stringify(store()));
  // No INSPA_AGENT / INSPA_MODEL: the workspace and the project decide.
  env = { INSPA_CONFIG_DIR: cfg };
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("client workspaces store (#1014)", () => {
  it("lives per user in the config folder, never in the repo", () => {
    expect(clientWorkspacesPath({ env })).toBe(join(cfg, "workspaces.json"));
    expect(clientWorkspacesPath({ env: {}, platform: "linux", home: "/home/a" })).toBe("/home/a/.config/inspa/workspaces.json");
  });

  it("reads usable workspaces and skips bad entries", () => {
    expect(readClientWorkspaces({ env }).workspaces.map((w) => w.id)).toEqual(["acme", "globex", "initech"]);
  });

  it("drops an agent or model runs can't use, so the list never shows an agent that isn't the one running", () => {
    expect(CLIENT_WORKSPACE_AGENTS).toEqual(PROVIDERS);
    expect(readClientWorkspaces({ env }).workspaces.find((w) => w.id === "initech")).toEqual({ id: "initech", name: "Initech" });
  });

  it("a run in one of the project's worktrees is under the project's workspace", async () => {
    await setCurrentClientWorkspace(acme, "acme", { env });
    const lane = join(acme, ".inspa", "worktrees", "lane-1");
    await mkdir(lane, { recursive: true });
    expect(currentClientWorkspace(lane, { env })?.id).toBe("acme");
    expect(readHouseRules(lane, env)?.allow).toEqual(["2px"]);
    expect(currentClientWorkspace(join(globex, ".inspa", "worktrees", "x"), { env })).toBeUndefined();
  });

  it("is empty, not an error, with no file or an unreadable one", async () => {
    expect(clientWorkspacesBody(acme, { env: { INSPA_CONFIG_DIR: join(dir, "none") } })).toEqual({ current: null, workspaces: [] });
    await writeFile(join(cfg, "workspaces.json"), "{ not json");
    expect(clientWorkspacesBody(acme, { env })).toEqual({ current: null, workspaces: [] });
  });

  it("lists id, name, provider, model and a one-line rules summary, never the cloud account or a key", () => {
    const body = clientWorkspacesBody(acme, { env });
    expect(body).toEqual({
      current: null,
      workspaces: [
        { id: "acme", name: "Acme", provider: "claude", model: "opus", rulesSummary: "Visual only; no new colours" },
        { id: "globex", name: "Globex", provider: "openai", rulesSummary: "Globex house rules" },
        { id: "initech", name: "Initech" },
      ],
    });
    expect(JSON.stringify(body)).not.toMatch(/bedrock|region|profile|agentProvider/);
  });

  it("remembers the workspace per project, keeps the rest of the file, and saves it readable by the user only", async () => {
    expect((await setCurrentClientWorkspace(acme, "acme", { env })).current).toBe("acme");
    await setCurrentClientWorkspace(globex, "globex", { env });
    expect(currentClientWorkspace(acme, { env })?.id).toBe("acme");
    expect(currentClientWorkspace(globex, { env })?.id).toBe("globex");
    expect(clientWorkspacesBody(globex, { env }).current).toBe("globex");
    const saved = JSON.parse(await readFile(join(cfg, "workspaces.json"), "utf8"));
    expect(saved.extra).toEqual({ kept: true });
    expect(saved.workspaces).toHaveLength(5);
    if (process.platform !== "win32") expect((await stat(join(cfg, "workspaces.json"))).mode & 0o777).toBe(0o600);
    // Nothing was written into either repo.
    await expect(stat(join(acme, ".inspa"))).rejects.toThrow();
    await expect(stat(join(globex, ".inspa"))).rejects.toThrow();

    expect((await setCurrentClientWorkspace(acme, null, { env })).current).toBeNull();
    expect(currentClientWorkspace(acme, { env })).toBeUndefined();
    expect(currentClientWorkspace(globex, { env })?.id).toBe("globex");
  });

  it("refuses an unknown id or a bad one with a one-line error", async () => {
    await expect(setCurrentClientWorkspace(acme, "umbrella", { env })).rejects.toThrow(ClientWorkspaceError);
    await expect(setCurrentClientWorkspace(acme, 42, { env })).rejects.toThrow(ClientWorkspaceError);
    expect(currentClientWorkspace(acme, { env })).toBeUndefined();
  });

  it("summarises the first line of the rules", () => {
    expect(rulesSummary(undefined)).toBeUndefined();
    expect(rulesSummary("\n\n## Rules\n- a")).toBe("Rules");
    expect(rulesSummary("1. " + "x".repeat(300))).toHaveLength(120);
  });
});

describe("runs under a client workspace (#1014)", () => {
  it("use the workspace's provider and model in place of the project's, and GET /api/settings resolved says so", async () => {
    await writeSettings(acme, { provider: "fake", model: "sonnet", planModel: "haiku" });
    expect(resolveAgentSettings(acme, env)).toMatchObject({ provider: "fake", edit: "sonnet", plan: "haiku" });
    expect(resolveAgentSettings(acme, env).workspace).toBeUndefined();

    await setCurrentClientWorkspace(acme, "acme", { env });
    expect(resolveAgentSettings(acme, env)).toMatchObject({
      provider: "claude",
      edit: "opus",
      options: "opus",
      plan: "opus",
      workspace: { id: "acme", name: "Acme" },
    });
  });

  it("a workspace that switches the agent without a model runs that agent's default, not the project's model", async () => {
    await writeSettings(globex, { provider: "claude", model: "opus" });
    await setCurrentClientWorkspace(globex, "globex", { env });
    expect(resolveAgentSettings(globex, env)).toMatchObject({ provider: "openai", edit: "default", plan: "default" });
  });

  it("the environment still wins (INSPA_AGENT=fake in tests and demos)", async () => {
    await setCurrentClientWorkspace(acme, "acme", { env });
    expect(resolveAgentSettings(acme, { ...env, INSPA_AGENT: "fake" })).toMatchObject({ provider: "fake", edit: "opus" });
  });

  it("use the workspace's house rules in place of the repo's; the House rules dialog still edits the repo's file", async () => {
    expect(readHouseRules(acme, env)?.allow).toEqual(["3px"]);
    await setCurrentClientWorkspace(acme, "acme", { env });
    const rules = readHouseRules(acme, env)!;
    expect(rules.text).toContain("Visual only; no new colours");
    expect(rules.allow).toEqual(["2px"]);
    expect(rules.file).toContain("Acme");
    expect(readProjectHouseRules(acme)?.allow).toEqual(["3px"]);
  });

  it("one client's cloud account never runs on another client's repo", async () => {
    await setCurrentClientWorkspace(acme, "acme", { env });
    await writeSettings(globex, { provider: "claude" });
    const a = getAgentFor(acme, "edit", env) as ClaudeAgent;
    expect(a.name).toBe("claude");
    expect(a.model).toBe("opus");
    expect(a.provider).toEqual({ kind: "bedrock", region: "eu-west-1", profile: "acme" });
    // Globex's repo, not under Acme: the user's own login, never Acme's Bedrock account.
    const g = getAgentFor(globex, "edit", env) as ClaudeAgent;
    expect(g.provider).toEqual({ kind: "anthropic" });
    // A guest's run on Acme's repo goes through Acme's account too, never the user's own.
    expect((getGuestAgent(acme, "claude", env) as ClaudeAgent).provider).toEqual({ kind: "bedrock", region: "eu-west-1", profile: "acme" });
  });

  it("with no workspace picked, runs are exactly as before", async () => {
    await writeSettings(globex, { provider: "fake", model: "sonnet" });
    expect(resolveAgentSettings(globex, env)).toMatchObject({ provider: "fake", edit: "sonnet" });
    expect(getAgentFor(globex, "edit", env).name).toBe("fake");
  });
});
