/**
 * Commands: the project's own settings, the files the editor keeps beside the code (cli `command-routes.ts`,
 * `routes/recipes.ts`, `routes/app-routes.ts`):
 *  - agent settings in `.inspa/settings.json` (core `settings.ts`),
 *  - the agent provider (Bedrock, Vertex, Azure OpenAI) in the per-user settings file (core `user-settings.ts`),
 *  - the House rules in `inspa/rules.md` or `.inspa/rules.md` and the designer controls in `.inspa/controls.json`,
 *  - the team's prompt recipes in `inspa.config.json`,
 *  - the canvas layout in `.inspa/workspace.json` (core `workspace.ts`),
 *  - the app's routes (the Pages tab, core `routes.ts`),
 *  - an HTML/CSS project's shared sections (Screens › Shared sections, core `html-export/sections.ts`).
 *
 * Every write answers 404 with no project root, 400 on a value core refuses, 413 on a body too large.
 *
 * Stricter than the routes on purpose:
 *  - The settings, rules, controls and workspace writes also take `POST` and treat it as `PUT`; only `PUT` is a
 *    command here, so a client has one way to write.
 *  - A model id must already be trimmed (core trims it first).
 *  - A workspace write is described as a well-formed workspace. Core drops a malformed screen, section, flow,
 *    component or scratch item rather than refusing the whole layout; a client should not send one.
 */

import { z } from "zod";
import { defineCommand, NoRequestSchema } from "./command.js";
import { MODEL_SERVICE_IDS } from "../model-services.js";
import { AskFirstRulesSchema } from "./runs.js";
// ---------------------------------------------------------------------------------------------------------------
// Agent settings

/**
 * Core `PROVIDERS`: which agent runs the edits. (Named `AgentProviderSchema` until #241, which gave that name to
 * the cloud provider below.)
 */
export const AgentNameSchema = z.enum(["claude", "openai", "fake"]);

/** Core `MODEL_ID`: `default`, `sonnet`, `claude-sonnet-5`. */
export const ModelIdSchema = z.string().regex(/^[A-Za-z0-9][\w.:@/-]{0,99}$/);

/** How much a model thinks before it answers, least first. A model takes some of these, or none. */
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export const EffortSchema = z.enum(EFFORTS);
export type Effort = z.infer<typeof EffortSchema>;

/** A daily cost cap in dollars (#314, C10 Settings › Connections). Core `MAX_COST_CAP` is the ceiling. */
export const CostCapSchema = z.number().positive().max(10_000);

/**
 * One cap per agent (core `AgentSettings.costCaps`). A plain object, not a record keyed by `AgentNameSchema`: a record
 * would answer an unknown agent with "Unrecognized key: <the key>", quoting the request back (#1572). Core refuses an
 * unknown agent itself, with a sentence that names only the agents it knows.
 */
const costCapsOf = <T extends z.ZodType>(cap: T) =>
  z.object({
    claude: cap.optional(),
    openai: cap.optional(),
    fake: cap.optional(),
  });

/** The most lanes a project may allow (core `MAX_LANES`); the Settings toggle turns lanes on at 3. */
export const MAX_LANES = 8;
const LaneCountSchema = z.number().int().min(1).max(MAX_LANES);

/** A design session's ceiling (core `AgentSettings.sessionBudget`): tokens and/or dollars over all its runs. */
export const SessionBudgetSchema = z.object({ tokens: z.number().int().min(1).optional(), usd: CostCapSchema.optional() }).strict();

/** `.inspa/settings.json` (core `AgentSettings`). A field left out is the provider's default. */
export const AgentSettingsSchema = z.object({
  schemaVersion: z.literal(1),
  provider: AgentNameSchema.optional(),
  model: ModelIdSchema.optional(),
  optionsModel: ModelIdSchema.optional(),
  planModel: ModelIdSchema.optional(),
  /** How much the model thinks. Left out: what the model does on its own. */
  effort: EffortSchema.optional(),
  /** Daily cost cap per agent in dollars (#314, C10 Settings › Connections). */
  costCaps: costCapsOf(CostCapSchema).optional(),
  /** DA-6: the API an unmatched request passes through to (an http(s) address). */
  liveUrl: z.string().optional(),
  /**
   * #144 Lanes when work overlaps: the most runs at once that work in their own worktree when their files are held
   * (AG-Runtime › Lease rules › Limits: 3). Left out: lanes are off and an overlapping run queues.
   */
  lanes: LaneCountSchema.optional(),
  /**
   * #14 Budgets per run "and per session": the ceiling on what all of one design session's runs use together. Left
   * out: none. At the ceiling the run that reached it stops (`stopReason: "budget"`) and no queued run starts.
   */
  sessionBudget: SessionBudgetSchema.optional(),
});

