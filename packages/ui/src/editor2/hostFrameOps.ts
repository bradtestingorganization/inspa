/**
 * The frame menu's and state menu's remaining host half (E04 FR-7, FR-10, FR-11; classic canvasModel.ts, PinStateDialog):
 * Remove from canvas, Duplicate as draft, Check in Chrome, Compare with main, Spread states (and an alt-picked state as
 * its own frame), Pin the app's current state, and Start a draft on the empty canvas.
 *
 * Every write reads the layout fresh and saves it through `api.saveWorkspace`, one after another; the doc store is
 * then re-fed from the saved layout (the frames, their facts and the flow arrows), so the row of states, the new draft
 * or the removed frame shows as the file says it. A failed read or save leaves everything as it was.
 */
import { chromeCheckFor, openCompare, type DocStore, type EditorCommands, type FrameCommands, type FramesProp, type SessionStore } from "@inspa/editor";
import { useMemo, useRef } from "react";
import type { InspaApi } from "../api.js";
import { MAX_SCREEN_STATES, pinState, removeScreen, setScreenStates, type Screen, type WorkspaceDoc } from "../canvasModel.js";
import { addDraft, removeItem } from "../scratchModel.js";
import { captureState } from "../stateRecipe.js";
import { docOf, frameSrc } from "./EditorHost.js";
import { promptContext, screenSelection } from "./hostComposer.js";
import { PROMPT_EVENT, type PromptDetail } from "./hostRuns.js";
import { factsOf } from "./hostFrames.js";
import { frameIframe } from "./hostFrameMenu.js";
import { unshielded } from "./hostFrameStatus.js";
import { type Aside, asideOf, mergeAside, putBack } from "./spreadAside.js";

/** The screen a frame id stands for: a spread or pinned state frame is its screen's (`<screen>~state-x`, `~pin-p1`). */
export const screenOf = (id: string) => id.split("~")[0]!;

