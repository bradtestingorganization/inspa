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
  createRunsStore,
  fixPrompt,
  parseApproval,
  SOLO,
  type Approval,
  type Run,
  type RunsCommands,
  type RunsHost,
  type RunsStore,
  type SessionStore,
} from "@inspa/editor";
import { StepCheckSchema } from "@inspa/protocol";
import { useEffect, useMemo, useState } from "react";
import type { EditRequest, EditStreamEvent, InspaApi } from "../api.js";

/** The window event a prompt arrives on until the composer sends it (#609). */
export const PROMPT_EVENT = "inspa:prompt";

export interface PromptDetail {
  prompt: string;
  selection: EditRequest["selection"];
  /** What the agent reads after the prompt but the card doesn't show (the composer's screen and mentions, #609). */
  context?: string;
  /** The app route the prompt was made on (#264): the step records it and is shot there. */
  route?: string;
}

/** What the queue needs to send a run again (Resume, Retry). */
type Pending = Omit<PromptDetail, "prompt">;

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
    const res = await fetchImpl(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }) });
    if (res.ok) return;
    const body = (await res.json().catch(() => ({}))) as { error?: unknown; reason?: unknown };
    throw new HeldRunError(typeof body.error === "string" ? body.error : `${res.status}`, typeof body.reason === "string" ? body.reason : undefined);
  };
  const list = async () => {
    const res = await fetchImpl(`${base}/api/runs/held`);
    if (!res.ok) return [];
    const body = (await res.json().catch(() => ({}))) as { runs?: unknown };
    return Array.isArray(body.runs) ? body.runs : [];
  };
  return { approve: (id) => post("/api/runs/approve", id), reject: (id) => post("/api/runs/reject", id), list };
}

/** A refused Allow or Skip in the card's words; no git words. */
function heldErrorText(err: unknown): string {
  const reason = (err as { reason?: string }).reason;
  if (reason === "busy") return "Another run is going. Try again when it lands.";
  if (reason === "conflict") return "Its files changed since. Skip it and ask again.";
  if (reason === "not-found") return "This step is no longer held.";
  return (err as Error).message || "That didn't go through.";
}

export interface RunsController extends RunsHost {
  /** Queue a prompt as a new run; it starts when nothing else is running and the queue isn't paused. */
  send(detail: PromptDetail): string;
  dispose(): void;
}

