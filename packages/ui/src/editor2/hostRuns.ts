/**
 * The new editor's runs, from the host (#610, master doc › Canvas screens › E11 Runs, RN-1 to RN-3): it keeps the
 * editor's runs store and carries out each run with `POST /api/edit` (NDJSON progress). The local server runs one edit
 * at a time (a second one is 409 busy), so the queue is here: a prompt sent while a run is going waits as a queued
 * card and goes when the one before it ends, unless the queue is paused.
 *
 * Until the composer (#609) sends prompts itself, a prompt reaches the host as a window event, {@link PROMPT_EVENT},
 * `{ detail: { prompt, selection } }`, as the agent mark's `inspa:agent` does: the composer can call `send` instead.
 * One prompt over many targets is one event per target, one card each.
 *
 * What today's stream carries: the thread id, progress lines (the card's activity), `done` (landed) and `error`
 * (failed, or stopped when `reason` is `cancelled`), and on `done` the check pass and on-system score when the server
 * ran it (`check`, #444; RN-11, RN-12), or `needsApproval` when the house rules held the step (RN-5, #142): the card
 * then needs you, and Allow or Skip it goes to `/api/runs/approve` or `/api/runs/reject`. Questions, clashes, steps and
 * cost come with the engine's run events (#443, #556); until then a card shows none of them rather than made-up data.
 */
import {
  arriveOptions,
  createRunsStore,
  flipPick,
  explorePileStore,
  setExplorePiles,
  fixPrompt,
  TRYING_FIX,
  parseApproval,
  SOLO,
  type Approval,
  type DocStore,
  type Run,
  type RunOption,
  type RunsCommands,
  type RunsHost,
  type RunsStore,
  type SessionStore,
} from "@inspa/editor";
import { StepCheckSchema } from "@inspa/protocol";
import { useEffect, useMemo, useState } from "react";
import type { EditRequest, EditStreamEvent, InspaApi, OpenEditTarget } from "../api.js";
import { optionHunks } from "../combine.js";
import { DATA_RUN_EVENT, type DataRunDetail, generateAsRun } from "./hostDataGaps.js";
import { createVariantsClient, type VariantInfo, type VariantsClient } from "../variantsApi.js";
import { addedRoutes, type ListedRoute } from "../modes/screenPages.js";

/** The window event a prompt arrives on until the composer sends it (#609). */
export const PROMPT_EVENT = "inspa:prompt";

export interface PromptDetail {
  prompt: string;
  /** What the prompt is about. Absent only for an open run (`target`). */
  selection?: EditRequest["selection"];
  /**
   * An open run (#1134): nothing is selected, and the agent picks what to change. Its plan (the edit's `plan` event) is
   * the card's first step and lights the screens it names. Retry and Resume send it open again.
   */
  target?: OpenEditTarget;
  /** What the agent reads after the prompt but the card doesn't show (the composer's screen and mentions, #609). */
  context?: string;
  /** The app route the prompt was made on (#264): the step records it and is shot there. */
  route?: string;
  /** SR-3 (#1140): a whole screen as the target: the server scopes the run to its page (`POST /api/edit { screen }`). */
  screen?: EditRequest["screen"];
  /** CM-3e: the run's leash. Left out, the project's own controls apply. */
  mode?: "ask" | "visual" | "auto";
  /** CM-6: the reference images attached to the prompt. */
  images?: EditRequest["images"];
  /** Plan first: ask the agent for a plan and wait for the designer's Run plan before anything is edited. */
  plan?: boolean;
  /** The plan the designer approved; the agent carries it out. */
  approved?: {
    steps: string[];
    answers?: Array<{ question: string; answer: string }>;
    /** An open run's plan (#1270): the files the agent proposed; the approved run edits only these (#1308). */
    files?: string[];
  };
  /** CM-7: ask for three options (`/api/variants`) instead of one edit. */
  x3?: boolean;
  /** The run is itself a fix (a frame's Fix it, FR-8): it never tries another fix by itself. */
  isFix?: boolean;
  /**
   * RN-11 (#444): the frame the prompt was made on, for the step's shots and the check pass: its size, the state it
   * shows, its other states on the canvas and the other screens Used on (IN-11) names (`POST /api/edit { view }`).
   */
  view?: EditRequest["view"];
}

/** CM-3e: the controls a permission mode sets for one run (`PUT /api/controls`); the project's own come back after. */
export function modeControls(mode: NonNullable<PromptDetail["mode"]>): {
  visualOnly: boolean;
  approval: { maxFiles: number };
} {
  // Ask: every run that changes a file waits for Allow. Visual only: the house rules. Auto: no behaviour hold.
  return {
    visualOnly: mode !== "auto",
    approval: { maxFiles: mode === "ask" ? 0 : 5 },
  };
}

/** Sets the controls for a run and gives back the way to restore them. A server without `/api/controls` changes nothing. */
async function leash(mode: PromptDetail["mode"], fetchImpl: typeof fetch = (...a) => fetch(...a)): Promise<() => Promise<void>> {
  const none = async () => undefined;
  if (!mode) return none;
  try {
    const cur = (await (await fetchImpl("/api/controls")).json()) as {
      visualOnly?: boolean;
      approval?: { maxFiles?: number };
    };
    const put = (b: unknown) =>
      fetchImpl("/api/controls", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(b),
      });
    const res = await put(modeControls(mode));
    if (!res.ok) return none;
    const back = {
      visualOnly: cur.visualOnly ?? true,
      approval: { maxFiles: cur.approval?.maxFiles ?? 5 },
    };
    return async () => void (await put(back).catch(() => undefined));
  } catch {
    return none;
  }
}

/** What the queue needs to send a run again (Resume, Retry). */
type Pending = Omit<PromptDetail, "prompt"> & {
  /** The run is itself a fix (Fix it): it never asks for another by itself. */
  isFix?: boolean;
  /**
   * RN-10 Fix it (#443): the daemon's id of the failed run whose held step this fix starts from (`POST /api/edit
   * { fromHeldStep }`). Sent once: a Retry of the fix starts from the last good step.
   */
  fromHeldStep?: string;
  /**
   * RN-7: what the designer picked on the run's clash card (Keep yours, Combine), for the agent. Sent once, with the run
   * started again from the element as it is now; a later Resume or Retry sends the plain prompt.
   */
  clash?: string;
};

/** A run's clash (RN-7): the element as the run found it (`ours`) and as it is now, after the other change (`theirs`). */
type Clash = NonNullable<Run["merge"]>;

/**
 * RN-7: what the agent is told when the run starts again after a clash. Every pick stops the run on the server (it never
 * goes on over the element changed under it); the editor starts it again from the element as it is now, with this note.
 * Keep yours: the run's change wins where the two disagree. Combine: an agent keeps both. Send back and Keep the other
 * change have no note (the run goes again as asked, or not at all).
 */
export function clashNote(choice: "keep-ours" | "keep-theirs" | "combine" | "send-back", m: Clash): string | undefined {
  const versions = `Before the other change:\n${m.ours.source}\n\nNow (${m.theirs.who}):\n${m.theirs.source}`;
  if (choice === "keep-ours")
    return `While this waited, the element (${m.element}) was changed by ${m.theirs.who}. The designer keeps this run's change: make it on the element as it is now, and where the other change disagrees with it, this change wins.\n\n${versions}`;
  if (choice === "combine")
    return `While this waited, the element (${m.element}) was changed by ${m.theirs.who}. The designer wants both: keep the other change and make this one too, combined in one result.\n\n${versions}`;
  return undefined;
}

