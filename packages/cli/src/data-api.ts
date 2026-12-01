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
 *        `run` is this daemon's latest generate run: { runId, state: running | done | failed, written, failed, skipped,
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
import { type AgentAdapter, checkAgent, coreModuleDir, getAgentFor, nodeDoctorDeps } from "@inspa/core";
import { dataGenerateCommand, dataRegenerateCommand, dataStatusCommand, type DataRun } from "@inspa/protocol";
import { dataStatus, type GenerateMode, type GenerateResult, generateSampleData } from "@inspa/data/node";
import { describeIssues } from "./command-check.js";
import { bodyErrorStatus, readJsonBody, sendJson } from "./http.js";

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
}

const toRun = (runId: string, state: DataRun["state"], r?: GenerateResult, error?: string): DataRun => ({
  runId,
  state,
  written: r ? [...r.imported, ...r.generated] : [],
  failed: r?.failed ?? [],
  skipped: r?.skipped ?? [],
  ...(error ? { error } : {}),
  ...(r?.usage ? { usage: r.usage } : {}),
});

/** The handler for `startInspaServer`'s `api`: true when it answered the request. */
export function createDataApi(options: DataApiOptions) {
  const resolveAgent = (): AgentAdapter | null => {
    if (options.agent) return options.agent();
    try {
      if (!checkAgent(options.root, nodeDoctorDeps(), [coreModuleDir()]).ok) return null;
      return getAgentFor(options.root, "edit");
    } catch {
      return null;
    }
  };
  let latest: DataRun | null = null;
  let seq = 0;

  /** Step 1 now, step 2 in the background. */
  async function start(res: ServerResponse, endpoints: string[] | undefined, mode: GenerateMode, confirm: boolean | undefined) {
    if (latest?.state === "running") return sendJson(res, 409, { ok: false, reason: "busy", error: "Sample data is already being made." });
    const runId = `data-${Date.now().toString(36)}-${++seq}`;
    let imported: string[] = [];
    let needsConfirm: GenerateResult["needsConfirm"] = [];
    let skipped: string[] = [];
    let pending: string[] | undefined = endpoints;
    if (mode !== "agent") {
      const first = await generateSampleData({ root: options.root, agent: null, mode: "mocks", ...(endpoints ? { endpoints } : {}), ...(confirm ? { confirm } : {}) });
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
    if (!agent) return sendJson(res, 409, { ok: false, reason: "no-agent", error: "no-agent", message: "No agent: nothing is generated. Connect an agent in Settings, paste JSON into a fixture, or write one by hand.", imported });
    latest = toRun(runId, "running");
    void generateSampleData({ root: options.root, agent, mode: "agent", runId, ...(pending ? { endpoints: pending } : {}), ...(confirm ? { confirm } : {}) })
      .then((r) => {
        r.skipped.unshift(...skipped);
        latest = { ...toRun(runId, "done", r), written: [...imported, ...r.generated] };
      })
      .catch((e: unknown) => {
        latest = { ...toRun(runId, "failed", undefined, e instanceof Error ? e.message : "The agent run failed."), written: imported };
      });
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
