/**
 * History and the session menu for the new editor (E07 SH-11, SH-12; E12 SF-10): the host side of Undo, Redo, scrub,
 * Fork, Rename and Reset to main, all over `POST /api/session/<action>` (the classic History's own calls). Each reads
 * the session again and mirrors it, so the island's step count follows at once; a refusal (a conflict, busy) is a toast.
 */
import { toast, type EditorCommands, type SessionStore } from "@inspa/editor";
import type { InspaApi } from "../api.js";
import { stepsOf } from "./EditorHost.js";

export function sessionCommands(
  api: InspaApi,
  store: SessionStore,
): Pick<EditorCommands, "undo" | "redo" | "gotoStep" | "revertSteps" | "forkSession" | "renameSession" | "resetToMain" | "startApp" | "restartApp"> {
  // Start / Restart app (SH-10) over /api/app/*: only a dev server inspa started itself; a 409 says so.
  const app = (path: "start" | "restart") => async () => {
    const was = store.getState().app;
    store.getState().mirror({ app: { state: "starting", url: was.url, since: Date.now() } });
    try {
      const res = await fetch(`/api/app/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      const body = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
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
  const act = async (
    action: Parameters<NonNullable<InspaApi["sessionAction"]>>[0],
    body?: Parameters<NonNullable<InspaApi["sessionAction"]>>[1],
    done?: string,
  ) => {
    try {
      const r = await api.sessionAction!(action, body);
      store.getState().mirror(stepsOf(r.session));
      if (done) toast(done);
    } catch (e) {
      toast(e instanceof Error && e.message ? e.message : "That didn't work");
    }
  };
  return {
    ...appCommands,
    undo: () => void act("undo"),
    redo: () => void act("redo"),
    gotoStep: (n) => void act("goto", { n }),
    // History's Revert this change / this turn (C11): one new step that undoes them, the later steps kept.
    revertSteps: async (ns) => {
      const r = await api.sessionAction!("revert", ns.length === 1 ? { n: ns[0] } : { steps: [...ns] });
      store.getState().mirror(stepsOf(r.session));
      toast(ns.length === 1 ? "Reverted the change" : `Reverted ${ns.length} changes`);
    },
    forkSession: () => void act("fork", {}, "Forked this session"),
    renameSession: () => {
      const name = window.prompt("Session name", store.getState().session ?? "")?.trim();
      if (name) void act("rename", { name }, "Renamed the session");
    },
    // Back to the session's start: every file, edits that never became a step included (goto 0 with `discard`). The steps
    // stay in History, and a copy of what was discarded is kept under .inspa/recovered.
    resetToMain: async () => {
      try {
        const r = await api.sessionAction!("goto", { n: 0, discard: true });
        store.getState().mirror(stepsOf(r.session));
        toast(
          r.files.length
            ? `Reset: ${r.files.length} file${r.files.length === 1 ? "" : "s"} back to the start. A copy is in ${r.recovered ?? ".inspa/recovered"}`
            : "Nothing to reset: the files are already at the start",
        );
      } catch (e) {
        toast(e instanceof Error && e.message ? e.message : "Couldn't reset");
      }
    },
  };
}

/** Switch session, History › compare, one change's Code view and skipped changes over `/api/session/list`, `/switch`, `/shots`, `/diff?step` and `/history`. */
export function sessionViewCommands(
  api: InspaApi,
  store: SessionStore,
): Pick<EditorCommands, "listSessions" | "switchSessionTo" | "loadStepShots" | "stepDiff" | "loadSkipped"> {
  return {
    ...(api.listSessions
      ? {
          listSessions: async () => (await api.listSessions!()).map((s) => ({ id: s.id, name: s.name, steps: s.steps, current: s.current })),
          switchSessionTo: (id: string) =>
            void api.sessionAction?.("switch", { id }).then(
              (r) => {
                store.getState().mirror(stepsOf(r.session));
                toast("Switched session");
              },
              (e) => toast(e instanceof Error && e.message ? e.message : "Couldn't switch"),
            ),
        }
      : {}),
    ...(api.sessionShots
      ? {
          loadStepShots: async (n: number) => {
            const r = await api.sessionShots!({ wait: false });
            const step = r.steps.find((s) => s.n === n);
            const before = step?.before?.page;
            const after = step?.after?.page;
            const why = step?.pending ? "Still taking the picture" : (step?.after?.skipped ?? step?.before?.skipped ?? r.fix);
            return { ...(before ? { before } : {}), ...(after ? { after } : {}), ...(why ? { why } : {}) };
          },
        }
      : {}),
    ...(api.sessionDiff
      ? {
          // History › one change opened › Code: what that one step changed (`GET /api/session/diff?step=n`).
          stepDiff: async (n: number) =>
            (await api.sessionDiff!({ step: n }))
              .filter((d) => d.diff)
              .map((d) => `# ${d.file}\n${d.diff}`)
              .join("\n"),
        }
      : {}),
    // History › a skipped behaviour change, "not made" with Run it now (#879's `GET /api/session/history`).
    ...(api.sessionSkipped ? { loadSkipped: () => api.sessionSkipped!() } : {}),
  };
}
