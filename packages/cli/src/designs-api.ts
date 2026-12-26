/**
 * Designs over HTTP (protocol `commands/designs.ts`; the git side is core `session/designs.ts`).
 *
 * A running design is a whole second daemon in this process, on the design's worktree: its own dev server, proxy,
 * session, watcher and event bus. So no route knows about designs. This file starts and stops those daemons and, once a
 * design is open, hands each request ({@link DesignsApi.take}) and each event socket to its daemon.
 *
 * Each tab of Inspa has its own design open ({@link tabOf}), so two of them can show two designs of one project. Who
 * names no tab (an agent, a script, the editor alone in a browser) gets the design that was opened last.
 */
import { mkdir, readFile, utimes, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname, join, relative } from "node:path";
import type { Duplex } from "node:stream";
import { ACTIVE_RUN_STATES } from "@inspa/agents";
import * as core from "@inspa/core";
import type { Session } from "@inspa/core";
import {
  compareDesignsCommand,
  copyDesignChangeCommand,
  createDesignCommand,
  deleteDesignCommand,
  designUpdatesCommand,
  listDesignsCommand,
  openDesignCommand,
  LIBRARY,
  ORIGINAL_APP,
  TAB_HEADER,
  planPutInCommand,
  publishProjectCommand,
  putInCommand,
  renameDesignCommand,
  startDesignCommand,
  takeOutCommand,
  updateDesignCommand,
  type Command,
} from "@inspa/protocol";
import { type CommandReply, type CommandRoute, commandReadReply, commandRoute } from "./command-routes.js";
import { githubAccount } from "./github-account.js";
import { githubPrReader, githubRunner } from "./github-runner.js";
import { TOKEN_HEADER } from "./guard.js";
import { sendJson } from "./http.js";
import { detectPackageManager } from "./launcher/package-manager.js";
import { installPackages } from "./library-add.js";
import type { InspaServer } from "./server.js";
import { changesOf, type SessionState } from "./session-state.js";

/** Why the project didn't get to GitHub, and what to do about it. */
const NOT_PUBLISHED: Partial<Record<core.PublishProblem, string>> = {
  "name-taken": "There is already a project with that name on GitHub. Choose another name.",
  "no-access": "Your GitHub account can't make projects there. Check the name in front of the slash, or leave it out to use your own account.",
  "not-allowed":
    "That organization on GitHub hasn't approved Inspa yet. Ask one of its owners to approve it (Settings, then Third-party Access), or use your own account.",
  "sign-in": "GitHub didn't accept the sign-in on this computer. Connect GitHub again, then try again.",
  "own-checks": "This project checks its code before it is sent, and the checks didn't pass. Ask an engineer to look, then try again.",
  refused: "GitHub didn't take the code. It may hold a password or a key, or a file over 100 MB. Take that out, then try again.",
  offline: "GitHub can't be reached. Check your internet connection, then try again.",
};

/** The most designs that run at once: the open one and the two in Compare. */
const MAX_RUNNING = 3;

/**
 * A dev server that has just started misses a file changed before its watcher is up, and then shows the old page for
 * good. So the first change's files are touched again this long after it.
 * shortcut: fixed waits, as no dev server says when its watcher is up; lengthen them if a slow computer still misses one.
 */
const TOUCH_AGAIN_MS = [1000, 3000, 8000];

/** A design made ahead for the first change goes again when nothing was selected for this long. */
const SPARE_IDLE_MS = 10 * 60_000;
/** A page is asked for again when it fails: an app's own build can still be writing what the page needs. */
const PAGE_TRIES = 3;
/** A page that hasn't come by then is not waited for. */
const PAGE_WAIT_MS = 60_000;

/** 200 ms apart. */
const STOP_TRIES = 75;

/** On the original app: writes that leave the project's files alone. Any other write makes a design, so a new route is safe by default. */
const KEEPS_FILES =
  /^\/api\/(agents|agent-provider|app|chats|cloud|compare-main|context|coordination|design-system\/publish|edit-plan|export|export-images?|fixtures\/(mode|sample)|frame-updates|frames|guest\/host-left|presence|questions|selection|setup|share|static\/export|timing|workspace|workspaces|edit\/cancel|intentional\/list|session\/(notes|shots)|variants\/plan|runs\/(answer|ask|cancel|edit|pause|reject|reorder|resolve|resume|stop-all))(\/|$)/;
