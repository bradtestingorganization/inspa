/**
 * History for the new editor: the host side of Undo, Redo and scrub, over `POST /api/session/<action>` (the classic History's own calls). Each reads
 * the session again and mirrors it, so the island's step count follows at once; a refusal (a conflict, busy) is a toast.
 */
import { START_IT_YOURSELF, toast, type EditorCommands, type SessionData, type SessionStore } from "@inspa/editor";
import { stepsTaken } from "@inspa/protocol";
import type { InspaApi } from "../api.js";
import { stepsOf } from "./EditorHost.js";
import { HISTORY_MOVED_EVENT } from "./hostPages.js";
import { afterEdits, codeChanged } from "./hostInspector.js";
import { shotsCache } from "./stepShots.js";

export function sessionCommands(
  api: InspaApi,
  store: SessionStore,
): Pick<EditorCommands, "undo" | "redo" | "gotoStep" | "revertSteps" | "startApp" | "restartApp"> {
  // Start / Restart app (SH-10) over /api/app/*: only a dev server inspa started itself; a 409 says so.
  const app = (path: "start" | "restart") => async () => {
    const was = store.getState().app;
    store.getState().mirror({ app: { state: "starting", url: was.url, since: Date.now() } });
    try {
      const res = await fetch(`/api/app/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      const body = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
      // 409: a dev server the person started themselves (#1432): say where to start it, not just that inspa can't.
      if (res.status === 409) throw new Error(`inspa didn't start this app · ${START_IT_YOURSELF}`);
      if (!res.ok) throw new Error(body.error ?? "The app didn't start");
      store.getState().mirror({ app: { state: "running", url: body.url ?? was.url, since: Date.now() } });
      toast(path === "start" ? "Started the app" : "Restarted the app");
    } catch (e) {
      store.getState().mirror({ app: was });
      toast(e instanceof Error ? e.message : "The app didn't start");
    }
  };
  const appCommands = { startApp: app("start"), restartApp: app("restart") };
  if (!api.sessionAction) return appCommands;
  /** Moves in the steps, and mirrors where the files are now. */
  const move = async (action: "undo" | "redo" | "goto", body?: { n: number }) => {
    const r = await api.sessionAction!(action, body);
    codeChanged();
    store.getState().mirror(stepsOf(r.session));
    // A step can change explore drafts (DX-9 Brought back, Picked instead; FR-19 Make it real): read them again.
    window.dispatchEvent(new Event("inspa:drafts-changed"));
    window.dispatchEvent(new Event(HISTORY_MOVED_EVENT));
    return r;
  };
  const act = async (action: "undo" | "redo", done: string, back?: () => void) => {
    try {
      await move(action);
      toast(done, back ? { action: { label: "Redo", run: back } } : {});
    } catch (e) {
      toast(e instanceof Error && e.message ? e.message : "That didn't work");
    }
  };
  /** After any edit still being saved; with nothing left to go back to, it says so and asks nothing of the server. */
  const step = (action: "undo" | "redo", done: string, back?: () => void) =>
    afterEdits(async () => {
      const left = (s: Pick<SessionData, "steps" | "cur">) => (action === "undo" ? stepsTaken(s.steps, s.cur).length > 0 : s.steps.some((x) => x.n > s.cur));
      if (!left(store.getState())) {
        const now = stepsOf((await api.getSession?.().catch(() => null)) ?? null);
        if (!left(now)) return void toast(`Nothing to ${action}`);
      }
      await act(action, done, back);
    });
  const redo = () => step("redo", "Brought the change back");
  return {
    ...appCommands,
    undo: () => step("undo", "Undid the last change", () => void redo()),
    redo,
    gotoStep: async (n) => {
      const was = store.getState().cur;
      return (await afterEdits(() => move("goto", { n }))).from ?? was;
    },
    // History's Revert this change / this turn (C11): one new step that undoes them, the later steps kept.
    // `quiet`: the caller shows its own toast (Restore to here, ⌘Z's "Undid …"), so there is one toast per action.
    revertSteps: async (ns, opts) => {
      const r = await afterEdits(async () => {
        const done = await api.sessionAction!("revert", ns.length === 1 ? { n: ns[0] } : { steps: [...ns] });
        codeChanged();
        return done;
      });
      store.getState().mirror(stepsOf(r.session));
      window.dispatchEvent(new Event(HISTORY_MOVED_EVENT));
      if (!opts?.quiet) toast(ns.length === 1 ? "Reverted the change" : `Reverted ${ns.length} changes`);
    },
  };
}

/** One shots cache per API, so the commands being built again (EditorHost's memo) keeps the list History already read. */
const shotsCaches = new WeakMap<InspaApi, ReturnType<typeof shotsCache>>();
function shotsOf(api: InspaApi): ReturnType<typeof shotsCache> {
  let cache = shotsCaches.get(api);
  if (!cache) {
    cache = shotsCache(() => api.sessionShots!({ wait: false }));
    shotsCaches.set(api, cache);
  }
  return cache;
}

/**
 * What changes when the session can have new shots: a new step (its count, the last one's number and time) or a move
 * (Undo, Redo, a goto: `cur`). Undo then a new edit can leave the count and the last number as they were, so its time
 * is part of it too.
 */
export function shotsKey(store: SessionStore): string {
  const { steps, cur, session } = store.getState();
  const last = steps[steps.length - 1];
  return `${session ?? ""}|${steps.length}|${last?.n ?? 0}|${last?.at ?? ""}|${cur}`;
}

/** The pictures of the pages as they were after a step, over `/api/session/shots`. */
export function sessionViewCommands(api: InspaApi, store: SessionStore): Pick<EditorCommands, "loadStepShots"> {
  return {
    ...(api.sessionShots
      ? {
          // History › before and after (C11): the screen, the element close-up pair, and why there is none (#1369).
          // One list for every card (#1477), asked for again when the steps change or a step is still being shot.
          loadStepShots: (n: number) => shotsOf(api)(shotsKey(store), n),
        }
      : {}),
  };
}