/**
 * A refused start from a held step: 409 `not-fixed` (no fix pick), or `invalid-request` (a 400 before the job, or the
 * stream's last line when a file changed since or the held step moved the element). Keyed on the reason alone, since a
 * streamed refusal comes back as a 500.
 */
export function heldStepRefused(err: unknown): boolean {
  const { reason } = err as { reason?: unknown };
  return reason === "not-fixed" || reason === "invalid-request";
}

/**
 * RN-10: Undo the step on a failure whose step the server couldn't hold back (core's hold-back failed): there is no held
 * step to drop, so the card says so rather than guessing at the files.
 */
export const FAILED_LEFT_UNDO = "This step wasn't kept aside, so it can't be undone from here.";

/** What a fix card says when it couldn't start from the step that broke; Retry goes from the last good step. */
export const HELD_STEP_GONE = "It couldn't start from the step that broke: that step changed or is gone. Retry from the last good step.";

/**
 * Whether a run's edit asks the server for the agent's one fix (`POST /api/edit { oneFix: true }`, #443; E11 RN-10 and
 * E04 FR-8, Simple; Decisions › Reliability, "one automatic retry"): only on a draft file, and not for ×3 options, a
 * plan, or a run that is already a fix. The server sends a broken step back to the agent once, in the same step, and
 * only when the agent ran (an agent that couldn't run at all gets no fix try); the card shows a failure only after that,
 * with `failure.triedFix`. The host never sends a second edit itself.
 */
export function asksOneFix(draftFile: boolean, p: Pending | undefined): boolean {
  return draftFile && !!p && !p.isFix && !p.x3 && !p.plan;
}

/** The status line core sends when the agent's step failed and it tries one fix itself (core `tryOneFix`). */
const ONE_FIX_STATUS = /^The step failed\. The agent tries one fix itself/;

/** The held-run calls (RN-5): `/api/runs/approve` and `/api/runs/reject` (protocol `runs.approve`, `runs.reject`). */
export interface HeldRunsApi {
  approve(id: string): Promise<void>;
  reject(id: string): Promise<void>;
  /** The runs the server holds now (`GET /api/runs/held`), oldest first: a step held before this tab opened still needs you. */
  list?(): Promise<unknown[]>;
}

/** A refused held-run call: the server's words and its `reason` (`busy`, `conflict`, `not-found`). */
class HeldRunError extends Error {
  constructor(
    message: string,
    readonly reason?: string,
  ) {
    super(message);
  }
}

