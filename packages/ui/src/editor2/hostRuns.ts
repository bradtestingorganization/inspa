/**
 * The editor's runs, from the host: it keeps the runs store and carries out each run with `POST /api/edit` (NDJSON
 * progress), `/api/variants` or `/api/prototypes`, each as a message of a chat (hostChats.ts).
 *
 * The queue is here. Messages of one chat go one after the other. Different chats work at once: the first one works in
 * the app's own files, where you see it happen; the others each in a copy of the app (`POST /api/edit { background }`),
 * their change landing when it is done. A prototype and three versions wait until no one works in the app's files.
 *
 * A prompt reaches the host as a window event, {@link PROMPT_EVENT}, `{ detail: { prompt, selection } }`. One prompt
 * over many targets is one event per target.
 *
 * What today's stream carries: the thread id, progress lines (the card's activity), `done` (landed) and `error`
 * (failed, or stopped when `reason` is `cancelled`), and on `done` the check pass and on-system score when the server
 * ran it (`check`, #444; RN-11, RN-12), or `needsApproval` when the house rules held the step (RN-5, #142): the card
 * then needs you, and Allow or Skip it goes to `/api/runs/approve` or `/api/runs/reject`. Questions, clashes, steps and
 * cost come with the engine's run events (#443, #556); until then a card shows none of them rather than made-up data.
 */
import {
  answerReach,
  announceDrawing,
  askToSignIn,
  arriveOptions,
  createRunsStore,
  flipPick,
  keepOptions,
  fixPrompt,
  TRYING_FIX,
  parseApproval,
  prototypeOfChat,
  prototypes,
  reach,
  SOLO,
  toast,
  type Approval,
  type ChatMessage,
  type DocStore,
  type Reach,
  type Run,
  type RunOption,
  type RunsCommands,
  type RunsHost,
  type RunsStore,
  type SessionStore,
} from "@inspa/editor";
import { DrawingAnswerSchema, MODEL_SERVICE_NAMES, saidAbout, saidWords, StepCheckSchema, withNotes } from "@inspa/protocol";
import { useEffect, useMemo, useState } from "react";
import type { EditRequest, EditStreamEvent, InspaApi, OpenEditTarget } from "../api.js";
import { optionHunks } from "../combine.js";
import { DATA_RUN_EVENT, type DataRunDetail, generateAsRun } from "./dataCommands.js";
import { createVariantsClient, type VariantInfo, type VariantsClient } from "../variantsApi.js";
import { STALE_SOURCE } from "../api/http.js";
import type { PrototypeInfo } from "../api/prototypes.js";
import { createHostChats, type HostChats } from "./hostChats.js";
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
  /**
   * CM-3e: the run's leash, sent with the run's own request (`POST /api/edit` or `/api/variants { mode }`, #1009): it
   * holds that run only and is never written to `.inspa/controls.json`. Left out, the project's own controls apply.
   */
  mode?: "ask" | "visual" | "auto";
  /** What a change to a part other places use may reach, when they said so already. Left out, the server holds one and asks. */
  reach?: Reach;
  /** CM-6: the reference images attached to the prompt. */
  images?: EditRequest["images"];
  /** CM-6 (#1515): the marks drawn over the screen the prompt is about (`POST /api/edit { marks }`). */
  marks?: EditRequest["marks"];
  /** CM-7: ask for three options (`/api/variants`) instead of one edit. */
  x3?: boolean;
  /** Try it as a prototype (`POST /api/prototypes`): nothing goes in the app. */
  prototype?: boolean;
  /** The pull request comment it asks to fix. The server starts the run where the comment is, when it is on a file. */
  review?: EditRequest["review"];
  /** Works in a chat and a copy of its own from the start, so you can keep designing. */
  background?: boolean;
  /** The run is itself a fix (a frame's Fix it, FR-8): it never tries another fix by itself. */
  isFix?: boolean;
  /**
   * RN-11 (#444): the frame the prompt was made on, for the step's shots and the check pass: its size, the state it
   * shows, its other states on the canvas and the other screens Used on (IN-11) names (`POST /api/edit { view }`).
   */
  view?: EditRequest["view"];
  /**
   * What the prompt is about, still being looked up (the page's file): the message shows meanwhile, and its run starts
   * with these in place of the ones above. Never rejects.
   */
  aim?: Promise<Aim>;
}

