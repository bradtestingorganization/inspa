/**
 * Hono handlers for the daemon's commands (#11, #12: "each area a Hono handler given the parsed body").
 *
 * A {@link CommandRoute} is one `@inspa/protocol` command served by the router itself (router.ts registers it after
 * the session guard and the command check, before the mounted node handlers), not by a node handler that matches
 * the path by hand. Its `run` is given the request body typed by the command's `request` schema, and returns the
 * status and the JSON reply; the router writes it with the same headers `sendJson` (http.ts) writes.
 *
 * The body is read with http.ts `readJsonBody`, so for a command on CHECKED_WRITES it is the very bytes the command
 * check (command-check.ts) already judged against the schema (the stash), and the route keeps its own byte limit, its
 * empty-body rule and its own refusal words: 413 "Request body too large", 400 "Body must be a JSON object". `run` is
 * given the JSON value as sent, not zod's output: zod drops keys the schema does not name, and core still reads a few
 * of those (`visualOnly` on the controls). Reading the bytes twice (the check, then here) goes once the check hands
 * its parsed value on; that is a later slice of #12.
 *
 * A read ({@link commandRead}) reads no body: its query was judged by the command check already, and it answers GET and
 * HEAD.
 *
 * This first area is the project's settings, controls, House rules, workspace and agent provider, reads and writes
 * (`project.settings`/`saveSettings`, `project.controls`/`saveControls`, `project.rules`/`saveRules`,
 * `project.workspace`/`saveWorkspace`, `project.agentProvider`/`saveAgentProvider`), moved here from
 * routes/settings.ts, routes/controls.ts, routes/workspace.ts and routes/agent-provider.ts with no change in what they
 * answer, their 404 without a project and 405 for any other method included.
 */
import {
  agentExecutable,
  HOUSE_RULES_FILE,
  isAskedAgent,
  loadWorkspace,
  providerCatalog,
  ProviderConfigError,
  providerLabel,
  readAgentControls,
  readAgentProvider,
  readKnownModels,
  readModelService,
  readProjectHouseRules,
  readSettings,
  refreshKnownModels,
  resolveAgentSettings,
  saveWorkspace,
  writeAgentControls,
  writeAgentProvider,
  writeHouseRules,
  writeModelService,
  writeSettings,
} from "@inspa/core";
import { bundledAgentPath, fetchServiceModels, firstModel, MODEL_SERVICES } from "@inspa/agents";
import {
  getAgentProviderCommand,
  getControlsCommand,
  getRulesCommand,
  getSettingsCommand,
  getWorkspaceCommand,
  isModelService,
  MODEL_SERVICE_NAMES,
  putAgentProviderCommand,
  putControlsCommand,
  putRulesCommand,
  putSettingsCommand,
  putWorkspaceCommand,
  type Command,
  type ModelServiceId,
} from "@inspa/protocol";
import type { Context } from "hono";
import type { NodeEnv } from "./guard.js";
import { BodyTooLargeError, bodyErrorStatus, readJsonBody, type ReadJsonBodyOptions } from "./http.js";

/** A command's answer: the HTTP status and the JSON body. */
export type CommandReply = readonly [status: number, body: unknown];

/** A command's request, as its schema types it (zod's output type; cli imports zod only through the protocol). */
export type RequestOf<C extends Command> = C["request"]["_output"];

/** One command the router serves itself. */
export interface CommandRoute {
  command: Command;
  /** The methods it answers on: the command's own, plus a route's old aliases (POST for PUT). */
  methods: readonly string[];
  handle: (c: Context<NodeEnv>) => Promise<CommandReply>;
}

export interface CommandRouteOptions {
  /** How the body is read: the route's byte limit, and what an empty body is (none: refused as not JSON). */
  body: ReadJsonBodyOptions;
  /** Methods besides the command's own that the route has always taken the same way (POST for PUT). */
  aliases?: readonly string[];
  /** Answered before the body is read; a reply refuses the request (no project root). */
  before?: () => CommandReply | undefined;
}

/**
 * Serve `command` with `run`, given the body as sent, typed by the command's request schema. A body over the limit
 * or not JSON is answered here with the routes' own words, never with anything that was sent (#1572).
 */
export function commandRoute<C extends Command>(
  command: C,
  opts: CommandRouteOptions,
  run: (body: RequestOf<C>, c: Context<NodeEnv>) => CommandReply | Promise<CommandReply>,
): CommandRoute {
  return {
    command,
    methods: [command.method, ...(opts.aliases ?? [])],
    handle: async (c) => {
      const refused = opts.before?.();
      if (refused) return refused;
      let body: unknown;
      try {
        body = await readJsonBody(c.env.incoming, opts.body);
      } catch (e) {
        return [bodyErrorStatus(e), { error: e instanceof BodyTooLargeError ? "Request body too large" : "Body must be a JSON object" }];
      }
      return run(body as RequestOf<C>, c);
    },
  };
}

/**
 * Serve the read `command` with `run`: no body is read (the command check has judged the query), and HEAD is answered
 * as GET. A throw from `run` is a 500 with its message, as the read routes have always answered.
 */
