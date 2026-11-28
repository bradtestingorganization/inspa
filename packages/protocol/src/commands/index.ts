/**
 * The local API as commands: one schema per request and response, one file per area (docs/architecture.md, Local
 * API). `COMMANDS` is every command described so far; `commands.test.ts` walks the CLI's routes and fails on a
 * route that has neither a command here nor a place on its not-yet-described list.
 */

import { matchCommandPath, type Command, type HttpMethod } from "./command.js";
import { launcherCommands } from "./launcher.js";
import { setupCommands } from "./setup.js";
import { tokensCommands } from "./tokens.js";

export * from "./command.js";
export * from "./setup.js";
export * from "./tokens.js";
export * from "./launcher.js";

export const COMMANDS: readonly Command[] = [...setupCommands, ...tokensCommands, ...launcherCommands];

/** The command for one request, or undefined. `path` is the URL's pathname (no query string). */
export function findCommand(method: HttpMethod | "HEAD", path: string): Command | undefined {
  const m = method === "HEAD" ? "GET" : method;
  return COMMANDS.find((c) => c.method === m && matchCommandPath(c.path, path));
}
