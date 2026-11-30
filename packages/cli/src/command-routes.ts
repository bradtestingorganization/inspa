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
 * This first area is the project writes (`project.saveSettings`, `project.saveControls`, `project.saveWorkspace`,
 * `project.saveAgentProvider`), moved here from routes/settings.ts, routes/controls.ts, routes/workspace.ts and
 * routes/agent-provider.ts with no change in what they answer. Their reads stay in those files for now.
 */
import {
  PROVIDER_CATALOG,
  ProviderConfigError,
  providerLabel,
  readAgentProvider,
  readSettings,
  resolveAgentSettings,
  saveWorkspace,
  writeAgentControls,
  writeAgentProvider,
  writeSettings,
} from "@inspa/core";
import { putAgentProviderCommand, putControlsCommand, putSettingsCommand, putWorkspaceCommand, type Command } from "@inspa/protocol";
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

/** What the project writes need from the server. */
export interface ProjectWritesContext {
  /** The project root; without one, the project's own writes answer 404. */
  projectRoot?: string;
}

const NO_PROJECT: CommandReply = [404, { error: "no project root" }];

/** Agent settings (#524): what is saved, what each run uses (env wins), and the provider/model lists. */
export function settingsBody(projectRoot: string) {
  return { settings: readSettings(projectRoot), resolved: resolveAgentSettings(projectRoot), providers: PROVIDER_CATALOG };
}

/** The agent provider (#241), saved per user: the provider, or the problem with the saved file. */
export function providerBody() {
  const s = readAgentProvider();
  return s.ok
    ? { provider: s.provider, label: providerLabel(s.provider), problem: null, file: s.file }
    : { provider: null, label: null, problem: { message: s.error.message, fix: s.error.fix }, file: s.file };
}

/**
 * The project writes as commands:
 *  - `PUT /api/settings { provider?, model?, optionsModel?, planModel?, costCaps? }` (#524): merge and save; `""`/`null`
 *    resets a field. `costCaps` (#314, C10) merges per agent.
 *  - `PUT /api/controls { scope?, askFirst?, approval?, locks?, lock?, unlock? }` (Ink v8): scope, locks and ask-first.
 *  - `PUT /api/workspace { schemaVersion, screens }` (#327): save the canvas layout → `{ workspace }`.
 *  - `PUT /api/agent-provider <provider>` (#241): check and save the provider; needs no project.
 * Settings, controls and workspace also take POST as PUT, as their routes always have, and read an empty body as `{}`.
 */
export function createProjectWrites(ctx: ProjectWritesContext): CommandRoute[] {
  const root = ctx.projectRoot;
  const needsRoot = () => (root ? undefined : NO_PROJECT);
  const asPut = { aliases: ["POST"], before: needsRoot } as const;
  return [
    commandRoute(putSettingsCommand, { ...asPut, body: { maxBytes: 100_000, empty: {} } }, async (body) => {
      try {
        await writeSettings(root!, body);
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
}