/** What each agent call runs on after the environment, the file and the defaults (core `ResolvedAgentSettings`). */
export const ResolvedAgentSettingsSchema = z.object({
  /**
   * The agent each call runs: `INSPA_AGENT` (lower-cased) over `settings.provider` over `claude`. Usually one of
   * core `AGENT_NAMES` (claude, fake, openai, cursor), wider than the providers a settings file may name. Core does
   * not check the environment value, so this is any string: the reply carries whatever `INSPA_AGENT` says.
   */
  provider: z.string().min(1),
  edit: z.string(),
  options: z.string(),
  plan: z.string(),
  /** How much the edit model thinks: what was picked, else its own default. Left out: it can't be asked, or isn't known. */
  effort: EffortSchema.optional(),
  /** The values the environment set; the UI shows them as locked. */
  env: z.object({
    provider: z.string().optional(),
    model: z.string().optional(),
    optionsModel: z.string().optional(),
    planModel: z.string().optional(),
  }),
  /**
   * The client workspace these runs are under (#1014, `client-workspaces.ts`), when the project is under one: its
   * agent and model replace the project's above. Left out under the project's own settings.
   */
  workspace: z.object({ id: z.string(), name: z.string() }).optional(),
});

/** One provider and its model list (core `ProviderInfo`). */
export const ProviderInfoSchema = z.object({
  id: z.union([AgentNameSchema, z.enum(MODEL_SERVICE_IDS)]),
  label: z.string(),
  /** False: shown greyed, it can't be picked. */
  available: z.boolean(),
  note: z.string().optional(),
  models: z.array(
    z.object({
      id: z.string(),
      hint: z.string(),
      name: z.string().optional(),
      pick: z.literal(true).optional(),
      /** How much it can be asked to think, least first. Left out: it can't be asked. */
      efforts: z.array(EffortSchema).optional(),
      /** How much it thinks when nobody picked. */
      effort: EffortSchema.optional(),
    }),
  ),
  /** The one of `models` that "default" runs, when the agent has said. */
  usual: z.string().optional(),
});

export const AgentSettingsReplySchema = z.object({
  settings: AgentSettingsSchema,
  resolved: ResolvedAgentSettingsSchema,
  providers: z.array(ProviderInfoSchema),
  /** The agent is being asked for its models: ask again in a moment. */
  reading: z.literal(true).optional(),
});

/** `""` or `null` puts a field back to its default. */
const reset = z.union([z.literal(""), z.null()]);

export const getSettingsCommand = defineCommand({
  name: "project.settings",
  group: "project",
  method: "GET",
  path: "/api/settings",
  summary: "The agent settings: what is saved, what each run actually uses (the environment wins), the providers and their models.",
  /** `models=live`: also ask the agent in use for its list, when the one kept is old or missing. */
  request: z.object({ models: z.literal("live").optional() }),
  response: AgentSettingsReplySchema,
});

export const putSettingsCommand = defineCommand({
  name: "project.saveSettings",
  group: "project",
  method: "PUT",
  path: "/api/settings",
  summary: 'Merge fields into the agent settings and save them; `""` or `null` resets one. 400 an unknown provider or a bad model id.',
  request: z.object({
    provider: z.union([AgentNameSchema, reset]).optional(),
    model: z.union([ModelIdSchema, reset]).optional(),
    optionsModel: z.union([ModelIdSchema, reset]).optional(),
    planModel: z.union([ModelIdSchema, reset]).optional(),
    /** How much the model thinks before it answers. */
    effort: z.union([EffortSchema, reset]).optional(),
    /** Merged per agent: `{ claude: 5 }` sets one cap, `{ claude: null }` removes it, `null` removes them all. */
    costCaps: z.union([costCapsOf(z.union([CostCapSchema, z.null()])), z.null()]).optional(),
    /** DA-6: the Live URL unmatched requests pass through to; `""` or `null` clears it. 400 for anything but an http(s) address. */
    liveUrl: z.union([z.string().max(500), reset]).optional(),
    /** #144: lanes on, at most this many at once; `""` or `null` turns lanes off. 400 for anything but 1 to 8. */
    lanes: z.union([LaneCountSchema, reset]).optional(),
    /** #14: the session's ceiling, replaced as a whole; `""` or `null` removes it. 400 for a bad amount. */
    sessionBudget: z.union([SessionBudgetSchema, reset]).optional(),
  }),
  response: AgentSettingsReplySchema,
});

