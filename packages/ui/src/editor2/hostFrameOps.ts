/**
 * The frame menu's and state menu's remaining host half (E04 FR-7, FR-10, FR-11; classic canvasModel.ts, PinStateDialog):
 * Remove from canvas, Duplicate as draft, Check in Chrome, Compare with main, Spread states (and an alt-picked state as
 * its own frame), Pin the app's current state, and Start a draft on the empty canvas.
 *
 * Every write reads the layout fresh and saves it through `api.saveWorkspace`, one after another; the doc store is
 * then re-fed from the saved layout (the frames, their facts and the flow arrows), so the row of states, the new draft
 * or the removed frame shows as the file says it. A failed read or save leaves everything as it was.
 */
import {
  gridStates,
  openCompare,
  toast,
  toasts,
  type DocStore,
  type EditorCommands,
  type FrameCommands,
  type FramesProp,
  type SessionStore,
  keyText,
} from "@inspa/editor";
import { setDraftSceneStorage } from "@inspa/editor/scene";
import { useMemo, useRef } from "react";
import type { InspaApi } from "../api.js";
import {
  isPinId,
  MAX_SCREEN_STATES,
  type PinnedState,
  pinState,
  putBackPinnedState,
  removePinnedState,
  removeScreen,
  rerecordPinnedState,
  setScreenStates,
  type Screen,
  type WorkspaceDoc,
} from "../canvasModel.js";
import { addDraft, removeItem } from "../scratchModel.js";
import { captureState, type StateRecipe } from "../stateRecipe.js";
import { docOf, frameSrc } from "./EditorHost.js";
import { promptContext, screenSelection } from "./hostComposer.js";
import { PROMPT_EVENT, type PromptDetail } from "./hostRuns.js";
import { factsOf } from "./hostFrames.js";
import { frameIframe, openInCodeEditor } from "./hostFrameMenu.js";
import { unshielded } from "./hostFrameStatus.js";
import { readAxes, readSpread, setAxes, setSpread } from "./hostSpread.js";
import { layoutTurn } from "./layoutTurn.js";

/** The screen a frame id stands for: a spread or pinned state frame is its screen's (`<screen>~state-x`, `~pin-p1`). */
export const screenOf = (id: string) => id.split("~")[0]!;
/** The pin a pinned state's frame shows (`<screen>~pin-<pin id>`, as `factsOf` names it), or null for any other frame. */
export function pinOfFrame(id: string): string | null {
  const part = id.split("~")[1];
  const pin = part?.startsWith("pin-") ? part.slice(4) : null;
  return pin && isPinId(pin) ? pin : null;
}

/** The frames drafts add (hostDrafts.ts): explore drafts, blank drafts and proposals. */
const DRAFT_FRAME = /^(?:explore|bd|proposal|proto):/;

/** What the AI is asked for a state the page has no look for: when it shows, and what it should do. */
const DESIGN_STATE: Record<string, { when: string; what: string }> = {
  loading: {
    when: "while it loads",
    what: "While this page's data is on its way it needs a loading look: placeholders in the shape of what is coming (or the app's own loading part), so nothing jumps when the data arrives.",
  },
  "request-error": {
    when: "when its data can't be loaded",
    what: "When this page's requests fail (an error status, or no connection) it needs an error look: say in plain words what didn't load, and give a way to try again that asks for the data again.",
  },
  "sample-empty": {
    when: "with nothing in it",
    what: "When this page's data comes back empty it needs an empty look: say what will be here, and offer the first thing to do if the app has it.",
  },
};

/**
 * A saved drawing that couldn't be read opens empty (#1150, AC4): say so, in the route's plain words, so nobody
 * thinks the drawing was simply lost. The bad copy is kept aside by the daemon.
 */
function showWarning<T extends { warning?: string }>(got: T): T {
  if (got.warning) toast(got.warning);
  return got;
}