/** The held-run calls over `fetch`, same origin as the rest of the editor's API. */
export function fetchHeldRuns(base = "", fetchImpl: typeof fetch = (...a) => fetch(...a)): HeldRunsApi {
  const post = async (path: string, id: string) => {
    const res = await fetchImpl(`${base}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id }),
    });
    if (res.ok) return;
    const body = (await res.json().catch(() => ({}))) as {
      error?: unknown;
      reason?: unknown;
    };
    throw new HeldRunError(typeof body.error === "string" ? body.error : `${res.status}`, typeof body.reason === "string" ? body.reason : undefined);
  };
  const list = async () => {
    const res = await fetchImpl(`${base}/api/runs/held`);
    if (!res.ok) return [];
    const body = (await res.json().catch(() => ({}))) as { runs?: unknown };
    return Array.isArray(body.runs) ? body.runs : [];
  };
  return {
    approve: (id) => post("/api/runs/approve", id),
    reject: (id) => post("/api/runs/reject", id),
    list,
  };
}

/** A refused Allow or Skip in the card's words; no git words. */
function heldErrorText(err: unknown): string {
  const reason = (err as { reason?: string }).reason;
  if (reason === "busy") return "Another run is going. Try again when it lands.";
  if (reason === "conflict") return "Its files changed since. Skip it and ask again.";
  if (reason === "not-found") return "This step is no longer held.";
  return (err as Error).message || "That didn't go through.";
}

/** SR-6: the window event a landed run's new pages go out on; the pages host adds a screen for each (`usePagesHost`). */
export const ROUTES_ADDED_EVENT = "inspa:routes-added";

/** The app's routes now (`GET /api/routes`), or null when they can't be read. */
async function routesNow(api: InspaApi): Promise<ListedRoute[] | null> {
  if (!api.getRoutes) return null;
  return api.getRoutes().then(
    (l) => l.routes as ListedRoute[],
    () => null,
  );
}

/** SR-6: the routes a landed open run added (`addedRoutes` of before and after), sent out as {@link ROUTES_ADDED_EVENT}. */
export async function announceAddedRoutes(
  api: InspaApi,
  before: readonly ListedRoute[],
  target: EventTarget | undefined = globalThis.window,
): Promise<string[]> {
  const after = await routesNow(api);
  const added = after ? addedRoutes(before, after) : [];
  if (added.length && target) target.dispatchEvent(new CustomEvent(ROUTES_ADDED_EVENT, { detail: { routes: added } }));
  return added;
}

/** The newest History step number the session has now (0 when none or unknown). */
async function lastStep(api: InspaApi): Promise<number> {
  try {
    const s = await api.getSession?.();
    return s ? Math.max(0, ...s.steps.map((x) => x.n)) : 0;
  } catch {
    return 0;
  }
}

async function postJson(path: string, body: unknown): Promise<void> {
  const res = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (res.ok) return;
  const b = (await res.json().catch(() => ({}))) as { error?: string };
  throw new Error(b.error || `${res.status}`);
}

/** RN-8 Mix sections: an option's change split into the sections the combine request takes (same keys as the server). */
export function sectionsOf(v: Parameters<typeof optionHunks>[0]): Pick<RunOption, "sections"> {
  const sections = optionHunks(v).map((h) => ({
    key: h.key,
    file: h.file,
    label: h.label,
    ...(h.oldStart !== undefined ? { start: h.oldStart, end: h.oldEnd ?? h.oldStart } : {}),
  }));
  return sections.length ? { sections } : {};
}

/** An option's check-pass numbers (protocol OptionMetrics) for its card; what the engine didn't measure is left out. */
function metricsOf(raw: unknown): {
  metrics?: NonNullable<RunOption["metrics"]>;
} {
  if (!raw || typeof raw !== "object") return {};
  const o = raw as Record<string, unknown>;
  const n = (k: string) => (typeof o[k] === "number" ? { [k]: o[k] as number } : {});
  const metrics = {
    ...n("onSystem"),
    ...n("contrastIssues"),
    ...n("a11yFindings"),
    ...n("bundleDeltaBytes"),
  };
  return Object.keys(metrics).length ? { metrics } : {};
}

export interface RunsController extends RunsHost {
  /** Queue a prompt as a new run; it starts when nothing else is running and the queue isn't paused. */
  send(detail: PromptDetail): string;
  dispose(): void;
}

let seq = 0;

/** V3-09 RN-3: a run's steps on its line and tag: plan, edit, check, land. */
export const RUN_STEPS = 4;

/**
 * The step a run is on after edit event `e` (1 plan, 2 edit, 3 check, 4 land): the agent's first output is the edit,
 * written files are checked, `done` lands. Never goes back.
 */
export function stepAfter(cur: number | undefined, e: Pick<EditStreamEvent, "type">): number {
  const at = cur ?? 1;
  const to = e.type === "agent-output" ? 2 : e.type === "files-changed" ? 3 : e.type === "done" ? 4 : 1;
  return Math.max(at, to);
}

/** The agent's product name for the line, tag and cards (V3-09 agent tag): "Claude Code", never its id ("claude"). */
const PRODUCTS: Readonly<Record<string, string>> = { claude: "Claude Code", openai: "Codex", codex: "Codex", cursor: "Cursor", fake: "Fake agent" };
export function agentProduct(id: string): string {
  return PRODUCTS[id.toLowerCase()] ?? id;
}

/** A progress event as the card's activity line, or null. */
function activityOf(e: EditStreamEvent): string | null {
  if (e.type === "agent-output" && typeof e.event?.message === "string") return e.event.message.split("\n")[0]!.slice(0, 120);
  if (e.type === "started") return "Started";
  return null;
}

export function createRunsController(
  api: InspaApi,
  session: SessionStore,
  store: RunsStore = createRunsStore(),
  held: HeldRunsApi = fetchHeldRuns(),
  doc?: Pick<DocStore, "getState">,
  variants: VariantsClient = createVariantsClient(),
  /** The open file is a draft (no repo, E14 SY-3): its edits ask the server for the agent's one fix (`oneFix`). */
  draftFile: () => boolean = () => false,
): RunsController {
  const pending = new Map<string, Pending>();
  /** The runs going. One at a time, except that a run waiting on the designer (RN-6, RN-7) lets the next one start. */
  const going = new Set<string>();
  const idle = () => [...going].every((id) => ["waiting", "conflict"].includes(store.getState().runs.find((r) => r.id === id)?.state ?? ""));
  let disposed = false;
  const stopping = new Set<string>();
  /** The daemon's id for each run that is going (it names the run in `/api/runs/answer` and `/resolve`). */
  const serverIds = new Map<string, string>();
  /** Runs whose clash was answered with Combine or Send back: they start again once the daemon stops them. */
  const again = new Set<string>();
  /** RN-10: failed runs whose step the server held back, by the daemon's id for the run (`runs.resolve`, `fromHeldStep`). */
  const heldSteps = new Map<string, string>();

  /** The sample-data runs the daemon started (DA-4), by id: the keys that didn't pass, which Retry runs again. */
  const dataRuns = new Map<string, string[]>();
  const you = () => session.getState().you;
  const patch = (id: string, p: Partial<Run>) => store.getState().patch(id, p);

  const pump = () => {
    if (disposed || !idle() || store.getState().paused) return;
    const next = store.getState().runs.find((r) => r.state === "queued");
    if (next) void start(next);
  };

  const start = async (run: Run) => {
    const p = pending.get(run.id);
    if (!p) return;
    // A held step is started from once: a Retry of this fix goes from the last good step.
    if (p.fromHeldStep) {
      const { fromHeldStep: _h, ...rest } = p;
      pending.set(run.id, rest);
    }
    // RN-7: the clash note goes with this start only.
    if (p.clash) {
      const { clash: _c, ...rest } = pending.get(run.id) ?? p;
      pending.set(run.id, rest);
    }
    heldSteps.delete(run.id);
    going.add(run.id);
    patch(run.id, {
      state: "running",
      error: undefined,
      activity: undefined,
      log: undefined,
      changed: undefined,
      check: undefined,
      at: Date.now(),
      endedAt: undefined,
      triedFix: undefined,
      held: undefined,
      // V3-09 RN-3: the run's four steps (plan, edit, check, land); it starts planning.
      step: 1,
      parts: RUN_STEPS,
    });
    const agent = session.getState().facts.agent ?? undefined;
    if (agent) patch(run.id, { agent: agentProduct(agent) });
    if (p.plan && !p.approved && (p.selection || p.target)) {
      // Plan first (#736): the agent proposes, nothing is edited. The card waits for Run plan (or Cancel).
      // #1270: with nothing selected the plan is asked for the open target (`POST /api/edit-plan { prompt, target }`).
      patch(run.id, { activity: "Planning the change…" });
      try {
        const plan = await variants.planEdit!({
          prompt: p.context ? `${run.prompt}\n\n${p.context}` : run.prompt,
          ...(p.selection ? { selection: p.selection } : { target: p.target! }),
        });
        // ⌘. while planning: there is no edit to cancel, so the plan is dropped and the card is Stopped (Resume plans again).
        if (stopping.has(run.id)) patch(run.id, { state: "stopped", endedAt: Date.now(), activity: undefined });
        else {
          patch(run.id, { plan, activity: undefined });
          store.getState().say(`${run.prompt} needs you`);
        }
      } catch (err) {
        patch(run.id, {
          state: "failed",
          endedAt: Date.now(),
          activity: undefined,
          error: `Couldn't plan the change: ${(err as Error).message}`,
        });
      } finally {
        // A stop left behind here would stop the same run at once when Run plan starts it.
        stopping.delete(run.id);
        going.delete(run.id);
        pump();
      }
      return;
    }
    let approval = null as Approval | null;
    let triedFix = false;
    /** The daemon's id for this run when its failed step was held back (RN-10 Fix it starts from it). */
    let heldJob: string | undefined;
    /** The edit said `done` or `error`: nothing more goes Landing. */
    let settled = false;
    const oneFix = asksOneFix(draftFile(), p);
    // SR-6 (#1386): an open run may add pages; the routes before it are what its new pages are told apart from.
    const routesAsked = p.target?.kind === "open" ? routesNow(api) : Promise.resolve(null);
    const restore = await leash(p.mode);
    const stepsBefore = await lastStep(api);
    const routesBefore = await routesAsked;
    if (p.mode)
      patch(run.id, {
        leash: { ask: "Ask first", visual: "Visual only", auto: "Anything" }[p.mode],
      });
    try {
      // ⌘. between the card going running and the edit being posted: the server has no edit to cancel yet, so the
      // stop is honoured here and nothing is sent (a stop lost in that window used to land the run).
      if (stopping.has(run.id)) throw Object.assign(new Error("Stopped"), { reason: "cancelled" });
      // #1270: ×3 with nothing selected asks for three open options, each planning its own screens and files.
      if (p.x3 && (p.selection || p.target)) {
        await makeOptions(run, p);
        return;
      }
      await api.edit(
        {
          prompt: [run.prompt, p.clash, p.context].filter(Boolean).join("\n\n"),
          ...(p.selection ? { selection: p.selection } : {}),
          // #1134: an open run is sent open every time (Retry and Resume too): the agent plans afresh.
          ...(p.target ? { target: p.target } : {}),
          ...(p.route ? { route: p.route } : {}),
          ...(p.screen ? { screen: p.screen } : {}),
          ...(p.view ? { view: p.view } : {}),
          ...(p.images?.length ? { images: p.images } : {}),
          ...(p.approved ? { plan: p.approved } : {}),
          // RN-10: on a draft file the server sends a broken step back to the agent once before the failure card.
          ...(oneFix ? { oneFix: true } : {}),
          ...(p.fromHeldStep ? { fromHeldStep: p.fromHeldStep } : {}),
        },
        {
          onEvent: (e) => {
            // V3-09 RN-3: the step segments and the agent tag's "step n of m" follow the edit's events, never back.
            const cur = store.getState().runs.find((x) => x.id === run.id)?.step;
            const step = stepAfter(cur, e);
            if (step !== cur) patch(run.id, { step });
            // RN-10: the failure the step was held back with; `triedFix` says the agent already tried its one fix.
            if (e.type === "error") {
              const f = (e as { failure?: { triedFix?: unknown; choices?: unknown } }).failure;
              if (f && typeof f === "object" && f.triedFix === true) triedFix = true;
              // The step was held back (its files are back as they were); Fix it can start from it.
              const job = e.jobId ?? serverIds.get(run.id);
              if (f && typeof f === "object" && Array.isArray(f.choices) && f.choices.includes("fix") && job) heldJob = job;
            }
            // The server's own words for the fix try, in the card's plain words. A step that wrote nothing before it
            // broke has nothing held back and so no `failure` on its error: this line is then how the card knows.
            if (e.type === "agent-output" && typeof e.event?.message === "string" && ONE_FIX_STATUS.test(e.event.message)) {
              triedFix = true;
              const landing = store.getState().runs.find((x) => x.id === run.id)?.state === "landing";
              patch(run.id, { activity: TRYING_FIX, ...(landing ? { state: "running" as const } : {}) });
              return;
            }
            if (e.type === "done" || e.type === "error") settled = true;
            // RN-3 Landing: the step's files are written (the hot reload shows them) while the check pass and the step
            // record finish, until `done`. A failure says files-changed too, right before its `error`, with its files
            // already put back: the run goes Landing only if nothing ended it in the same turn.
            if (e.type === "files-changed" && e.files?.length)
              setTimeout(() => {
                const r = store.getState().runs.find((x) => x.id === run.id);
                if (!settled && r?.state === "running" && !r.needs && !r.question && !r.merge) patch(run.id, { state: "landing" });
              }, 0);
            const a = activityOf(e);
            if (a) {
              const log = store.getState().runs.find((x) => x.id === run.id)?.log ?? [];
              patch(run.id, { activity: a, log: [...log, a].slice(-200) });
            }
            // #1134: an open run's plan, its first step: the card shows it and the screens it names wear the aura.
            if (e.type === "plan" && Array.isArray(e.items) && e.items.length) {
              const items = e.items.filter((i) => i && typeof i.file === "string" && i.file);
              const screens = Array.isArray(e.screens) ? e.screens.filter((x) => typeof x === "string") : [];
              patch(run.id, { planned: { screens, items } });
            }
            // Decisions > Context: the context files the run was told about, listed on its card.
            const used = e.type === "context" ? (e as { used?: unknown }).used : undefined;
            if (Array.isArray(used)) patch(run.id, { context: used.map((f) => String(f).split("/").pop() ?? String(f)) });
            // The first event that names the edit (the job's `started`). ⌘. after the post but before that: cancel it
            // now that it has a name. A stop never cancels without a name: the server would stop its newest edit.
            const named = (e as { jobId?: unknown }).jobId;
            if (typeof named === "string" && named && !serverIds.has(run.id)) {
              serverIds.set(run.id, named);
              if (stopping.has(run.id)) void api.cancelEdit?.(named).catch(() => undefined);
            }
            // RN-6 / RN-7: the engine's runs desk asks the designer, and says when two changes clashed on the element.
            if (e.type === "question" && e.runId && e.questionId && e.text) {
              serverIds.set(run.id, e.runId);
              patch(run.id, {
                state: "waiting",
                activity: undefined,
                question: {
                  id: e.questionId,
                  text: e.text,
                  ...(e.quickAnswers?.length ? { quickAnswers: e.quickAnswers } : {}),
                  ...(e.target ? { target: e.target } : {}),
                },
              });
              store.getState().say(`${run.prompt} needs you`);
            }
            if (e.type === "merge" && e.runId && e.merge) {
              serverIds.set(run.id, e.runId);
              patch(run.id, { state: "conflict", merge: e.merge });
              store.getState().say(`${run.prompt} needs you`);
            }
            if (e.type === "files-changed" && e.files?.length)
              patch(run.id, {
                changed: e.files.filter((f) => typeof f === "string"),
              });
            if (e.type === "files-changed" && e.files?.length === 1) patch(run.id, { file: e.files[0]!.split("/").pop()! });
            // RN-11 / RN-12: the check pass the step lands with, when the server ran it (#444); a malformed one is dropped.
            if (e.type === "done") {
              const check = StepCheckSchema.safeParse((e as { check?: unknown }).check);
              if (check.success) patch(run.id, { check: check.data });
              // CM-9: a behaviour change is flagged on the run in every mode, held or not.
              if ((e as { behaviourChange?: unknown }).behaviourChange) patch(run.id, { behaviour: true });
              approval = parseApproval((e as { needsApproval?: unknown }).needsApproval);
              // The held record names no files or summary today; the `done` it rides on does (what would change).
              if (approval && !approval.files && e.files?.length) approval.files = e.files.filter((f) => typeof f === "string");
              if (approval && !approval.summary && typeof e.summary === "string" && e.summary.trim()) approval.summary = e.summary;
            }
          },
        },
      );
      settled = true;
      if (approval) {
        // RN-5: held by the house rules; the files are as they were until it is allowed. The queue goes on meanwhile.
        // It was Landing while the step was checked; held, it is not landing.
        patch(run.id, {
          state: "running",
          needs: approval,
          needsError: undefined,
          activity: undefined,
        });
        store.getState().say(`${run.prompt} needs you`);
      } else {
        patch(run.id, {
          state: "landed",
          endedAt: Date.now(),
          activity: undefined,
          // RN-6: a run that lands went on past its question, so the question was answered.
          question: undefined,
        });
        store.getState().say(`${run.prompt} landed`);
        if (routesBefore) void announceAddedRoutes(api, routesBefore);
        // The run's History step: the first step the session has beyond what it had when the run began (runs go one at a time).
        void api.getSession?.().then(
          (s) => {
            const n = s?.steps
              .map((x) => x.n)
              .filter((x) => x > stepsBefore)
              .sort((a, b) => a - b)[0];
            if (n) patch(run.id, { stepN: n });
          },
          () => undefined,
        );
      }
    } catch (err) {
      settled = true;
      const reason = (err as { reason?: string }).reason;
      if (reason === "cancelled" || stopping.has(run.id)) {
        // A run stopped while it waited on its question (⌘. on RN-6) no longer asks: left set, the question kept the
        // line at Needs you over the Stopped card and its Resume.
        patch(run.id, {
          state: "stopped",
          endedAt: Date.now(),
          activity: undefined,
          question: undefined,
          needsError: undefined,
        });
      } else {
        // RN-10: the error, the agent's one-line fix when it couldn't run, and what it changed before it stopped.
        const { hint, files } = err as { hint?: unknown; files?: unknown };
        // A held step's files are already back: the session is on the last good step, nothing is left over.
        const changed = Array.isArray(files) && !heldJob ? files.filter((f): f is string => typeof f === "string") : [];
        if (heldJob) heldSteps.set(run.id, heldJob);
        const refused = !!p.fromHeldStep && heldStepRefused(err);
        const error = refused ? HELD_STEP_GONE : (err as Error).message || "The edit failed";
        patch(run.id, {
          state: "failed",
          endedAt: Date.now(),
          activity: undefined,
          error,
          hint: typeof hint === "string" && hint.trim() ? hint : undefined,
          left: changed.length ? changed : undefined,
          held: heldJob ? true : undefined,
          ...(triedFix ? { triedFix: true } : {}),
        });
        store.getState().say(`${run.prompt} failed`);
      }
    } finally {
      await restore();
      stopping.delete(run.id);
      serverIds.delete(run.id);
      going.delete(run.id);
      if (again.delete(run.id)) requeue(run.id);
      pump();
    }
  };

  /** RN-8: three options from `/api/variants`, drawn as frames right of the original; the card waits for a pick. */
  /** The sets of options by run, for Combine. */
  const sets = new Map<string, VariantInfo[]>();
  /** Draws a run's options as frames right of the original (replacing the ones drawn before) and returns the card's items. */
  const showOptions = (runId: string, set: VariantInfo[], route: string | undefined, open = false): RunOption[] => {
    sets.set(runId, set);
    const items: RunOption[] = set.map((v, i) => ({
      id: v.id,
      letter: (v.letter ?? String.fromCharCode(97 + i)).toUpperCase(),
      frameId: `option-${v.id}`,
      ...(v.headline || v.summary ? { headline: v.headline ?? v.summary } : {}),
      ...(v.findings?.length ? { findings: v.findings.length } : {}),
      ...(v.changedFiles?.length ? { files: v.changedFiles.length } : {}),
      ...(v.state === "failed" ? { failed: v.error ?? "it failed" } : {}),
      ...sectionsOf(v),
      ...metricsOf((v as { metrics?: unknown }).metrics),
    }));
    const orig = doc?.getState().frames.find((f) => f.route && f.route === route);
    if (open && !route && doc) {
      // OP-3: an open run's option shows on every screen it changed, in a row under the canvas's screens.
      const placed = openOptionFrames(doc.getState().frames, set, items);
      const mine = new Set(items.flatMap((it) => it.frameIds ?? [it.frameId]));
      const had = new Set(doc.getState().frames.map((f) => f.id));
      doc.getState().mirror({ frames: [...doc.getState().frames.filter((f) => !mine.has(f.id)), ...placed] });
      arriveOptions(placed.filter((f) => !had.has(f.id)).map((f) => f.id));
    } else if (orig && doc) {
      const mine = new Set(items.map((it) => it.frameId));
      // Beside the original, clear of every other screen and its header (#1310).
      const slots = optionSlots(
        orig,
        doc.getState().frames.filter((f) => !mine.has(f.id)),
        items.filter((it) => !it.failed).length,
      );
      const frames = items
        .map((it, i) => ({ it, v: set[i]! }))
        .filter(({ it }) => !it.failed)
        .map(({ it, v }, k) => ({
          id: it.frameId,
          name: `Option ${it.letter}`,
          route: orig.route,
          x: slots[k]!,
          y: orig.y,
          w: orig.w,
          h: orig.h,
          src: new URL(orig.route, v.url.endsWith("/") ? v.url : `${v.url}/`).toString(),
        }));
      const had = new Set(doc.getState().frames.map((f) => f.id));
      doc.getState().mirror({
        frames: [...doc.getState().frames.filter((f) => !mine.has(f.id)), ...frames],
      });
      // RN-8: the options that are new on the canvas rise and fade in, 40 ms apart.
      arriveOptions(frames.filter((f) => !had.has(f.id)).map((f) => f.id));
    }
    return items;
  };

  const makeOptions = async (run: Run, p: Pending) => {
    // RN-13: "pick for: scannability, fewer clicks" at the end of the prompt names the criteria the options are judged on.
    const crit = /\bpick for:\s*(.+)$/i.exec(run.prompt)?.[1];
    const criteria = crit
      ? crit
          .split(/[,;]/)
          .map((c) => c.trim())
          .filter(Boolean)
          .slice(0, 8)
      : [];
    const set = await variants.create({
      ...(criteria.length ? { criteria } : {}),
      prompt: p.context
        ? `${run.prompt}

${p.context}`
        : run.prompt,
      ...(p.selection ? { selection: p.selection } : { target: p.target! }),
      n: 3,
      ...(p.approved ? { plan: p.approved } : {}),
    });
    // ⌘. while the options were made: none are drawn and the card is Stopped (Resume asks again).
    if (stopping.has(run.id)) throw Object.assign(new Error("Stopped"), { reason: "cancelled" });
    const items = showOptions(run.id, set, p.route, p.target?.kind === "open");
    patch(run.id, {
      options: { items, ...(criteria.length ? { criteria } : {}) },
      activity: undefined,
      state: "running",
      endedAt: undefined,
    });
    store.getState().say(`${run.prompt}: ${items.length} options ready`);
  };

  const queue = ({ prompt, ...rest }: PromptDetail & Pick<Pending, "isFix" | "fromHeldStep">): string => {
    const { selection } = rest;
    // #1134: an open run is about no one element or screen until its plan names them.
    const where = selection ? { src: selection.src, scope: selection.tag ? ("element" as const) : ("screen" as const) } : {};
    const id = `run-${Date.now().toString(36)}-${++seq}`;
    const me = you();
    pending.set(id, rest);
    store.getState().add({
      id,
      prompt,
      state: "queued",
      by: me?.id ?? SOLO,
      ...(me?.name ? { byName: me.name } : {}),
      ...where,
      ...(rest.route ? { route: rest.route } : {}),
      at: Date.now(),
    });
    pump();
    return id;
  };

  const requeue = (id: string) => {
    const r = store.getState().runs.find((x) => x.id === id);
    if (!r || !pending.has(id)) return;
    // Back of the queue, as a fresh card in the same place in the list.
    store.getState().remove(id);
    store.getState().add({
      ...r,
      state: "queued",
      error: undefined,
      hint: undefined,
      left: undefined,
      held: undefined,
      needsError: undefined,
      endedAt: undefined,
      at: Date.now(),
    });
    pump();
  };

  const commands: RunsCommands = {
    stop: (ids) => {
      for (const id of ids) {
        // Stop my runs (⌘.) also drops the ones still waiting in the queue.
        if (!going.has(id)) {
          if (store.getState().runs.find((x) => x.id === id)?.state === "queued") commands.cancel?.(id);
          continue;
        }
        stopping.add(id);
        // Only by the run's own name. `/api/edit/cancel` without one stops the server's newest edit, which with many
        // runs (lanes, #556) can be someone else's. A run not named yet is cancelled when its edit is named; ×3 and
        // planning have no edit to cancel and end Stopped when their answer comes.
        const named = serverIds.get(id);
        if (named) void api.cancelEdit?.(named).catch(() => undefined);
      }
    },
    // RN-6 / RN-7: the answers go to the documented routes (protocol runs.answer, runs.resolve) for a run the scheduler
    // holds; the cards appear only when a run event carries a question or a clash.
    answer: (id, questionId, text) => {
      // RN-6: the card goes at once and the run is shown going on; the reply can come after the run has already gone on
      // (and landed), so it never moves the run back. A refused answer puts the question back with the reason.
      const asked = store.getState().runs.find((x) => x.id === id)?.question;
      if (!asked || asked.id !== questionId) return;
      patch(id, { question: undefined, needsError: undefined, state: "running" });
      void postJson("/api/runs/answer", {
        runId: serverIds.get(id) ?? id,
        questionId,
        answer: text,
      }).catch((err) => {
        const r = store.getState().runs.find((x) => x.id === id);
        if (r && r.state === "running" && !r.question) patch(id, { question: asked, state: "waiting", needsError: (err as Error).message });
      });
    },
    resolve: (id, choice) => {
      // Every pick but Keep the other change starts the run again once the server stops it; Keep yours and Combine tell
      // the agent what was picked and give it both versions.
      const m = store.getState().runs.find((x) => x.id === id)?.merge;
      const p = pending.get(id);
      if (p) pending.set(id, { ...p, clash: m ? clashNote(choice, m) : undefined });
      if (choice !== "keep-theirs") again.add(id);
      // A refusal of this pick shows anew (the card takes one pick at a time and opens again on a new reason).
      patch(id, { needsError: undefined });
      void postJson("/api/runs/resolve", {
        kind: "merge",
        runId: serverIds.get(id) ?? id,
        choice,
      }).then(
        () => patch(id, { merge: undefined, ...(choice === "keep-theirs" ? { state: "running" as const } : {}) }),
        (err) => {
          again.delete(id);
          const q = pending.get(id);
          if (q?.clash) pending.set(id, { ...q, clash: undefined });
          patch(id, { needsError: (err as Error).message });
        },
      );
    },
    runPlan: (id, approved) => {
      const r = store.getState().runs.find((x) => x.id === id);
      const p = pending.get(id);
      if (!r?.plan || !p) return;
      // #1270: an open run's approval names the files its plan proposed; the server edits only those (#1308).
      const files = p.target && !p.selection ? r.plan.files : undefined;
      pending.set(id, { ...p, approved: files?.length ? { ...approved, files: [...files] } : approved });
      patch(id, { plan: undefined });
      requeue(id);
    },
    cancel: (id) => {
      const r = store.getState().runs.find((x) => x.id === id);
      if (r?.state !== "queued" && !r?.plan) return;
      store.getState().remove(id);
      pending.delete(id);
    },
    resume: requeue,
    // A card for a prompt the composer refused has no pending entry: the composer sends that prompt again.
    retry: (id) => {
      if (dataRuns.has(id)) return retryData(id);
      if (!pending.has(id)) return void window.dispatchEvent(new CustomEvent("inspa:retry-prompt", { detail: { id } }));
      // RN-10: a step the server held back takes one pick on its failure card. Retry picks retry-from-last-good, then
      // runs the prompt again from the last good step (the held step's files are already back, so it goes either way).
      const job = heldSteps.get(id);
      if (!job) return requeue(id);
      heldSteps.delete(id);
      void postJson("/api/runs/resolve", { kind: "failure", runId: job, choice: "retry-from-last-good" }).then(
        () => requeue(id),
        () => requeue(id),
      );
    },
    // RN-10 Fix it: a new run on the same element, its prompt carrying the error; the failed card stays as it was.
    fix: (id) => {
      const r = store.getState().runs.find((x) => x.id === id);
      const p = pending.get(id);
      if (r?.state !== "failed" || !p) return;
      const { fromHeldStep: _h, ...rest } = p;
      const job = heldSteps.get(id);
      if (!job) {
        queue({ ...rest, prompt: fixPrompt(r), isFix: true });
        return;
      }
      // #443: pick fix on the server's failure card, then start the fix from the held step. A pick the server refuses
      // (the card was pushed out) falls back to a fix from the last good step.
      heldSteps.delete(id);
      // The server's card takes one pick: this one. The failed card no longer offers Undo the step.
      patch(id, { held: undefined });
      void postJson("/api/runs/resolve", { kind: "failure", runId: job, choice: "fix" }).then(
        () => void queue({ ...rest, prompt: fixPrompt(r), isFix: true, fromHeldStep: job }),
        () => void queue({ ...rest, prompt: fixPrompt(r), isFix: true }),
      );
    },
    // RN-3 Follow up ("tighter"): a new run on the same element and route as the landed run, with the new words only.
    // A plain edit: the landed run's ×3, plan, approved plan and fix don't carry over.
    followUp: (id, prompt) => {
      const r = store.getState().runs.find((x) => x.id === id);
      const p = pending.get(id);
      const text = prompt.trim();
      if (r?.state !== "landed" || !p || !text) return;
      const { isFix: _i, x3: _x, plan: _p, approved: _a, ...rest } = p;
      queue({ ...rest, prompt: text });
    },
    // RN-8 Combine (#472): the chosen options' changes as one more option. Mix sections: an option `sections` names
    // sends only those sections; the others go whole, every change of each.
    combine: (id, optionIds, sections) => {
      const r = store.getState().runs.find((x) => x.id === id);
      const o = r?.options;
      const set = sets.get(id);
      if (!r || !o || o.picked || o.busy || !set || optionIds.length < 2) return;
      patch(id, { options: { ...o, busy: true, error: undefined } });
      const picks = optionIds.map((oid) => ({
        id: oid,
        hunks: sections?.[oid] ? [...sections[oid]] : optionHunks(set.find((v) => v.id === oid) ?? {}).map((h) => h.key),
      }));
      variants.combine!(picks).then(
        (res) => {
          const items = showOptions(id, res.variants, pending.get(id)?.route, pending.get(id)?.target?.kind === "open");
          patch(id, {
            options: {
              items,
              busy: false,
              ...(o.criteria ? { criteria: o.criteria } : {}),
            },
          });
          store.getState().say(`${r.prompt}: combined option ready`);
        },
        (err) =>
          patch(id, {
            options: {
              ...o,
              busy: false,
              error: (err as Error).message || "Couldn't combine them.",
            },
          }),
      );
    },
    // RN-8: Pick makes the option the session's step; the other frames stay as drafts, marked Rejected.
    pick: (id, optionId, reason) => {
      const r = store.getState().runs.find((x) => x.id === id);
      const o = r?.options;
      const p = pending.get(id);
      if (!r || !o || o.picked || o.busy) return;
      patch(id, { options: { ...o, busy: true, error: undefined } });
      const winner = o.items.find((i) => i.id === optionId);
      // RN-8 / RN-13: the pick keeps the losing options as Rejected explore drafts, with the vote and its reason.
      void fetch("/api/variants/continue", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: optionId,
          holdForApproval: true, // #848: a pick over the ask-first rules waits for Allow, as an edit does
          ...(p?.route ? { route: p.route } : {}),
          // RN-11 / RN-8: the step's before / after are shot at the run frame's size (and forced theme), as an edit's are.
          ...pickView(p?.view),
          keepRejected: true,
          ...(o.criteria?.length ? { criteria: o.criteria } : {}),
          ...(winner
            ? {
                votes: [
                  {
                    letter: winner.letter,
                    ...(reason?.trim() ? { reason: reason.trim() } : {}),
                  },
                ],
              }
            : {}),
        }),
      })
        .then(async (res) => {
          const b = (await res.json().catch(() => ({}))) as {
            error?: string;
            needsApproval?: unknown;
          };
          if (!res.ok) throw new Error(b.error || `${res.status}`);
          return parseApproval(b.needsApproval);
        })
        .then(async (held) => {
          // RN-8: the winner moves onto the original (320 ms FLIP), the others fold and fade; then the frames go.
          // Held by the house rules, nothing landed yet, so nothing moves.
          if (!held && winner) {
            const orig = doc?.getState().frames.find((f) => f.route && f.route === p?.route && !f.id.startsWith("option-"));
            const losers = o.items.filter((i) => i.id !== optionId).map((i) => i.frameId);
            // DX-8: the original's explore pile chip is there before the losers fly into it (the drafts reload then
            // reads the real pile from the explore ref).
            if (orig && losers.length) {
              const piles = explorePileStore.getState().piles;
              setExplorePiles({ ...piles, [orig.id]: [...(piles[orig.id] ?? []), ...losers] });
              await new Promise<void>((resolve) => (typeof requestAnimationFrame === "function" ? requestAnimationFrame(() => resolve()) : resolve()));
            }
            // The step has landed: motion that can't play never turns that into an error.
            await flipPick(
              winner.frameId,
              orig?.id,
              o.items.filter((i) => i.id !== optionId).map((i) => i.frameId),
            ).catch(() => undefined);
          }
          return held;
        })
        .then(
          (held) => {
            // The option frames go: the winner is in the files now, the losers are explore drafts (the drafts reload).
            const fs = doc?.getState();
            fs?.mirror({
              frames: fs.frames.filter((f) => !o.items.some((i) => (i.frameIds ?? [i.frameId]).includes(f.id))),
            });
            window.dispatchEvent(new Event("inspa:drafts-changed"));
            if (held) {
              // #848: held by the house rules; the files are as they were until Allow.
              patch(id, {
                needs: held,
                needsError: undefined,
                options: { ...o, picked: optionId, busy: false },
              });
              store.getState().say(`${r.prompt} needs you`);
              return;
            }
            patch(id, {
              state: "landed",
              endedAt: Date.now(),
              options: { ...o, picked: optionId, busy: false },
            });
            store.getState().say(`${r.prompt} landed`);
          },
          (err) =>
            patch(id, {
              options: {
                ...o,
                busy: false,
                error: (err as Error).message || "That didn't go through.",
              },
            }),
        );
    },
    approve: (id) => {
      const r = store.getState().runs.find((x) => x.id === id);
      if (!r?.needs) return;
      const prompt = r.prompt;
      // CM-9: an allowed behaviour change keeps its flag (a held run read back after a reload knows it from its reasons).
      const behaviour = r.behaviour || r.needs.reasons.includes("behaviour");
      held.approve(r.needs.id).then(
        () => {
          patch(id, {
            state: "landed",
            ...(behaviour ? { behaviour } : {}),
            needs: undefined,
            needsError: undefined,
            endedAt: Date.now(),
          });
          void api.getSession?.().then(
            (ss) =>
              ss &&
              patch(id, {
                stepN: Math.max(0, ...ss.steps.map((x) => x.n)) || undefined,
              }),
            () => undefined,
          );
          store.getState().say(`${prompt} landed`);
        },
        (err) => patch(id, { needsError: heldErrorText(err) }),
      );
    },
    skip: (id) => {
      const r = store.getState().runs.find((x) => x.id === id);
      if (!r?.needs) return;
      const prompt = r.prompt;
      held.reject(r.needs.id).then(
        () => {
          store.getState().remove(id);
          pending.delete(id);
          store.getState().say(`${prompt} skipped`);
        },
        (err) => patch(id, { needsError: heldErrorText(err) }),
      );
    },
    // Only runs this host sent can go again: the composer's refusals and steps held before this tab have no pending entry.
    canRetry: (id) => pending.has(id) || !!dataRuns.get(id)?.length || id.startsWith("run-fail-"),
    // `/api/undo` takes back the session's last landed change and the edit's `done` names no step, so a card can undo
    // only the newest landed run (shortcut: any older run, or a failed step's leftovers, needs the engine's step number, #443).
    undo: (id) => {
      const runs = store.getState().runs;
      const r = runs.find((x) => x.id === id);
      if (r?.state === "failed") {
        // RN-10 Undo the step: pick undo-step on the server's failure card, which drops the held step. Its files are
        // already back, so the session stays on the last good step and the card goes.
        const job = heldSteps.get(id);
        if (!job) {
          patch(id, { needsError: r.left?.length ? FAILED_LEFT_UNDO : "This step has nothing held back to undo." });
          return;
        }
        heldSteps.delete(id);
        patch(id, { needsError: undefined, held: undefined });
        void postJson("/api/runs/resolve", { kind: "failure", runId: job, choice: "undo-step" }).then(
          () => {
            store.getState().remove(id);
            pending.delete(id);
            store.getState().say(`${r.prompt}: step undone`);
          },
          (err) => patch(id, { needsError: (err as Error).message || "Couldn't undo the step." }),
        );
        return;
      }
      // Any landed run: revert its own History step (later steps stay). `conflict` when a later step touched the same lines.
      if (r?.state === "landed" && r.stepN && api.sessionAction) {
        api.sessionAction("revert", { steps: [r.stepN] }).then(
          () => {
            store.getState().remove(id);
            pending.delete(id);
            store.getState().say(`${r.prompt} undone`);
          },
          (err) =>
            patch(id, {
              needsError:
                (err as { reason?: string }).reason === "conflict"
                  ? "A later change touched the same lines. Undo that one first."
                  : (err as Error).message || "Couldn't undo it.",
            }),
        );
        return;
      }
      const newest = runs.filter((x) => x.state === "landed" && !x.options).sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))[0];
      if (!r || r.state !== "landed" || newest?.id !== id) {
        patch(id, {
          needsError: "This change has no step to undo. It may not have changed any file.",
        });
        return;
      }
      if (!api.undo) return;
      api.undo().then(
        () => {
          store.getState().remove(id);
          pending.delete(id);
          store.getState().say(`${r.prompt} undone`);
        },
        (err) =>
          patch(id, {
            needsError: (err as Error).message || "Couldn't undo it.",
          }),
      );
    },
  };

  // DA-4: a "Generate sample data" run is a card like any other, a run of kind data with no element or screen. The
  // daemon runs it and records its fixtures as a History step; `generateAsRun` tells us how it is going.
  const onDataRun = (e: Event) => {
    const d = (e as CustomEvent<DataRunDetail>).detail;
    if (!d?.id) return;
    dataRuns.set(d.id, d.failedKeys);
    const ended = d.state !== "running";
    const next: Partial<Run> = {
      prompt: d.label,
      state: d.state,
      ...(d.agent ? { agent: agentProduct(d.agent) } : {}),
      ...(d.cost !== undefined ? { cost: d.cost } : {}),
      error: d.error,
      stepN: d.step,
      changed: d.step ? ["inspa/fixtures"] : undefined,
      endedAt: ended ? Date.now() : undefined,
    };
    if (store.getState().runs.some((r) => r.id === d.id)) patch(d.id, next);
    else store.getState().add({ id: d.id, by: SOLO, at: Date.now(), ...next } as Run);
    if (ended) store.getState().say(`${d.label} ${d.state === "landed" ? "landed" : "didn't land"}`);
  };
  if (typeof window !== "undefined") window.addEventListener(DATA_RUN_EVENT, onDataRun);
  /** Retry of a data run: only the fixtures that didn't pass. */
  const retryData = (id: string) => {
    const keys = dataRuns.get(id);
    if (!keys?.length) return;
    store.getState().remove(id);
    dataRuns.delete(id);
    void generateAsRun(keys).catch(() => undefined);
  };

  // Un-pausing the queue starts the next run.
  const unsub = store.subscribe((s, prev) => {
    if (prev.paused && !s.paused) pump();
  });

  // RN-5: the steps the server already holds (sent before this tab opened, or from another tab) need you too. They
  // have no `src` here, so they wait in the tray only, never pinned at a guessed place.
  void held
    .list?.()
    .then((list) => {
      if (disposed) return;
      for (const h of list) {
        const approval = parseApproval(h);
        const o = h as { prompt?: unknown; at?: unknown };
        if (!approval || typeof o.prompt !== "string") continue;
        if (store.getState().runs.some((r) => r.needs?.id === approval.id)) continue;
        const at = typeof o.at === "string" ? Date.parse(o.at) : NaN;
        store.getState().add({
          id: `held-${approval.id}`,
          prompt: o.prompt,
          state: "running",
          by: SOLO,
          needs: approval,
          at: Number.isFinite(at) ? at : Date.now(),
        });
      }
    })
    .catch(() => undefined);

  return {
    store,
    commands,
    send: queue,
    dispose: () => {
      disposed = true;
      unsub();
      if (typeof window !== "undefined") window.removeEventListener(DATA_RUN_EVENT, onDataRun);
    },
  };
}