// ---------------------------------------------------------------------------------------------------------------
// inspa's MCP server (#314, C10 Settings › Connections): cli `routes/mcp-status.ts`, `mcp/presence.ts`

/** One `inspa mcp` process serving this project now. */
export const McpServerProcessSchema = z.object({
  pid: z.number().int().positive(),
  /** The MCP client's name from `initialize` (`claude-code`, `cursor`), once it has connected. */
  client: z.string().optional(),
  /** ISO time the process started. */
  startedAt: z.string(),
});

export const McpStatusReplySchema = z.object({
  /** `running`: at least one `inspa mcp` process for this project is alive. `stopped`: none is. */
  state: z.enum(["running", "stopped"]),
  /** The connected clients' names, deduplicated. */
  clients: z.array(z.string()),
  processes: z.array(McpServerProcessSchema),
  /** Agent config files in the project that start `inspa mcp` (`.mcp.json`, `.cursor/mcp.json`). */
  configured: z.array(z.string()),
  /** The command an agent runs to start it, to show and copy. */
  command: z.string(),
  /**
   * The line that adds it to Claude Code, to show and copy (C10): `claude mcp add inspa -- <command>`, from the
   * same ON-7 helper, so it says `inspa mcp` once the inspa command is on PATH (ON-7b, #1671). Optional: older daemons.
   */
  addCommand: z.string().optional(),
});

export const getMcpStatusCommand = defineCommand({
  name: "project.mcpStatus",
  group: "project",
  method: "GET",
  path: "/api/mcp/status",
  summary: "Whether inspa's MCP server is running for this project: the live `inspa mcp` processes and their clients, and which agent config files start it.",
  request: NoRequestSchema,
  response: McpStatusReplySchema,
});

// ---------------------------------------------------------------------------------------------------------------
// Where drafts live (#393, #431): cli `routes/drafts-location.ts`, core `draft-location.ts`

/** Core `DRAFT_LOCATIONS`: `local` is this machine's choice; `project` and `side-branch` are the team's. */
export const DraftLocationSchema = z.enum(["project", "side-branch", "local"]);

const DraftsLocationReplySchema = z.object({
  drafts: DraftLocationSchema,
  choices: z.array(z.object({ id: DraftLocationSchema, label: z.string() })),
});

export const getDraftsLocationCommand = defineCommand({
  name: "project.draftsLocation",
  group: "project",
  method: "GET",
  path: "/api/settings/drafts-location",
  summary: "Where drafts live on this machine, and every choice with its plain label (the Settings row).",
  request: NoRequestSchema,
  response: DraftsLocationReplySchema,
});

export const putDraftsLocationCommand = defineCommand({
  name: "project.saveDraftsLocation",
  group: "project",
  method: "PUT",
  path: "/api/settings/drafts-location",
  summary:
    "Save where drafts live and make git match. `local` is this machine's; `project` and `side-branch` rewrite the committed inspa/settings.json for the team. 400 an unknown choice.",
  request: z.object({ drafts: DraftLocationSchema }),
  response: DraftsLocationReplySchema,
});

// ---------------------------------------------------------------------------------------------------------------
// Agent provider (#241): the cloud the agents' model calls go through

/** Core provider.ts `FIELD_RULES`. */
const RegionSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{1,39}$/);

/**
 * Core `AgentProviderConfig`. `anthropic` is each agent's own login (Claude Code, Codex). Bedrock and Vertex serve the
 * Claude agent, Azure OpenAI the Codex agent; the other agent keeps its own login. Azure's key is never sent or
 * stored: Codex reads it from the environment variable `apiKeyEnv` names (default `AZURE_OPENAI_API_KEY`).
 */