export function commandRead(command: Command, opts: Pick<CommandRouteOptions, "before">, run: (c: Context<NodeEnv>) => unknown): CommandRoute {
  return commandReadReply(command, opts, async (c) => [200, await run(c)]);
}

/**
 * {@link commandRead} for a read that answers its own status: `run` gives the whole reply (a 400 for a query the
 * route refuses in its own words). A throw from `run`, or a rejection, is still a 500 with its message.
 */
export function commandReadReply(
  command: Command,
  opts: Pick<CommandRouteOptions, "before">,
  run: (c: Context<NodeEnv>) => CommandReply | Promise<CommandReply>,
): CommandRoute {
  return {
    command,
    methods: [command.method, ...(command.method === "GET" ? ["HEAD"] : [])],
    handle: async (c) => {
      const refused = opts.before?.();
      if (refused) return refused;
      try {
        return await run(c);
      } catch (e) {
        return [500, { error: (e as Error).message }];
      }
    },
  };
}

/** The methods a path served by commands refuses with 405 (any but the ones its commands answer). */
const OTHER_METHODS = ["DELETE", "PATCH", "OPTIONS", "TRACE", "PUT", "POST", "GET", "HEAD"] as const;

/**
 * Answer every method on `command`'s path that `served` does not with 405 "method not allowed" (after `before`, so
 * without a project it is still 404), as the path's node route did. Listed last, so the served methods win.
 */
export function otherMethods(command: Command, served: readonly CommandRoute[], before?: () => CommandReply | undefined): CommandRoute {
  const taken = new Set(served.filter((r) => r.command.path === command.path).flatMap((r) => r.methods));
  return {
    command,
    methods: OTHER_METHODS.filter((m) => !taken.has(m)),
    handle: async () => before?.() ?? [405, { error: "method not allowed" }],
  };
}

/** What the project's commands need from the server. */
export interface ProjectCommandsContext {
  /** The project root; without one, the project's own writes answer 404. */
  projectRoot?: string;
}

export const NO_PROJECT: CommandReply = [404, { error: "no project root" }];

/** Agent settings (#524): what is saved, what each run uses (env wins), and the provider/model lists. `live`: ask the agent for its models. */
export function settingsBody(projectRoot: string, live = false) {
  const resolved = resolveAgentSettings(projectRoot);
  if (isModelService(resolved.provider)) refreshModels(resolved.provider);
  const reading = live && askModels(projectRoot, resolved);
  return { settings: readSettings(projectRoot), resolved, providers: providerCatalog(projectRoot), ...(reading ? { reading } : {}) };
}

const AGAIN = 10 * 60_000;
/** Agents being asked for their models, and when each was last asked, by project, agent and model. */
const asking = new Set<string>();
const askedAt = new Map<string, number>();

/** Ask the agent in use for its models: on the first look since Inspa started, then every ten minutes of use. True: worth waiting for. */
function askModels(root: string, { provider, edit }: ReturnType<typeof resolveAgentSettings>): true | undefined {
  if (!isAskedAgent(provider)) return undefined;
  const known = readKnownModels(root, provider);
  const picked = edit === "default" ? undefined : edit;
  const row = known?.models.find((m) => m.id === (picked ?? known.usual));
  const missing = !row || (!!row.efforts && !row.effort);
  const key = JSON.stringify([root, provider, edit]);
  if (!asking.has(key) && Date.now() - (askedAt.get(key) ?? 0) > AGAIN) {
    const bin = provider === "openai" ? "codex" : "claude";
    const exe = agentExecutable(bin) ?? bundledAgentPath(bin);
    if (!exe) return undefined;
    asking.add(key);
    askedAt.set(key, Date.now());
    // Not installed right, or too old to say: the chat then names the agent instead.
    void refreshKnownModels(root, provider, exe, picked)
      .catch(() => undefined)
      .finally(() => asking.delete(key));
  }
  return missing && asking.has(key) ? true : undefined;
}

const DAY = 24 * 3_600_000;
const refreshing = new Set<string>();

/** Read a service's model list again once it is a day old, for the next time the picker opens. */
function refreshModels(id: ModelServiceId): void {
  const saved = readModelService(id);
  // A list from before Inspa read how much each model can think is old too.
  const old = !!saved?.readAt && (Date.now() - saved.readAt > DAY || !saved.models.some((m) => m.efforts));
  if (!old || !MODEL_SERVICES[id].lists || refreshing.has(id)) return;
  refreshing.add(id);
  void fetchServiceModels(id, saved.address, { signal: AbortSignal.timeout(20_000) })
    .then((models) => (models && readModelService(id) ? writeModelService(id, { models, readAt: Date.now() }) : undefined))
    .catch(() => undefined)
    .finally(() => refreshing.delete(id));
}