/**
 * RN-11: a prompt event's `view`, kept to the fields the edit request takes (a size, then string states and routes);
 * anything else leaves it out, and the server checks the rest (sizes, ids, routes, caps).
 */
export function withPromptView(v: unknown): { view?: NonNullable<PromptDetail["view"]> } {
  if (!v || typeof v !== "object") return {};
  const o = v as Record<string, unknown>;
  if (typeof o.width !== "number" || typeof o.height !== "number") return {};
  const strings = (x: unknown) => (Array.isArray(x) ? x.filter((s): s is string => typeof s === "string") : []);
  const states = strings(o.states);
  const usedOn = strings(o.usedOn);
  return {
    view: {
      width: o.width,
      height: o.height,
      ...(typeof o.theme === "string" ? { theme: o.theme } : {}),
      ...(typeof o.state === "string" ? { state: o.state } : {}),
      ...(states.length ? { states } : {}),
      ...(usedOn.length ? { usedOn } : {}),
    },
  };
}

/**
 * RN-8: a pick's `view` for `POST /api/variants/continue`, which takes only the frame's size and theme (the states and
 * Used on routes are the edit's check pass, not the pick's shots). No view, or one with no size, sends none.
 */
export function pickView(v: PromptDetail["view"] | undefined): { view?: { width: number; height: number; theme?: string } } {
  if (!v || typeof v.width !== "number" || typeof v.height !== "number") return {};
  return { view: { width: v.width, height: v.height, ...(typeof v.theme === "string" ? { theme: v.theme } : {}) } };
}