/** On the original app: actions on changes, and it has none. */
const NEEDS_CHANGES = /^\/api\/(undo|handoff|static\/handoff|runs\/approve|session\/[^/]+)$/;
/** In a design: a design is one session, so these have a designs command instead. */
const ONE_SESSION = /^\/api\/session\/(new|fork|switch|discard|catch-up)$/;
/** Always answered for the user's folder: designs, the projects, and Inspa's settings (designs get a copy). */
const SHARED = /^\/api\/(designs|home|launcher|settings|controls)(\/|$)/;
const SETTINGS = /^\/api\/(settings|controls|launcher\/setup)(\/|$)/;

/** The tab a request comes from: the editor's page has it in its address, and says it on every request. "" is none. */
export function tabOf(req: IncomingMessage): string {
  const page = (at: string | undefined) => {
    try {
      return new URL(at ?? "", "http://x").searchParams.get("tab");
    } catch {
      return null;
    }
  };
  // A socket and a picture can carry no header of ours: the one has it in its own address, the other in its page's.
  const tab = req.headers[TAB_HEADER] ?? (req.headers.upgrade ? page(req.url) : page(req.headers.referer));
  return typeof tab === "string" && /^[\w-]{1,64}$/.test(tab) ? tab : "";
}

/** A design's daemon, as index.ts `start` returns it. */
export interface DesignDaemon {
  appUrl: string;
  inspa: InspaServer;
  session: SessionState;
  stop: () => Promise<void>;
}

export interface DesignsApi {
  routes: CommandRoute[];
  /** Answer a request that is the open design's, or that the original app must not get. False: it is this daemon's own. */
  take: (req: IncomingMessage, res: ServerResponse) => boolean | Promise<boolean>;
  /** The same for an event socket. */
  takeUpgrade: (req: IncomingMessage, socket: Duplex, head: Buffer) => boolean;
  /**
   * Something on `page` of the original app was selected, so a change to it is likely: make the design it would go to now,
   * start its app and load the page there. Making it at the first change leaves the page waiting for all of that.
   */
  selected: (page?: string) => void;
  /**
   * What the original app's background work waits for: the page of the design made ahead, or, with a design open, the
   * original app being opened again. Undefined: nothing. Never rejects.
   */
  first: () => Promise<void> | undefined;
  /** Stop every design. */
  close: () => Promise<void>;
}

class Refusal extends Error {
  constructor(
    readonly status: number,
    readonly reason: string,
    message: string,
    readonly files?: string[],
  ) {
    super(message);
  }
}

function refusal(e: unknown): { status: 404 | 409 | 500 | 502; body: Record<string, unknown> } {
  const error = e instanceof Error ? e.message : String(e);
  const body = (reason: string, files?: string[]) => ({ ok: false, reason, error, ...(files ? { files } : {}) });
  if (e instanceof Refusal) return { status: e.status as 404, body: body(e.reason, e.files) };
  if (e instanceof core.SessionConflictError) return { status: 409, body: body("conflict", e.files) };
  if (e instanceof core.SessionBusyError) return { status: 409, body: body("busy") };
  if (e instanceof core.DesignError && e.reason !== "failed") return { status: 409, body: body(e.reason) };
  return { status: 500, body: body("failed") };
}

const lastUsed = (s: Session) => [s.createdAt, s.activeAt ?? "", s.checkpoints.at(-1)!.at].sort().at(-1)!;

