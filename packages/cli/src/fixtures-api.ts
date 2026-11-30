/**
 * Fixtures over the local API (#242, master doc › PANEL-Actions › P0-1): `@inspa/protocol`'s fixtures commands
 * (`commands/fixtures.ts`) on the app proxy's fixtures store (./proxy/fixtures.ts, opened by ./app-proxy.ts).
 *
 *   GET  /api/fixtures?name=                →  { name, fixtures: [{ method, urlPattern, status, recordedAt, from }] }
 *   POST /api/fixtures/mode { mode, name? }  →  { mode, name, count }
 *   POST /api/fixtures/record/start { name } →  { mode: "record", name, count }
 *   POST /api/fixtures/record/stop {}        →  { mode, name, count }  (the mode from before recording started)
 *
 * The store's file is the one this run opened (`inspa --fixtures-name`, default `default`): a write naming another
 * file answers 409 `other-file`; a list of another file reads it from `inspa/fixtures/` (read only). With the app
 * opened directly (no proxy) the writes answer 409 `no-proxy`: nothing passes through a proxy to record or replay.
 * A body the schema refuses answers 400 `invalid-request`; no reply quotes the body. Writes pass guard.ts first.
 *
 * Mounted through `startInspaServer`'s `api` option (index.ts), like frame-status-api.ts.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import type { FixtureMode } from "@inspa/core";
import { listFixturesCommand, setFixturesModeCommand, startFixturesRecordCommand, stopFixturesRecordCommand } from "@inspa/protocol";
import { describeIssues } from "./command-check.js";
import { bodyErrorStatus, readJsonBody, sendJson } from "./http.js";
import { createFixtureStore, type FixtureControl, fixturesFilePath } from "./proxy/fixtures.js";

const MAX_BODY = 4 * 1024;

type FixturesCommand = typeof listFixturesCommand | typeof setFixturesModeCommand | typeof startFixturesRecordCommand | typeof stopFixturesRecordCommand;

/** The routes, spelled out so `commands.test.ts` finds them; each must be its command's path. */
const ROUTES = new Map<string, FixturesCommand>(
  (
    [
      ["/api/fixtures", listFixturesCommand],
      ["/api/fixtures/mode", setFixturesModeCommand],
      ["/api/fixtures/record/start", startFixturesRecordCommand],
      ["/api/fixtures/record/stop", stopFixturesRecordCommand],
    ] as const
  ).map(([route, command]) => {
    if (route !== command.path) throw new Error(`fixtures-api: ${route} is not ${command.name}'s path ${command.path}`);
    return [route, command] as const;
  }),
);

export interface FixturesApiOptions {
  /** The project folder: `inspa/fixtures/` is under it. */
  root: string;
  /** The app proxy's fixtures store, or null when the app is opened directly. Read per request. */
  control: () => FixtureControl | null;
}

/** The file name (`default` for `inspa/fixtures/default.json`). */
function nameOf(control: FixtureControl): string {
  return path.basename(control.file, ".json");
}

function stateOf(control: FixtureControl) {
  return { mode: control.mode(), name: nameOf(control), count: control.list().length };
}

/** The handler for `startInspaServer`'s `api`: true when it answered the request. */
export function createFixturesApi(options: FixturesApiOptions) {
  /** The mode to go back to when recording stops. */
  let beforeRecord: FixtureMode | null = null;

  const refuse = (res: ServerResponse, status: number, reason: string, error: string): true => {
    sendJson(res, status, { ok: false, reason, error });
    return true;
  };

  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://x");
    } catch {
      return false;
    }
    const command = ROUTES.get(url.pathname);
    if (!command) return false;
    const method = req.method === "HEAD" ? "GET" : req.method;
    if (method !== command.method) {
      res.writeHead(405, { "content-type": "application/json; charset=utf-8", allow: command.method === "GET" ? "GET, HEAD" : "POST" });
      res.end(JSON.stringify({ error: "method not allowed" }));
      return true;
    }

    let input: unknown;
    if (command.method === "GET") {
      input = Object.fromEntries(url.searchParams);
    } else {
      try {
        input = await readJsonBody(req, { maxBytes: MAX_BODY });
      } catch (e) {
        return refuse(res, bodyErrorStatus(e), "invalid-request", (e as Error).message);
      }
    }
    const control = options.control();
    // No name given: the file this run opened (`--fixtures-name`), not the schema's `default`.
    if (control && (command === listFixturesCommand || command === startFixturesRecordCommand) && input && typeof input === "object" && !("name" in input)) {
      input = { ...input, name: nameOf(control) };
    }
    const parsed = command.request.safeParse(input ?? {});
    if (!parsed.success) return refuse(res, 400, "invalid-request", `${command.name}: ${describeIssues(parsed.error)}`);

    if (command === listFixturesCommand) {
      const { name } = parsed.data as { name: string };
      const source = control && nameOf(control) === name ? control : createFixtureStore({ file: fixturesFilePath(options.root, name) });
      const fixtures = source.list().map(({ method, urlPattern, status, recordedAt, from }) => ({ method, urlPattern, status, recordedAt, from }));
      sendJson(res, 200, { name, fixtures });
      return true;
    }

    if (!control)
      return refuse(res, 409, "no-proxy", "Your app is opened without the Inspa proxy, so there is nothing to record or replay. Start inspa with --proxy.");
    const other = (name: string | undefined) =>
      name !== undefined && name !== nameOf(control)
        ? refuse(res, 409, "other-file", `This run uses inspa/fixtures/${nameOf(control)}.json. Start inspa with --fixtures-name ${name} to use that file.`)
        : false;

    if (command === setFixturesModeCommand) {
      const { mode, name } = parsed.data as { mode: FixtureMode; name?: string };
      if (other(name)) return true;
      beforeRecord = null;
      control.setMode(mode);
    } else if (command === startFixturesRecordCommand) {
      const { name } = parsed.data as { name: string };
      if (other(name)) return true;
      if (control.mode() !== "record") beforeRecord = control.mode();
      control.setMode("record");
    } else {
      if (control.mode() === "record") control.setMode(beforeRecord ?? "off");
      beforeRecord = null;
    }
    sendJson(res, 200, stateOf(control));
    return true;
  };
}
