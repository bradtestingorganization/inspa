import { describe, expect, it } from "vitest";
import { AgentNameSchema, AgentProviderSchema, findCommand } from "./index.js";

/** The answers below are shaped as cli `routes/settings.ts`, `controls.ts`, `recipes.ts`, `workspace.ts` and `app-routes.ts` build them. */
const cmd = (method: "GET" | "POST" | "PUT", path: string) => {
  const c = findCommand(method, path);
  if (!c) throw new Error(`no command for ${method} ${path}`);
  return c;
};

describe("project commands", () => {
  it("are found by method and path", () => {
    const names: Array<["GET" | "POST" | "PUT", string, string]> = [
      ["GET", "/api/settings", "project.settings"],
      ["PUT", "/api/settings", "project.saveSettings"],
      ["GET", "/api/settings/drafts-location", "project.draftsLocation"],
      ["PUT", "/api/settings/drafts-location", "project.saveDraftsLocation"],
      ["GET", "/api/agent-provider", "project.agentProvider"],
      ["PUT", "/api/agent-provider", "project.saveAgentProvider"],
      ["GET", "/api/rules", "project.rules"],
      ["PUT", "/api/rules", "project.saveRules"],
      ["GET", "/api/controls", "project.controls"],
      ["PUT", "/api/controls", "project.saveControls"],
      ["GET", "/api/recipes", "project.recipes"],
      ["POST", "/api/recipes", "project.saveRecipe"],
      ["GET", "/api/workspace", "project.workspace"],
      ["PUT", "/api/workspace", "project.saveWorkspace"],
      ["GET", "/api/routes", "project.routes"],
      ["GET", "/api/sections", "project.sections"],
    ];
    for (const [method, path, name] of names) expect(findCommand(method, path)?.name, `${method} ${path}`).toBe(name);
    expect(findCommand("HEAD", "/api/routes")?.name).toBe("project.routes");
    expect(findCommand("POST", "/api/routes")).toBeUndefined();
  });

  it("check the agent settings", () => {
    const get = cmd("GET", "/api/settings");
    const reply = {
      settings: { schemaVersion: 1, provider: "claude", model: "sonnet" },
      resolved: { provider: "claude", edit: "sonnet", options: "sonnet", plan: "sonnet", env: {} },
      providers: [{ id: "claude", label: "Claude Code (your login)", available: true, models: [{ id: "default", hint: "Your default" }] }],
    };
    expect(get.response.safeParse(reply).success).toBe(true);
    expect(get.response.safeParse({ ...reply, settings: { schemaVersion: 1, provider: "gemini" } }).success).toBe(false);

    // INSPA_AGENT=cursor: core resolveAgentSettings answers the environment's agent, which is not a settings provider.
    const cursor = { ...reply, resolved: { ...reply.resolved, provider: "cursor", env: { provider: "cursor" } } };
    expect(get.response.safeParse(cursor).success).toBe(true);
    expect(cmd("PUT", "/api/settings").response.safeParse(cursor).success).toBe(true);
    expect(get.response.safeParse({ ...reply, settings: { schemaVersion: 1, provider: "cursor" } }).success).toBe(false);
    expect(get.response.safeParse({ ...reply, providers: [{ ...reply.providers[0], id: "cursor" }] }).success).toBe(false);

    const put = cmd("PUT", "/api/settings");
    expect(put.request.safeParse({ provider: "openai", model: "claude-sonnet-5", planModel: "" }).success).toBe(true);
    expect(put.request.safeParse({ model: null }).success).toBe(true);
    expect(put.request.safeParse({ model: "has space" }).success).toBe(false);
    expect(put.request.safeParse({ provider: "gemini" }).success).toBe(false);

    // #314 (C10): a daily cost cap per agent.
    expect(get.response.safeParse({ ...reply, settings: { schemaVersion: 1, costCaps: { claude: 5, openai: 2.5 } } }).success).toBe(true);
    // An unknown agent is not described (core refuses it without quoting it back, #1572); the schema drops it.
    const unknownAgent = get.response.safeParse({ ...reply, settings: { schemaVersion: 1, costCaps: { gemini: 5 } } });
    expect(unknownAgent.success && unknownAgent.data.settings.costCaps).toEqual({});
    expect(get.response.safeParse({ ...reply, settings: { schemaVersion: 1, costCaps: { claude: 0 } } }).success).toBe(false);
    expect(put.request.safeParse({ costCaps: { claude: 5 } }).success).toBe(true);
    expect(put.request.safeParse({ costCaps: { claude: null } }).success).toBe(true);
    expect(put.request.safeParse({ costCaps: null }).success).toBe(true);
    expect(put.request.safeParse({ costCaps: { claude: -1 } }).success).toBe(false);
    expect(put.request.safeParse({ costCaps: { claude: "5" } }).success).toBe(false);
  });

  it("check inspa's MCP server status (#314, C10)", () => {
    const status = cmd("GET", "/api/mcp/status");
    expect(status.name).toBe("project.mcpStatus");
    const running = {
      state: "running",
      clients: ["claude-code"],
      processes: [{ pid: 4242, client: "claude-code", startedAt: "2026-11-30T12:00:00.000Z" }],
      configured: [".mcp.json"],
      command: "npx inspa mcp",
    };
    expect(status.response.safeParse(running).success).toBe(true);
    expect(status.response.safeParse({ state: "stopped", clients: [], processes: [], configured: [], command: "npx inspa mcp" }).success).toBe(true);
    expect(status.response.safeParse({ ...running, state: "connected" }).success).toBe(false);
    expect(status.response.safeParse({ ...running, processes: [{ pid: 0, startedAt: "x" }] }).success).toBe(false);
  });

  it("check the House rules and the designer controls", () => {
    const rules = cmd("PUT", "/api/rules");
    expect(rules.request.safeParse({ text: "- Allow `#fff`" }).success).toBe(true);
    expect(rules.request.safeParse({ text: 3 }).success).toBe(false);
    expect(rules.request.safeParse({ text: "x".repeat(64_001) }).success).toBe(false);
    expect(rules.response.safeParse({ file: ".inspa/rules.md", text: "", truncated: false, allow: [] }).success).toBe(true);

    const controls = cmd("PUT", "/api/controls");
    expect(controls.request.safeParse({ scope: "screen", askFirst: true, lock: "src/App.tsx:12:5" }).success).toBe(true);
    expect(controls.request.safeParse({ unlock: "src/App.tsx:12", locks: ["src/a.tsx:1"] }).success).toBe(true);
    expect(controls.request.safeParse({ scope: "page" }).success).toBe(false);
    expect(controls.request.safeParse({ askFirst: "yes" }).success).toBe(false);
    expect(controls.request.safeParse({ lock: "src/App.tsx" }).success).toBe(false);
    expect(controls.request.safeParse({ lock: "../etc/passwd:1" }).success).toBe(false);
    expect(controls.request.safeParse({ lock: "/abs/App.tsx:1" }).success).toBe(false);
    expect(controls.request.safeParse({ visualOnly: false }).success).toBe(true);
    expect(controls.request.safeParse({ visualOnly: "no" }).success).toBe(false);
    const approval = { maxFiles: 5, newDependencies: true, lockedElements: true };
    const guests = { allowRuns: true, approveEachRun: true };
    expect(controls.response.safeParse({ scope: "component", locks: ["src/App.tsx:12"], askFirst: false, visualOnly: true, approval, guests }).success).toBe(
      true,
    );
    expect(controls.response.safeParse({ scope: "component", locks: [], askFirst: false, visualOnly: true, approval }).success).toBe(false);
    expect(controls.request.safeParse({ guests: { approveEachRun: false } }).success).toBe(true);
    expect(controls.request.safeParse({ guests: { allowRuns: "no" } }).success).toBe(false);
    expect(controls.response.safeParse({ scope: "component", locks: [], askFirst: false, approval }).success).toBe(false);
    expect(controls.response.safeParse({ scope: "component", locks: [], askFirst: false, visualOnly: true }).success).toBe(false);
    expect(controls.request.safeParse({ approval: { maxFiles: 2 } }).success).toBe(true);
    expect(controls.request.safeParse({ approval: { maxFiles: -1 } }).success).toBe(false);
    expect(controls.request.safeParse({ approval: { lockedElements: "no" } }).success).toBe(false);
  });

  it("check a recipe", () => {
    const save = cmd("POST", "/api/recipes");
    expect(save.request.safeParse({ name: "Tighten", prompt: "Use the 8px scale", scope: "element", checks: ["design"] }).success).toBe(true);
    expect(save.request.safeParse({ name: " ", prompt: "x" }).success).toBe(false);
    expect(save.request.safeParse({ name: "x", prompt: "y", checks: ["lint"] }).success).toBe(false);
    const listed = { name: "Critique this screen", prompt: "…", scope: "screen", checks: ["design"], builtIn: true, readOnly: true, text: "…" };
    expect(save.response.safeParse({ recipes: [listed], file: "inspa.config.json" }).success).toBe(true);
    expect(cmd("GET", "/api/recipes").response.safeParse({ recipes: [{ name: "a", prompt: "b" }] }).success).toBe(true);
  });

  it("check the canvas layout", () => {
    const screen = { id: "s1", route: "/", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 };
    const workspace = {
      schemaVersion: 2,
      screens: [{ ...screen, theme: "dark", branch: "main", states: ["loading"] }],
      sections: [{ id: "a", name: "Billing", x: 0, y: 0, w: 10, h: 10, screens: ["s1"], kind: "pages" }],
      flows: [{ id: "f", name: "Flow", screens: ["s1"] }],
      components: [{ id: "c", name: "Button", file: "src/Button.tsx", x: 0, y: 0, w: 1, h: 1, rows: [{ prop: "size", values: ["sm"] }] }],
      scratch: [
        { id: "n", kind: "note", x: 0, y: 0, w: 1, h: 1, text: "hi" },
        {
          id: "k",
          kind: "sketch",
          x: 0,
          y: 0,
          w: 1,
          h: 1,
          name: "Sketch",
          marks: [
            {
              kind: "pen",
              points: [
                { x: 0, y: 0 },
                { x: 1, y: 1 },
              ],
            },
          ],
        },
      ],
    };
    const get = cmd("GET", "/api/workspace");
    expect(get.response.safeParse({ workspace, fresh: true }).success).toBe(true);
    expect(get.response.safeParse({ workspace: { ...workspace, schemaVersion: 1 } }).success).toBe(false);

    const put = cmd("PUT", "/api/workspace");
    expect(put.request.safeParse(workspace).success).toBe(true);
    // A version 1 layout, and a preset screen without its size.
    expect(put.request.safeParse({ screens: [{ id: "s1", route: "/", viewport: "phone", x: 0, y: 0 }] }).success).toBe(true);
    expect(put.request.safeParse({ schemaVersion: 3, screens: [] }).success).toBe(false);
    expect(put.request.safeParse({ screens: [{ ...screen, route: "pricing" }] }).success).toBe(false);
    expect(put.request.safeParse({ screens: [{ ...screen, viewport: "watch" }] }).success).toBe(false);
    expect(put.response.safeParse({ workspace }).success).toBe(true);
  });

  it("check the app's routes", () => {
    const routes = cmd("GET", "/api/routes");
    const route = { path: "/invoices/:id", label: "Invoice", dynamic: true, source: "router", file: "src/App.tsx", line: 12 };
    expect(routes.response.safeParse({ router: "react-router", routes: [route] }).success).toBe(true);
    expect(routes.response.safeParse({ router: "none", routes: [] }).success).toBe(true);
    expect(routes.response.safeParse({ router: "next", routes: [] }).success).toBe(false);
  });

  it("check the shared sections (#1413)", () => {
    const sections = cmd("GET", "/api/sections");
    const header = {
      name: "site-header",
      tag: "site-header",
      file: "components/site-header.html",
      pages: ["about.html", "index.html"],
      uses: 2,
      usesByPage: { "about.html": 1, "index.html": 1 },
      label: "2 pages",
    };
    expect(sections.response.safeParse({ sections: [header] }).success).toBe(true);
    expect(sections.response.safeParse({ sections: [] }).success).toBe(true);
    expect(sections.response.safeParse({ sections: [{ ...header, uses: "2" }] }).success).toBe(false);
    expect(sections.response.safeParse({ sections: [{ ...header, usesByPage: { "index.html": -1 } }] }).success).toBe(false);
    expect(sections.response.safeParse({ sections: [{ ...header, label: undefined }] }).success).toBe(false);
    expect(findCommand("POST", "/api/sections")).toBeUndefined();
  });

  it("check the agent provider (#241)", () => {
    const put = cmd("PUT", "/api/agent-provider");
    for (const ok of [
      { kind: "anthropic" },
      { kind: "bedrock", region: "eu-west-1" },
      { kind: "bedrock", region: "eu-west-1", profile: "design-team" },
      { kind: "vertex", projectId: "acme-design-42", region: "us-east5" },
      {
        kind: "azure-openai",
        endpoint: "https://acme-ai.openai.azure.com",
        deployment: "gpt-6-sol-prod",
        apiVersion: "2025-04-01-preview",
        apiKeyEnv: "ACME_KEY",
      },
    ]) {
      expect(put.request.safeParse(ok).success, JSON.stringify(ok)).toBe(true);
      expect(AgentProviderSchema.safeParse(ok).success).toBe(true);
    }
    for (const bad of [
      { kind: "vertex", region: "us-east5" },
      { kind: "bedrock" },
      { kind: "azure-openai", endpoint: "http://acme-ai.openai.azure.com", deployment: "d" },
      { kind: "azure-openai", endpoint: "https://acme-ai.openai.azure.com", deployment: "d", apiKeyEnv: "lower" },
      { kind: "openai-direct" },
    ]) {
      expect(put.request.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    const get = cmd("GET", "/api/agent-provider");
    const file = "/home/d/.config/inspa/settings.json";
    expect(
      get.response.safeParse({ provider: { kind: "bedrock", region: "eu-west-1" }, label: "Amazon Bedrock (eu-west-1)", problem: null, file }).success,
    ).toBe(true);
    expect(get.response.safeParse({ provider: null, label: null, problem: { message: "needs projectId", fix: "Set it" }, file }).success).toBe(true);
    expect(AgentNameSchema.options).toEqual(["claude", "openai", "fake"]);
  });
});