export const AgentProviderSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("anthropic") }),
  z.object({
    kind: z.literal("bedrock"),
    region: RegionSchema,
    profile: z
      .string()
      .regex(/^[\w.@+-]{1,64}$/)
      .optional(),
  }),
  z.object({
    kind: z.literal("vertex"),
    projectId: z.string().regex(/^[a-z0-9][a-z0-9.:-]{1,62}[a-z0-9]$/),
    region: RegionSchema,
  }),
  z.object({
    kind: z.literal("azure-openai"),
    /** `https://<resource>.openai.azure.com`, with no user, query or fragment. */
    endpoint: z.url({ protocol: /^https$/ }),
    deployment: z.string().regex(/^[\w.-]{1,64}$/),
    apiVersion: z
      .string()
      .regex(/^[\w.-]{1,40}$/)
      .optional(),
    apiKeyEnv: z
      .string()
      .regex(/^[A-Z_][A-Z0-9_]{0,63}$/)
      .optional(),
  }),
]);
export type AgentProvider = z.infer<typeof AgentProviderSchema>;

export const AgentProviderReplySchema = z.object({
  /** The saved provider (`anthropic` when none is saved); null when the saved one can't be used. */
  provider: AgentProviderSchema.nullable(),
  /** One line naming it for sign-in status: `Amazon Bedrock (eu-west-1)`. */
  label: z.string().nullable(),
  /** Why the saved provider can't be used, and the one thing to do about it. */
  problem: z.object({ message: z.string(), fix: z.string() }).nullable(),
  /** The per-user settings file it is saved in (never inside the project). */
  file: z.string(),
});

export const getAgentProviderCommand = defineCommand({
  name: "project.agentProvider",
  group: "project",
  method: "GET",
  path: "/api/agent-provider",
  summary: "The cloud the agents run through (Bedrock, Vertex, Azure OpenAI, or their own login), from the user's settings.",
  request: NoRequestSchema,
  response: AgentProviderReplySchema,
});

export const putAgentProviderCommand = defineCommand({
  name: "project.saveAgentProvider",
  group: "project",
  method: "PUT",
  path: "/api/agent-provider",
  summary: "Save the agent provider in the user's settings (not the project). 400 a missing or bad field, named in plain words.",
  request: AgentProviderSchema,
  response: AgentProviderReplySchema,
});

// ---------------------------------------------------------------------------------------------------------------
// House rules and designer controls

/** Core `MAX_HOUSE_RULES_WRITE`: the longest rules text a write takes. */
export const MAX_HOUSE_RULES_WRITE = 64_000;

export const HouseRulesReplySchema = z.object({
  /** The rules file, root-relative (`.inspa/rules.md`). */
  file: z.string(),
  /** Trimmed, cut at the prompt cap; `""` when there are none. */
  text: z.string(),
  truncated: z.boolean(),
  /** Values the Design Check must not flag, lower-cased, from "- Allow `value`" items. */
  allow: z.array(z.string()),
});

export const getRulesCommand = defineCommand({
  name: "project.rules",
  group: "project",
  method: "GET",
  path: "/api/rules",
  summary: "The House rules every edit reads, and the values they allow.",
  request: NoRequestSchema,
  response: HouseRulesReplySchema,
});

export const putRulesCommand = defineCommand({
  name: "project.saveRules",
  group: "project",
  method: "PUT",
  path: "/api/rules",
  summary: "Replace the House rules; empty text means no rules. 400 not text or too long.",
  request: z.object({ text: z.string().max(MAX_HOUSE_RULES_WRITE) }),
  response: HouseRulesReplySchema,
});

/** Core `AGENT_SCOPES`: how far an edit may reach. */
export const AgentScopeSchema = z.enum(["element", "component", "screen"]);

/** A locked element as core `lockKey` reads it: `src/App.tsx:12` (a column is dropped), root-relative. */
const LockLocationSchema = z.string().refine((s) => {
  const file = /^(.+?):\d+(?::\d+)?$/.exec(s)?.[1];
  return !!file && !file.startsWith("/") && !file.split("/").includes("..");
}, "a source location like src/App.tsx:12");

