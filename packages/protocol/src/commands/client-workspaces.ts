/**
 * Commands: client workspaces (#1014, master doc › PANEL-Actions › P2-4; contract: #278's 29 Nov comment), cli
 * `routes/client-workspaces.ts`, core `client-workspaces.ts`. A freelancer's or agency's clients, each with its own
 * agent, model, house rules and cloud account, kept per user outside the repo. The editor only lists them and says
 * which one this project runs under; a client's keys and cloud account never appear in an answer.
 *
 * Both routes answer 404 with no project root. Stricter than the route on purpose: it also takes `PUT` for the
 * pick and treats it as `POST`; only `POST` is a command here, so a client has one way to write.
 */

import { z } from "zod";
import { defineCommand, NoRequestSchema } from "./command.js";
import { ModelIdSchema } from "./project.js";

/** Core `client-workspaces.ts` `ID`: a workspace id as `workspaces.json` names it. */
export const ClientWorkspaceIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/);

/** One client, as the editor sees it (core `ClientWorkspaceSummary`). Never a key or a cloud account. */
export const ClientWorkspaceSummarySchema = z.object({
  id: ClientWorkspaceIdSchema,
  name: z.string().min(1),
  /** The agent this client's runs use (core `CLIENT_WORKSPACE_AGENTS`), when it sets one. */
  provider: z.enum(["claude", "openai", "fake"]).optional(),
  /** The model this client's runs use, when it sets one. */
  model: ModelIdSchema.optional(),
  /** The first line of the client's house rules, when it has any. */
  rulesSummary: z.string().optional(),
});
export type ClientWorkspaceSummary = z.infer<typeof ClientWorkspaceSummarySchema>;

/** Core `ClientWorkspacesBody`: the clients, and which one this project runs under (null: the project's own settings). */
export const ClientWorkspacesReplySchema = z.object({
  current: ClientWorkspaceIdSchema.nullable(),
  workspaces: z.array(ClientWorkspaceSummarySchema),
});
export type ClientWorkspacesReply = z.infer<typeof ClientWorkspacesReplySchema>;

export const getClientWorkspacesCommand = defineCommand({
  name: "project.clientWorkspaces",
  group: "project",
  method: "GET",
  path: "/api/workspaces",
  summary: "The user's client workspaces and which one this project runs under. 200 with an empty list when there are none.",
  request: NoRequestSchema,
  response: ClientWorkspacesReplySchema,
});

export const setClientWorkspaceCommand = defineCommand({
  name: "project.setClientWorkspace",
  group: "project",
  method: "POST",
  path: "/api/workspaces/current",
  summary:
    "Put this project under a client workspace (`null`: none), remembered per project; every later run uses that client's agent, model and house rules. Answers the same body as the list. 400 an unknown id.",
  request: z.object({ id: ClientWorkspaceIdSchema.nullable() }),
  response: ClientWorkspacesReplySchema,
});

export const clientWorkspacesCommands = [getClientWorkspacesCommand, setClientWorkspaceCommand] as const;