export function useHostFrameOps(
  frames: FramesProp,
  api: InspaApi,
  doc: DocStore,
  session: SessionStore,
  appUrl: () => Promise<string | null>,
  refresh: () => void,
): { frames: FramesProp; commands: Pick<EditorCommands, "loadScene" | "saveScene"> } {
  const main = useRef<string | null>(null);
  return useMemo(() => {
    const store = frames.store;
    if (!api.getWorkspace || !api.saveWorkspace) return { frames, commands: {} };
    let queue: Promise<unknown> = Promise.resolve();
    const save = (change: (ws: WorkspaceDoc) => WorkspaceDoc | null): Promise<boolean> => {
      const run = queue.then(async () => {
        try {
          const saved = await layoutTurn(api, async () => {
            const next = change((await api.getWorkspace!()).workspace);
            return next && (await api.saveWorkspace!(next));
          });
          if (!saved) return false;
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
    // A change to this person's view only (FR-7 Spread): records it, then re-feeds the doc from the layout as it is.
    // `spread` gives the screen's spread states, or null to leave them as they are (a size or theme spread).
    const view = (id: string, spread: () => string[] | null): Promise<boolean> => {
      const run = queue.then(async () => {
        try {
          const { workspace } = await api.getWorkspace!();
          if (!screen(workspace, id)) return false;
          const states = spread();
          if (states) setSpread(screenOf(id), states);
          const d = docOf(workspace, await appUrl(), main.current);
          doc.getState().mirror({ frames: d.frames, arrows: d.arrows, flows: d.flows });
          store.getState().mirror({ frames: { ...store.getState().frames, ...factsOf(workspace) } });
          return true;
        } catch {
          return false;
        }
      });
      queue = run;
      return run;
    };
    const screen = (ws: WorkspaceDoc, id: string): Screen | undefined => ws.screens.find((s) => s.id === screenOf(id));
    // The data states Spread fans out: the fixture states only. A pinned state (FR-10) already has its own frame.
    const states = (id: string) =>
      store
        .getState()
        .frames[id]?.states.filter((s) => s.kind === "fixture" && !s.missing)
        .map((s) => s.id)
        .filter(Boolean) ?? [];

    let captured: { id: string; recipe: StateRecipe; route: string } | null = null;
    // FR-10: the pinned frame whose Re-record was pressed; its next ⌘⇧S replaces that pin instead of adding one.
    let rerecording: string | null = null;
    // Its "Open the state in this frame…" toast, which goes once the state is recorded again.
    let rerecordHint: number | null = null;
    /** FR-10: a pinned state goes with its frame. A page showing it goes back to normal (hostStates.ts). */
    const deletePin = (s: string, pinId: string): void => {
      let gone: { pin: PinnedState; at: number } | null = null;
      const without = (ws: WorkspaceDoc) => {
        const pins = ws.screens.find((x) => x.id === s)?.pinned ?? [];
        const at = pins.findIndex((p) => p.id === pinId);
        if (at >= 0) gone = { pin: pins[at]!, at };
        return removePinnedState(ws, s, pinId);
      };
      void save(without).then((ok) => {
        if (!ok || !gone) return;
        const { pin, at } = gone;
        toast(`Deleted ${pin.name}`, {
          undo: () => void save((ws) => putBackPinnedState(ws, s, pin, at)),
          redo: () => void save(without),
        });
      });
    };
    const commands: FrameCommands = {
      deletePinned: (id, pinId) => deletePin(screenOf(id), pinId),
      designState: (id, state) => {
        const f = doc.getState().frames.find((x) => x.id === id);
        const s = store.getState().frames[id]?.states.find((x) => x.id === state);
        const ask = DESIGN_STATE[state];
        if (!f || !s || !ask) return;
        const detail: PromptDetail = {
          prompt: `Design how ${f.name} looks ${ask.when}`,
          selection: screenSelection(f.route, f),
          context: `${ask.what} ${s.missing === "blank" ? "Today the whole page goes blank." : "Today the page shows nothing for it."} Use the parts, words and tokens this app already uses, keep the rest of the page (its title, its menu) in place, and change nothing about how the page looks when its data is there.\n\n${promptContext(f, [])}`,
          route: f.route,
          mode: "auto",
        };
        window.dispatchEvent(new CustomEvent(PROMPT_EVENT, { detail }));
      },
      // Drafts aren't in the layout's screens: an explore draft, a blank draft or a proposal goes through the drafts'
      // own Remove (hostDrafts.ts), which this one used to shadow, so Remove from canvas did nothing on them.
      remove: (id) => {
        if (DRAFT_FRAME.test(id) && frames.commands?.remove) return frames.commands.remove(id);
        const pin = pinOfFrame(id);
        if (pin) return deletePin(screenOf(id), pin);
        // Undoable: the layout as it was goes back.
        const without = (ws: WorkspaceDoc) =>
          ws.scratch?.some((d) => d.id === id) ? { ...ws, scratch: removeItem(ws.scratch, id) } : screen(ws, id) ? removeScreen(ws, id) : null;
        let before: WorkspaceDoc | null = null;
        void save((ws) => {
          const next = without(ws);
          if (next) before = ws;
          return next;
        }).then((ok) => {
          if (!ok || !before) return;
          const was = before;
          toast("Removed from canvas", {
            undo: () => void save((ws) => (ws.screens.some((s) => s.id === screenOf(id)) && !ws.scratch?.some((d) => d.id === id) ? null : was)),
            redo: () => void save(without),
          });
        });
      },
      duplicateAsDraft: (id) =>
        void save((ws) => {
          const f = doc.getState().frames.find((x) => x.id === id);
          if (!f) return null;
          const { items } = addDraft(ws.scratch ?? [], { x: f.x + f.w + 80 + f.w / 2, y: f.y + f.h / 2 }, `${f.name} copy`);
          const added = items[items.length - 1]!;
          return { ...ws, scratch: items.map((d) => (d === added ? { ...d, w: f.w, h: f.h } : d)) };
        }),
      openInChrome: (ids) => {
        // The frame menu's "Open in Chrome": the browser's own window at the frame's size.
        const facts = store.getState().frames;
        const url = session.getState().app.url;
        for (const id of ids) {
          const f = doc.getState().frames.find((x) => x.id === id);
          const src = f && url ? new URL(frameSrc(url, f.route) ?? url) : null;
          if (!f || !src) continue;
          const theme = facts[f.id]?.theme === "system" ? null : (facts[f.id]?.theme ?? null);
          if (theme) src.searchParams.set("theme", theme);
          void window.open(src.toString(), "_blank", `popup,width=${f.w ?? 1280},height=${f.h ?? 800}`);
        }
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
          mode: "auto",
          isFix: true,
        };
        window.dispatchEvent(new CustomEvent(PROMPT_EVENT, { detail }));
      },
      openFile: (id) => {
        const src = store.getState().frames[id]?.status;
        if (src?.kind !== "crashed" || !src.source) return;
        void openInCodeEditor(src.source.file, src.source.line).catch(() => undefined);
      },
      signIn: (id) => {
        unshielded.add(id);
        const s = store.getState();
        const f = s.frames[id];
        if (f) s.mirror({ frames: { ...s.frames, [id]: { ...f, status: { kind: "live" } } } });
      },
      // FR-7: Spread is this person's view only. The row and the room it makes are composed from their record
      // (`withSpread`, in `docOf` and `factsOf`); the layout file is never written, so Collapse puts every neighbour
      // back where the file has it.
      spreadStates: (id) => void view(id, () => states(id).slice(0, MAX_SCREEN_STATES)),
      // Collapse folds the whole row back: its states, and any sizes or themes spread beside it.
      // Folding the states is recorded only when a state row shows; a sizes or themes only spread leaves the states to the
      // layout, so a state row a teammate saves later still shows.
      collapseStates: (id) =>
        void view(id, () => {
          const s = screenOf(id);
          setAxes(s, null);
          return doc.getState().frames.some((f) => f.stateOf === s && f.id.startsWith(`${s}~state-`)) ? [] : null;
        }),
      // Sizes and themes spread the same way, your view only: the screen at each width, or in Light and Dark.
      spreadSizes: (id, widths) => void view(id, () => (setAxes(screenOf(id), { ...readAxes()[screenOf(id)], sizes: [...widths] }), null)),
      // States × sizes in one Spread: the states row, the size row, and each state at each width under it.
      spreadGrid: (id, widths) =>
        void view(
          id,
          () => (setAxes(screenOf(id), { ...readAxes()[screenOf(id)], sizes: [...widths], grid: true }), gridStates(store.getState().frames[id] ?? null)),
        ),
      spreadThemes: (id) => void view(id, () => (setAxes(screenOf(id), { ...readAxes()[screenOf(id)], themes: ["light", "dark"] }), null)),
      // ⌥-pick: a fixture state as its own frame. A pinned state already is one, so it is never saved as a data state.
      openState: (id, state) =>
        void save((ws) => {
          if (isPinId(state)) return null;
          const s = screen(ws, id);
          // An ⌥-picked state is a saved frame; if this person has Spread or folded this screen, it shows for them too.
          const mine = s && readSpread()[s.id];
          if (s && mine) setSpread(s.id, [...new Set([...mine, state])]);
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
          const route = r.url ? new URL(r.url, "http://x").pathname + new URL(r.url, "http://x").search : (f?.route ?? "/");
          const pin = rerecording === id ? pinOfFrame(id) : null;
          if (pin) {
            // Re-record: the same pin, its name kept, with what was just captured. No dialog: there is nothing to name.
            rerecording = null;
            if (rerecordHint !== null) toasts.dismiss(rerecordHint);
            rerecordHint = null;
            doc.getState().mirror({ pin: null });
            void save((ws) => rerecordPinnedState(ws, screenOf(id), pin, { route, recipe: r.recipe })).then((ok) => {
              if (ok) toast(`Re-recorded ${f?.name ?? "this state"}`);
            });
            return;
          }
          captured = { id, recipe: r.recipe, route };
          doc.getState().mirror({ pin: { frameId: id, status: "ready", name: `${f?.name ?? "Screen"} · ${r.title ?? "Pinned state"}`.slice(0, 120) } });
        });
      },
      rerecordState: (id) => {
        if (!pinOfFrame(id)) return;
        rerecording = id;
        if (rerecordHint !== null) toasts.dismiss(rerecordHint);
        rerecordHint = toast(keyText("Open the state in this frame, then press ⌘⇧S to record it again"));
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
    // Each draft frame's own scene goes to the same canvas document, under `frames.<id>` (#1150).
    if (api.getDraftScene && api.saveDraftScene) {
      const { getDraftScene, saveDraftScene } = api;
      setDraftSceneStorage({ load: async (id) => showWarning(await getDraftScene(id)).scene, save: (id, scene) => saveDraftScene(scene, id) });
    }
    return {
      frames: { ...frames, commands: { ...frames.commands, ...commands } },
      commands: {
        // What is drawn on the canvas (E16 › DR-7, #1150) is kept in the draft's canvas document (`inspa/canvas.json`,
        // or the explore ref in a repo design). A drawing from before that, in `.inspa/workspace.json`'s `scene`, is read
        // once while the document has none; the first save then puts it in the document.
        loadScene: async () => {
          if (api.getDraftScene) {
            const got = await api.getDraftScene().catch(() => null); // refused (no design open): the old key still opens
            if (got) showWarning(got);
            if (got?.scene) return got.scene;
          }
          return (await api.getWorkspace!()).workspace.scene ?? null;
        },
        saveScene: (scene) => (api.saveDraftScene ? api.saveDraftScene(scene) : void save((ws) => ({ ...ws, scene }))),
        ...(api.getDraftMotion ? { loadDraftMotion: () => api.getDraftMotion!() } : {}),
      },
    };
  }, [frames, api, doc, session, appUrl, refresh]);
}