/** OP-3: at most this many screens per option are drawn (each is a live frame, and ×3 makes three rows of them). */
export const OPEN_OPTION_SCREENS = 4;

type CanvasFrame = { id: string; route?: string; draft?: unknown; x: number; y: number; w: number; h: number };

/**
 * OP-3 (#1270): the frames of an open run's options. Each option shows on every screen its plan changed
 * (`openPlan.screens`, `*`: every screen; none: the first screen), one row per option under the canvas's screens, each
 * frame in its screen's column, so nothing covers a screen. Sets `frameIds` on each item (the first is its `frameId`).
 */
type Box = Pick<CanvasFrame, "x" | "y" | "w" | "h">;

/** The gap between option frames, as between screens in a row. */
const OPTION_GAP = 80;
/** A frame's header (name, route, chips) sits this far above its box: two frames this close vertically overprint. */
const HEADER_ROOM = 48;

/**
 * V3-08 MO-CM-11 (#1310): the x of each of `n` option frames beside `orig`, in a row at its y. A slot never covers
 * another frame or its header (audit #1299 saw "Option A" printed over the Settings screen beside Invoices): a slot
 * that would is moved past that frame, so the options keep their order, left to right, clear of every screen.
 */
export function optionSlots(orig: Box, others: readonly Box[], n: number): number[] {
  const hits = (x: number) =>
    others.find(
      (f) =>
        f !== orig &&
        x < f.x + f.w + OPTION_GAP &&
        f.x < x + orig.w + OPTION_GAP &&
        orig.y - HEADER_ROOM < f.y + f.h &&
        f.y - HEADER_ROOM < orig.y + orig.h,
    );
  const out: number[] = [];
  let x = orig.x + orig.w + OPTION_GAP;
  for (let k = 0; k < n; k++) {
    for (let hit = hits(x), guard = 0; hit && guard < others.length; hit = hits(x), guard++) x = hit.x + hit.w + OPTION_GAP;
    out.push(x);
    x += orig.w + OPTION_GAP;
  }
  return out;
}

