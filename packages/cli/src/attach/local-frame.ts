/**
 * See edits at once while fronting a deployed preview (#851, P0-1 part 2, item 1): start the clone's own dev server.
 *
 *   const local = createLocalFrame({ cwd, frameUpdates, startDevServer: app.startLocalDevServer });
 *   POST /api/frame-updates/local   // 200 { url } — the clone's dev server, behind its own proxy with the overlay
 *   GET  /api/frame-updates/local   // 200 { running: false } | { running: true, url }
 *   local.frameUpdates()            // frameUpdates as /api/config says it: `local: { url }` once the server runs
 *
 * `inspa --url https://…` in a clone keeps fronting the preview: a designer with no Node gets `redeploy`
 * (./frame-updates.ts), and nothing starts at startup. When the clone can run a dev server (`via: "local"`), this
 * starts it on request only, through the app's local starter (../app-proxy.ts `startLocalDevServer`): its own proxy,
 * the clone as the overlay's root, so an edit hot-reloads there and selection
 * resolves to the clone's files. The app's own frame stays on the preview; the editor opens the new URL (editor lane).
 *
 * - 409 when the app is not a deployed preview, or the clone can't run a dev server (`redeploy`).
 * - Asked twice (or while it starts): the same server, never a second one.
 * - A start that fails answers 502 with the reason, and a later request tries again.
 * - `close()` stops it; the session's stop calls it, so no dev server is left running.
 * - Fixtures (#242): its proxy shares the app proxy's store (`OpenedApp.startLocalDevServer`, ../app-proxy.ts), so the
 *   local server's API calls are recorded, replayed or fall back from `inspa/fixtures/<name>.json` in whatever mode
 *   `--fixtures` or `/api/fixtures/mode` set, exactly as the preview's are.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { getFreePort, type DevServerStarter, type RunningDevServer } from "@inspa/core";
import { sendJson } from "../http.js";
import type { FrameUpdates } from "./frame-updates.js";

export const LOCAL_FRAME_PATH = "/api/frame-updates/local";

export interface LocalFrameOptions {
  /** The clone (the project folder). */
  cwd: string;
  /** What ./frame-updates.ts said for this run; undefined for a dev server. */
  frameUpdates: FrameUpdates | undefined;
  /** `OpenedApp.startLocalDevServer`: a dev server with a proxy in front of it. Undefined when the app is opened directly. */
  startDevServer: DevServerStarter | undefined;
  /** A free port for the dev server (default: the OS's). Tests inject one. */
  port?: () => Promise<number>;
  /** The dev server's output and one line when it is up. */
  out?: (text: string) => void;
}

export interface LocalFrame {
  /** Answers `GET`/`POST /api/frame-updates/local`; false for any other path. */
  handle: (req: IncomingMessage, res: ServerResponse) => Promise<boolean>;
  /** frameUpdates as /api/config says it, with `local: { url }` once the clone's dev server runs. */
  frameUpdates: () => FrameUpdates | undefined;
  /** Start the clone's dev server, or return the one already running (or starting). */
  start: () => Promise<RunningDevServer>;
  /** Stop it, if it runs. Safe to call more than once. */
  close: () => Promise<void>;
}

/** Why the clone's dev server can't be started from this run, or undefined when it can. */
function obstacle(opts: LocalFrameOptions): string | undefined {
  if (!opts.frameUpdates) return "the app is not a deployed preview; its dev server already shows edits";
  if (opts.frameUpdates.via !== "local") return opts.frameUpdates.message;
  if (!opts.startDevServer) return "the app is opened without the Inspa proxy, so a local dev server would have no overlay";
  return undefined;
}

export function createLocalFrame(opts: LocalFrameOptions): LocalFrame {
  let starting: Promise<RunningDevServer> | undefined;
  let running: RunningDevServer | undefined;
  let closed = false;

  const start = (): Promise<RunningDevServer> => {
    const why = obstacle(opts);
    if (why) return Promise.reject(Object.assign(new Error(why), { status: 409 }));
    if (closed) return Promise.reject(Object.assign(new Error("Inspa is stopping"), { status: 409 }));
    starting ??= (async () => {
      const port = await (opts.port ?? getFreePort)();
      const server = await opts.startDevServer!({ cwd: opts.cwd, port, ...(opts.out ? { onOutput: opts.out } : {}) });
      // Stopped while it started: never leave it running.
      if (closed) {
        await server.stop();
        throw Object.assign(new Error("Inspa is stopping"), { status: 409 });
      }
      running = server;
      opts.out?.(`This folder's dev server is running: ${server.url} shows edits at once.\n`);
      return server;
    })();
    // A failed start can be asked for again.
    starting.catch(() => {
      starting = undefined;
    });
    return starting;
  };

  return {
    start,
    frameUpdates: () => (opts.frameUpdates?.via === "local" && running ? { ...opts.frameUpdates, local: { url: running.url } } : opts.frameUpdates),
    close: async () => {
      closed = true;
      const pending = starting;
      starting = undefined;
      const server = running ?? (await pending?.catch(() => undefined));
      running = undefined;
      await server?.stop();
    },
    handle: async (req, res) => {
      const path = (req.url ?? "/").split("?")[0];
      if (path !== LOCAL_FRAME_PATH) return false;
      if (req.method === "GET") {
        sendJson(res, 200, running ? { running: true, url: running.url } : { running: false });
        return true;
      }
      if (req.method !== "POST") {
        sendJson(res, 405, { error: "GET or POST" });
        return true;
      }
      try {
        const server = await start();
        sendJson(res, 200, { url: server.url });
      } catch (e) {
        const status = (e as { status?: number }).status ?? 502;
        sendJson(res, status, { error: `Can't start this folder's dev server: ${(e as Error).message}` });
      }
      return true;
    },
  };
}
