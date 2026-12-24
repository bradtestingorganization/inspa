/**
 * The daemon's run scheduler and scope coordinator (#556: many agents on one project; master doc › AG-Runtime "Lease
 * rules", "MCP tools agents get for working together"; AG-Features "Many agents"). The daemon owns one
 * {@link RunScheduler} for the project (every run with leases goes through it) and one {@link ScopeCoordinator} on it
 * (MCP clients' `claim_scope`, `ask_designer`, `post_comment`). What they do reaches the editor on the event socket:
 *
 * - every change of a run's record → core `schedulerRunEvents` → `run.created` / `run.state` / `run.question` /
 *   `run.cost` (RN-3: a queued run's `waitingOn` names what it waits for);
 * - every change of the queue → `runs.queue { queued, paused }`, the queued ids in the order they will start and
 *   whether the queue is paused;
 * - the coordinator's `question.asked`, `question.answered` and `comment.created`.
 *
 * The commands it serves (protocol `daemonRunQueueCommands` and `questionCommands`, all in `COMMANDS`):
 *
 *   POST /api/runs/enqueue { prompt, targets[], budget?, marks?, mentions? }
 *                                     → { ok, runs: [records] }: one run per target (`file:line[:col]`, root-relative),
 *                                       each `running` or `queued`, its write lease the target's file; 400
 *                                       `bad-target` (none is asked) for a target that is not a location of a file
 *                                       inside the project (read through core's resolver, `resolveSource`); 409
 *                                       `stale-source` (none is asked) for a selection token that no longer holds, or
 *                                       a plain target in a runtime session; 403 `locked` (none is asked, the lock named) when the
 *                                       target's file holds an element locked from agents; 503 `no-agent` when the
 *                                       daemon has no agent to run
 *   POST /api/runs/cancel { id }      → { ok, id }; 404 `not-found`; 409 `not-cancellable` (ended, or landing)
 *   POST /api/runs/stop-all           → { ok, stopped: [ids] } (runs landing finish landing)
 *   POST /api/runs/reorder { ids }    → { ok, queued: [ids] }; 409 `not-queued` when one is not queued (nothing moves)
 *   POST /api/runs/run-in-lane { id } → { ok, run }: a queued run waiting on another run's files starts now in its own
 *                                       worktree lane (RN-3 Waiting card); 404 `not-found`; 409 `no-lane` (not waiting
 *                                       on a run, lanes off in Settings, or every lane in use)
 *   POST /api/runs/edit { id, prompt?, budget? } → { ok, run }: a queued run's prompt and ceiling (null: none) change
 *                                       before it starts; 404 `not-found`; 409 `not-queued` (nothing changes)
 *   POST /api/runs/pause              → { ok, paused: true, queued }: queued runs wait until resumed (going runs go
 *                                       on and land; an MCP client's claim is still granted)
 *   POST /api/runs/resume             → { ok, paused: false, queued }: queued runs start again, in order
 *   POST /api/questions/ask { client?, question, options?, elementId? } → { ok, answer }, held until the designer
 *                                       answers; 409 `nobody` when no editor is open, 410 `withdrawn` when the asker left
 *   GET  /api/questions               → { questions }: the ones waiting
 *   POST /api/questions/answer { questionId, answer } → { ok, questionId }; 404 `not-found`
 *   POST /api/coordination/call { client?, tool, args? } → { ok, result }: `inspa mcp`'s bridge (protocol
 *                                       `coordinationCommands`): one coordination tool (`claim_scope`, `release_scope`,
 *                                       `report_progress`, `post_comment`, `list_runs`) run on this coordinator as MCP
 *                                       client `client`; `result` is the tool's MCP result (an error result too)
 *   POST /api/coordination/touch { client? } → { ok }: the client's leases renewed (any other tool call it made)
 *
 * A bad body is 400 `invalid-request` with the first rule it broke, never the value sent.
 *
 * An enqueued run's work ({@link agentRunWork}): the daemon's edit agent edits the target's file in the run's tree
 * (the project, or its lane), told the target and the lines around it; every agent event renews the run's lease, and
 * the agent's `ask_designer` asks through the run (RN-6). Its summary and cost are the run's step. It is the agent
 * alone: house rules, Design Check and the landing check of `POST /api/edit` are not on this path yet. Nothing checks
 * a lock after the agent wrote, so a lock is checked before: a target whose file holds any element locked from agents
 * (`.inspa/controls.json`, read per enqueue) is refused, the target itself or not. It over-refuses, never under.
 *
 * The stdio `inspa mcp` reaches this coordinator through `/api/coordination/*` (mcp/coordination-bridge.ts), so an
 * agent in the user's own terminal holds its leases on this scheduler, beside inspa's own runs. Its `ask_designer`
 * asks for the run of Inspa's own that is going (`/api/runs/ask`), else through `/api/questions/ask`.
 *
 * Lanes (#144): with {@link DaemonRunsOptions.lanes} (the daemon passes Settings' `lanes`, read each time a run may
 * take one, and a dev server per lane from the dev-server manager), a run whose files another run holds works in
 * `.inspa/worktrees/<id>` and lands after. Lanes a crash left behind are removed when the daemon starts.
 *
 * Budgets (#14): an enqueued run's own `budget`, and the session's ceiling from {@link DaemonRunsOptions.sessionBudget}
 * (the daemon passes Settings' `sessionBudget`, read on every step): at it, the run that reached it stops and queued runs
 * stay queued until the ceiling is raised or removed.
 *
 * Not yet here (#556): `/api/edit` runs going through this scheduler.
 */
import { statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import {
  addNote,
  elementLocation,
  locationKey,
  plainLocation,
  readAgentControls,
  resolveInsideRoot,
  resolveSource,
  RunScheduler,
  StaleSourceError,
  schedulerRunEvents,
  type AgentAdapter,
  type RunLaneOptions,
  type RunSchedulerOptions,
  type RunTarget,
  type RunWork,
  type Session,
} from "@inspa/core";
import {
  answerQuestionCommand,
  askQuestionCommand,
  cancelRunCommand,
  coordinationCallCommand,
  coordinationTouchCommand,
  editQueuedRunCommand,
  enqueueRunsCommand,
  listQuestionsCommand,
  pauseQueueCommand,
  reorderRunsCommand,
  resumeQueueCommand,
  runInLaneCommand,
  stopAllRunsCommand,
  type DaemonEvent,
  type SourceLocation,
} from "@inspa/protocol";
import { commandRead, commandRoute, type CommandReply, type CommandRoute } from "./command-routes.js";
import type { EventBus } from "./event-bus.js";
import { answerQuestionCommandHandler, ScopeCoordinator } from "./mcp/coordination.js";
import { coordinationTools } from "./mcp/coordination-tools.js";
import { routeOfSource } from "./mcp/route-of-source.js";
import { agentOfClient } from "./mcp/tools/record-step.js";

/** The routes' paths, as the commands name them (spelled here so the CLI's route table lists them). */
export const SCHEDULER_ROUTE_PATHS = {
  enqueue: "/api/runs/enqueue",
  cancel: "/api/runs/cancel",
  stopAll: "/api/runs/stop-all",
  reorder: "/api/runs/reorder",
  runInLane: "/api/runs/run-in-lane",
  edit: "/api/runs/edit",
  pause: "/api/runs/pause",
  resume: "/api/runs/resume",
  ask: "/api/questions/ask",
  questions: "/api/questions",
  answer: "/api/questions/answer",
  coordinationCall: "/api/coordination/call",
  coordinationTouch: "/api/coordination/touch",
} as const;

export interface DaemonRunsOptions {
  /** The project root. */
  root: string;
  /** The design session runs start on and land on. */
  session: () => Promise<Session>;
  /** The event socket's bus: run, queue, question and comment events are published here. */
  events: EventBus;
  /** The agent an enqueued run's work runs (read per enqueue, like `/api/edit`'s). Absent: `runs.enqueue` is 503. */
  agent?: () => AgentAdapter;
  /** The work of one enqueued run. Default {@link agentRunWork} on {@link agent}. */
  work?: (task: EnqueuedRunTask) => RunWork;
  /** Lanes allowed (the user's setting). Absent: an overlapping run queues. */
  lanes?: RunLaneOptions;
  /** The design session's ceiling on all its runs together (Settings' `sessionBudget`, read on every step). Absent: none. */
  sessionBudget?: RunSchedulerOptions["sessionBudget"];
  /** Whether an editor is open to answer a question. Absent: yes. */
  watched?: () => boolean;
  /** Lease lifetime without a heartbeat (tests). Default the scheduler's 30 s. */
  leaseTtlMs?: number;
  /** An event the bus refused (a daemon bug). Default: logged; the scheduler goes on either way. */
  onPublishError?: (e: unknown) => void;
}

export interface DaemonRuns {
  scheduler: RunScheduler;
  coordinator: ScopeCoordinator;
  /** The commands above, for the router. */
  routes: CommandRoute[];
  /**
   * Stop every run and the lease sweep; nothing is published after. Resolves once the stopped runs' ends are done
   * (a lane's worktree and dev server gone), or after `waitMs` (default {@link CLOSE_WAIT_MS}), whichever is first.
   */
  close(waitMs?: number): Promise<void>;
}

const BODY = { body: { maxBytes: 100_000, empty: {} } } as const;
/** How long closing the daemon waits for stopped runs' ends (lane worktrees, dev servers) before it goes on. */
export const CLOSE_WAIT_MS = 5_000;
/** `runs.enqueue` carries up to 100 targets and drawn marks: a larger body than the other commands. */
const ENQUEUE_BODY = { body: { maxBytes: 1_000_000 } } as const;

/** One target of `runs.enqueue`, checked: what an enqueued run's work is built from. */
export interface EnqueuedRunTask {
  /** The prompt as asked. The work reads the run's own (`ctx.record().prompt`): `runs.edit` may change it while queued. */
  prompt: string;
  /** The target as sent, `file:line[:col]` (a selection token taken out). */
  target: string;
  /** Its location, `file` root-relative with forward slashes. */
  at: SourceLocation;
  agent: AgentAdapter;
}

/** Lines of source the agent is shown on each side of the target. */
const AROUND = 20;

/**
 * The work of one enqueued run: the agent edits the target in the run's tree (`ctx.root`: the project, or the run's
 * lane), told the target and the lines around it. Every agent event renews the lease; its `ask_designer` waits on
 * the run (`waiting`); its summary (headline first) and cost are the run's step.
 */
export function agentRunWork(task: EnqueuedRunTask): RunWork {
  return async (ctx) => {
    const lines = (await readFile(resolveInsideRoot(ctx.root, task.at.file), "utf8")).split("\n");
    const start = Math.max(1, Math.min(task.at.line, lines.length) - AROUND);
    const end = Math.min(lines.length, task.at.line + AROUND);
    const result = await task.agent.run(
      {
        prompt: ctx.record().prompt,
        context: { target: { ...task.at }, surroundingSource: lines.slice(start - 1, end).join("\n"), surroundingStartLine: start },
      },
      {
        cwd: ctx.root,
        signal: ctx.signal,
        runId: ctx.id,
        onEvent: () => ctx.heartbeat(),
        ask: (q) => ctx.ask({ text: q.text, ...(q.quickAnswers ? { quickAnswers: q.quickAnswers } : {}), ...(q.target ? { target: q.target } : {}) }),
      },
    );
    const summary = result.headline ?? result.summary;
    return { ...(summary ? { summary } : {}), ...(result.usage ? { usage: result.usage } : {}) };
  };
}

/** The file part of a resolved location key (core `controls.ts` `locationKey`): resolved inside the root, real path, case-folded. */
function fileKeyOf(root: string, location: string): string | null | undefined {
  const key = locationKey(root, location);
  return key ? key.slice(0, key.lastIndexOf(":")) : key;
}

/**
 * The first lock (`file:line`, as saved by `lockKey`) in `file` (root-relative), or undefined. Locks are the daemon's
 * own data: they are compared by file, resolved inside the root (real path, case-folded). A lock that does not
 * resolve counts (fail closed).
 */
function lockIn(root: string, locks: readonly string[], file: string): string | undefined {
  const target = fileKeyOf(root, `${file}:1`);
  return locks.find((lock) => {
    const key = fileKeyOf(root, lock);
    return !key || !target || key === target;
  });
}

/** One checked target: its location as the client sent it (any selection token taken out) and as a plain location. */
interface CheckedTarget {
  input: string;
  at: SourceLocation;
}

/**
 * A target as a location of a file inside the project, through the resolver (`resolveSource`, the one place a
 * client's location is parsed), or the reply refusing it (`refused`). A selection token is held to as in any edit: in a runtime
 * session a target must be one, and a token that no longer holds is `409 stale-source`.
 */
function checkTarget(root: string, target: string): CheckedTarget | { refused: CommandReply } {
  const bad = (why: string) => ({ refused: [400, { error: `${target} ${why}`, reason: "bad-target" }] as const });
  let at: ReturnType<typeof resolveSource>;
  try {
    at = resolveSource(root, target);
  } catch (error) {
    if (error instanceof StaleSourceError) return { refused: [409, { error: error.message, reason: error.reason, why: error.why }] };
    return bad("is not a file:line location inside the project.");
  }
  if (at.line < 1) return bad("is not a file:line location.");
  try {
    if (!statSync(at.abs).isFile()) return bad("is not a file in the project.");
  } catch {
    return bad("is not a file in the project.");
  }
  // Never spread `at`: its getters read the file. The plain location, named the one way the project names the file.
  return { input: at.input, at: { ...plainLocation(at), file: relative(resolve(root), at.abs).split(sep).join("/") } };
}

/** A 400 for a body the command's schema refuses: the first rule it broke. */
function invalid(error: { issues: ReadonlyArray<{ message: string }> }): CommandReply {
  return [400, { error: error.issues[0]?.message ?? "invalid request", reason: "invalid-request" }];
}

export function createDaemonRuns(opts: DaemonRunsOptions): DaemonRuns {
  let closed = false;
  const onError = opts.onPublishError ?? ((e: unknown) => console.error(`[inspa] run event not sent: ${e instanceof Error ? e.message : String(e)}`));
  const publish = (event: DaemonEvent) => {
    if (closed) return;
    try {
      opts.events.publish(event);
    } catch (e) {
      onError(e);
    }
  };
  const runEvents = schedulerRunEvents();
  const scheduler = new RunScheduler({
    root: opts.root,
    session: opts.session,
    ...(opts.lanes ? { lanes: opts.lanes } : {}),
    ...(opts.sessionBudget ? { sessionBudget: opts.sessionBudget } : {}),
    ...(opts.leaseTtlMs !== undefined ? { leaseTtlMs: opts.leaseTtlMs } : {}),
    onChange: (run) => {
      for (const event of runEvents(run)) publish(event);
    },
  });
  const unsubscribeQueue = scheduler.subscribeQueue((queued, paused) => publish({ type: "runs.queue", queued, paused }));
  const coordinator = new ScopeCoordinator({
    root: opts.root,
    scheduler,
    onEvent: publish,
    // Kept as one of the session's comments: the canvas, the Comments tab and `get_comments` all read those.
    saveComment: async ({ client, elementId, body }) => {
      const route = routeOfSource(opts.root, elementId);
      const note = { src: elementLocation(opts.root, elementId), text: body, author: agentOfClient(client) ?? "Agent", ...(route ? { route } : {}) };
      return (await addNote(await opts.session(), note)).id;
    },
  });

  const work = opts.work ?? agentRunWork;
  // `inspa mcp`'s bridge runs the same tools an in-process MCP server would serve on this coordinator.
  const bridged = new Map(coordinationTools(coordinator).map((t) => [t.name, t]));
  const routes: CommandRoute[] = [
    commandRoute(enqueueRunsCommand, ENQUEUE_BODY, (body) => {
      const parsed = enqueueRunsCommand.request.safeParse(body);
      if (!parsed.success) return invalid(parsed.error);
      const { prompt, targets, budget, marks, mentions } = parsed.data;
      const checked: CheckedTarget[] = [];
      for (const target of targets) {
        const one = checkTarget(opts.root, target);
        if ("refused" in one) return one.refused;
        checked.push(one);
      }
      const { locks } = readAgentControls(opts.root);
      for (const { at } of checked) {
        const lock = lockIn(opts.root, locks, at.file);
        if (lock !== undefined) {
          return [403, { error: `${at.file} holds an element locked from agents. Ask the designer to unlock it in Inspa.`, reason: "locked", lock }];
        }
      }
      let agent: AgentAdapter | undefined;
      try {
        agent = opts.agent?.();
      } catch {
        agent = undefined; // no provider set up, or a settings file that can't be read: the same answer
      }
      if (!agent) return [503, { error: "No agent is set up to run this.", reason: "no-agent" }];
      const runTargets: RunTarget[] = checked.map(({ input: target, at }) => ({
        target,
        scope: { files: [at.file], elements: [target] },
        work: work({ prompt, target, at, agent }),
      }));
      const handles = scheduler.enqueue({
        author: { agent: agent.name, ...(agent.model ? { model: agent.model } : {}) },
        prompt,
        ...(budget ? { budget } : {}),
        ...(marks ? { marks: marks.map((m, i) => ({ ...m, n: m.n ?? i + 1 })) } : {}),
        ...(mentions ? { mentions } : {}),
        targets: runTargets,
      });
      return [200, { ok: true, runs: handles.map((h) => h.record()) }];
    }),
    commandRoute(cancelRunCommand, BODY, (body) => {
      const parsed = cancelRunCommand.request.safeParse(body);
      if (!parsed.success) return invalid(parsed.error);
      const { id } = parsed.data;
      if (!scheduler.get(id)) return [404, { error: `No run ${id}.`, reason: "not-found" }];
      if (!scheduler.cancel(id)) return [409, { error: "That run has ended or is landing.", reason: "not-cancellable" }];
      return [200, { ok: true, id }];
    }),
    commandRoute(stopAllRunsCommand, BODY, () => [200, { ok: true, stopped: scheduler.stopAll() }]),
    commandRoute(reorderRunsCommand, BODY, (body) => {
      const parsed = reorderRunsCommand.request.safeParse(body);
      if (!parsed.success) return invalid(parsed.error);
      if (!scheduler.reorder(parsed.data.ids)) return [409, { error: "Only queued runs can be moved in the queue.", reason: "not-queued" }];
      return [200, { ok: true, queued: scheduler.queued() }];
    }),
    commandRoute(runInLaneCommand, BODY, (body) => {
      const parsed = runInLaneCommand.request.safeParse(body);
      if (!parsed.success) return invalid(parsed.error);
      const { id } = parsed.data;
      if (!scheduler.get(id)) return [404, { error: `No run ${id}.`, reason: "not-found" }];
      if (!scheduler.runInLane(id)) {
        return [
          409,
          { error: "That run can't take a lane now: it isn't waiting on another run, lanes are off in Settings, or every lane is in use.", reason: "no-lane" },
        ];
      }
      return [200, { ok: true, run: scheduler.get(id)! }];
    }),
    commandRoute(editQueuedRunCommand, BODY, (body) => {
      const parsed = editQueuedRunCommand.request.safeParse(body);
      if (!parsed.success) return invalid(parsed.error);
      const { id, prompt, budget } = parsed.data;
      if (!scheduler.get(id)) return [404, { error: `No run ${id}.`, reason: "not-found" }];
      const run = scheduler.edit(id, { ...(prompt !== undefined ? { prompt } : {}), ...(budget !== undefined ? { budget } : {}) });
      if (!run) return [409, { error: "Only a queued run can be edited: that one has started or ended.", reason: "not-queued" }];
      return [200, { ok: true, run }];
    }),
    commandRoute(pauseQueueCommand, BODY, () => {
      scheduler.pause();
      return [200, { ok: true, paused: scheduler.paused, queued: scheduler.queued() }];
    }),
    commandRoute(resumeQueueCommand, BODY, () => {
      scheduler.resume();
      return [200, { ok: true, paused: scheduler.paused, queued: scheduler.queued() }];
    }),
    commandRoute(askQuestionCommand, BODY, async (body, c) => {
      const parsed = askQuestionCommand.request.safeParse(body);
      if (!parsed.success) return invalid(parsed.error);
      if (opts.watched?.() === false) return [409, { error: "Inspa isn't open in a window, so there is nobody to ask.", reason: "nobody" }];
      const { client, ...question } = parsed.data;
      // The question goes when its agent stops waiting.
      const left = new AbortController();
      const { outgoing } = c.env;
      outgoing.once("close", () => outgoing.writableEnded || left.abort());
      const answer = await coordinator.ask(client, question, left.signal);
      return answer === undefined ? [410, { error: "The question was withdrawn.", reason: "withdrawn" }] : [200, { ok: true, answer }];
    }),
    commandRead(listQuestionsCommand, {}, () => ({ questions: coordinator.questions() })),
    commandRoute(answerQuestionCommand, BODY, (body) => {
      const { status, body: reply } = answerQuestionCommandHandler(coordinator, body);
      return [status, reply];
    }),
    commandRoute(coordinationCallCommand, BODY, async (body) => {
      const parsed = coordinationCallCommand.request.safeParse(body);
      if (!parsed.success) return invalid(parsed.error);
      const { client, tool, args } = parsed.data;
      const run = bridged.get(tool);
      if (!run) return [400, { error: `${tool} is not a coordination tool.`, reason: "invalid-request" }];
      // Any call is a sign of life from this client, as in `inspa mcp`'s own callTool.
      coordinator.touch(client);
      const result = await run.run(args ?? {}, { root: opts.root, ...(client ? { client } : {}) });
      return [200, { ok: true, result }];
    }),
    commandRoute(coordinationTouchCommand, BODY, (body) => {
      const parsed = coordinationTouchCommand.request.safeParse(body);
      if (!parsed.success) return invalid(parsed.error);
      coordinator.touch(parsed.data.client);
      return [200, { ok: true }];
    }),
  ];

  return {
    scheduler,
    coordinator,
    routes,
    async close(waitMs = CLOSE_WAIT_MS) {
      if (closed) return;
      scheduler.close();
      closed = true;
      unsubscribeQueue();
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([scheduler.settled(), new Promise((ok) => (timer = setTimeout(ok, waitMs)))]);
      clearTimeout(timer);
    },
  };
}