export function openOptionFrames(
  frames: readonly CanvasFrame[],
  set: readonly VariantInfo[],
  items: RunOption[],
): Array<{ id: string; name: string; route: string; x: number; y: number; w: number; h: number; src: string }> {
  const screens = frames.filter((f): f is CanvasFrame & { route: string } => !!f.route && !f.draft && !f.id.startsWith("option-"));
  if (!screens.length) return [];
  const bottom = Math.max(...screens.map((f) => f.y + f.h));
  const rowH = Math.max(...screens.map((f) => f.h));
  const out: ReturnType<typeof openOptionFrames> = [];
  let row = 0;
  items.forEach((it, i) => {
    const v = set[i]!;
    const planned = v.openPlan?.screens ?? [];
    const on = planned.includes("*") ? screens : screens.filter((f) => planned.includes(f.route));
    const shown = (on.length ? on : screens.slice(0, 1)).slice(0, OPEN_OPTION_SCREENS);
    const ids = shown.map((f, k) => (k === 0 ? it.frameId : `${it.frameId}~${k}`));
    it.frameId = ids[0]!;
    if (ids.length > 1) it.frameIds = ids;
    if (it.failed) return;
    row += 1;
    const base = v.url.endsWith("/") ? v.url : `${v.url}/`;
    shown.forEach((f, k) =>
      out.push({
        id: ids[k]!,
        name: `Option ${it.letter}`,
        route: f.route,
        x: f.x,
        y: bottom + 120 + (rowH + 120) * (row - 1),
        w: f.w,
        h: f.h,
        src: new URL(f.route, base).toString(),
      }),
    );
  });
  return out;
}

