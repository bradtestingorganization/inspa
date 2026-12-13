/** Commands: the server's health, the editor's config and first-run setup (cli `routes/meta.ts`, `setup.ts`). */

import { z } from "zod";
import { defineCommand, NoRequestSchema } from "./command.js";

export const healthCommand = defineCommand({
  name: "setup.health",
  group: "setup",
  method: "GET",
  path: "/api/health",
  summary: "Is the project server up, and which app it serves.",
  request: NoRequestSchema,
  response: z.object({ ok: z.literal(true), appUrl: z.string() }),
});

export const configCommand = defineCommand({
  name: "setup.config",
  group: "setup",
  method: "GET",
  path: "/api/config",
  summary:
    "What the editor needs at start: the app's URL, whether edits are on, the project's name for the breadcrumb, and the app's framework and styling for the Design tab's Project rows (each left out when it can't be told).",
  request: NoRequestSchema,
  response: z.object({
    appUrl: z.string(),
    edit: z.boolean(),
    project: z.string().optional(),
    /** A draft's own name from Home (#1258; its `inspa/draft.json`), read on each request so a rename shows at once. */
    draftName: z.string().optional(),
    /** Display label: `Vite + React`, `Next.js + React` (cli `projectFramework`). */
    framework: z.string().optional(),
    /** `Tailwind v4`, `Tailwind v3`, `CSS Modules` or `Plain CSS` (cli `projectStyling`). */
    styling: z.string().optional(),
    /**
     * With `inspa --url https://…` (a deployed preview plus the repo clone, #851): edits are written to the clone, and
     * the frame shows them after the preview is deployed again (`redeploy`), or the clone could run its own dev server
     * (`local`, its `command`). `message` is one sentence for the designer, with no git words. Left out for a dev server.
     */
    frameUpdates: z
      .discriminatedUnion("via", [
        z.object({ via: z.literal("redeploy"), preview: z.string(), message: z.string() }),
        z.object({
          via: z.literal("local"),
          preview: z.string(),
          command: z.string(),
          message: z.string(),
          /** The clone's dev server, once started (`POST /api/frame-updates/local`): edits show there at once. */
          local: z.object({ url: z.string() }).optional(),
        }),
      ])
      .optional(),
  }),
});

/** Where the screenshot browser stands (core `BrowserStatus`). */
export const BrowserStatusSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("unknown") }),
  z.object({ state: z.literal("checking") }),
  z.object({ state: z.literal("downloading"), message: z.string() }),
  z.object({ state: z.literal("ready"), browser: z.string() }),
  z.object({ state: z.literal("unavailable"), reason: z.string() }),
]);
export type BrowserStatus = z.infer<typeof BrowserStatusSchema>;

/** The "Get Claude Code" action (#1390). */
const GetAgentActionSchema = z.object({ id: z.literal("get-claude-code"), label: z.string() });

/** Is the agent's program on this computer (#1390, cli `AgentInstall`). */
export const AgentInstallSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("installed"), source: z.enum(["override", "path", "folder", "fetched", "bundled"]), path: z.string().optional() }),
  z.object({ state: z.literal("not-installed"), message: z.string(), action: GetAgentActionSchema.optional() }),
  z.object({ state: z.literal("downloading"), message: z.string(), received: z.number(), total: z.number().optional(), version: z.string().optional() }),
  z.object({ state: z.literal("failed"), message: z.string(), action: GetAgentActionSchema.optional() }),
]);
export type AgentInstall = z.infer<typeof AgentInstallSchema>;

/** `GET /api/setup` (cli `SetupInfo`). */
export const SetupInfoSchema = z.object({
  agent: z.string(),
  /** Null when the agent needs no sign-in (the fake agent). */
  signIn: z.object({ signedIn: z.boolean(), message: z.string(), fix: z.string().optional() }).nullable(),
  browser: BrowserStatusSchema,
  /** #1390: null for agents inspa doesn't look for (fake, cursor). Optional for servers from before it. */
  install: AgentInstallSchema.nullable().optional(),
});
export type SetupInfo = z.infer<typeof SetupInfoSchema>;

export const setupCommand = defineCommand({
  name: "setup.status",
  group: "setup",
  method: "GET",
  path: "/api/setup",
  summary: "First-run setup: is the agent signed in, is there a screenshot browser. 404 when the CLI gave the server none.",
  request: NoRequestSchema,
  response: SetupInfoSchema,
});

/**
 * Sign the agent in (#1442, PM-Specs-ON › ON-4: "a Sign in button that runs the agent's own login"). inspa never mints,
 * stores or proxies tokens: the daemon runs the agent's own login (a browser login, the agent writes its own
 * credentials), or hands the agent the user's API key on its stdin so the agent stores it. The key is never written to
 * inspa's files or logs and never echoed back. Progress goes out as `agent.signin` events; the reply is the sign-in
 * status once the login ended (as `setup.status` reports it). `:agent` is the selected agent (`claude`, `openai`,
 * `fake`); another agent is 409. 400 when the agent can't take a key this way.
 */
