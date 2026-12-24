/**
 * Sample data over the local API (master doc › Architecture 3 › DA-4 "Where fixtures come from"): `@inspa/protocol`'s
 * `data.*` commands (`commands/data.ts`) on `@inspa/data/node`'s `generateSampleData` and `dataStatus`.
 *
 *   GET  /api/data/status
 *        -> { layout, endpoints: [{ key, fixtures: { data, empty, error }, from, sample, outOfDate, handEdited }],
 *             outOfDate: n, missingAgent, run: DataRun | null }
 *        `key` is the manifest key (`GET api.invoices`). `from` is `repo-mock | agent-run | hand | recording |
 *        synthetic` (null with no data fixture). `sample` is the Sample tag (generated or reused fixtures). `outOfDate`:
 *        its shape changed since the fixture was checked. `handEdited`: a person's file, regenerating asks first.
 *        `run` is this daemon's latest generate run, a normal run (also `run.*` events and one History step of its
 *        written fixtures): { runId, label, agent, step?, state: running | done | failed, written, failed, skipped,
 *        error?, usage? } (`failed`: fixtures that still failed their shape after the one retry; never written).
 *
 *   POST /api/data/generate { endpoints?: string[], mode?: "auto" | "mocks" | "agent" }
 *        -> 200 { runId, imported: string[], needsConfirm?: [...] }
 *        Step 1 (the repo's mocks, no AI) runs before the answer; step 2 (ONE run of the designer's own agent, with the
 *        brief, the check and the one retry) runs after it: poll `GET /api/data/status` for `run`. `endpoints` limits
 *        it to those keys (DA-6's Generate on a gap); without it every call with no data fixture yet is filled.
 *        `mode`: `mocks` only step 1, `agent` only step 2, `auto` (default) both.
 *        -> 409 { ok: false, reason: "no-agent", error: "no-agent", message } when an agent is needed and none is
 *        configured: nothing invented is written (mocks that matched are imported first and listed in `imported`).
 *        -> 409 `busy` while a run is going. 400 `invalid-request` for a body the schema refuses.
 *
 *   POST /api/data/regenerate { keys: string[], confirm?: boolean }
 *        -> 200 { runId?, needsConfirm: [{ key, reason, current }] }
 *        Regenerates those fixtures (mocks first, else the agent). A hand-edited one is NOT touched without
 *        `confirm: true`; it is listed in `needsConfirm` with its current content. With `confirm` the old file is kept in
 *        `.inspa/recovered/fixtures/<time>/` and the run's `replaced` lists before/after.
 *
 * With no agent in the settings or env the daemon still answers status (`missingAgent: true`). Mounted through
 * `startInspaServer`'s `api` option (index.ts), like fixtures-api.ts. No reply quotes a request body.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { type AgentAdapter, checkAgent, checkpoint, coreModuleDir, getAgentFor, nodeDoctorDeps } from "@inspa/core";
import { dataGenerateCommand, dataRegenerateCommand, dataStatusCommand, type DataRun } from "@inspa/protocol";
import { dataStatus, type GenerateMode, type GenerateResult, generateSampleData } from "@inspa/data/node";
import { describeIssues } from "./command-check.js";
import type { EventBus } from "./event-bus.js";
import { bodyErrorStatus, readJsonBody, sendJson } from "./http.js";
import type { SessionState } from "./session-state.js";

const MAX_BODY = 64 * 1024;

/** The routes, spelled out so `commands.test.ts` finds them; each must be its command's path. */
const ROUTES = new Map<string, typeof dataStatusCommand | typeof dataGenerateCommand | typeof dataRegenerateCommand>(
  (
    [
      ["/api/data/status", dataStatusCommand],
      ["/api/data/generate", dataGenerateCommand],
      ["/api/data/regenerate", dataRegenerateCommand],
    ] as const
  ).map(([route, command]) => {
    if (route !== command.path) throw new Error(`data-api: ${route} is not ${command.name}'s path ${command.path}`);
    return [route, command] as const;
  }),
);

export interface DataApiOptions {
  root: string;
  /** The designer's agent for a run, or null when none is configured. Default: the edit agent of `.inspa/settings.json` and the env. */
  agent?: () => AgentAdapter | null;
  /** A run is announced on this bus (`run.created`, `run.state`, `run.cost`): the same events an edit run sends. */
  events?: EventBus;
  /** The run's written fixtures become a History step of this session (undo / Reset restore them). */
  session?: SessionState;
}

/** `GET api.invoices` as the person knows it: `GET /api/invoices`. */
const callOf = (key: string): string => key.replace(/^(\S+) (.*)$/, (_m, method: string, rest: string) => `${method} /${rest.replace(/\./g, "/")}`);

/** The run's label (card and History step). */
export const dataRunLabel = (written: number, updating: boolean): string =>
  updating
    ? `Updated ${written} out-of-date ${written === 1 ? "fixture" : "fixtures"}`
    : `Generated sample data (${written} ${written === 1 ? "fixture" : "fixtures"})`;

/** The failure card's line: "2 fixtures didn't pass: GET /api/x: body[0].due missing". */
export const dataRunFailure = (failed: GenerateResult["failed"]): string =>
  `${failed.length === 1 ? "1 fixture didn't" : `${failed.length} fixtures didn't`} pass: ${failed.map((f) => `${callOf(f.key)}: ${f.errors[0] ?? "didn't match its shape"}`).join("; ")}`.slice(
    0,
    1000,
  );

const toRun = (runId: string, state: DataRun["state"], r?: GenerateResult, error?: string): DataRun => ({
  runId,
  state,
  written: r ? [...r.imported, ...r.generated] : [],
  failed: r?.failed ?? [],
  skipped: r?.skipped ?? [],
  ...(error ? { error } : {}),
  ...(r?.usage ? { usage: r.usage } : {}),
});

