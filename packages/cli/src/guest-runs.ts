/**
 * Guest runs on host files, the daemon half (#198, master doc › AG-Features "Many people" › Guest runs on host files;
 * AG-Runtime "Lease rules", "Multiplayer model" › Code, "When things go wrong" › Host leaves). Cloud relays a guest's
 * command here; the host's daemon applies it through the same path as its own `POST /api/edit` (edit-api.ts
 * `handleEdit`: scope resolution, guardrails, house rules, Ask first), inside the host's locks, credited to the guest
 * and in the guest sandbox (#240). Code never leaves the host.
 *
 *   POST /api/guest/command { from: { person, role }, command: { name, input, agent? } }
 *        (protocol `GuestCommandEnvelopeSchema`; `input` of `runs.enqueue` is the `/api/edit` body)
 *        → 403 { ok: false, code, reason, lock?, location? } (protocol `GuestRefusalSchema`): refused by core
 *          `admitGuestCommand` (a reviewer; a contributor's direct edit; guest runs off; a host-only command; a locked
 *          element; an unknown command; a location outside the project), or `bad-envelope` for an input too large to
 *          check against the locks
 *        → 202 { ok: true, id, state: "waiting", needsApproval: "host", run }: `guests.approveEachRun` (default on),
 *          or any contributor's run, holds it before it starts; nothing runs until the host approves it. `run` is the
 *          held-run record below
 *        → 400 { ok: false, code: "bad-envelope", reason: "invalid-request" }: not an envelope; 400 without `code`:
 *          `command.agent` names an agent the host's Inspa can't run (core `AGENT_NAMES`)
 *        → otherwise the run's answer, exactly as `/api/edit` gives it (JSON, or NDJSON with that `Accept`). The run
 *          runs on the agent the guest chose (`command.agent`, core `getGuestAgent`: `INSPA_AGENT` pins it), else the
 *          host's, and its step is credited to the adapter that ran
 *   GET  /api/guest/runs → { runs: [{ id, state: "waiting" | "running", person, role, agent?, prompt, targets, files,
 *        needsApproval?: "host", at }] }: the held-run record (protocol `GuestRunSchema`), what the host's approval
 *        card shows ("Maya's Codex wants to edit StatusPill.tsx")
 *   POST /api/runs/approve|reject { id }: the host's verbs, shared with Ask first (#142); a waiting guest run's id
 *        starts it (approve; admission runs again, so a lock set meanwhile still wins) or drops it (reject). A guest
 *        can't reach them: through `/api/guest/command` they are refused as `host-only`.
 *   POST /api/guest/host-left: the host left the shared session. Every guest run stops (a waiting one is dropped) and
 *        keeps its ref `refs/inspa/runs/guest-<id>` (see below). It answers once the stopped runs' work is on their
 *        refs. The daemon closing (the host quits inspa) does the same (`EditState.guestsLeave`, server.ts).
 *
 * A guest's direct edit (`edit.insert`, `edit.move`, `edit.structure`, `edit.textEdit`, `edit.wrap`, `edit.unwrap`,
 * `edit.link`) goes to its own route, the one protocol names for it (`POST /api/structure`, ...), exactly as the host's
 * editor would send it, and answers what that route answers. It is never held for the host (`approveEachRun` is about
 * agent runs). Two lock checks: admission refuses one that names a locked element or would change one it doesn't name
 * (core `guestEditTouchedLock`), and the route runs inside core `runGuestDirectEdit`, which checks each write's real
 * diff before it reaches the disk; a write that touches a lock is refused, the edit's earlier writes are put back, and
 * the guest gets 403 `{ code: "locked", lock }` (nothing written, the route's own answer dropped). Its step is credited
 * to the guest (core `creditStepsTo`), never the host's git identity. The routes are the daemon's composed edit routes
 * (edit-routes.ts `createEditRoutes` registers them with {@link serveGuestDirectEdits}); without them (a bare
 * `createEditApi`) direct edits are refused (`unknown-command`), failing closed.
 *
 * Refs: every guest run that starts gets `refs/inspa/runs/guest-<id>` at the commit it started from (the session's
 * current step, else HEAD), so a stopped run's ref still exists. A run the host's leaving stopped keeps the work it
 * had done: the files it changed are committed on its ref on top of that commit (guest-run-ref.ts, Inspa's identity,
 * never the host's), and put back in the host's tree, so half a guest's change never lands unasked. Without a session
 * the files stay as they are (putting them back to HEAD could take the host's own unsaved work with them).
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { promisify } from "node:util";
import { COMMANDS, guestCommandCommand, GuestCommandEnvelopeSchema } from "@inspa/protocol";
import {
  admitGuestCommand,
  AGENT_NAMES,
  creditStepsTo,
  guestTargetFile,
  isAgentName,
  GuestLockedError,
  readAgentControls,
  runGuestDirectEdit,
  type EditJob,
  type GuestAdmission,
  type GuestAuthor,
  type GuestCommandEnvelope,
  type GuestHostRefusal,
} from "@inspa/core";
import type { RouteRefusal } from "./command-check.js";
import { BadRequest, MAX_EDIT_BODY, readBody, sendJson } from "./edit-routes/shared.js";
import { keepStoppedWork } from "./guest-run-ref.js";
import type { SessionState } from "./session-state.js";

const run = promisify(execFile);

/** The route's 400 for a body it can't read as a guest envelope. */
const badEnvelope = (error: string) => ({ ok: false, code: "bad-envelope", error, reason: "invalid-request" });