/** On a model service the picked model is the person's, saved with its key: it is taken out of what the project keeps. */
async function keepServiceModel(root: string, body: unknown): Promise<unknown> {
  const { provider } = resolveAgentSettings(root);
  if (!isModelService(provider) || !body || typeof body !== "object" || Array.isArray(body) || !("model" in body)) return body;
  const { model, ...rest } = body as Record<string, unknown>;
  const saved = readModelService(provider);
  const id = model === "" || model === null ? saved && firstModel(provider, saved.models) : model;
  if (!saved || !saved.models.some((m) => m.id === id)) throw new Error(`${MODEL_SERVICE_NAMES[provider]} doesn't offer that model.`);
  await writeModelService(provider, { model: id as string });
  return rest;
}

/** The agent provider (#241), saved per user: the provider, or the problem with the saved file. */
export function providerBody() {
  const s = readAgentProvider();
  return s.ok
    ? { provider: s.provider, label: providerLabel(s.provider), problem: null, file: s.file }
    : { provider: null, label: null, problem: { message: s.error.message, fix: s.error.fix }, file: s.file };
}

/** The House rules as `GET /api/rules` answers them: the repo's own file, not a client workspace's rules (#1014). */
export function rulesBody(root: string) {
  const r = readProjectHouseRules(root);
  return { file: HOUSE_RULES_FILE, text: r?.text ?? "", truncated: r?.truncated ?? false, allow: r?.allow ?? [] };
}

/**
 * The project's commands:
 *  - `GET /api/settings`, `/api/controls`, `/api/rules`, `/api/workspace`, `/api/agent-provider`: what is saved (500
 *    with the message when it can't be read). Each answers HEAD as GET, and any method it doesn't take with 405.
 *  - `PUT /api/rules { text }` (Ink v8): replace the House rules in `.inspa/rules.md` → the rules as GET reads them.
 *  - `PUT /api/settings { provider?, model?, optionsModel?, planModel?, effort?, costCaps? }` (#524): merge and save; `""`/`null`
 *    resets a field. `costCaps` (#314, C10) merges per agent.
 *  - `PUT /api/controls { scope?, askFirst?, approval?, locks?, lock?, unlock? }` (Ink v8): scope, locks and ask-first.
 *  - `PUT /api/workspace { schemaVersion, screens }` (#327): save the canvas layout → `{ workspace }`.
 *  - `PUT /api/agent-provider <provider>` (#241): check and save the provider; needs no project.
 * Settings, controls and workspace also take POST as PUT, as their routes always have, and read an empty body as `{}`.
 */
export function createProjectCommands(ctx: ProjectCommandsContext): CommandRoute[] {
  const root = ctx.projectRoot;
  const needsRoot = () => (root ? undefined : NO_PROJECT);
  const asPut = { aliases: ["POST"], before: needsRoot } as const;
  const atRoot = { before: needsRoot } as const;
  const served: CommandRoute[] = [
    commandRead(getSettingsCommand, atRoot, (c) => settingsBody(root!, c.req.query("models") === "live")),
    commandRead(getControlsCommand, atRoot, () => readAgentControls(root!)),
    commandRead(getRulesCommand, atRoot, () => rulesBody(root!)),
    commandRead(getWorkspaceCommand, atRoot, () => loadWorkspace(root!)),
    commandRead(getAgentProviderCommand, {}, () => providerBody()),
    commandRoute(putRulesCommand, { ...asPut, body: { maxBytes: 100_000, empty: {} } }, (body) => {
      try {
        writeHouseRules(root!, (body as { text?: unknown }).text);
        return [200, rulesBody(root!)];
      } catch (e) {
        return [400, { error: (e as Error).message }];
      }
    }),
    commandRoute(putSettingsCommand, { ...asPut, body: { maxBytes: 100_000, empty: {} } }, async (body) => {
      try {
        await writeSettings(root!, await keepServiceModel(root!, body));
        return [200, settingsBody(root!)];
      } catch (e) {
        return [400, { error: (e as Error).message }];
      }
    }),
    commandRoute(putControlsCommand, { ...asPut, body: { maxBytes: 100_000, empty: {} } }, (body) => {
      try {
        return [200, writeAgentControls(root!, body)];
      } catch (e) {
        return [400, { error: (e as Error).message }];
      }
    }),
    commandRoute(putWorkspaceCommand, { ...asPut, body: { maxBytes: 1_000_000, empty: {} } }, async (body) => {
      try {
        return [200, { workspace: await saveWorkspace(root!, body) }];
      } catch (e) {
        return [400, { error: (e as Error).message }];
      }
    }),
    commandRoute(putAgentProviderCommand, { body: { maxBytes: 20_000 } }, async (body) => {
      try {
        await writeAgentProvider(body);
        return [200, providerBody()];
      } catch (e) {
        // The message names the field, never its value (#1572: a reply never echoes the request body).
        if (e instanceof ProviderConfigError) return [400, { error: e.message }];
        return [500, { error: "Could not save the agent provider" }];
      }
    }),
  ];
  return [
    ...served,
    otherMethods(getSettingsCommand, served, needsRoot),
    otherMethods(getControlsCommand, served, needsRoot),
    otherMethods(getRulesCommand, served, needsRoot),
    otherMethods(getWorkspaceCommand, served, needsRoot),
    otherMethods(getAgentProviderCommand, served),
  ];
}