/** An open target from a window event, kept to what the protocol takes (app routes; `EditTargetSchema`). */
export function openTarget(t: Partial<OpenEditTarget>): OpenEditTarget {
  const isRoute = (r: unknown): r is string => typeof r === "string" && r.startsWith("/") && !r.startsWith("//");
  const visible = Array.isArray(t.visible) ? [...new Set(t.visible.filter(isRoute))].slice(0, 40) : [];
  return { kind: "open", ...(visible.length ? { visible } : {}), ...(isRoute(t.focus) ? { focus: t.focus } : {}) };
}

/** The host's runs for `<Editor runs>`: one controller per mount, fed by {@link PROMPT_EVENT}. */
/** SR-3: a prompt event's `screen`, kept to a route and string hints (the server re-derives the rest). */
export function screenOf(v: unknown): { screen: NonNullable<PromptDetail["screen"]> } | undefined {
  if (!v || typeof v !== "object") return undefined;
  const r = v as { route?: unknown; page?: unknown; own?: unknown };
  if (typeof r.route !== "string" || !r.route.startsWith("/")) return undefined;
  const own = Array.isArray(r.own) ? r.own.filter((f): f is string => typeof f === "string" && f.length > 0) : [];
  return {
    screen: { route: r.route, ...(typeof r.page === "string" && r.page ? { page: r.page } : {}), ...(own.length ? { own } : {}) },
  };
}

