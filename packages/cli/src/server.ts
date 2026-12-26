import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, normalize, resolve, sep } from "node:path";
import { closeWarmAgents, exportInfo, getAgentFor, loadWorkspace, readSettings, type DevServerStarter } from "@inspa/core";
import type { FrameUpdates } from "./attach/frame-updates.js";
import { prepareEditAgent, type EditApiOptions } from "./edit-api.js";
import { createEditRoutes } from "./edit-routes.js";
import { editState } from "./edit-routes/shared.js";
import { createRecipeCommands, createRoutes, createTokenCommands } from "./routes/index.js";
import { checkRequest, newSessionToken } from "./guard.js";
import { createDaemonListener } from "./router.js";
import { createProjectCommands } from "./command-routes.js";
import { createCanvasShotApi, type CanvasShooter, type CanvasShotApiOptions, type FrameShots } from "./canvas-shot-api.js";
import { createComponentStillsApi } from "./component-stills-api.js";
import { createExportImageApi, type ExportImageApiOptions } from "./export-image-api.js";
import { appRoutes } from "./routes/app-routes.js";
import { createSelectionApi } from "./selection-api.js";
import { createEventBus, type EventBus } from "./event-bus.js";
import type { AgentAccounts } from "./agent-sign-in.js";
import { createProjectWatcher } from "./file-watcher.js";
import { createEventSocket, EVENTS_PATH } from "./event-socket.js";
import { createFrameSnapshots, type FrameSnapshotsApi } from "./frame-snapshots.js";
import { openDraftsLocation, type DraftsSync } from "./drafts-sync.js";
import { createDaemonRuns, type DaemonRuns } from "./scheduler-routes.js";
import type { DesignsApi } from "./designs-api.js";
import { laneDevServer } from "./lane-devserver.js";

export { readTokens } from "./routes/index.js";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8",
};

export interface InspaServerOptions {
  /** Directory holding the built @inspa/ui (must contain index.html). */
  uiDir: string;
  appUrl: string;
  port: number;
  host?: string;
  /** How many successive ports to try when `port` is busy. */
  maxTries?: number;
  /** Extra API routes (e.g. variants/handoff); returns true when it handled the request. */
  api?: (req: IncomingMessage, res: ServerResponse) => Promise<boolean>;
  /** Enables `POST /api/edit` for this project root (the CLI passes the app's folder). */
  edit?: EditApiOptions;
  /** Project root for read-only endpoints like `GET /api/tokens`. Defaults to `edit.root`. */
  projectRoot?: string;
  /** The app is opened through the local proxy (#1424): it serves no component harness page (#1887). Default false. */
  appProxied?: boolean;
  /** First-run setup status for `GET /api/setup` (sign-in, screenshot browser; #184). */
  setup?: () => unknown;
  /** Runs the agent's own login for `POST /api/agents/:agent/sign-in` (#1442). */
  accounts?: AgentAccounts;
  /** How the frame shows an edit when the app is a deployed preview, for `GET /api/config` (#851). */
  frameUpdates?: () => FrameUpdates | undefined;
  /** Canvas screenshots (#415): the base branch's app URL while Compare with main runs. */
  mainUrl?: () => string | undefined;
  /** Canvas screenshots of an option (#331, `option=<id>`): the current set's option by id. */
  shotOption?: CanvasShotApiOptions["option"];
  /** A pinned state's replay in a canvas shot worked or failed (#440; the frame-states API). */
  shotReplay?: CanvasShotApiOptions["onReplay"];
  /** Canvas screenshots (#415): injected in tests; default a headless Playwright browser. */
  canvasShooter?: CanvasShooter;
  /** Export as PNG (#471) overrides, e.g. a fake shooter in tests. */
  exportImage?: Omit<ExportImageApiOptions, "appUrl">;
  /** The event bus behind the event socket (#12); default a new one. */
  events?: EventBus;
  /** Debounce for committing draft writes to `inspa/workspace` under side-branch (#431); tests shorten it. */
  draftsSyncDebounceMs?: number;
  /** The project file watcher's debounce (`file.changed`, #12, file-watcher.ts); `false` turns it off. */
  fileWatch?: { debounceMs?: number } | false;
  /** #144: starts a lane's dev server (tests pass a stand-in). Default the launcher's dev-server manager. */
  laneDevServer?: DevServerStarter;
  /** Designs (designs-api.ts): once one is open it answers in this server's place. */
  designs?: DesignsApi;
  /** This server is a design's, inside another daemon: what the process shares outlives it. */
  nested?: boolean;
  /** A design made ahead for the first change (designs-api.ts): no pictures of its pages are taken before they are asked for, so its app has time for the page it is made for. */
  spare?: boolean;
}