/** The route's words for a JSON body that is no guest envelope: the first rule it broke, never the value sent. */
const notAGuestCommand = (error: { issues: ReadonlyArray<{ message: string }> }) => `Not a guest command: ${error.issues[0]?.message ?? "bad shape"}`;

/**
 * `POST /api/guest/command`'s refusal of a JSON body that is no guest envelope (protocol `GuestCommandEnvelopeSchema`),
 * or `undefined` when it is one. The route and the router's command check (command-check.ts `ROUTE_REFUSALS`) answer
 * with the same words, so a refused envelope gets the same 400 whichever refuses it (#12). `input` is a record keyed by
 * what was sent, but any string key passes, so a refusal never names one (#1572).
 */
export function guestEnvelopeRefusal(body: unknown): ReturnType<RouteRefusal> {
  const parsed = GuestCommandEnvelopeSchema.safeParse(body);
  return parsed.success ? undefined : { status: 400, body: badEnvelope(notAGuestCommand(parsed.error)) };
}

/** The guest route's refusals, for the command check (command-check.ts `ROUTE_REFUSALS`). */
export const GUEST_REFUSALS: ReadonlyMap<string, RouteRefusal> = new Map([[guestCommandCommand.name, guestEnvelopeRefusal]]);

/** The sandbox a guest run asks for (`@inspa/agents` `RunSandbox`, through core's admission). */
type RunSandbox = NonNullable<Extract<GuestAdmission, { ok: true }>["sandbox"]>;

/** What `handleEdit` needs to run a guest's admitted command as its own. */
export interface GuestStart {
  /** The `/api/edit` body: the command's input. */
  body: string;
  author: GuestAuthor;
  sandbox: RunSandbox;
  /** Called with the edit job once it exists, so a host leaving can stop it. */
  onJob?: (job: EditJob) => void;
}

/** The ref a guest run keeps (see the header). */
export const guestRunRef = (id: string) => `refs/inspa/runs/guest-${id}`;

interface GuestRun {
  id: string;
  state: "waiting" | "running";
  envelope: GuestCommandEnvelope;
  author: GuestAuthor;
  at: string;
  job?: EditJob;
  stopped?: boolean;
  /** The session step the run started from (set once its job exists), when there is a session. */
  base?: string;
  /** Resolves once the job ended and, when the host's leaving stopped it, its work is on its ref. */
  settled?: Promise<void>;
  /** Resolves once the run is over: answered, and its work on its ref (set when it starts). */
  over?: Promise<void>;
}

export interface GuestRunsOptions {
  root: string;
  session?: SessionState;
  /** True while another edit or a history action runs (a host's approve then leaves the guest run waiting). */
  busy?: () => boolean;
  /** edit-api.ts `handleEdit` with a guest start. */
  start: (req: IncomingMessage, res: ServerResponse, guest: GuestStart) => Promise<void>;
  /** The daemon's composed edit routes, for a guest's direct edit (see the header); none: direct edits are refused. */
  routes?: () => DirectEditRoute | undefined;
}

/** A composed edit-route handler (edit-routes.ts `EditRoute`): true when it took the request. */
export type DirectEditRoute = (req: IncomingMessage, res: ServerResponse, path: string) => boolean;

const composedRoutes = new WeakMap<object, DirectEditRoute>();

/** Register the daemon's composed edit routes, built from `opts`, as the ones a guest's direct edit goes to. */
export function serveGuestDirectEdits(opts: object, route: DirectEditRoute): void {
  composedRoutes.set(opts, route);
}