/** `.inspa/controls.json` (core `AgentControls`). */
export const AgentControlsSchema = z.object({
  scope: AgentScopeSchema,
  /** `file:line`, at most 200. */
  locks: z.array(z.string()).max(200),
  /** The editor holds every landed change for Keep or Discard (an old `controls.json` with only this keeps working). */
  askFirst: z.boolean(),
  /**
   * Visual only (#239, master doc › P0-3): every edit prompt carries the rule "classNames, styles, tokens and JSX
   * structure only", and a step that changes logic is flagged "Behaviour change". Default true; false turns the rule off.
   */
  visualOnly: z.boolean(),
  /** Ask first (#142): which runs stop for approval before they land (see `./runs.ts`). */
  approval: AskFirstRulesSchema,
});

export const getControlsCommand = defineCommand({
  name: "project.controls",
  group: "project",
  method: "GET",
  path: "/api/controls",
  summary: "The designer controls: the edit scope, the locked elements, whether each change waits for Keep or Discard, and which runs ask first.",
  request: NoRequestSchema,
  response: AgentControlsSchema,
});

export const putControlsCommand = defineCommand({
  name: "project.saveControls",
  group: "project",
  method: "PUT",
  path: "/api/controls",
  summary: "Merge fields into the designer controls; `lock` / `unlock` add or remove one location. 400 a bad scope, flag or location.",
  request: z.object({
    scope: AgentScopeSchema.optional(),
    askFirst: z.boolean().optional(),
    visualOnly: z.boolean().optional(),
    /** Merged one rule at a time; a rule left out keeps its saved value. */
    approval: AskFirstRulesSchema.partial().optional(),
    /** Replaces every lock. */
    locks: z.array(z.string()).optional(),
    lock: LockLocationSchema.optional(),
    unlock: LockLocationSchema.optional(),
  }),
  response: AgentControlsSchema,
});

// ---------------------------------------------------------------------------------------------------------------
// Recipes

/** Core `RECIPE_SCOPES` and `RECIPE_CHECKS`. */
export const RecipeScopeSchema = z.enum(["element", "screen", "session"]);
export const RecipeCheckSchema = z.enum(["design", "accessibility"]);

/** A recipe as the server lists it (core `ListedRecipe`): the team's, then the built-in ones. */
export const ListedRecipeSchema = z.object({
  name: z.string(),
  prompt: z.string(),
  scope: RecipeScopeSchema.optional(),
  checks: z.array(RecipeCheckSchema).optional(),
  builtIn: z.literal(true).optional(),
  /** The recipe looks and reports without changing files. */
  readOnly: z.literal(true).optional(),
  /** What picking it puts in the prompt, when that differs from `prompt`. */
  text: z.string().optional(),
});

export const getRecipesCommand = defineCommand({
  name: "project.recipes",
  group: "project",
  method: "GET",
  path: "/api/recipes",
  summary: "The prompt recipes: the team's from inspa.config.json, then the ones that ship with Inspa.",
  request: NoRequestSchema,
  response: z.object({ recipes: z.array(ListedRecipeSchema) }),
});

export const saveRecipeCommand = defineCommand({
  name: "project.saveRecipe",
  group: "project",
  method: "POST",
  path: "/api/recipes",
  summary: "Save a recipe into inspa.config.json (same name, case-insensitive, replaces it). 400 no name or prompt, a bad scope or check.",
  request: z.object({
    name: z.string().trim().min(1),
    prompt: z.string().trim().min(1),
    scope: RecipeScopeSchema.optional(),
    checks: z.array(RecipeCheckSchema).optional(),
  }),
  response: z.object({
    recipes: z.array(ListedRecipeSchema),
    file: z.literal("inspa.config.json"),
  }),
});

// ---------------------------------------------------------------------------------------------------------------
// The canvas layout

const box = {
  x: z.number(),
  y: z.number(),
  w: z.number().positive(),
  h: z.number().positive(),
};
const point = z.object({ x: z.number(), y: z.number() });
/** Core `NAME`: a theme, data state or state name. */
const StateNameSchema = z.string().regex(/^[\w.-]{1,64}$/);

/** One app screen on the canvas (core `WorkspaceScreen`). */
export const WorkspaceScreenSchema = z.object({
  id: z.string().min(1),
  route: z.string().startsWith("/"),
  viewport: z.enum(["desktop", "tablet", "phone", "custom"]),
  ...box,
  label: z.string().max(200).optional(),
  theme: StateNameSchema.optional(),
  dataState: StateNameSchema.optional(),
  branch: z.literal("main").optional(),
  states: z.array(StateNameSchema).max(8).optional(),
});