export function useHostRuns(api: InspaApi, session: SessionStore, doc?: Pick<DocStore, "getState">, draftFile?: () => boolean): RunsHost {
  const [controller] = useState(() => createRunsController(api, session, undefined, undefined, doc, undefined, draftFile));
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<unknown>).detail as Partial<PromptDetail> | null;
      if (!d || typeof d.prompt !== "string" || !d.prompt.trim()) return;
      const open = d.target?.kind === "open" ? openTarget(d.target) : null;
      if (!open && (!d.selection || typeof d.selection.src !== "string")) return;
      controller.send({
        prompt: d.prompt.trim(),
        ...(open ? { target: open } : { selection: d.selection! }),
        ...(typeof d.context === "string" && d.context ? { context: d.context } : {}),
        ...(typeof d.route === "string" && d.route.startsWith("/") ? { route: d.route } : {}),
        ...(screenOf(d.screen) ?? {}),
        ...(d.mode === "ask" || d.mode === "visual" || d.mode === "auto" ? { mode: d.mode } : {}),
        ...(d.x3 ? { x3: true } : {}),
        ...(d.plan ? { plan: true } : {}),
        ...(d.isFix ? { isFix: true } : {}),
        ...(Array.isArray(d.images) && d.images.length ? { images: d.images } : {}),
        ...withPromptView(d.view),
      });
    };
    window.addEventListener(PROMPT_EVENT, on);
    return () => window.removeEventListener(PROMPT_EVENT, on);
  }, [controller]);
  // No dispose on unmount: StrictMode's double mount would leave the kept controller disposed. Its subscription is to
  // its own store, so both go together.
  return useMemo(() => ({ store: controller.store, commands: controller.commands }), [controller]);
}