/** The routes {@link serveGuestDirectEdits} registered for `opts`. */
export const guestDirectEditRoutes = (opts: object): DirectEditRoute | undefined => composedRoutes.get(opts);

/** A POST of `body` to `path`, as the host's editor would send it, with no selection tokens. */
function directEditRequest(path: string, body: string): IncomingMessage {
  const bytes = Buffer.from(body, "utf8");
  const req = new Readable({ read() {} });
  req.push(bytes);
  req.push(null);
  return Object.assign(req, {
    method: "POST",
    url: path,
    headers: { "content-type": "application/json", "content-length": String(bytes.length) },
    httpVersion: "1.1",
    complete: true,
    aborted: false,
  }) as unknown as IncomingMessage;
}

/** A response the route writes into, held until the edit settles (its answer is dropped when a write hit a lock). */
class HeldResponse extends EventEmitter {
  statusCode = 200;
  headersSent = false;
  writableEnded = false;
  destroyed = false;
  private readonly headers = new Map<string, number | string | string[]>();
  private readonly chunks: Buffer[] = [];
  private ended: () => void = () => {};
  readonly done = new Promise<void>((r) => {
    this.ended = r;
  });

  setHeader(name: string, value: number | string | string[]) {
    this.headers.set(name.toLowerCase(), value);
    return this;
  }
  getHeader(name: string) {
    return this.headers.get(name.toLowerCase());
  }
  hasHeader(name: string) {
    return this.headers.has(name.toLowerCase());
  }
  getHeaderNames() {
    return [...this.headers.keys()];
  }
  getHeaders(): OutgoingHttpHeaders {
    return Object.fromEntries(this.headers);
  }
  removeHeader(name: string) {
    this.headers.delete(name.toLowerCase());
  }
  writeHead(status: number, a?: unknown, b?: unknown) {
    this.statusCode = status;
    const headers = typeof a === "string" ? b : a;
    if (headers && typeof headers === "object" && !Array.isArray(headers)) {
      for (const [k, v] of Object.entries(headers)) if (v !== undefined) this.setHeader(k, v as string);
    }
    this.headersSent = true;
    return this;
  }
  flushHeaders() {
    this.headersSent = true;
  }
  write(chunk: unknown, ...rest: unknown[]) {
    this.headersSent = true;
    if (chunk !== undefined && chunk !== null && typeof chunk !== "function") this.chunks.push(Buffer.from(chunk as string));
    (rest.find((x) => typeof x === "function") as (() => void) | undefined)?.();
    return true;
  }
  end(...args: unknown[]) {
    if (this.writableEnded) return this;
    const chunk = args[0];
    if (chunk !== undefined && chunk !== null && typeof chunk !== "function") this.chunks.push(Buffer.from(chunk as string));
    this.headersSent = true;
    this.writableEnded = true;
    (args.find((x) => typeof x === "function") as (() => void) | undefined)?.();
    this.emit("finish");
    this.emit("close");
    this.ended();
    return this;
  }
  /** Pass what the route answered on to `res`. */
  forward(res: ServerResponse) {
    res.writeHead(this.statusCode, this.getHeaders());
    res.end(Buffer.concat(this.chunks));
  }
}

/** A refusal (protocol `GuestRefusalSchema`): admission's, or `bad-envelope` for an input too large to check. */
type Refusal = Omit<Extract<GuestAdmission, { ok: false }>, "code"> & { code: GuestHostRefusal };
type Admitted = Extract<GuestAdmission, { ok: true }>;

const refuse = (res: ServerResponse, r: Refusal) => sendJson(res, 403, r);

/** The `src` of every element a guest run's input (the `/api/edit` body) is asked about: the selection, then `also`. */
function runTargets(input: Record<string, unknown>): string[] {
  const out: string[] = [];
  const add = (el: unknown) => {
    const src = el && typeof el === "object" ? (el as { src?: unknown }).src : undefined;
    if (typeof src === "string" && src && !out.includes(src)) out.push(src);
  };
  const selection = input["selection"];
  add(selection);
  const also = selection && typeof selection === "object" ? (selection as { also?: unknown }).also : undefined;
  if (Array.isArray(also)) for (const el of also) add(el);
  return out;
}

/** The held-run record (protocol `GuestRunSchema`): who asked, with which agent, for what, and on which files. */
function guestRunRecord(root: string, g: GuestRun) {
  const input = g.envelope.command.input ?? {};
  const targets = runTargets(input);
  const files: string[] = [];
  for (const t of targets) {
    const f = guestTargetFile(root, t);
    if (f && !files.includes(f)) files.push(f);
  }
  const agent = g.envelope.command.agent;
  return {
    id: g.id,
    state: g.state,
    person: g.author.person,
    role: g.envelope.from.role,
    ...(agent ? { agent } : {}),
    prompt: typeof input["prompt"] === "string" ? input["prompt"] : "",
    targets,
    files,
    ...(g.state === "waiting" ? { needsApproval: "host" as const } : {}),
    at: g.at,
  };
}