let seq = 0;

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
): RunsController {
  const pending = new Map<string, Pending>();
  let current: string | null = null;
  let disposed = false;
  const stopping = new Set<string>();

  const you = () => session.getState().you;
  const patch = (id: string, p: Partial<Run>) => store.getState().patch(id, p);

  const pump = () => {
    if (disposed || current || store.getState().paused) return;
    const next = store.getState().runs.find((r) => r.state === "queued");
    if (next) void start(next);
  };

  const start = async (run: Run) => {
    const p = pending.get(run.id);
    if (!p) return;
    current = run.id;
    patch(run.id, { state: "running", error: undefined, activity: undefined, check: undefined, at: Date.now(), endedAt: undefined });
    const agent = session.getState().facts.agent ?? undefined;
    if (agent) patch(run.id, { agent });
    let approval = null as Approval | null;
    try {
      await api.edit(
        { prompt: p.context ? `${run.prompt}\n\n${p.context}` : run.prompt, selection: p.selection, ...(p.route ? { route: p.route } : {}) },
        {
          onEvent: (e) => {
            const a = activityOf(e);
            if (a) patch(run.id, { activity: a });
            if (e.type === "files-changed" && e.files?.length === 1) patch(run.id, { file: e.files[0]!.split("/").pop()! });
            // RN-11 / RN-12: the check pass the step lands with, when the server ran it (#444); a malformed one is dropped.
            if (e.type === "done") {
              const check = StepCheckSchema.safeParse((e as { check?: unknown }).check);
              if (check.success) patch(run.id, { check: check.data });
              approval = parseApproval((e as { needsApproval?: unknown }).needsApproval);
              // The held record names no files or summary today; the `done` it rides on does (what would change).
              if (approval && !approval.files && e.files?.length) approval.files = e.files.filter((f) => typeof f === "string");
              if (approval && !approval.summary && typeof e.summary === "string" && e.summary.trim()) approval.summary = e.summary;
            }
          },
        },
      );
      if (approval) {
        // RN-5: held by the house rules; the files are as they were until it is allowed. The queue goes on meanwhile.
        patch(run.id, { needs: approval, needsError: undefined, activity: undefined });
        store.getState().say(`${run.prompt} needs you`);
      } else {
        patch(run.id, { state: "landed", endedAt: Date.now(), activity: undefined });
        store.getState().say(`${run.prompt} landed`);
      }
    } catch (err) {
      const reason = (err as { reason?: string }).reason;
      if (reason === "cancelled" || stopping.has(run.id)) {
        patch(run.id, { state: "stopped", endedAt: Date.now(), activity: undefined });
      } else {
        // RN-10: the error, the agent's one-line fix when it couldn't run, and what it changed before it stopped.
        const { hint, files } = err as { hint?: unknown; files?: unknown };
        const left = Array.isArray(files) ? files.filter((f): f is string => typeof f === "string") : [];
        patch(run.id, {
          state: "failed",
          endedAt: Date.now(),
          activity: undefined,
          error: (err as Error).message || "The edit failed",
          hint: typeof hint === "string" && hint.trim() ? hint : undefined,
          left: left.length ? left : undefined,
        });
        store.getState().say(`${run.prompt} failed`);
      }
    } finally {
      stopping.delete(run.id);
      current = null;
      pump();
    }
  };

  const queue = ({ prompt, ...rest }: PromptDetail): string => {
    const { selection } = rest;
    const id = `run-${Date.now().toString(36)}-${++seq}`;
    const me = you();
    pending.set(id, rest);
    store.getState().add({ id, prompt, state: "queued", by: me?.id ?? SOLO, ...(me?.name ? { byName: me.name } : {}), src: selection.src, at: Date.now() });
    pump();
    return id;
  };

  const requeue = (id: string) => {
    const r = store.getState().runs.find((x) => x.id === id);
    if (!r || !pending.has(id)) return;
    // Back of the queue, as a fresh card in the same place in the list.
    store.getState().remove(id);
    store.getState().add({ ...r, state: "queued", error: undefined, hint: undefined, left: undefined, endedAt: undefined, at: Date.now() });
    pump();
  };

  const commands: RunsCommands = {
    stop: (ids) => {
      for (const id of ids) {
        if (id !== current) continue;
        stopping.add(id);
        void api.cancelEdit?.().catch(() => undefined);
      }
    },
    cancel: (id) => {
      const r = store.getState().runs.find((x) => x.id === id);
      if (r?.state !== "queued") return;
      store.getState().remove(id);
      pending.delete(id);
    },
    resume: requeue,
    retry: requeue,
    // RN-10 Fix it: a new run on the same element, its prompt carrying the error; the failed card stays as it was.
    fix: (id) => {
      const r = store.getState().runs.find((x) => x.id === id);
      const p = pending.get(id);
      if (r?.state !== "failed" || !p) return;
      queue({ ...p, prompt: fixPrompt(r) });
    },
    approve: (id) => {
      const r = store.getState().runs.find((x) => x.id === id);
      if (!r?.needs) return;
      const prompt = r.prompt;
      held.approve(r.needs.id).then(
        () => {
          patch(id, { state: "landed", needs: undefined, needsError: undefined, endedAt: Date.now() });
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
    canRetry: (id) => pending.has(id),
    // No `undo` yet: `/api/undo` takes back the session's last change, not this run's, so a landed card's Undo is
    // drawn disabled until RN-10's "Undo the step" can name the step (#610, part 2).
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
        store
          .getState()
          .add({ id: `held-${approval.id}`, prompt: o.prompt, state: "running", by: SOLO, needs: approval, at: Number.isFinite(at) ? at : Date.now() });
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
    },
  };
}

/** The host's runs for `<Editor runs>`: one controller per mount, fed by {@link PROMPT_EVENT}. */
export function useHostRuns(api: InspaApi, session: SessionStore): RunsHost {
  const [controller] = useState(() => createRunsController(api, session));
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<unknown>).detail as Partial<PromptDetail> | null;
      if (!d || typeof d.prompt !== "string" || !d.prompt.trim() || !d.selection || typeof d.selection.src !== "string") return;
      controller.send({
        prompt: d.prompt.trim(),
        selection: d.selection,
        ...(typeof d.context === "string" && d.context ? { context: d.context } : {}),
        ...(typeof d.route === "string" && d.route.startsWith("/") ? { route: d.route } : {}),
      });
    };
    window.addEventListener(PROMPT_EVENT, on);
    return () => window.removeEventListener(PROMPT_EVENT, on);
  }, [controller]);
  // No dispose on unmount: StrictMode's double mount would leave the kept controller disposed. Its subscription is to
  // its own store, so both go together.
  return useMemo(() => ({ store: controller.store, commands: controller.commands }), [controller]);
}