/** Where a prompt is sent: an element or a page (`selection`), or an open run (`target`). */
export type Aim = Pick<PromptDetail, "selection" | "target" | "route" | "screen">;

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
  /** What was picked when it was sent: the answer to its question holds while that stays picked. */
  pick?: string;
  /** Sent again without its chat, which was the user's folder's: once. */
  moved?: boolean;
  /** The saved message it runs again, which it takes the place of in the chat. */
  replaces?: string;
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
 * E04 FR-8, Simple; Decisions › Reliability, "one automatic retry"): only on a draft file, and not for ×3 options or a
 * run that is already a fix. The server sends a broken step back to the agent once, in the same step, and
 * only when the agent ran (an agent that couldn't run at all gets no fix try); the card shows a failure only after that,
 * with `failure.triedFix`. The host never sends a second edit itself.
 */
export function asksOneFix(draftFile: boolean, p: Pending | undefined): boolean {
  return draftFile && !!p && !p.isFix && !p.x3;
}

/** What an "Only here" run is told: the parts to leave alone, and the ways that change one place. */
export const ONLY_THIS_PLACE =
  "Only change this place. A part of the app that other places use too stays as it is for them: do not edit its file. Make the change where it is used here (a prop or a class it takes), or give this place its own copy of the part, in a new file.";
export const hereNote = (parts: readonly { name: string; file: string }[]): string =>
  parts.length ? `${ONLY_THIS_PLACE} Leave alone: ${parts.map((p) => `${p.name} (${p.file})`).join(", ")}.` : ONLY_THIS_PLACE;

/** The answer to a run's question holds while what it was about stays picked. */
function remember(p: Pending, parts: readonly { name: string }[], r: Reach): void {
  if (parts.length && p.pick !== undefined && p.pick === reach.getState().pick) for (const part of parts) answerReach(part.name, r);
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
  planned: readonly string[] = [],
  target: EventTarget | undefined = globalThis.window,
): Promise<string[]> {
  const after = await routesNow(api);
  // An app that switches its pages by hand lists no routes: the pages its agent said it would make count too.
  const added = [...new Set([...(after ? addedRoutes(before, after) : []), ...planned.filter((r) => /^\/[^*[]*$/.test(r))])];
  if (added.length && target) target.dispatchEvent(new CustomEvent(ROUTES_ADDED_EVENT, { detail: { routes: added } }));
  return added;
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
    ...n("bundleDeltaBytes"),
  };
  return Object.keys(metrics).length ? { metrics } : {};
}

/** A prototype was made: the editor host puts it on the canvas. */
export const PROTOTYPE_MADE_EVENT = "inspa:prototype-made";

/** The message whose versions were last set aside with Keep it as it is. */
const CLOSED_KEY = "inspa.versions.closed";
const closed = () => {
  try {
    return localStorage.getItem(CLOSED_KEY);
  } catch {
    return null;
  }
};

/** The versions deleted one by one from the newest set, by its message: a reload leaves them out. */
const DROPPED_KEY = "inspa.versions.dropped";
const dropped = (message: string | undefined): string[] => {
  try {
    const d = JSON.parse(localStorage.getItem(DROPPED_KEY) ?? "null") as { message: string; letters: string[] } | null;
    return message && d?.message === message ? d.letters : [];
  } catch {
    return [];
  }
};
const setDropped = (message: string | undefined, letters: string[]) => {
  try {
    if (message) localStorage.setItem(DROPPED_KEY, JSON.stringify({ message, letters }));
  } catch {
    // Blocked storage: a reload offers them again.
  }
};

/** What a version is called: its direction's name, else the agent's own line. "Option A" says nothing. */
const nameOf = (v: VariantInfo) => (v.direction && !/^Option [A-Z]$/.test(v.direction.name) ? v.direction.name : (v.headline ?? v.summary));

export interface RunsController extends RunsHost {
  /** Queue a prompt as a new run; it starts when nothing else is running and the queue isn't paused. */
  send(detail: PromptDetail): string;
  dispose(): void;
}

let seq = 0;

/** The most runs that work in copies of the app at once, beside the one in its own files (the server's own limit). */
const MAX_BESIDE = 3;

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
const PRODUCTS: Readonly<Record<string, string>> = {
  claude: "Claude Code",
  openai: "Codex",
  codex: "Codex",
  cursor: "Cursor",
  fake: "Fake agent",
  ...MODEL_SERVICE_NAMES,
};
export function agentProduct(id: string): string {
  return PRODUCTS[id.toLowerCase()] ?? id;
}

/** What a prompt is about, in words, before its message is saved with the same. */
function aboutOf(p: Pending): Pick<Run, "about"> {
  const { page, element } = saidAbout(`\n\n${p.context ?? ""}`);
  const about = page && element ? `${element} on ${page}` : page;
  return about ? { about } : {};
}

/** A saved message, to run again: on the component it was about, else on its page, found afresh. */
function againOf(m: ChatMessage): Pending {
  const { selection: s, route, images, marks, review } = m;
  const picked = typeof s.component === "string" && !!s.component && m.kind === "app" && !m.options;
  return {
    ...(picked
      ? {
          selection: {
            ...s,
            source: null,
            label: s.component,
            tag: "",
            text: "",
            props: {},
            rect: { x: 0, y: 0, width: 0, height: 0 },
          } as unknown as PromptDetail["selection"],
        }
      : { target: { kind: "open" as const, ...(route?.startsWith("/") ? { visible: [route], focus: route } : {}) } }),
    ...(route ? { route } : {}),
    ...(review ? { review } : {}),
    ...(m.kind === "prototype" ? { prototype: true } : {}),
    ...(m.options ? { x3: true } : {}),
    ...(images?.length ? { images: images.filter((i) => i.url).map((i) => ({ ref: i.ref })) } : {}),
    ...(marks?.length ? { marks: marks as NonNullable<PromptDetail["marks"]> } : {}),
  };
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
  chats?: HostChats,
): RunsController {
  const pending = new Map<string, Pending>();
  /** The runs going. */
  const going = new Set<string>();
  /** Those of them that work in a copy of the app. */
  const inCopy = new Set<string>();
  let disposed = false;
  const stopping = new Set<string>();
  /** The daemon's id for each run that is going (it names the run in `/api/runs/answer` and `/resolve`). */
  const serverIds = new Map<string, string>();
  /** The new chat a run was sent from while it had no id (`HostChats.sentNew`). */
  const sentFrom = new Map<string, number>();
  /** Runs whose clash was answered with Combine or Send back: they start again once the daemon stops them. */
  const again = new Set<string>();
  /** RN-10: failed runs whose step the server held back, by the daemon's id for the run (`runs.resolve`, `fromHeldStep`). */
  const heldSteps = new Map<string, string>();

  /** The sample-data runs the daemon started (DA-4), by id: the keys that didn't pass, which Retry runs again. */
  const dataRuns = new Map<string, string[]>();
  /** Messages that were going when this window opened (a reload, another window), by their run here. */
  const adopted = new Set<string>();
  const you = () => session.getState().you;
  const patch = (id: string, p: Partial<Run>) => store.getState().patch(id, p);
  const plannedOf = (id: string) => store.getState().runs.find((r) => r.id === id)?.planned?.screens;

  /** The server is busy with something this window didn't send (an undo, another window): asked again in a second. */
  let busy = false;
  const pump = () => {
    if (disposed || busy) return;
    const { runs } = store.getState();
    // A run waiting on the designer (RN-6, RN-7) lets the next one start.
    const working = runs.filter((r) => going.has(r.id) && !["waiting", "conflict"].includes(r.state));
    /** The runs that hold their chat's next message back: the ones working, and the queued ones that can't start yet. */
    const ahead = [...working];
    let appTaken = working.some((r) => !inCopy.has(r.id));
    for (const r of runs) {
      const p = pending.get(r.id);
      if (r.state !== "queued" || !p) continue;
      const canCopy = !!r.chat && !p.x3 && !p.prototype && !p.fromHeldStep;
      // A chat not known yet may be the same one.
      const waits = ahead.some((a) => !a.chat || !r.chat || a.chat === r.chat);
      ahead.push(r);
      if (waits) continue;
      if (!appTaken && !(p.background && canCopy)) {
        appTaken = true;
        void start(r);
      } else if (canCopy && inCopy.size < MAX_BESIDE) {
        inCopy.add(r.id);
        void start(r);
      }
    }
  };

  const start = async (run: Run) => {
    let p = pending.get(run.id);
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
      failKind: undefined,
      failReason: undefined,
      stopping: undefined,
      // V3-09 RN-3: the run's four steps (plan, edit, check, land); it starts planning.
      step: 1,
      parts: RUN_STEPS,
    });
    if (p.aim) {
      const { aim, target: _t, ...rest } = p;
      p = { ...rest, ...(await aim) };
      pending.set(run.id, p);
      if (p.selection) patch(run.id, { src: p.selection.src, scope: "screen", ...(p.route ? { route: p.route } : {}) });
    }
    const agent = session.getState().facts.agent ?? undefined;
    if (agent) patch(run.id, { agent: agentProduct(agent) });
    let approval = null as Approval | null;
    let triedFix = false;
    /** The daemon's id for this run when its failed step was held back (RN-10 Fix it starts from it). */
    let heldJob: string | undefined;
    /** The edit said `done` or `error`: nothing more goes Landing. */
    let settled = false;
    const oneFix = asksOneFix(draftFile(), p);
    // SR-6 (#1386): a run may add pages; the routes before it are what its new pages are told apart from.
    const routesAsked = routesNow(api);
    const routesBefore = await routesAsked;
    /** The History step the change landed as. */
    let stepN: number | undefined;
    if (p.mode)
      patch(run.id, {
        leash: { ask: "Ask before edits", visual: "Visual only", auto: "Auto" }[p.mode],
      });
    try {
      const chat = run.chat ?? (await chats?.forNext());
      if (chat) patch(run.id, { chat });
      // One of another chat may have waited to know this one's.
      if (chat && !run.chat) pump();
      // ⌘. between the card going running and the edit being posted: the server has no edit to cancel yet, so the
      // stop is honoured here and nothing is sent (a stop lost in that window used to land the run).
      if (stopping.has(run.id)) throw Object.assign(new Error("Stopped"), { reason: "cancelled" });
      // #1270: ×3 with nothing selected asks for three open options, each planning its own screens and files.
      if (p.x3 && (p.selection || p.target)) {
        await makeOptions({ ...run, ...(chat ? { chat } : {}) }, p);
        return;
      }
      if (p.prototype) {
        if (!api.newPrototype) throw new Error("Prototypes can't be made here.");
        const proto = prototypeOfChat(prototypes.getState().list, chat ?? null);
        const made = await api.newPrototype({
          prompt: withNotes(run.prompt, p.context),
          ...(chat ? { chat } : {}),
          // A chat that made a prototype keeps changing it.
          ...(proto ? { change: proto.slug } : {}),
          ...(p.route && !p.route.startsWith("/__inspa") ? { over: p.route } : {}),
          ...(p.images?.length ? { images: p.images } : {}),
          ...(p.marks?.length ? { marks: p.marks } : {}),
        });
        window.dispatchEvent(new CustomEvent(PROTOTYPE_MADE_EVENT, { detail: made satisfies PrototypeInfo }));
        patch(run.id, { state: "landed", endedAt: Date.now(), activity: undefined });
        store.getState().say(`${saidWords(run.prompt)} landed`);
        return;
      }
      await api.edit(
        {
          ...(chat ? { chat } : {}),
          prompt: withNotes(run.prompt, [p.clash, p.context].filter(Boolean).join("\n\n")),
          ...(p.replaces ? { replaces: p.replaces } : {}),
          ...(p.selection ? { selection: p.selection } : {}),
          // #1134: an open run is sent open every time (Retry and Resume too): the agent plans afresh.
          ...(p.target ? { target: p.target } : {}),
          ...(p.route ? { route: p.route } : {}),
          ...(p.screen ? { screen: p.screen } : {}),
          ...(p.view ? { view: p.view } : {}),
          ...(p.images?.length ? { images: p.images } : {}),
          ...(p.marks?.length ? { marks: p.marks } : {}),
          // RN-10: on a draft file the server sends a broken step back to the agent once before the failure card.
          ...(oneFix ? { oneFix: true } : {}),
          ...(inCopy.has(run.id) ? { background: true } : {}),
          ...(p.fromHeldStep ? { fromHeldStep: p.fromHeldStep } : {}),
          // CM-3e (#1019): the leash rides with the request, so two runs in flight each keep their own.
          ...(p.mode ? { mode: p.mode } : {}),
          ...(p.reach ? { reach: p.reach } : {}),
          ...(p.review ? { review: p.review } : {}),
          ...(p.replaces ? { replaces: p.replaces } : {}),
        },
        {
          onEvent: (e) => {
            if (e.type === "thread") {
              const { id, chat: at } = e as { id?: string; chat?: string };
              patch(run.id, { ...(id ? { message: id } : {}), ...(at ? { chat: at } : {}) });
              // The design's first change made its chat: the new chat that is open is that one now.
              if (at && !chat) {
                const from = sentFrom.get(run.id) ?? 0;
                for (const q of store.getState().runs) {
                  if (q.state !== "queued" || q.chat) continue;
                  if ((sentFrom.get(q.id) ?? 0) === from) patch(q.id, { chat: at });
                  else chatOf(q.id);
                }
                chats?.joined(at, from);
                pump();
              }
            }
            // V3-09 RN-3: the step segments and the agent tag's "step n of m" follow the edit's events, never back.
            const cur = store.getState().runs.find((x) => x.id === run.id)?.step;
            const step = stepAfter(cur, e);
            if (step !== cur) patch(run.id, { step });
            // RN-10: the failure the step was held back with; `triedFix` says the agent already tried its one fix.
            if (e.type === "error") {
              const { agentErrorKind, reason } = e as { agentErrorKind?: string; reason?: string };
              patch(run.id, { ...(agentErrorKind ? { failKind: agentErrorKind } : {}), ...(reason ? { failReason: reason } : {}) });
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
            // The request was about a drawing: the canvas puts the new one beside it.
            const drawn = e.type === "drawing" ? DrawingAnswerSchema.safeParse((e as { drawing?: unknown }).drawing) : null;
            if (drawn?.success) announceDrawing(run.prompt, drawn.data);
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
              store.getState().say(`${saidWords(run.prompt)} needs you`);
            }
            if (e.type === "merge" && e.runId && e.merge) {
              serverIds.set(run.id, e.runId);
              patch(run.id, { state: "conflict", merge: e.merge });
              store.getState().say(`${saidWords(run.prompt)} needs you`);
            }
            if (e.type === "files-changed" && e.files?.length)
              patch(run.id, {
                changed: e.files.filter((f) => typeof f === "string"),
              });
            if (e.type === "files-changed" && e.files?.length === 1) patch(run.id, { file: e.files[0]!.split("/").pop()! });
            // RN-11 / RN-12: the check pass the step lands with, when the server ran it (#444); a malformed one is dropped.
            if (e.type === "done") {
              stepN = e.step;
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
        store.getState().say(`${saidWords(run.prompt)} needs you`);
      } else {
        patch(run.id, {
          state: "landed",
          endedAt: Date.now(),
          activity: undefined,
          // RN-6: a run that lands went on past its question, so the question was answered.
          question: undefined,
          ...(stepN ? { stepN } : {}),
        });
        store.getState().say(`${saidWords(run.prompt)} landed`);
        if (routesBefore) void announceAddedRoutes(api, routesBefore, plannedOf(run.id));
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
          stopping: undefined,
          activity: undefined,
          question: undefined,
          needsError: undefined,
        });
      } else if (reason === "busy") {
        // It waits its turn, as behind a message of this window.
        pending.set(run.id, p);
        patch(run.id, { state: "queued", activity: undefined });
        busy = true;
        setTimeout(() => {
          busy = false;
          pump();
        }, 1000);
      } else if (reason === "other-design" && !p.moved) {
        // Sent while the project was still opening, from a chat of the user's folder: it goes to the design's own.
        const { chat } = store.getState().runs.find((r) => r.id === run.id) ?? {};
        if (chat) chats?.gone(chat);
        pending.set(run.id, { ...p, moved: true });
        patch(run.id, { chat: undefined });
        again.add(run.id);
      } else if (reason === STALE_SOURCE && p.route && p.selection) {
        // The place can't be proved (the page isn't running yet, or its file changed since it was picked): the agent is
        // told the page and what was picked, and finds the place itself.
        const { selection, screen, ...rest } = pending.get(run.id) ?? p;
        const picked = !screen && selection ? `Picked: ${selection.label} (${selection.src.split("#")[0]})` : undefined;
        pending.set(run.id, {
          ...rest,
          ...(picked ? { context: [rest.context, picked].filter(Boolean).join("\n") } : {}),
          target: { kind: "open", visible: [p.route], focus: p.route },
        });
        again.add(run.id);
      } else {
        // RN-10: the error, the agent's one-line fix when it couldn't run, and what it changed before it stopped.
        const { hint, files } = err as { hint?: unknown; files?: unknown };
        // A held step's files are already back: the session is on the last good step, nothing is left over.
        const changed = Array.isArray(files) && !heldJob ? files.filter((f): f is string => typeof f === "string") : [];
        if (heldJob) heldSteps.set(run.id, heldJob);
        // The chat is gone, or of another design: trying again goes to the one that is open.
        if (reason === "no-chat" || reason === "other-design") patch(run.id, { chat: undefined });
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
        store.getState().say(`${saidWords(run.prompt)} failed`);
        if (typeof hint === "string" && hint.startsWith("You are signed out of ")) askToSignIn();
      }
    } finally {
      stopping.delete(run.id);
      serverIds.delete(run.id);
      going.delete(run.id);
      inCopy.delete(run.id);
      if (again.delete(run.id)) requeue(run.id);
      pump();
    }
  };

  /** The sets of options by run, for Combine. */
  const sets = new Map<string, VariantInfo[]>();
  /** Draws a run's versions on the canvas (only one set is live at a time: it replaces the one drawn before) and returns the card's items. */
  const showOptions = (runId: string, set: VariantInfo[], route: string | undefined, open = false): RunOption[] => {
    sets.set(runId, set);
    for (const old of store.getState().runs) if (old.id !== runId && old.options && !old.options.picked) store.getState().remove(old.id);
    const items: RunOption[] = set.map((v, i) => ({
      id: v.id,
      letter: (v.letter ?? String.fromCharCode(97 + i)).toUpperCase(),
      frameId: `option-${v.id}`,
      ...(nameOf(v) ? { headline: nameOf(v)! } : {}),
      ...(v.findings?.length ? { findings: v.findings.length } : {}),
      ...(v.changedFiles?.length ? { files: v.changedFiles.length } : {}),
      ...(v.state === "failed" ? { failed: v.error ?? "it failed" } : {}),
      ...metricsOf((v as { metrics?: unknown }).metrics),
    }));
    if (!doc) return items;
    const frames = doc.getState().frames;
    // An open run about one page is that page's versions; one over several pages shows each version on all of them.
    const planned = [...new Set(set.flatMap((v) => v.openPlan?.screens ?? []))];
    const at = route ?? (planned.length === 1 && planned[0] !== "*" ? planned[0] : undefined);
    // A page with no screen of its own (a link or a redirect led to it) is drawn at the first screen's size.
    const own = frames.filter(isAppScreen).find((f) => f.route === at);
    const first = frames.find(isAppScreen);
    const orig = own ?? (at && first ? { ...first, route: at, src: null } : undefined);
    if (orig) patch(runId, { route: orig.route });
    const placed = orig ? versionFrames(frames, orig, set, items) : open ? openOptionFrames(frames, set, items) : [];
    const had = new Set(frames.map((f) => f.id));
    // A version that was deleted stays gone when the set is drawn again (a reload, a mix).
    const deleted = dropped(store.getState().runs.find((r) => r.id === runId)?.message);
    const gone = items.filter((i) => deleted.includes(i.letter)).flatMap((i) => i.frameIds ?? [i.frameId]);
    doc.getState().mirror({ frames: [...frames.filter((f) => !f.id.startsWith("option-")), ...placed.filter((f) => !gone.includes(f.id))] });
    arriveOptions(placed.filter((f) => !had.has(f.id)).map((f) => f.id));
    return items.filter((i) => !deleted.includes(i.letter));
  };

  const clearOptions = () => {
    const d = doc?.getState();
    d?.mirror({ frames: d.frames.filter((f) => !f.id.startsWith("option-")) });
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
    patch(run.id, { activity: "Making three versions at once. This takes a few minutes", asksVersions: true });
    const set = await variants.create({
      ...(criteria.length ? { criteria } : {}),
      prompt: withNotes(run.prompt, p.context),
      ...(p.selection ? { selection: p.selection } : { target: p.target! }),
      n: 3,
      ...(run.chat ? { chat: run.chat } : {}),
      ...(p.route ? { route: p.route } : {}),
      // CM-3e (#1019): the set keeps the run's leash; the pick is held by its rules, not the project's.
      ...(p.mode ? { mode: p.mode } : {}),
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
    store.getState().say(`${saidWords(run.prompt)} needs you: ${items.length} versions ready`);
  };

  /** Finds the chat of a waiting run that was sent from a new one. */
  const chatOf = (id: string) => {
    chats?.forNext().then(
      (chat) => {
        if (!chat) return;
        patch(id, { chat });
        pump();
      },
      () => undefined, // Asked again when it starts.
    );
  };

  const queue = ({ prompt, ...rest }: PromptDetail & Pick<Pending, "isFix" | "fromHeldStep" | "replaces">): string => {
    const { selection } = rest;
    // #1134: an open run is about no one element or screen until its plan names them.
    const where = selection ? { src: selection.src, scope: selection.tag ? ("element" as const) : ("screen" as const) } : {};
    const id = `run-${Date.now().toString(36)}-${++seq}`;
    const background = !!rest.background && !rest.x3 && !rest.prototype && !!chats;
    const me = you();
    const { pick, said } = reach.getState();
    const known = rest.reach ?? (said || undefined);
    pending.set(id, {
      ...rest,
      background,
      pick,
      ...(known ? { reach: known } : {}),
      ...(!rest.reach && said === "here" ? { context: [ONLY_THIS_PLACE, rest.context].filter(Boolean).join("\n\n") } : {}),
    });
    const card: Run = {
      id,
      prompt,
      state: "queued",
      by: me?.id ?? SOLO,
      ...(me?.name ? { byName: me.name } : {}),
      ...where,
      ...(rest.route ? { route: rest.route } : {}),
      ...(rest.review ? { review: rest.review } : {}),
      ...aboutOf(rest),
      at: Date.now(),
    };
    const { openId } = chats?.store.getState() ?? {};
    if (background) {
      const add = (chat?: string) => {
        store.getState().add({ ...card, ...(chat ? { chat } : {}) });
        pump();
      };
      chats.fresh().then(add, () => add(openId ?? undefined));
      return id;
    }
    if (chats && !openId) sentFrom.set(id, chats.sentNew());
    store.getState().add({ ...card, ...(openId ? { chat: openId } : {}) });
    pump();
    // One that waits its turn goes to the chat it was sent from, whichever is open when it starts.
    const waiting = store.getState().runs.find((r) => r.id === id);
    if (waiting?.state === "queued" && !waiting.chat) chatOf(id);
    return id;
  };

  const requeue = (id: string) => {
    const r = store.getState().runs.find((x) => x.id === id);
    const p = pending.get(id);
    if (!r || !p) return;
    // It takes the place of the message it runs again (versions and prototypes are asked for anew beside it).
    const replaces = p.x3 || p.prototype ? undefined : (r.message ?? p.replaces);
    pending.set(id, { ...p, replaces });
    // Back of the queue, as a fresh card in the same place in the list.
    store.getState().remove(id);
    store.getState().add({
      ...r,
      state: "queued",
      replaces,
      stopping: undefined,
      message: undefined,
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
        patch(id, { stopping: true });
        // Only by the run's own name. `/api/edit/cancel` without one stops the server's newest edit, which with many
        // runs (lanes, #556) can be someone else's. A run not named yet is cancelled when its edit is named; ×3 and
        // planning have no edit to cancel and end Stopped when their answer comes.
        const named = serverIds.get(id);
        if (named) void api.cancelEdit?.(named).catch(() => undefined);
        else if (store.getState().runs.find((x) => x.id === id)?.asksVersions) void variants.cancel?.().catch(() => undefined);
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
    cancel: (id) => {
      const r = store.getState().runs.find((x) => x.id === id);
      if (r?.state !== "queued") return;
      store.getState().remove(id);
      pending.delete(id);
    },
    resume: requeue,
    // A card for a prompt the composer refused has no pending entry: the composer sends that prompt again.
    retry: (id) => {
      if (dataRuns.has(id)) return retryData(id);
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
      const { fromHeldStep: _h, replaces: _r, ...rest } = p;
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
    // Mix: the chosen versions' changes as one more version.
    combine: (id, optionIds) => {
      const r = store.getState().runs.find((x) => x.id === id);
      const o = r?.options;
      const set = sets.get(id);
      if (!r || !o || o.picked || o.busy || !set || optionIds.length < 2) return;
      patch(id, { options: { ...o, busy: true, error: undefined } });
      const picks = optionIds.map((oid) => ({
        id: oid,
        hunks: optionHunks(set.find((v) => v.id === oid) ?? {}).map((h) => h.key),
      }));
      variants.combine!(picks).then(
        (res) => {
          const items = showOptions(id, res.variants, r.route, pending.get(id)?.target?.kind === "open");
          patch(id, {
            options: {
              items,
              busy: false,
              ...(o.criteria ? { criteria: o.criteria } : {}),
            },
          });
          store.getState().say(`${saidWords(r.prompt)}: mixed version ready`);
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
    // Keep it as it is: the versions leave the canvas, and a reload doesn't bring them back.
    keep: (id) => {
      const r = store.getState().runs.find((x) => x.id === id);
      if (!r?.options || r.options.busy) return;
      const settled = keepOptions(r);
      if (!settled.options) return;
      clearOptions();
      patch(id, settled);
      try {
        if (r.message) localStorage.setItem(CLOSED_KEY, r.message);
      } catch {
        // Blocked storage: a reload offers them again.
      }
      store.getState().say(`${saidWords(r.prompt)}: kept as it is`);
    },
    drop: (id, optionId) => {
      const r = store.getState().runs.find((x) => x.id === id);
      const o = r?.options;
      const gone = o?.items.find((i) => i.id === optionId);
      if (!r || !o || !gone || o.busy) return;
      const put = (items: RunOption[], frames: ReturnType<DocStore["getState"]>["frames"], letters: string[]) => {
        doc?.getState().mirror({ frames });
        patch(id, { options: { ...o, items } });
        setDropped(r.message, letters);
      };
      const frames = doc?.getState().frames ?? [];
      const ids = gone.frameIds ?? [gone.frameId];
      const left = o.items.filter((i) => i !== gone);
      const undone = () => {
        const now = doc?.getState().frames ?? [];
        // Picked, kept or replaced meanwhile: there is no set to go back to.
        const run = store.getState().runs.find((x) => x.id === id);
        if (!run?.options || run.options.picked || (left.length > 0 && run.options.kept)) return;
        if (!left.length) {
          patch(id, { state: r.state, endedAt: r.endedAt });
          try {
            localStorage.removeItem(CLOSED_KEY);
          } catch {
            // It was never written.
          }
        }
        const items = left.length ? [...run.options.items, gone].sort((a, b) => a.letter.localeCompare(b.letter)) : o.items;
        put(
          items,
          [...now, ...frames.filter((f) => ids.includes(f.id) && !now.some((x) => x.id === f.id))],
          dropped(r.message).filter((l) => l !== gone.letter),
        );
      };
      if (left.length)
        put(
          left,
          frames.filter((f) => !ids.includes(f.id)),
          [...dropped(r.message), gone.letter],
        );
      else commands.keep?.(id);
      toast(`Deleted version ${gone.letter.charCodeAt(0) - 64}`, { undo: undone });
    },
    // RN-8: Pick makes the option the session's step; the other frames stay as drafts, marked Rejected.
    pick: (id, optionId) => {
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
          ...(r.route ? { route: r.route } : {}),
          ...(p?.reach === "all" ? { reach: "all" } : {}),
          // RN-11 / RN-8: the step's before / after are shot at the run frame's size (and forced theme), as an edit's are.
          ...pickView(p?.view),
          keepRejected: true,
          ...(o.criteria?.length ? { criteria: o.criteria } : {}),
          ...(winner
            ? {
                votes: [{ letter: winner.letter }],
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
            const orig = doc?.getState().frames.find((f) => f.route && f.route === r.route && !f.id.startsWith("option-"));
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
            clearOptions();
            window.dispatchEvent(new Event("inspa:drafts-changed"));
            if (held) {
              // #848: held by the house rules; the files are as they were until Allow.
              patch(id, {
                needs: held,
                needsError: undefined,
                options: { ...o, picked: optionId, busy: false },
              });
              store.getState().say(`${saidWords(r.prompt)} needs you`);
              return;
            }
            patch(id, {
              state: "landed",
              endedAt: Date.now(),
              options: { ...o, picked: optionId, busy: false },
            });
            store.getState().say(`${saidWords(r.prompt)} landed`);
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
      const routes = routesNow(api);
      const approved = r.needs.id;
      void routes
        .then(() => held.approve(approved))
        .then(
          () => {
            void routes.then((before) => before && announceAddedRoutes(api, before, plannedOf(id)));
            store.getState().say(`${saidWords(prompt)} landed`);
            const p = pending.get(id);
            if (p) remember(p, r.needs?.shared ?? [], "all");
            // A step held before this window opened: its chat's saved message says how it went.
            if (!r.message && id.startsWith("held-")) return store.getState().remove(id);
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
          },
          (err) => patch(id, { needsError: heldErrorText(err) }),
        );
    },
    onlyHere: (id) => {
      const r = store.getState().runs.find((x) => x.id === id);
      const p = pending.get(id);
      if (!r?.needs || !p) return;
      const shared = r.needs.shared ?? [];
      held.reject(r.needs.id).then(
        () => {
          remember(p, shared, "here");
          store.getState().remove(id);
          pending.delete(id);
          const { replaces: _r, ...rest } = p;
          queue({
            ...rest,
            prompt: r.prompt,
            reach: "here",
            ...(r.message ? { replaces: r.message } : {}),
            context: [hereNote(shared), p.context].filter(Boolean).join("\n\n"),
          });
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
          store.getState().say(`${saidWords(prompt)} skipped`);
        },
        (err) => patch(id, { needsError: heldErrorText(err) }),
      );
    },
    lookOnly: (id) => {
      const r = store.getState().runs.find((x) => x.id === id);
      const p = pending.get(id);
      if (!r?.needs || !p) return;
      held.reject(r.needs.id).then(
        () => {
          store.getState().remove(id);
          pending.delete(id);
          queue({ ...p, prompt: r.prompt, context: ["Only change how it looks. Leave how it works as it is.", p.context].filter(Boolean).join("\n\n") });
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
            store.getState().say(`${saidWords(r.prompt)}: step undone`);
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
            store.getState().say(`${saidWords(r.prompt)} undone`);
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
          store.getState().say(`${saidWords(r.prompt)} undone`);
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

  /**
   * The saved messages of the open chat, matched to this window's runs. One that was going, or whose versions still
   * wait, when this window opened gets a run here, so Stop, an answer and Keep this work after a reload.
   */
  const sync = async (chat: string, messages: readonly ChatMessage[]) => {
    const runs = () => store.getState().runs;
    const asking = (m: ChatMessage): Pick<Run, "question" | "state"> => {
      const q = m.questions?.find((x) => x.answer === undefined);
      return q ? { question: { ...q, id: q.questionId }, state: "waiting" } : { question: undefined, state: "running" };
    };
    // The run's name, where its request doesn't say it as it goes (a prototype). Stop may have been pressed before that.
    const named = (run: Run, m: ChatMessage) => {
      if (!m.runId || m.status !== "running" || !going.has(run.id) || serverIds.has(run.id)) return;
      serverIds.set(run.id, m.runId);
      if (stopping.has(run.id)) void api.cancelEdit?.(m.runId).catch(() => undefined);
    };
    for (const m of messages) {
      const run = runs().find((r) => r.message === m.id);
      // Stopped, or didn't work, before this window opened: it can still be run again.
      const ended = m === messages.at(-1) && (m.status === "error" || m.status === "stopped") && !m.approval && !m.added;
      if (run) {
        named(run, m);
        if (!adopted.has(run.id) || run.options) continue;
        if (m.status === "running") {
          const now = asking(m);
          if (now.question?.id !== run.question?.id) patch(run.id, now);
          continue;
        }
        adopted.delete(run.id);
        going.delete(run.id);
        serverIds.delete(run.id);
        store.getState().remove(run.id);
        if (m.approval && !m.approval.decision) loadHeld();
        pump();
        if (!ended && !m.options?.length) continue;
      }
      const held = m.approval && runs().find((r) => r.needs?.id === m.approval!.id);
      if (held) {
        patch(held.id, { message: m.id, chat, ...(m.route ? { route: m.route } : {}) });
        continue;
      }
      const said = saidWords(m.prompt);
      const started = Date.parse(m.startedAt);
      const mine = runs().find((r) => !r.message && r.state !== "queued" && !r.needs && r.at <= started + 1000 && saidWords(r.prompt) === said);
      if (mine) {
        named(mine, m);
        patch(mine.id, { message: m.id, chat });
        continue;
      }
      const card: Run = {
        id: `chat-${m.id}`,
        chat,
        message: m.id,
        prompt: said,
        by: SOLO,
        at: started,
        state: "running",
        ...(m.route ? { route: m.route } : {}),
      };
      // A run of this window that isn't named yet could be this message: wait for the next read.
      if (m.status === "running" && (m.runId || m.options) && ![...going].some((id) => !runs().find((r) => r.id === id)?.message)) {
        adopted.add(card.id);
        going.add(card.id);
        if (m.runId) serverIds.set(card.id, m.runId);
        store.getState().add({
          ...card,
          src: m.selection.src,
          ...(m.runId ? {} : { asksVersions: true, activity: "Making three versions at once. This takes a few minutes" }),
          ...asking(m),
        });
      }
      if (ended && !runs().some((r) => r.id === card.id || r.replaces === m.id)) {
        // An instruction Inspa wrote goes again whole; what you wrote, with its notes after it.
        const sent = m.prompt.replace(/^New screen: /, "");
        const own = sent.startsWith(said);
        const notes = own ? sent.slice(said.length).trim() : "";
        pending.set(card.id, { ...againOf(m), ...(notes ? { context: notes } : {}) });
        store.getState().add({
          ...card,
          ...(own ? {} : { prompt: m.prompt }),
          state: m.status === "error" ? "failed" : "stopped",
          ...(m.error ? { error: m.error } : {}),
          ...(m.files.length ? { left: m.files } : {}),
        });
      }
      if (m.options?.length && !m.kept && m.id !== closed() && m === messages.filter((x) => x.options).at(-1)) {
        const set = await variants.list().catch(() => []);
        const same =
          set.length >= m.options.length &&
          m.options.every((o, i) => o.letter.toUpperCase() === set[i]!.letter?.toUpperCase() && o.files.join() === (set[i]!.changedFiles ?? []).join());
        if (!same || runs().some((r) => r.message === m.id || r.options)) continue;
        store.getState().add(card);
        patch(card.id, { options: { items: showOptions(card.id, set, m.route, !m.route) } });
      }
    }
  };
  const unsub = store.subscribe((s, prev) => {
    if (s.runs !== prev.runs) chats?.poke();
  });
  const unsubChats = chats?.store.subscribe((s, prev) => {
    if (s.messages !== prev.messages && s.openId) void sync(s.openId, s.messages);
  });

  // RN-5: the steps the server already holds (sent before this tab opened, or from another tab) need you too. The
  // chat's message says which one each belongs to.
  const loadHeld = () =>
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
        // The chat may have been read first: its message takes the card now.
        const open = chats?.store.getState();
        if (open?.openId) void sync(open.openId, open.messages);
      })
      .catch(() => undefined);
  loadHeld();

  return {
    store,
    commands,
    send: queue,
    dispose: () => {
      disposed = true;
      unsub();
      unsubChats?.();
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

/**
 * A page's versions in one block under everything on the canvas, two in a row: the page as it is now, then each version.
 */
export function versionFrames(
  frames: readonly CanvasFrame[],
  orig: CanvasFrame & { route: string },
  set: readonly VariantInfo[],
  items: readonly RunOption[],
): Array<{ id: string; name: string; route: string; x: number; y: number; w: number; h: number; src: string | null }> {
  const bottom = Math.max(...frames.filter((f) => !f.id.startsWith("option-")).map((f) => f.y + f.h));
  const place = (k: number) => ({ x: orig.x + (k % 2) * (orig.w + 80), y: bottom + 160 + Math.floor(k / 2) * (orig.h + 120), w: orig.w, h: orig.h });
  const shown = items.map((it, i) => ({ it, v: set[i]! })).filter(({ it }) => !it.failed);
  return [
    { id: "option-now", name: "Now", route: orig.route, ...place(0), src: orig.src ?? null },
    ...shown.map(({ it, v }, k) => ({
      id: it.frameId,
      name: `Version ${it.letter.charCodeAt(0) - 64}`,
      route: orig.route,
      ...place(k + 1),
      src: new URL(orig.route, v.url.endsWith("/") ? v.url : `${v.url}/`).toString(),
    })),
  ];
}

/** OP-3: at most this many screens per option are drawn (each is a live frame, and ×3 makes three rows of them). */
export const OPEN_OPTION_SCREENS = 4;

type CanvasFrame = { id: string; route?: string; src?: string | null; draft?: unknown; stateOf?: unknown; x: number; y: number; w: number; h: number };

/**
 * A screen of the app on the canvas: an app route (`/…`), not a draft, an option, a take (`~`), a screen's spread or
 * pinned state, or a drafts frame (explore, proposal, building-block), whose `route` is a file (`inspa/drafts/…`).
 * #1803: a ×3 run's explore drafts on the canvas were taken for screens, so each open option was drawn 4 times, not 2.
 */
export const isAppScreen = (f: CanvasFrame): f is CanvasFrame & { route: string } =>
  !!f.route && f.route.startsWith("/") && !f.route.startsWith("//") && !f.draft && !f.stateOf && !f.id.startsWith("option-") && !f.id.includes("~");

/**
 * OP-3 (#1270): the frames of an open run's options. Each option shows on every screen its plan changed
 * (`openPlan.screens`, `*`: every screen; none: the first screen), one row per option under the canvas's screens, side by
 * side (the screens themselves can stand in a grid, two in a column), so nothing covers a screen. Sets `frameIds` on each item (the first is its `frameId`).
 */
export function openOptionFrames(
  frames: readonly CanvasFrame[],
  set: readonly VariantInfo[],
  items: RunOption[],
): Array<{ id: string; name: string; route: string; x: number; y: number; w: number; h: number; src: string }> {
  const screens = frames.filter(isAppScreen);
  if (!screens.length) return [];
  // Under everything already on the canvas (screens, their states, drafts), so an option row covers nothing.
  const bottom = Math.max(...frames.filter((f) => !f.id.startsWith("option-")).map((f) => f.y + f.h));
  const left = Math.min(...screens.map((f) => f.x));
  const rowH = Math.max(...screens.map((f) => f.h));
  const out: ReturnType<typeof openOptionFrames> = [];
  let row = 0;
  items.forEach((it, i) => {
    const v = set[i]!;
    const planned = v.openPlan?.screens ?? [];
    // A page the version itself added has no screen yet: it is drawn at the first one's size. A shared file (`*`) beside named pages is about those.
    const named = planned.filter((r) => /^\/[^\s,:*]*$/.test(r)).map((route) => screens.find((f) => f.route === route) ?? { ...screens[0]!, id: route, route });
    const on = named.length || !planned.includes("*") ? named : screens;
    const shown = (on.length ? on : screens.slice(0, 1)).slice(0, OPEN_OPTION_SCREENS);
    const ids = shown.map((f, k) => (k === 0 ? it.frameId : `${it.frameId}~${k}`));
    it.frameId = ids[0]!;
    if (ids.length > 1) it.frameIds = ids;
    if (it.failed) return;
    row += 1;
    const base = v.url.endsWith("/") ? v.url : `${v.url}/`;
    let x = left;
    shown.forEach((f, k) => {
      out.push({
        id: ids[k]!,
        name: `Version ${it.letter.charCodeAt(0) - 64}`,
        route: f.route,
        x,
        y: bottom + 120 + (rowH + 120) * (row - 1),
        w: f.w,
        h: f.h,
        src: new URL(f.route, base).toString(),
      });
      x += f.w + 80;
    });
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
  const [controller] = useState(() => {
    const chats = createHostChats(session);
    return { ...createRunsController(api, session, undefined, undefined, doc, undefined, draftFile, chats), chats };
  });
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
        ...(d.prototype ? { prototype: true } : {}),
        ...(d.background ? { background: true } : {}),
        ...(d.isFix ? { isFix: true } : {}),
        ...(d.review ? { review: d.review } : {}),
        ...(Array.isArray(d.images) && d.images.length ? { images: d.images } : {}),
        ...(Array.isArray(d.marks) && d.marks.length ? { marks: d.marks } : {}),
        ...withPromptView(d.view),
        ...(d.aim instanceof Promise ? { aim: d.aim } : {}),
      });
    };
    window.addEventListener(PROMPT_EVENT, on);
    return () => window.removeEventListener(PROMPT_EVENT, on);
  }, [controller]);
  // No dispose on unmount: StrictMode's double mount would leave the kept controller disposed. Its subscription is to
  // its own store, so both go together.
  return useMemo(() => ({ store: controller.store, commands: controller.commands, chats: controller.chats }), [controller]);
}