/** The `/api/guest/*` routes and the guest half of `/api/runs/approve|reject`. */
export function createGuestRuns(opts: GuestRunsOptions) {
  const runs = new Map<string, GuestRun>();

  /** Admission against the host's controls as saved now. Never throws: an input too large to check is refused. */
  const admit = (envelope: GuestCommandEnvelope): Admitted | Refusal => {
    try {
      return admitGuestCommand(opts.root, readAgentControls(opts.root), envelope);
    } catch (e) {
      return { ok: false, code: "bad-envelope", reason: `This command can't be checked against the host's locks: ${(e as Error).message}.` };
    }
  };

  const keepRef = async (id: string) => {
    const s = opts.session?.current();
    const sha = s?.checkpoints[s.cur]?.sha;
    try {
      const base = sha ?? (await run("git", ["rev-parse", "HEAD"], { cwd: opts.root })).stdout.trim();
      await run("git", ["update-ref", guestRunRef(id), base], { cwd: opts.root });
    } catch {
      /* no commit yet: the run still runs, it just has no ref */
    }
  };

  /** A run the host's leaving stopped: its files go on its ref, and back in the tree when there is a session. */
  const keepWork = async (g: GuestRun, files: string[]) => {
    const base = g.base ?? (await run("git", ["rev-parse", "HEAD"], { cwd: opts.root })).stdout.trim();
    await keepStoppedWork(opts.root, {
      ref: guestRunRef(g.id),
      base,
      files,
      person: g.author.person,
      ...(g.author.agent ? { agent: g.author.agent } : {}),
      restore: !!g.base,
    });
  };

  const startRun = async (req: IncomingMessage, res: ServerResponse, g: GuestRun, admitted: Admitted) => {
    g.state = "running";
    runs.set(g.id, g);
    let over = () => {};
    g.over = new Promise<void>((r) => (over = r));
    try {
      await keepRef(g.id);
      await opts.start(req, res, {
        body: JSON.stringify(g.envelope.command.input ?? {}),
        author: admitted.author,
        sandbox: admitted.sandbox ?? "guest",
        onJob: (job) => {
          g.job = job;
          // The edit has checkpointed the host's own edits by now: this step is the tree the run starts on.
          const s = opts.session?.current();
          const base = s?.checkpoints[s.cur]?.sha;
          if (base) g.base = base;
          g.settled = job.result.then((last) => (g.stopped && last.type === "error" ? keepWork(g, last.files) : undefined)).catch(() => undefined);
          if (g.stopped) job.cancel("The host left the shared session");
        },
      });
    } finally {
      // A run stopped before its job existed is cancelled by `onJob`; either way its work is kept before it is over.
      await g.settled;
      runs.delete(g.id);
      over();
    }
  };

  /** An admitted guest direct edit, through its own route, inside the host's locks, credited to the guest (see the header). */
  async function directEdit(res: ServerResponse, envelope: GuestCommandEnvelope, author: GuestAuthor): Promise<void> {
    const route = opts.routes?.();
    const command = COMMANDS.find((c) => c.name === envelope.command.name);
    if (!route || !command || command.method !== "POST") {
      return refuse(res, { ok: false, code: "unknown-command", reason: "This direct edit isn't available on the host's Inspa. Prompt an agent instead." });
    }
    const held = new HeldResponse();
    const body = JSON.stringify(envelope.command.input ?? {});
    try {
      await creditStepsTo({ person: author.person }, () =>
        runGuestDirectEdit(opts.root, readAgentControls(opts.root).locks, async () => {
          const out = held as unknown as ServerResponse;
          if (!route(directEditRequest(command.path, body), out, command.path)) sendJson(out, 404, { ok: false, error: `No route for ${command.name}` });
          await held.done;
        }),
      );
    } catch (e) {
      if (e instanceof GuestLockedError) return refuse(res, { ok: false, code: "locked", lock: e.lock, reason: e.message });
      throw e;
    }
    held.forward(res);
  }

  async function handleCommand(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let envelope: GuestCommandEnvelope;
    try {
      const parsed = GuestCommandEnvelopeSchema.safeParse(JSON.parse((await readBody(req, MAX_EDIT_BODY)) || "{}"));
      if (!parsed.success) throw new BadRequest(notAGuestCommand(parsed.error));
      envelope = parsed.data as GuestCommandEnvelope;
    } catch (e) {
      return sendJson(res, 400, badEnvelope(e instanceof BadRequest ? e.message : "Body must be JSON: { from, command }"));
    }
    const admitted = admit(envelope);
    if (!admitted.ok) return refuse(res, admitted);
    if (envelope.command.name !== "runs.enqueue") return directEdit(res, envelope, admitted.author);
    // The guest's run runs on the agent they chose (edit-api.ts `resolveGuestAgent`): one the host can't run is a bad
    // request now, not a run that waits for the host's approval only to fail.
    const chosen = envelope.command.agent;
    if (chosen !== undefined && !isAgentName(chosen)) {
      return sendJson(res, 400, {
        ok: false,
        error: `The host's Inspa can't run the agent "${chosen}". Pick one of: ${AGENT_NAMES.join(", ")}.`,
        reason: "invalid-request",
      });
    }
    const g: GuestRun = { id: randomUUID(), state: "waiting", envelope, author: admitted.author, at: new Date().toISOString() };
    if (admitted.needsApproval === "host") {
      runs.set(g.id, g);
      return sendJson(res, 202, { ok: true, id: g.id, state: "waiting", needsApproval: "host", run: guestRunRecord(opts.root, g) });
    }
    await startRun(req, res, g, admitted);
  }

  /**
   * The host's `POST /api/runs/approve|reject { id }` for a waiting guest run. False: `id` is not one (the caller
   * treats it as an Ask first held run).
   */
  async function hostDecides(req: IncomingMessage, res: ServerResponse, id: string, action: "approve" | "reject"): Promise<boolean> {
    const g = runs.get(id);
    if (!g || g.state !== "waiting") return false;
    if (action === "approve" && opts.busy?.()) {
      // It stays waiting: the host can approve it again once the other edit is done.
      sendJson(res, 409, { ok: false, error: "Another edit is still running. Wait for it to finish, then approve this run again.", reason: "busy" });
      return true;
    }
    runs.delete(id);
    if (action === "reject") {
      sendJson(res, 200, { ok: true, id });
      return true;
    }
    // The host may have locked the element, or turned guest runs off, while it waited.
    const again = admit(g.envelope);
    if (!again.ok) {
      refuse(res, again);
      return true;
    }
    await startRun(req, res, g, again);
    return true;
  }

  /** Guest runs the host's leaving stopped, until their work is on their refs. */
  const stopping = new Set<GuestRun>();

  /** The host left: stop every guest run; a waiting one is dropped. Their refs stay. Returns the ids. */
  function hostLeft(): string[] {
    const ids: string[] = [];
    for (const g of runs.values()) {
      ids.push(g.id);
      g.stopped = true;
      if (g.state === "waiting") runs.delete(g.id);
      else {
        stopping.add(g);
        g.job?.cancel("The host left the shared session");
      }
    }
    return ids;
  }

  /** {@link hostLeft}, resolving once every stopped run's work is on its ref. */
  async function hostLeaves(): Promise<string[]> {
    const ids = hostLeft();
    const going = [...stopping];
    await Promise.all(going.map((g) => g.over));
    for (const g of going) stopping.delete(g);
    return ids;
  }

  const list = () => [...runs.values()].map((g) => guestRunRecord(opts.root, g));

  /** Routes `/api/guest/*`; true when it answered. */
  function handle(req: IncomingMessage, res: ServerResponse, path: string): boolean {
    const only = (method: string) => {
      if (req.method === method) return true;
      res.writeHead(405, { allow: method, "content-type": "application/json" });
      res.end(JSON.stringify({ error: `Use ${method}` }));
      return false;
    };
    if (path === "/api/guest/command") {
      if (only("POST")) {
        handleCommand(req, res).catch((e: unknown) => {
          if (!res.headersSent) sendJson(res, 500, { ok: false, error: (e as Error).message });
          else res.end();
        });
      }
      return true;
    }
    if (path === "/api/guest/runs") {
      if (only("GET")) sendJson(res, 200, { runs: list() });
      return true;
    }
    if (path === "/api/guest/host-left") {
      if (only("POST")) {
        hostLeaves().then(
          (stopped) => sendJson(res, 200, { ok: true, stopped }),
          (e: unknown) => sendJson(res, 500, { ok: false, error: (e as Error).message }),
        );
      }
      return true;
    }
    return false;
  }

  return { handle, hostDecides, hostLeft, hostLeaves, list };
}