export function useHostFrameOps(
  frames: FramesProp,
  api: InspaApi,
  doc: DocStore,
  session: SessionStore,
  appUrl: () => Promise<string | null>,
  refresh: () => void,
): { frames: FramesProp; commands: Pick<EditorCommands, "startDraft"> } {
  const main = useRef<string | null>(null);
  // FR-7: the screens each Spread moved aside, by spread screen, so Collapse brings them back (this person's view only).
  const aside = useRef(new Map<string, Aside[]>());
  return useMemo(() => {
    const store = frames.store;
    if (!api.getWorkspace || !api.saveWorkspace) return { frames, commands: {} };
    let queue: Promise<unknown> = Promise.resolve();
    const save = (change: (ws: WorkspaceDoc) => WorkspaceDoc | null): Promise<boolean> => {
      const run = queue.then(async () => {
        try {
          const { workspace } = await api.getWorkspace!();
          const next = change(workspace);
          if (!next) return false;
          const saved = await api.saveWorkspace!(next);
          const d = docOf(saved, await appUrl(), main.current);
          doc.getState().mirror({ frames: d.frames, arrows: d.arrows, flows: d.flows });
          store.getState().mirror({ frames: { ...store.getState().frames, ...factsOf(saved) } });
          refresh();
          return true;
        } catch {
          return false;
        }
      });
      queue = run;
      return run;
    };
    const screen = (ws: WorkspaceDoc, id: string): Screen | undefined => ws.screens.find((s) => s.id === screenOf(id));
    const states = (id: string) =>
      store
        .getState()
        .frames[id]?.states.map((s) => s.id)
        .filter(Boolean) ?? [];

    let captured: { id: string; recipe: unknown; route: string } | null = null;
    const commands: FrameCommands = {
      remove: (id) =>
        void save((ws) =>
          ws.scratch?.some((d) => d.id === id) ? { ...ws, scratch: removeItem(ws.scratch, id) } : screen(ws, id) ? removeScreen(ws, id) : null,
        ),
      duplicateAsDraft: (id) =>
        void save((ws) => {
          const f = doc.getState().frames.find((x) => x.id === id);
          if (!f) return null;
          const { items } = addDraft(ws.scratch ?? [], { x: f.x + f.w + 80 + f.w / 2, y: f.y + f.h / 2 }, `${f.name} copy`);
          const added = items[items.length - 1]!;
          return { ...ws, scratch: items.map((d) => (d === added ? { ...d, w: f.w, h: f.h } : d)) };
        }),
      openInChrome: (id) => {
        const chrome = chromeCheckFor(window);
        const facts = store.getState().frames;
        const list = doc.getState().frames.map((f) => ({ ...f, theme: facts[f.id]?.theme === "system" ? null : (facts[f.id]?.theme ?? null) }));
        // No await before this call: Check in Chrome needs the click's own task.
        void chrome.getState().run(list, [id], session.getState().app.url);
      },
      // FR-11: a before and after slider inside the frame; main's copy of the page is the "before" side.
      compareWithMain: (id) => {
        const f = doc.getState().frames.find((x) => x.id === screenOf(id)) ?? doc.getState().frames.find((x) => x.id === id);
        if (!api.compareMain || !f) return;
        void api.compareMain(true).then(
          (info) => {
            main.current = info.url ?? null;
            const src = frameSrc(info.url ?? null, f.route);
            if (src) openCompare({ frameId: f.id, other: { src, label: "main" }, label: "Your version" });
          },
          () => undefined,
        );
      },
      // FR-8: "Fix it" starts a run on this frame's crash, with the error and the file it came from.
      fixError: (id) => {
        const f = doc.getState().frames.find((x) => x.id === id);
        const st = store.getState().frames[id]?.status;
        if (!f || st?.kind !== "crashed") return;
        const at = st.source ? `${st.source.file}:${st.source.line}` : "";
        const trace = st.stack ? "\n" + st.stack.split("\n").slice(0, 6).join("\n") : "";
        const crash = `${f.name} crashed: ${st.message}${trace}\nFix this error.`;
        // The card and its toasts carry a plain name; the error and its trace go to the agent only (FR-8: plain sentences,
        // no stack trace, in Simple). A fix run never tries another fix by itself (E11 RN-10): on a draft file the
        // frame's own one fix is this run.
        const detail: PromptDetail = {
          prompt: `Fix the problem on ${f.name}`,
          selection: screenSelection(at || f.route, f),
          context: `${crash}\n\n${promptContext(f, [])}`,
          route: f.route,
          mode: "visual",
          isFix: true,
        };
        window.dispatchEvent(new CustomEvent(PROMPT_EVENT, { detail }));
      },
      openFile: (id) => {
        const src = store.getState().frames[id]?.status;
        if (src?.kind !== "crashed" || !src.source) return;
        const at = src.source;
        void fetch("/api/config")
          .then((r) => r.json() as Promise<{ root?: string }>)
          .then(
            (c) => {
              const abs = at.file.startsWith("/") || /^[A-Za-z]:/.test(at.file) ? at.file : `${c.root ?? ""}/${at.file}`;
              window.open(`vscode://file/${abs.split(String.fromCharCode(92)).join("/")}:${at.line}`, "_self");
            },
            () => undefined,
          );
      },
      signIn: (id) => {
        unshielded.add(id);
        const s = store.getState();
        const f = s.frames[id];
        if (f) s.mirror({ frames: { ...s.frames, [id]: { ...f, status: { kind: "live" } } } });
      },
      spreadStates: (id) =>
        void save((ws) => {
          if (!screen(ws, id)) return null;
          const sid = screenOf(id);
          const next = setScreenStates(ws, sid, states(id).slice(0, MAX_SCREEN_STATES));
          aside.current.set(sid, mergeAside(aside.current.get(sid) ?? [], asideOf(ws, next, sid)));
          return next;
        }),
      collapseStates: (id) =>
        void save((ws) => {
          if (!screen(ws, id)) return null;
          const sid = screenOf(id);
          const moved = aside.current.get(sid) ?? [];
          aside.current.delete(sid);
          return putBack(setScreenStates(ws, sid, []), moved);
        }),
      openState: (id, state) =>
        void save((ws) => {
          const s = screen(ws, id);
          return s ? setScreenStates(ws, s.id, [...new Set([...(s.states ?? []), state])]) : null;
        }),
      pinState: (id) => {
        const win = frameIframe(document, id)?.contentWindow;
        const fail = (reason: string) => doc.getState().mirror({ pin: { frameId: id, status: "failed", name: "", reason } });
        doc.getState().mirror({ pin: { frameId: id, status: "capturing", name: "" } });
        if (!win) return fail("This screen isn't live yet: zoom in on it or wait for it to load, then pin again.");
        void captureState(win).then((r) => {
          if (doc.getState().pin?.frameId !== id) return;
          if (!r.ok) return fail(r.reason);
          const f = doc.getState().frames.find((x) => x.id === id);
          captured = { id, recipe: r.recipe, route: r.url ? new URL(r.url, "http://x").pathname + new URL(r.url, "http://x").search : (f?.route ?? "/") };
          doc.getState().mirror({ pin: { frameId: id, status: "ready", name: `${f?.name ?? "Screen"} · ${r.title ?? "Pinned state"}`.slice(0, 120) } });
        });
      },
      pinConfirm: (name) => {
        const c = captured;
        doc.getState().mirror({ pin: null });
        captured = null;
        if (c) void save((ws) => pinState(ws, screenOf(c.id), { name, route: c.route, recipe: c.recipe })?.doc ?? null);
      },
      pinCancel: () => {
        captured = null;
        doc.getState().mirror({ pin: null });
      },
    };
    return {
      frames: { ...frames, commands: { ...frames.commands, ...commands } },
      commands: {
        // The empty canvas's "Start a draft": a blank draft to the right of everything.
        startDraft: () =>
          void save((ws) => {
            const right = Math.max(0, ...doc.getState().frames.map((f) => f.x + f.w));
            return { ...ws, scratch: addDraft(ws.scratch ?? [], { x: right + 80 + 640, y: 400 }).items };
          }),
      },
    };
  }, [frames, api, doc, session, appUrl, refresh]);
}