export interface InspaServer {
  server: Server;
  port: number;
  url: string;
  /** Per-session token: send it as `X-Inspa-Token` from scripts/tests (see guard.ts). */
  token: string;
  /** What the event socket (`/api/events`, #12) sends: publish the daemon's events here. */
  events: EventBus;
  /** Frame snapshots and the live-frame lease (#439, `/api/frames/…`). */
  frames: FrameSnapshotsApi;
  /** The canvas shots' frame API: state thumbnails (#1456) render through it, with every other shot. */
  shots: FrameShots;
  /**
   * The project's run scheduler and scope coordinator (#556, scheduler-routes.ts), with a design session (`edit.session`):
   * their run, queue, question and comment events go out on `events`.
   */
  runs?: DaemonRuns;
  /** When the newest canvas shot of `route` was taken (ISO), for a frame on a snapshot (FR-8); undefined before one. */
  shotTakenAt: (route: string) => string | undefined;
  close: () => Promise<void>;
}

function notFound(res: ServerResponse): void {
  res.writeHead(404, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: "not found" }));
}

/** An upgrade request's path, or undefined when its target is not one. */
function upgradePath(req: IncomingMessage): string | undefined {
  try {
    return new URL(req.url ?? "/", "http://x").pathname;
  } catch {
    return undefined;
  }
}