/** The project's edit agent from its settings and the env; null when none is ready. */
export function editAgentOf(root: string): AgentAdapter | null {
  try {
    return checkAgent(root, nodeDoctorDeps(), [coreModuleDir()]).ok ? getAgentFor(root, "edit") : null;
  } catch {
    return null;
  }
}

/** The handler for `startInspaServer`'s `api`: true when it answered the request. */
export function createDataApi(options: DataApiOptions) {
  const resolveAgent = (): AgentAdapter | null => (options.agent ? options.agent() : editAgentOf(options.root));
  let latest: DataRun | null = null;
  let seq = 0;
  const announce = (e: Parameters<EventBus["publish"]>[0]) => {
    try {
      options.events?.publish(e);
    } catch (err) {
      console.error("inspa: a run event was not sent:", err instanceof Error ? err.message : err);
    }
  };

  /** Step 1 now, step 2 in the background. */
  async function start(res: ServerResponse, endpoints: string[] | undefined, mode: GenerateMode, confirm: boolean | undefined) {
    if (latest?.state === "running") return sendJson(res, 409, { ok: false, reason: "busy", error: "Sample data is already being made." });
    const runId = `data-${Date.now().toString(36)}-${++seq}`;
    let imported: string[] = [];
    let needsConfirm: GenerateResult["needsConfirm"] = [];
    let skipped: string[] = [];
    let pending: string[] | undefined = endpoints;
    if (mode !== "agent") {
      const first = await generateSampleData({
        root: options.root,
        agent: null,
        mode: "mocks",
        ...(endpoints ? { endpoints } : {}),
        ...(confirm ? { confirm } : {}),
      });
      ({ imported, needsConfirm, skipped } = first);
      pending = first.pending;
      latest = toRun(runId, "done", first);
    }
    const agentWork = mode !== "mocks" && (mode === "agent" || (pending?.length ?? 0) > 0);
    if (!agentWork) {
      latest ??= toRun(runId, "done");
      return sendJson(res, 200, { runId, imported, needsConfirm });
    }
    const agent = resolveAgent();
    if (!agent)
      return sendJson(res, 409, {
        ok: false,
        reason: "no-agent",
        error: "no-agent",
        message: "No agent: nothing is generated. Connect an agent in Settings, paste JSON into a fixture, or write one by hand.",
        imported,
      });
    latest = toRun(runId, "running");
    // A normal run: `running` on the bus, its written fixtures a session step, its cost on its card.
    const stale = new Set(
      dataStatus(options.root)
        .endpoints.filter((e) => e.outOfDate)
        .map((e) => e.key),
    );
    const updating = !!pending?.length && pending.every((k) => stale.has(k));
    const author = { agent: agent.name, ...(agent.model ? { model: agent.model } : {}) };
    announce({
      type: "run.created",
      runId,
      at: new Date().toISOString(),
      prompt: updating ? "Updating out-of-date fixtures" : "Generating sample data",
      author,
      state: "running",
    });
    const session = await options.session?.ensure().catch(() => undefined);
    const landed = async (r: GenerateResult | undefined, error?: string) => {
      const written = [...imported, ...(r?.generated ?? [])];
      const label = dataRunLabel(written.length, updating);
      const message = error ?? (r?.failed.length ? dataRunFailure(r.failed) : undefined);
      let step: number | undefined;
      if (session && written.length) {
        const cp = await checkpoint(session, { kind: "prompt", prompt: label, summary: label, runId, author, ...(r?.usage ? { usage: r.usage } : {}) }).catch(
          () => undefined,
        );
        if (cp) step = session.cur;
      }
      latest = {
        ...toRun(runId, error ? "failed" : "done", r, error),
        written,
        skipped: [...skipped, ...(r?.skipped ?? [])],
        label,
        agent: agent.name,
        ...(step !== undefined ? { step } : {}),
      };
      const at = new Date().toISOString();
      if (r?.usage) announce({ type: "run.cost", runId, at, usage: r.usage });
      announce({ type: "run.state", runId, at, state: message ? "failed" : "landed", headline: label, ...(message ? { message } : {}) });
    };
    void generateSampleData({ root: options.root, agent, mode: "agent", runId, ...(pending ? { endpoints: pending } : {}), ...(confirm ? { confirm } : {}) })
      .then((r) => landed(r))
      .catch((e: unknown) => landed(undefined, e instanceof Error ? e.message : "The agent run failed."));
    return sendJson(res, 200, { runId, imported, needsConfirm });
  }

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
    if (command === dataStatusCommand) {
      sendJson(res, 200, { ...dataStatus(options.root, { missingAgent: resolveAgent() === null }), run: latest });
      return true;
    }
    let input: unknown;
    try {
      input = await readJsonBody(req, { maxBytes: MAX_BODY, empty: {} });
    } catch (e) {
      sendJson(res, bodyErrorStatus(e), { ok: false, reason: "invalid-request", error: (e as Error).message });
      return true;
    }
    const parsed = command.request.safeParse(input);
    if (!parsed.success) {
      sendJson(res, 400, { ok: false, reason: "invalid-request", error: `${command.name}: ${describeIssues(parsed.error)}` });
      return true;
    }
    if (command === dataGenerateCommand) {
      const { endpoints, mode } = parsed.data as { endpoints?: string[]; mode?: GenerateMode };
      await start(res, endpoints, mode ?? "auto", undefined);
    } else {
      const { keys, confirm } = parsed.data as { keys: string[]; confirm?: boolean };
      await start(res, keys, "auto", confirm);
    }
    return true;
  };
}