export function createDesignsApi(o: {
  /** The user's folder. */
  root: string;
  originalUrl: () => string;
  /** The history of the user's folder: a project Inspa started gets a step when a design is put in it. */
  original: SessionState;
  /** Installs what a changed package.json asks for; why it failed, or null. */
  install?: (root: string) => Promise<string | null>;
  /** Start a daemon on a design's folder. */
  start: (design: Session) => Promise<DesignDaemon>;
  /** Make the first change's design ahead ({@link DesignsApi.selected}): for an app that takes long to show its first page. */
  ahead?: boolean;
  /** A design was deleted. */
  removed?: (design: Session) => void;
  /** Runs `git` and `gh` when the project is put on GitHub; default {@link githubRunner}. */
  run?: core.CommandRunner;
  /** Reads a pull request's state; default `gh`, null never asks. */
  prReader?: core.PrReader | null;
}): DesignsApi {
  const { root } = o;
  const prReader = o.prReader === undefined ? githubPrReader() : o.prReader;
  /** Least recently used first. */
  const running = new Map<string, DesignDaemon>();
  const starting = new Map<string, Promise<DesignDaemon>>();
  /** A design's folder is locked until its daemon is down. */
  const stopping = new Map<string, Promise<void>>();
  /** What each tab has open, and what was opened last. */
  const opened = new Map<string, string>();
  let last: string | null = null;
  /** The tabs that have the library open. */
  const inLibrary = new Set<string>();
  const openIn = (tab: string): string | null => (tab ? (opened.get(tab) ?? null) : last);
  /** The original app takes changes itself (core `startedHere`). Read again whenever it is opened or listed. */
  let direct = false;
  let closed = false;
  /** The event sockets, with their tabs. */
  const sockets = new Map<Duplex, string>();
  /** Somebody is looking at it: a design nobody sees may be stopped, and starts again when it is asked for. */
  const seen = (slug: string): boolean => last === slug || [...sockets.values()].some((tab) => openIn(tab) === slug);
  /** Git allows one worktree change at a time. */
  let turn: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const next = turn.catch(() => undefined).then(work);
    turn = next;
    return next;
  };

  /** The design's session: the running daemon's own object, else as saved. */
  async function find(slug: string): Promise<Session> {
    const s = running.get(slug)?.session.current() ?? (await core.listDesigns(root)).find((x) => x.design!.slug === slug);
    if (!s) throw new Refusal(404, "no-design", `There is no design ${slug} in this project.`);
    return s;
  }

  const busy = (slug: string): boolean => {
    const d = running.get(slug);
    const s = d?.session.current();
    return !!d && !!s && (core.agentsAtWork(s.root) || d.session.isBusy() || !!d.inspa.runs?.scheduler.list().some((r) => ACTIVE_RUN_STATES.includes(r.state)));
  };

  /** Stops what the agent does in a design, and waits until it has. */
  async function stopWork(slug: string): Promise<void> {
    for (let n = 0; n < STOP_TRIES && busy(slug); n++) {
      const d = running.get(slug)!;
      d.inspa.runs?.scheduler.stopAll();
      await fetch(`http://127.0.0.1:${d.inspa.port}/api/edit/cancel`, {
        method: "POST",
        headers: { "content-type": "application/json", [TOKEN_HEADER]: d.inspa.token },
        body: "{}",
      }).catch(() => undefined);
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  function stop(slug: string): Promise<void> {
    const d = running.get(slug);
    if (!d) return stopping.get(slug) ?? Promise.resolve();
    running.delete(slug);
    const down = d.stop().finally(() => stopping.delete(slug));
    stopping.set(slug, down);
    return down;
  }

  /** `known`: the design, when no list has it. */
  async function run(slug: string, known?: Session): Promise<DesignDaemon> {
    const up = running.get(slug);
    if (up) {
      running.delete(slug);
      running.set(slug, up);
      return up;
    }
    const start = async () => {
      await stopping.get(slug)?.catch(() => undefined);
      const s = known ?? (await find(slug));
      await core.prepareDesign(root, s.root, core.designWorktree(root, s));
      const d = await o.start(s).catch((e: unknown) => {
        throw new Refusal(502, "not-started", (e as Error).message);
      });
      await d.session.ready();
      if (closed) {
        await d.stop();
        throw new Refusal(502, "not-started", "Inspa is stopping.");
      }
      running.set(slug, d);
      for (const other of [...running.keys()]) {
        if (running.size <= MAX_RUNNING) break;
        if (other !== slug && !seen(other) && !busy(other)) void stop(other).catch(() => undefined);
      }
      return d;
    };
    const going = starting.get(slug) ?? start().finally(() => starting.delete(slug));
    starting.set(slug, going);
    return going;
  }

  /** Set while nobody looks at the original app. */
  let away: { over: Promise<void>; end: () => void } | undefined;
  const leave = () => {
    let end = () => {};
    const over = new Promise<void>((ok) => (end = ok));
    away ??= { over, end };
  };
  const back = () => {
    away?.end();
    away = undefined;
  };

  async function openDesign(asked: string, tab: string, ifNone = false): Promise<string> {
    let slug = asked;
    if (asked === LIBRARY) {
      slug = (await core.libraryDesign(root))?.design!.slug ?? ORIGINAL_APP;
      inLibrary.add(tab);
    }
    let url: string;
    if (slug === ORIGINAL_APP) {
      const unavailable = await core.designsUnavailable(root);
      if (unavailable) throw unavailable;
      direct = await core.startedHere(root);
      url = o.originalUrl();
    } else {
      const d = await run(slug);
      url = d.appUrl;
      await core.touchSession(d.session.current()!);
    }
    const was = openIn(tab);
    if (ifNone && was !== null) return running.get(was)?.appUrl ?? o.originalUrl();
    const before = last;
    if (tab) opened.set(tab, slug);
    last = slug;
    if (seen(ORIGINAL_APP)) back();
    else leave();
    if (slug !== ORIGINAL_APP && was !== slug) void dropSpare();
    // The client connects again, and gets the events of what is open now.
    for (const [socket, of] of sockets) if (of ? of === tab && was !== slug : before !== slug) socket.destroy();
    return url;
  }

  async function publicDesign(s: Session) {
    const { slug, branch, baseRef, pages } = s.design!;
    const [{ status, pr }, prototypes, changes, inApp] = await Promise.all([
      core.sessionStatus(s, prReader),
      core.newPrototypes(s),
      changesOf(s),
      core.isInApp(root, s).catch(() => false),
    ]);
    const url = running.get(slug)?.appUrl;
    return {
      slug,
      name: s.name,
      branch,
      baseRef,
      changes,
      changedPages: core.sessionScreens(s),
      ...(pages ? { pages } : {}),
      prototypes: prototypes.length,
      status,
      ...(pr ? { pr } : {}),
      created: s.createdAt,
      lastUsed: lastUsed(s),
      ...(url ? { url } : {}),
      ...(inApp ? { inApp } : {}),
    };
  }

  async function list(tab: string) {
    const open = openIn(tab);
    const unavailable = await core.designsUnavailable(root);
    if (unavailable) {
      const { reason, message } = unavailable;
      return { open, designs: [], original: { url: o.originalUrl(), baseRef: null, uncommitted: [] }, unavailable: { reason, error: message } };
    }
    const [saved, original, uncommitted, own, libraryNow] = await Promise.all([
      core.listDesigns(root),
      core.originalApp(root),
      core.uncommittedWork(root),
      core.startedHere(root),
      core.libraryDesign(root),
    ]);
    direct = own;
    // A running design's own session may be newer than what was just read.
    const sessions = saved.map((s) => running.get(s.design!.slug)?.session.current() ?? s).sort((a, b) => lastUsed(b).localeCompare(lastUsed(a)));
    const library = libraryNow && sessions.find((s) => s.id === libraryNow.id);
    return {
      open,
      designs: await Promise.all(sessions.filter((s) => s !== library || s.design!.slug === open).map(publicDesign)),
      ...(library ? { library: await publicDesign(library) } : {}),
      original: {
        url: o.originalUrl(),
        baseRef: original.baseRef,
        // A new design takes this work along (core `createDesign`).
        uncommitted: direct ? [] : uncommitted,
        ...(direct ? { direct } : {}),
      },
    };
  }

  /** The design made ahead for the first change. */
  interface Spare {
    /** Its app runs. Never rejects: undefined when it could not be made. */
    made: Promise<Session | undefined>;
    /** The pages asked for in its app, and whether each has been shown there. */
    pages: Map<string, boolean>;
    idle?: ReturnType<typeof setTimeout>;
  }
  let spare: Spare | undefined;
  let loading: Promise<void> | undefined;

  /** Asks the spare design's app for a page, so that it is built by the time it is looked at. */
  async function load(of: Spare, page: string): Promise<void> {
    of.pages.set(page, false);
    const s = await of.made;
    for (let n = 0; s && n < PAGE_TRIES; n++) {
      const app = running.get(s.design!.slug)?.appUrl;
      if (!app) return;
      const r = await fetch(new URL(page, app), { signal: AbortSignal.timeout(PAGE_WAIT_MS) }).catch(() => undefined);
      await r?.arrayBuffer().catch(() => undefined);
      if (r?.ok) return void of.pages.set(page, true);
      await new Promise((ok) => setTimeout(ok, 1000));
    }
  }

  function selected(page = "/"): void {
    if (!o.ahead || closed || !seen(ORIGINAL_APP) || direct || making) return;
    if (!spare) {
      const made = async () => {
        const s = await inTurn(async () => {
          // One left behind when Inspa was killed.
          for (const old of await core.spareDesigns(root)) await core.removeDesign(root, old);
          return core.createDesign(root, { name: "New design", spare: true });
        });
        try {
          if (!closed) await run(s.design!.slug, s);
          return s;
        } catch {
          // The first change tries again, and says why it can't.
          await inTurn(() => core.removeDesign(root, s)).catch(() => undefined);
          return undefined;
        }
      };
      spare = { made: made().catch(() => undefined), pages: new Map() };
    }
    clearTimeout(spare.idle);
    spare.idle = setTimeout(() => void dropSpare(), SPARE_IDLE_MS);
    spare.idle.unref();
    if (!/^\/(?!\/)/.test(page) || spare.pages.has(page)) return;
    const mine: Promise<void> = Promise.all([loading, load(spare, page)]).then(() => {
      if (loading === mine) loading = undefined;
    });
    loading = mine;
  }

  async function removeSpare(s: Session | undefined): Promise<void> {
    if (!s) return;
    await stop(s.design!.slug);
    await inTurn(() => core.removeDesign(root, s));
  }

  /** The spare design is not needed: nothing is in it. */
  function dropSpare(): Promise<void> {
    const was = spare;
    spare = undefined;
    clearTimeout(was?.idle);
    return was ? was.made.then(removeSpare).catch(() => undefined) : Promise.resolve();
  }

  /** The spare design as the first change's own, named `name`; undefined when there is none, or the app has moved on since. */
  async function useSpare(name: string): Promise<{ slug: string; daemon: DesignDaemon; shown: boolean } | undefined> {
    const was = spare;
    spare = undefined;
    clearTimeout(was?.idle);
    const s = await was?.made;
    if (!was || !s) return undefined;
    const { slug } = s.design!;
    try {
      const daemon = await run(slug, s);
      // Its daemon has its own copy of the session, which is the one the change goes into.
      if (await inTurn(() => core.takeSpare(root, daemon.session.current()!, name))) return { slug, daemon, shown: [...was.pages.values()].includes(true) };
    } catch {
      /* a new one then */
    }
    void removeSpare(s).catch(() => undefined);
    return undefined;
  }

  /** The first change on the original app: the design it goes to, one for changes that arrive together. */
  let making: Promise<{ slug: string; daemon: DesignDaemon; shown: boolean }> | undefined;
  const makeForChange = (tab: string) => (inLibrary.has(tab) ? makeLibrary(tab) : makeDesign(tab));
  let makingLibrary: typeof making;
  const makeLibrary = (tab: string) =>
    (makingLibrary ??= (async () => {
      await inTurn(async () => (await core.libraryDesign(root)) ?? core.createDesign(root, { name: "Library", library: true }));
      await openDesign(LIBRARY, tab);
      const slug = openIn(tab)!;
      return { slug, daemon: await run(slug), shown: false };
    })().finally(() => (makingLibrary = undefined)));
  const makeDesign = (tab: string) =>
    (making ??= (async () => {
      const names = new Set((await core.listDesigns(root)).map((x) => x.name));
      let name = "New design";
      for (let n = 2; names.has(name); n++) name = `New design ${n}`;
      const ready = await useSpare(name);
      if (ready) {
        await openDesign(ready.slug, tab);
        return ready;
      }
      const s = await inTurn(() => core.createDesign(root, { name }));
      const { slug } = s.design!;
      try {
        await openDesign(slug, tab);
        return { slug, daemon: await run(slug), shown: false };
      } catch (e) {
        await inTurn(() => core.removeDesign(root, s)).catch(() => undefined); // nothing is in it yet
        throw e;
      }
    })().finally(() => (making = undefined)));

  const touchAgain = (slug: string) => {
    for (const ms of TOUCH_AGAIN_MS) {
      setTimeout(async () => {
        const dir = running.get(slug)?.session.current()?.root;
        if (!dir) return;
        const now = new Date();
        for (const f of await core.uncommittedWork(dir).catch(() => []))
          if (!f.startsWith(".inspa/")) await utimes(join(dir, f), now, now).catch(() => undefined);
      }, ms).unref();
    }
  };

  /** This daemon's guard has passed the request; the design's knows its own port and token. */
  const lend = (d: DesignDaemon, req: IncomingMessage) => {
    req.headers.host = `127.0.0.1:${d.inspa.port}`;
    req.headers[TOKEN_HEADER] = d.inspa.token;
  };
  const answerFrom = (d: DesignDaemon, req: IncomingMessage, res: ServerResponse) => {
    lend(d, req);
    d.inspa.server.emit("request", req, res);
  };
  const refuse = (res: ServerResponse, e: unknown) => {
    const { status, body } = refusal(e);
    sendJson(res, status, body);
  };

  /** A page of a design, for the designs menu: taken while it runs, and kept for when it doesn't. */
  const sendShot = async (slug: string, query: string, res: ServerResponse) => {
    const s = await find(slug);
    const kept = join(s.root, ".inspa", "cache", "menu.png");
    const d = running.get(slug);
    if (d) {
      const r = await fetch(`http://127.0.0.1:${d.inspa.port}${query}`, { headers: { [TOKEN_HEADER]: d.inspa.token } });
      if (r.ok) {
        await mkdir(dirname(kept), { recursive: true });
        await writeFile(kept, Buffer.from(await r.arrayBuffer()));
      }
    }
    const png = await readFile(kept).catch(() => {
      throw new Refusal(404, "no-shot", "This design has no picture yet.");
    });
    res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" });
    res.end(png);
  };

  /** Serve `command`: its request checked, its refusals answered. */
  const designRoute = (command: Command, work: (input: never, tab: string) => Promise<unknown>): CommandRoute => {
    const reply = async (input: unknown, tab: string): Promise<CommandReply> => {
      const asked = command.request.safeParse(input);
      if (!asked.success)
        return [400, { ok: false, reason: "invalid-request", error: asked.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") }];
      try {
        return [200, await work(asked.data as never, tab)];
      } catch (e) {
        const { status, body } = refusal(e);
        return [status, body];
      }
    };
    return command.method === "GET"
      ? commandReadReply(command, {}, (c) => reply(c.req.query(), tabOf(c.env.incoming)))
      : commandRoute(command, { body: { maxBytes: 100_000 } }, (body, c) => reply(body, tabOf(c.env.incoming)));
  };

  /** Installs packages when a written package.json asks for others than before. */
  const packagesAfter = () => {
    let notInstalled: string | null = null;
    return {
      run: async (files: string[]) => {
        if (!files.some((f) => /(^|\/)package\.json$/.test(f))) return;
        notInstalled = await (o.install ?? installPackages)(root).catch((e: unknown) => (e as Error).message);
      },
      said: () => (notInstalled ? { notInstalled } : {}),
    };
  };

  /** Writes to the user's folder. In a project Inspa started that is a step of its History, which can be undone there too. */
  async function writeOriginal(summary: string, write: () => Promise<string[]>): Promise<string[]> {
    if (!(await core.startedHere(root))) return write();
    const { status, body } = await o.original.act("write", { summary, write });
    if (status !== 200) throw new Refusal(status, String(body.reason), String(body.error), body.files as string[] | undefined);
    return body.files as string[];
  }

  const routes = [
    designRoute(listDesignsCommand, (_: unknown, tab) => list(tab)),
    designRoute(createDesignCommand, async ({ name, from, pages }: { name: string; from?: string; pages?: string[] }) => {
      const s = await inTurn(async () =>
        core.createDesign(root, { name, ...(from && from !== ORIGINAL_APP ? { from: await find(from) } : {}), ...(pages ? { pages } : {}) }),
      );
      return { ok: true, design: await publicDesign(s) };
    }),
    designRoute(openDesignCommand, async ({ slug, ifNone, tab: asked }: { slug: string; ifNone?: boolean; tab?: string }, from) => {
      const tab = asked ?? from;
      if (slug !== LIBRARY) inLibrary.delete(tab);
      return { ok: true, url: await openDesign(slug, tab, ifNone), open: openIn(tab) };
    }),
    designRoute(startDesignCommand, async ({ slug }: { slug: string }) => ({
      ok: true,
      url: slug === ORIGINAL_APP ? o.originalUrl() : (await run(slug)).appUrl,
    })),
    designRoute(renameDesignCommand, async ({ slug, name }: { slug: string; name: string }) => {
      const s = await find(slug);
      await core.renameSession(s, name);
      return { ok: true, design: await publicDesign(s) };
    }),
    designRoute(deleteDesignCommand, ({ slug, stop: first }: { slug: string; stop?: boolean }, from) =>
      inTurn(async () => {
        await starting.get(slug)?.catch(() => undefined);
        const s = await find(slug);
        if (first) await stopWork(slug);
        if (busy(slug)) throw new core.SessionBusyError();
        for (const [tab, open] of opened) if (open === slug) await openDesign(ORIGINAL_APP, tab);
        if (last === slug) await openDesign(ORIGINAL_APP, "");
        await stop(slug);
        await core.removeDesign(root, s);
        o.removed?.(s);
        return { ok: true, open: openIn(from) };
      }),
    ),
    designRoute(designUpdatesCommand, async ({ slug }: { slug: string }) => core.designUpdates(await find(slug))),
    designRoute(updateDesignCommand, ({ slug }: { slug: string }) =>
      inTurn(async () => {
        const s = await find(slug);
        if (busy(slug)) throw new core.SessionBusyError();
        const d = running.get(slug);
        if (!d) return { ok: true, files: await core.updateDesign(s) };
        // Through the design's History, which holds other actions off meanwhile and tells the editor.
        const { status, body } = await d.session.act("update");
        if (status !== 200) throw new Refusal(status, String(body.reason), String(body.error), body.files as string[] | undefined);
        return { ok: true, files: body.files };
      }),
    ),
    designRoute(compareDesignsCommand, async ({ a, b }: { a: string; b: string }) => {
      const side = (slug: string) => (slug === ORIGINAL_APP ? undefined : find(slug));
      return core.compareDesigns(await side(a), await side(b));
    }),
    designRoute(copyDesignChangeCommand, ({ from, to, steps, over }: { from: string; to: string; steps: number[]; over: number[] }) =>
      inTurn(async () => {
        const change = { from: await find(from), steps, over };
        const s = await find(to);
        if (busy(to)) throw new core.SessionBusyError();
        const d = running.get(to);
        const taken = () => new Refusal(409, "conflict", `${s.name} changed the same part in another way, so it wasn't copied.`);
        if (!d) {
          await core.copyChange(s, change).catch((e: unknown) => {
            throw e instanceof core.SessionConflictError ? taken() : e;
          });
          return { ok: true };
        }
        const { status, body } = await d.session.act("copy", change);
        if (status === 200) return { ok: true };
        throw body.reason === "conflict" ? taken() : new Refusal(status, String(body.reason), String(body.error));
      }),
    ),
    designRoute(planPutInCommand, async ({ slug }: { slug: string }) => ({ folder: root, ...(await core.planPutIn(root, await find(slug))) })),
    designRoute(putInCommand, ({ slug, picks }: { slug: string; picks: Record<string, core.PutInPick> }) =>
      inTurn(async () => {
        const s = await find(slug);
        if (busy(slug)) throw new core.SessionBusyError();
        const packages = packagesAfter();
        // The install writes the lockfile too.
        const lock = detectPackageManager(root).lockfile;
        const writes = lock ? [relative(root, lock).replace(/\\/g, "/")].filter((f) => !f.startsWith("..")) : [];
        const needs = (await core.planPutIn(root, s)).files.some((f) => /(^|\/)package\.json$/.test(f.file));
        const files = await writeOriginal(`Put in ${s.name}`, () =>
          core.putInApp(root, s, { picks, ...(needs ? { then: { writes, run: packages.run } } : {}) }),
        );
        return { ok: true, files, ...packages.said() };
      }),
    ),
    designRoute(takeOutCommand, ({ slug }: { slug: string }) =>
      inTurn(async () => {
        const s = await find(slug);
        const packages = packagesAfter();
        const files = await writeOriginal(`Took out ${s.name}`, () => core.takeOut(root, s, packages.run));
        return { ok: true, files, ...packages.said() };
      }),
    ),
    designRoute(publishProjectCommand, (asked: { name: string; private: boolean; anyway?: boolean }, from) =>
      inTurn(async () => {
        const open = openIn(from);
        const base = open && open !== ORIGINAL_APP ? (await find(open)).design!.baseRef : undefined;
        const publish = () => core.publishProject(root, { ...asked, run: o.run ?? githubRunner, ...(base ? { branches: [base] } : {}) });
        let done: core.PublishResult | undefined;
        if (await core.startedHere(root)) {
          // An agent in a copy of the project would come back to a history that is over.
          if (core.agentsAtWork(root)) throw new core.SessionBusyError();
          // Its changes are in what GitHub has now, so they stop being changes: from here on it is like any other app.
          const { status, body } = await o.original.act("publish", { work: async () => !!(done = await publish()).url });
          if (status !== 200 && !done?.url) throw new Refusal(status, String(body.reason), String(body.error));
          direct = await core.startedHere(root);
        } else done = await publish();
        const { problem, needsGithub, ...rest } = done!;
        return {
          ok: true,
          ...rest,
          // Without `gh`, Inspa's own sign-in is the way on.
          ...(needsGithub ? { needsGithub: githubAccount().ownSignIn ? "sign-in" : needsGithub } : {}),
          ...(problem ? { problem: NOT_PUBLISHED[problem] ?? "GitHub didn't take the project. Try again in a moment." } : {}),
        };
      }),
    ),
  ];

  const designs: DesignsApi = {
    routes,
    take(req, res) {
      const path = (req.url ?? "/").split("?")[0]!;
      const reads = req.method === "GET" || req.method === "HEAD";
      if (!reads && SETTINGS.test(path)) {
        res.once("finish", () => {
          for (const d of running.values()) {
            const s = d.session.current()!;
            void core.prepareDesign(root, s.root, core.designWorktree(root, s)).catch(() => undefined);
          }
        });
      }
      if (reads && path === "/api/designs/shot") {
        const { searchParams: q } = new URL(req.url!, "http://x");
        const slug = q.get("slug") ?? "";
        const query = `/api/canvas/shot?${new URLSearchParams({ route: q.get("route") ?? "/", w: "1280", h: "800", v: "s-0" })}`;
        if (slug === ORIGINAL_APP) {
          req.url = query;
          return false;
        }
        sendShot(slug, query, res).catch((e: unknown) => refuse(res, e));
        return true;
      }
      if (!path.startsWith("/api/") || SHARED.test(path)) return false;
      const tab = tabOf(req);
      const open = openIn(tab);
      if (open === null) {
        if (reads || (KEEPS_FILES.test(path) && path !== "/api/chats") || NEEDS_CHANGES.test(path)) return false;
        // A change before the page has opened anything never goes into the user's folder: it is one on the original app,
        // and so is its chat.
        return openDesign(ORIGINAL_APP, tab, true).then(
          () => designs.take(req, res),
          () => false, // No designs here (no git): changes go to the project's own files.
        );
      }
      if (open !== ORIGINAL_APP || direct) {
        if (ONE_SESSION.test(path)) refuse(res, new Refusal(409, "design", "A design is one session: use the designs commands."));
        else if (open === ORIGINAL_APP) return false;
        else {
          const d = running.get(open);
          if (d) answerFrom(d, req, res);
          else
            run(open).then(
              (started) => answerFrom(started, req, res),
              (e: unknown) => refuse(res, e),
            );
        }
        return true;
      }
      // The first change's chat is made in its design, so a chat from before designs, in the user's folder, is not offered.
      if (path === "/api/chats") {
        if (reads) sendJson(res, 200, { session: null, chats: [], unreadable: [] });
        else refuse(res, new Refusal(409, "no-design", "The first change starts a design, and its first chat with it."));
        return true;
      }
      if (reads || KEEPS_FILES.test(path)) return false;
      if (NEEDS_CHANGES.test(path)) refuse(res, new Refusal(409, "original", "This is the original app: it has no changes. Open a design first."));
      else
        makeForChange(tab).then(
          async ({ slug, daemon, shown }) => {
            // Another tab's change made it, at the same time.
            if (openIn(tab) !== slug) await openDesign(slug, tab);
            res.setHeader("x-inspa-design", slug);
            // An app that has shown a page watches its files.
            if (!shown) res.once("finish", () => touchAgain(slug));
            answerFrom(daemon, req, res);
          },
          (e: unknown) => refuse(res, e),
        );
      return true;
    },
    takeUpgrade(req, socket, head) {
      const tab = tabOf(req);
      sockets.set(socket, tab);
      socket.once("close", () => sockets.delete(socket));
      const open = openIn(tab);
      if (open === null || open === ORIGINAL_APP) return false;
      const d = running.get(open);
      // It was stopped while nobody looked: the client asks for its page's data, which starts it, and connects again.
      if (!d) {
        socket.destroy();
        return true;
      }
      lend(d, req);
      d.inspa.server.emit("upgrade", req, socket, head);
      return true;
    },
    selected,
    first: () => away?.over ?? loading,
    async close() {
      closed = true;
      back();
      const dropped = dropSpare();
      await Promise.all([...starting.values()].map((p) => p.catch(() => undefined)));
      await Promise.all([...stopping.values(), ...[...running.keys()].map(stop), dropped]);
    },
  };
  return designs;
}