function listen(server: Server, port: number, host: string): Promise<number> {
  return new Promise((ok, fail) => {
    const onError = (e: Error) => {
      server.off("listening", onListening);
      fail(e);
    };
    const onListening = () => {
      server.off("error", onError);
      ok((server.address() as AddressInfo).port);
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });
}

/** The pages the canvas opens on, shot as the daemon starts: a first open's grid (packages/ui hostPages.ts), then what was left on it. */
async function firstPages(root: string | undefined): Promise<string[]> {
  if (!root) return ["/"];
  const { fresh, workspace } = await loadWorkspace(root);
  if (!fresh) return [...new Set(["/", ...workspace.screens.map((s) => s.route)])].slice(0, 24);
  const { routes } = await appRoutes(root);
  const pages = routes.filter((r) => !r.dynamic).map((r) => r.path);
  return pages.length ? pages.slice(0, 24) : ["/"];
}

/**
 * Start the local Inspa server: the built UI, the project/read routes registered in
 * routes/index.ts (#962), /api/canvas/shot (#415), /api/selection (#591), Export as PNG (#471)
 * and (with `edit`) the edit-tool routes in edit-routes.ts. Add new routes to one of those
 * registries, not here. All of them sit behind one Hono router (router.ts, #11) whose one
 * middleware is the session guard (guard.ts). The one WebSocket is the event socket
 * (`/api/events`, event-socket.ts, #12), which sends what is published on `events`.
 */
export async function startInspaServer(opts: InspaServerOptions): Promise<InspaServer> {
  const root = resolve(opts.uiDir);
  const host = opts.host ?? "127.0.0.1";
  const editRoutes = opts.edit ? createEditRoutes(opts.edit) : undefined; // every deterministic-edit tool: see edit-routes.ts (#552)
  const projectRoot = opts.projectRoot ?? opts.edit?.root;
  // The images Export and the message box take (#471).
  const exportImageApi = opts.appUrl
    ? createExportImageApi({
        appUrl: opts.appUrl,
        ...(projectRoot ? { projectName: async () => (await exportInfo(projectRoot)).name } : {}),
        ...opts.exportImage,
      })
    : undefined;
  // Cached screenshots of off-screen / zoomed-out canvas screens (#415).
  // Kept on disk under the project's .inspa/ (load perf): a restarted Inspa opens on its last shots.
  const canvasShots = createCanvasShotApi({
    appUrl: opts.appUrl,
    ...(projectRoot ? { root: projectRoot } : {}),
    ...(opts.mainUrl ? { mainUrl: opts.mainUrl } : {}),
    ...(opts.shotOption ? { option: opts.shotOption } : {}),
    ...(opts.shotReplay ? { onReplay: opts.shotReplay } : {}),
    ...(opts.canvasShooter ? { shoot: opts.canvasShooter } : {}),
    // #1631: a cold dev server's first load is done before the first tile is asked for. Not where the browser check is
    // skipped (unit tests, most e2e specs: no headless browser at startup, #977).
    ...(!opts.canvasShooter && !opts.spare && process.env.INSPA_SKIP_BROWSER_CHECK !== "1" ? { warm: () => firstPages(projectRoot) } : {}),
    ...(opts.designs ? { hold: opts.designs.first } : {}),
  });
  const events = opts.events ?? createEventBus();
  const routes = createRoutes({
    appUrl: opts.appUrl,
    projectRoot,
    ...(opts.appProxied ? { appProxied: true } : {}),
    editEnabled: !!editRoutes,
    ...(opts.setup ? { setup: opts.setup } : {}),
    ...(opts.accounts ? { accounts: opts.accounts } : {}),
    ...(opts.frameUpdates ? { frameUpdates: opts.frameUpdates } : {}),
    events,
  });
  // MCP read selection (#591): GET/PUT /api/selection. A selection also starts the edit agent (#1371),
  // so it is warm by the time the designer sends a prompt.
  const editOpts = opts.edit;
  const selectionApi = createSelectionApi({
    onSelect: ({ page }) => {
      if (editOpts) prepareEditAgent(editOpts);
      opts.designs?.selected(page);
    },
    ...(projectRoot ? { root: projectRoot } : {}),
  });
  const token = newSessionToken();
  const eventSocket = createEventSocket(events);
  // `file.changed` (#12): files under the project root changed, by Inspa or by someone else.
  const fileWatcher =
    projectRoot && opts.fileWatch !== false
      ? createProjectWatcher({
          root: projectRoot,
          events,
          ...(opts.fileWatch?.debounceMs !== undefined ? { debounceMs: opts.fileWatch.debounceMs } : {}),
        })
      : undefined;
  // Frame snapshots and the live-frame lease (#439, SH-3): shot through the canvas shots, refreshed on hot reloads.
  const frameSnapshots = createFrameSnapshots({
    shots: canvasShots.frames,
    events,
  });
  // Component stills (#1607): one variant alone in the harness, shot like a frame snapshot.
  const componentStills = createComponentStillsApi({ root: projectRoot, shots: canvasShots.frames, proxied: !!opts.appProxied });
  // #444 (RN-11 › Render): the check pass renders a run's route at the sizes the canvas's frames show it in.
  if (opts.edit) editState(opts.edit).canvasFrames = () => frameSnapshots.frames();
  // Where drafts live (#431): applied on project open, and draft writes go to inspa/workspace under side-branch.
  // Not awaited: it never blocks startup (#531); close() waits for it.
  const drafts: DraftsSync | undefined = projectRoot
    ? openDraftsLocation(projectRoot, opts.draftsSyncDebounceMs !== undefined ? { debounceMs: opts.draftsSyncDebounceMs } : {})
    : undefined;
  let boundPort = -1;
  // The existing handlers, in their order, mounted behind the router (router.ts, #11), whose one
  // middleware is the session guard (guard.ts): a request reaches them only once the guard passed it.
  const handle = (req: IncomingMessage, res: ServerResponse) => {
    const path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
    // The event socket (#12) is a WebSocket: a plain GET of its path is told to upgrade.
    if (path === EVENTS_PATH) {
      res.writeHead(426, {
        "content-type": "application/json",
        upgrade: "websocket",
        connection: "Upgrade",
      });
      return res.end(
        JSON.stringify({
          error: "the event socket is a WebSocket: send Upgrade: websocket",
        }),
      );
    }
    // Project/read routes live in routes/index.ts (#962); edit-tool routes in edit-routes.ts (#552).
    if (componentStills(req, res, path) || routes(req, res, path)) return;
    if (canvasShots.handle(req, res, path) || frameSnapshots.handle(req, res, path) || selectionApi(req, res, path)) return;
    // Edit-tool routes live in edit-routes.ts (#552). Each matches only its own paths, so
    // trying export-image after them is equivalent to the old interleaved order.
    if (editRoutes?.(req, res, path) || exportImageApi?.(req, res, path)) return;
    if (path.startsWith("/api/") && opts.api) {
      void opts.api(req, res).then(
        (handled) => {
          if (!handled) notFound(res);
        },
        (e: unknown) => {
          if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              error: e instanceof Error ? e.message : String(e),
            }),
          );
        },
      );
      return;
    }
    if (path.startsWith("/api/")) {
      res.writeHead(404, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: "not found" }));
    }
    let file = normalize(join(root, path));
    if (file !== root && !file.startsWith(root + sep)) {
      res.writeHead(403);
      return res.end();
    }
    if (!existsSync(file) || statSync(file).isDirectory()) {
      const index = join(file, "index.html");
      // Single-page app: unknown non-asset paths fall back to index.html.
      file = existsSync(index) ? index : extname(path) ? "" : join(root, "index.html");
    }
    if (!file || !existsSync(file)) {
      res.writeHead(404);
      return res.end("Not found");
    }
    res.writeHead(200, {
      "content-type": MIME[extname(file)] ?? "application/octet-stream",
      // The draft host (DR-7) runs in a sandboxed iframe with an opaque origin, which sends `Origin: null`: its script,
      // styles and fonts only load with CORS. These are the UI's own public static files (Host is checked above).
      ...(req.headers.origin === "null" ? { "access-control-allow-origin": "*" } : {}),
    });
    createReadStream(file).pipe(res);
  };
  // The commands the router serves as Hono handlers given the body (command-routes.ts, #12): the project's settings, controls, rules, workspace and agent provider, the token reads and the prompt recipes.
  // #556: one run scheduler and scope coordinator for the project, once there is a design session to land runs on.
  const editSession = editOpts?.session;
  // runs.enqueue runs the same agent as POST /api/edit, read per enqueue (#524: settings + env).
  const daemonRuns =
    editOpts && editSession
      ? createDaemonRuns({
          root: editOpts.root,
          session: () => editSession.ensure(),
          events,
          watched: () => eventSocket.clients() > 0,
          agent: () => (typeof editOpts.agent === "function" ? editOpts.agent() : (editOpts.agent ?? getAgentFor(editOpts.root, "edit"))),
          // #144: Settings' `lanes`, read each time a run may take one (left out: off, an overlapping run queues).
          lanes: { max: () => readSettings(editOpts.root).lanes ?? 0, startDevServer: opts.laneDevServer ?? laneDevServer() },
          // #14: Settings' `sessionBudget`, the ceiling on all of this design session's runs together, read on every step.
          sessionBudget: () => readSettings(editOpts.root).sessionBudget,
        })
      : undefined;
  const atProject = projectRoot ? { projectRoot } : {};
  const commands = [
    ...createProjectCommands(atProject),
    ...createTokenCommands(atProject),
    ...createRecipeCommands(atProject),
    ...(daemonRuns?.routes ?? []),
    ...(opts.designs?.routes ?? []),
  ];
  const server = createServer(createDaemonListener({ token, port: () => boundPort, handle, commands, ...(opts.designs ? { take: opts.designs.take } : {}) }));
  // Keep local HTTP/1.1 sockets open longer than Node's 5 s default so bursty client requests don't hit close races.
  server.keepAliveTimeout = 60_000;
  server.headersTimeout = 65_000;

  // WebSocket upgrades pass the same Host/Origin checks as every request (guard.ts); the event socket (#12) is the
  // one WebSocket route.
  server.on("upgrade", (req, socket, head) => {
    const denied = checkRequest(req, boundPort, token, true);
    if (!denied && upgradePath(req) === EVENTS_PATH && opts.designs?.takeUpgrade(req, socket, head)) return;
    if (!denied && upgradePath(req) === EVENTS_PATH) return eventSocket.handleUpgrade(req, socket, head);
    const [status, text] = denied ? [denied.status, "Forbidden"] : [404, "Not Found"];
    socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  });

  const maxTries = opts.port === 0 ? 1 : (opts.maxTries ?? 20);
  let port = opts.port;
  for (let attempt = 0; ; attempt++) {
    try {
      port = await listen(server, port, host);
      boundPort = port;
      break;
    } catch (e) {
      // EACCES: on Windows, ports inside Hyper-V/WinNAT excluded ranges refuse to bind; treat like "busy".
      const code = (e as NodeJS.ErrnoException).code;
      if ((code !== "EADDRINUSE" && code !== "EACCES") || attempt + 1 >= maxTries) throw e;
      port++;
    }
  }
  const close = async () => {
    await daemonRuns?.close(); // #556: every scheduler run stops (its steps stay on its ref), its lane goes (capped)
    if (!opts.nested) closeWarmAgents(); // #1371: the agent kept warm for the design session goes with the server
    // Upgraded sockets are not the server's connections any more (closeAllConnections misses them), so the event
    // socket drops its clients first; server.close() would otherwise wait on them.
    fileWatcher?.close();
    await eventSocket.close();
    await new Promise<void>((ok) => {
      server.closeAllConnections();
      server.close(() => ok());
    });
    await frameSnapshots.close();
    await canvasShots.close();
    await drafts?.close();
  };
  return {
    server,
    port,
    url: `http://${host === "0.0.0.0" ? "localhost" : host}:${port}/`,
    token,
    events,
    frames: frameSnapshots,
    shots: canvasShots.frames,
    ...(daemonRuns ? { runs: daemonRuns } : {}),
    shotTakenAt: (route) => canvasShots.takenAt(route),
    close,
  };
}