export const AgentSignInRequestSchema = z.object({ apiKey: z.string().min(1).max(4096).optional() }).strict();
export type AgentSignInRequest = z.infer<typeof AgentSignInRequestSchema>;
export const AgentSignInResultSchema = z.object({ signedIn: z.boolean(), message: z.string(), fix: z.string().optional() });
export type AgentSignInResult = z.infer<typeof AgentSignInResultSchema>;

export const agentSignInCommand = defineCommand({
  name: "setup.agentSignIn",
  group: "setup",
  method: "POST",
  path: "/api/agents/:agent/sign-in",
  summary: "Run the agent's own login (or give it an API key to store), then report whether it is signed in.",
  request: AgentSignInRequestSchema,
  response: AgentSignInResultSchema,
});

/**
 * Where the agent's own login is (#1806, PM-Specs-ON › ON-3, ON-7): `running` while `setup.agentSignIn` waits on it
 * (with the sign-in page the agent printed, when it printed one), then `signed-in` or `failed` with one line, until
 * the next sign-in. `idle` when none ran for this agent since the daemon started. The editor shows a waiting state
 * from this (or the `agent.signin` events) and offers Cancel (`setup.agentSignIn.cancel`).
 */
export const AgentSignInStatusSchema = z.object({
  state: z.enum(["idle", "running", "signed-in", "failed"]),
  /** One line for the designer (`signed-in`, `failed`). */
  message: z.string().max(2000).optional(),
  /** The sign-in page the agent printed, when it printed one (`running`). */
  url: z.string().url().max(2000).optional(),
});
export type AgentSignInStatus = z.infer<typeof AgentSignInStatusSchema>;

export const agentSignInStatusCommand = defineCommand({
  name: "setup.agentSignIn.status",
  group: "setup",
  method: "GET",
  path: "/api/agents/:agent/sign-in",
  summary: "Whether the agent's own login is running, signed in or failed (and the sign-in page it printed).",
  request: NoRequestSchema,
  response: AgentSignInStatusSchema,
});

/**
 * Cancel (#1806): stop the agent's login that is running; the pending `setup.agentSignIn` then replies (signed out,
 * unless the agent finished first) and an `agent.signin` `failed` event says "Sign-in cancelled.". `cancelled` is false
 * when no login was running for this agent. Nothing the agent wrote is touched.
 */
export const agentSignInCancelCommand = defineCommand({
  name: "setup.agentSignIn.cancel",
  group: "setup",
  method: "POST",
  path: "/api/agents/:agent/sign-in/cancel",
  summary: "Stop the agent's own login that is running.",
  request: NoRequestSchema,
  response: z.object({ cancelled: z.boolean() }),
});

/**
 * The clone's own dev server while the app is a deployed preview (#851, cli `attach/local-frame.ts`): started on
 * request only, when `setup.config`'s `frameUpdates.via` is `local`. 409 otherwise (no preview, or the clone can't run
 * one); 502 with the reason when it fails to start.
 */
export const localFrameStartCommand = defineCommand({
  name: "setup.localFrame.start",
  group: "setup",
  method: "POST",
  path: "/api/frame-updates/local",
  summary: "Start the clone's own dev server (behind its own proxy, the clone as the overlay's root) so edits show at once; asked again, the same server.",
  request: NoRequestSchema,
  response: z.object({ url: z.string() }),
});

export const localFrameStatusCommand = defineCommand({
  name: "setup.localFrame.status",
  group: "setup",
  method: "GET",
  path: "/api/frame-updates/local",
  summary: "Whether the clone's own dev server runs, and its URL.",
  request: NoRequestSchema,
  response: z.discriminatedUnion("running", [z.object({ running: z.literal(false) }), z.object({ running: z.literal(true), url: z.string() })]),
});

/** "Get Claude Code" (#1390): download the vendor's build with progress (poll `setup.status`); 409 for another agent. */
export const getAgentCommand = defineCommand({
  name: "setup.agent.get",
  group: "setup",
  method: "POST",
  path: "/api/setup/agent/get",
  summary: "Download Claude Code (the vendor's build, checksum checked) into inspa's data folder; progress shows in setup.status.",
  request: NoRequestSchema,
  response: z.object({ install: AgentInstallSchema.nullable() }),
});

export const cancelGetAgentCommand = defineCommand({
  name: "setup.agent.cancel",
  group: "setup",
  method: "POST",
  path: "/api/setup/agent/cancel",
  summary: "Stop a Claude Code download; nothing half-downloaded is kept.",
  request: NoRequestSchema,
  response: z.object({ install: AgentInstallSchema.nullable() }),
});

export const setupCommands = [
  healthCommand,
  configCommand,
  setupCommand,
  agentSignInCommand,
  agentSignInStatusCommand,
  agentSignInCancelCommand,
  getAgentCommand,
  cancelGetAgentCommand,
  localFrameStartCommand,
  localFrameStatusCommand,
] as const;
