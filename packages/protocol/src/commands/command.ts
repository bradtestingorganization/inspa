/**
 * A command of the local API: one HTTP route of the daemon (today `packages/cli`), described once as zod schemas.
 *
 * `request` is the JSON body for a write and the query string for a read (every value a string, as
 * `URLSearchParams` gives it). `response` is the 200 answer. Refusals share {@link ErrorReplySchema}.
 *
 * Paths use `:name` for one segment and a trailing `*` for everything under a prefix
 * (`/api/components/:name`, `/api/session/shots/*`), and are matched by {@link matchCommandPath}.
 * These schemas describe the routes as they behave today; no route uses them yet (docs/architecture.md: the
 * local API is rebuilt as commands over RPC on this contract).
 */

import { z } from "zod";

export const HttpMethodSchema = z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]);
export type HttpMethod = z.infer<typeof HttpMethodSchema>;

/** The command areas (docs/architecture.md, Local API). One file per area in this folder. */
export const CommandGroupSchema = z.enum([
  "setup",
  "tokens",
  "launcher",
  "edit",
  "session",
  "designs",
  "components",
  "canvas",
  "variants",
  "handoff",
  "presence",
  "project",
  "runs",
  "questions",
  "coordination",
  "events",
  "frames",
  "app",
  "share",
  "fixtures",
  "chats",
  "context",
  "export",
]);
export type CommandGroup = z.infer<typeof CommandGroupSchema>;

/** A refusal: `{ error }`, with `ok: false` and a machine-readable `reason` on the edit routes. */
export const ErrorReplySchema = z.object({
  ok: z.literal(false).optional(),
  error: z.string(),
  reason: z.string().optional(),
});
export type ErrorReply = z.infer<typeof ErrorReplySchema>;

/** The request of a command that reads no body and no query parameters. */
export const NoRequestSchema = z.object({});

export interface Command<Req extends z.ZodType = z.ZodType, Res extends z.ZodType = z.ZodType> {
  /** Unique, `<group>.<verb>` (`tokens.rename`). Later the RPC method name. */
  name: string;
  group: CommandGroup;
  method: HttpMethod;
  path: string;
  /** One line: what the command does. */
  summary: string;
  request: Req;
  response: Res;
}

/** Declare a command; keeps the literal types of its schemas. */
export function defineCommand<Req extends z.ZodType, Res extends z.ZodType>(command: Command<Req, Res>): Command<Req, Res> {
  return command;
}

/** True when the concrete `path` (no query string) is one `pattern` describes. */
export function matchCommandPath(pattern: string, path: string): boolean {
  const want = pattern.split("/");
  const got = path.split("/");
  for (let i = 0; i < want.length; i++) {
    const w = want[i]!;
    if (w === "*" && i === want.length - 1) return got.length > i && got.slice(i).join("/") !== "";
    const g = got[i];
    if (g === undefined) return false;
    if (w.startsWith(":")) {
      if (g === "") return false;
      continue;
    }
    if (w !== g) return false;
  }
  return got.length === want.length;
}