/** A named area around screens and component nodes (core `WorkspaceSection`). */
export const WorkspaceSectionSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  ...box,
  screens: z.array(z.string()),
  components: z.array(z.string()).optional(),
  kind: z.enum(["pages", "system", "scratch", "options"]).optional(),
});

/** Screens to present in order (core `WorkspaceFlow`). */
export const WorkspaceFlowSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  screens: z.array(z.string()),
});

/** A component drawn as a grid of its variants (core `WorkspaceComponent`). */
export const WorkspaceComponentSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  file: z.string().min(1),
  ...box,
  rows: z.array(z.object({ prop: z.string().min(1), values: z.array(z.string().min(1)) })).optional(),
});

/** A mark on a sketch (core `WorkspaceMark`). */
export const WorkspaceMarkSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("pen"), points: z.array(point).min(2) }),
  z.object({
    kind: z.literal("box"),
    x: z.number(),
    y: z.number(),
    w: z.number().nonnegative(),
    h: z.number().nonnegative(),
  }),
  z.object({ kind: z.literal("arrow"), from: point, to: point }),
  z.object({ kind: z.literal("note"), at: point, text: z.string().min(1) }),
]);

/** Scratch on the canvas, never in the repo (core `WorkspaceScratch`). */
export const WorkspaceScratchSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["note", "draft", "image", "sketch", "proposal"]),
  ...box,
  image: z.string().optional(),
  text: z.string().optional(),
  name: z.string().optional(),
  blocks: z.array(z.object({ id: z.string(), label: z.string(), ...box })).optional(),
  marks: z.array(WorkspaceMarkSchema).optional(),
});

/** `.inspa/workspace.json` as the server saves it (core `Workspace`, version 2). */
export const WorkspaceSchema = z.object({
  schemaVersion: z.literal(2),
  screens: z.array(WorkspaceScreenSchema),
  page: z.literal("system").optional(),
  sections: z.array(WorkspaceSectionSchema).optional(),
  flows: z.array(WorkspaceFlowSchema).optional(),
  components: z.array(WorkspaceComponentSchema).optional(),
  scratch: z.array(WorkspaceScratchSchema).optional(),
});

export const getWorkspaceCommand = defineCommand({
  name: "project.workspace",
  group: "project",
  method: "GET",
  path: "/api/workspace",
  summary: "The canvas layout. `fresh` on the first run (no file yet, the default layout); `warning` when an unreadable file was moved aside.",
  request: NoRequestSchema,
  response: z.object({
    workspace: WorkspaceSchema,
    warning: z.string().optional(),
    fresh: z.literal(true).optional(),
  }),
});

export const putWorkspaceCommand = defineCommand({
  name: "project.saveWorkspace",
  group: "project",
  method: "PUT",
  path: "/api/workspace",
  summary: "Save the canvas layout; answers what was saved. A version 1 layout is saved as version 2. 400 not a workspace.",
  request: WorkspaceSchema.extend({
    /** Missing is read as 1. */
    schemaVersion: z.union([z.literal(1), z.literal(2)]).optional(),
    /** A preset screen may leave out its size: it gets the preset's. */
    screens: z.array(
      WorkspaceScreenSchema.extend({
        w: box.w.optional(),
        h: box.h.optional(),
      }),
    ),
  }),
  response: z.object({ workspace: WorkspaceSchema }),
});

// ---------------------------------------------------------------------------------------------------------------
// The app's routes

/** One route of the app (core `AppRoute`). */
export const AppRouteSchema = z.object({
  path: z.string(),
  label: z.string(),
  /** Has `:param` or `*` segments, so it needs a value before it opens. */
  dynamic: z.boolean(),
  /** An address it opens at, of something in the app's stand-in database. */
  example: z.string().optional(),
  source: z.enum(["router", "file", "link"]),
  /** Where it is declared, root-relative. */
  file: z.string(),
  line: z.number(),
  /** The component that draws it (SR-1): project-relative file, line and name. Unset when unresolved. */
  page: z
    .object({
      file: z.string(),
      line: z.number(),
      component: z.string().optional(),
    })
    .optional(),
  /** Layout files that wrap the page, shared with sibling routes, outer first. */
  layouts: z.array(z.string()).optional(),
});

export const appRoutesCommand = defineCommand({
  name: "project.routes",
  group: "project",
  method: "GET",
  path: "/api/routes",
  summary:
    "The app's routes for the Pages tab: from its router config, file routes or nav links, or each page of an HTML/CSS project. `none` with no project root.",
  request: NoRequestSchema,
  response: z.object({
    router: z.enum(["react-router", "file-routes", "links", "none"]),
    routes: z.array(AppRouteSchema),
    /** A new project with no pages yet: the file its routes go in. */
    emptyRouter: z.string().optional(),
  }),
});

export const addRouteCommand = defineCommand({
  name: "project.addRoute",
  group: "project",
  method: "POST",
  path: "/api/routes/add",
  summary:
    "Make a page a route of the app (SR-5): add a <Route> + import, a route object + import, or an RR 7 routes.ts entry, as one session step. A file router needs no write (`changed: false`). Refuses duplicates, unnamed dynamic segments and hand-rolled routers.",
  request: z.object({
    route: z.string(),
    file: z.string(),
    component: z.string(),
  }),
  response: z.object({
    ok: z.literal(true),
    changed: z.boolean(),
    router: z.enum(["react-router", "file-routes", "links", "none"]),
    /** The router file written, root-relative. */
    file: z.string().optional(),
    message: z.string(),
    step: z.number().optional(),
  }),
});

export const firstPagesCommand = defineCommand({
  name: "project.firstPages",
  group: "project",
  method: "GET",
  path: "/api/routes/first",
  summary: "The ready-made pages a new project can start with; none once it has a page.",
  request: NoRequestSchema,
  response: z.object({ pages: z.array(z.object({ id: z.string(), name: z.string() })) }),
});

export const addFirstPageCommand = defineCommand({
  name: "project.addFirstPage",
  group: "project",
  method: "POST",
  path: "/api/routes/first",
  summary: "Give a new project its first page, one of `project.firstPages`, at `/`: the page's file and its route, as one session step.",
  request: z.object({ page: z.string() }),
  response: z.object({ ok: z.literal(true), route: z.string(), file: z.string(), message: z.string(), step: z.number().optional() }),
});

// ---------------------------------------------------------------------------------------------------------------
// Shared sections (#1413, C07): an HTML/CSS project's partials

/** One shared section of an HTML/CSS project (core `SharedSection`). */
export const SharedSectionSchema = z.object({
  /** The partial's file name without `.html`: `site-header`. */
  name: z.string(),
  /** Its web component tag on export: `site-feature-card`. */
  tag: z.string(),
  /** Project-relative POSIX path: `components/site-header.html`. */
  file: z.string(),
  /** The pages that include it (directly or through another partial), in path order. */
  pages: z.array(z.string()),
  /** Every use across those pages. */
  uses: z.number().int().nonnegative(),
  /** Uses per page. */
  usesByPage: z.record(z.string(), z.number().int().nonnegative()),
  /** "2 pages" when each page uses it once, else "5 uses". */
  label: z.string(),
});

export const sharedSectionsCommand = defineCommand({
  name: "project.sections",
  group: "project",
  method: "GET",
  path: "/api/sections",
  summary:
    'An HTML/CSS project\'s shared sections for Screens › Shared sections: each partial pages include, with its file, the pages that use it and a "2 pages" / "5 uses" label. Empty for any other project or with no project root.',
  request: NoRequestSchema,
  response: z.object({ sections: z.array(SharedSectionSchema) }),
});

export const projectCommands = [
  getSettingsCommand,
  putSettingsCommand,
  getMcpStatusCommand,
  getDraftsLocationCommand,
  putDraftsLocationCommand,
  getAgentProviderCommand,
  putAgentProviderCommand,
  getRulesCommand,
  putRulesCommand,
  getControlsCommand,
  putControlsCommand,
  getRecipesCommand,
  saveRecipeCommand,
  getWorkspaceCommand,
  putWorkspaceCommand,
  appRoutesCommand,
  addRouteCommand,
  firstPagesCommand,
  addFirstPageCommand,
  sharedSectionsCommand,
] as const;
