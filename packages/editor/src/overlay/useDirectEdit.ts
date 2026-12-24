/**
 * Direct edits on the selection, no agent (master doc › E06 Overlay; classic useTextEditing.ts, useStructureEdits.tsx):
 *
 * - ↵ on a text element, or a double-click on it: edit its text in place. The host says whether the text is a literal
 *   in the source (`readText`); if so the frame's overlay makes the element editable (`inspa:text-begin`) and the
 *   frame takes the keyboard. Enter or blur sends `inspa:text-commit`, which `editText` writes to the code.
 * - ⌘D duplicates and Delete removes the selected elements (`structure`).
 * - ⌘↑ / ⌘↓ move the element before its previous sibling or after its next one (`reorder`).
 *
 * Each says what happened in `notify` (the live region and the notice). A failure leaves the code as it was.
 */
import { PROTOCOL_VERSION, type LayerNode } from "@inspa/protocol";
import { useEffect, useRef } from "react";
import { isTextField } from "../keys.js";
import type { Bridge, FrameMessage } from "./bridge.js";
import type { NoticeOffer, OverlayCommands } from "./commands.js";
import type { BoxTree } from "./hit.js";
import type { ElementRef, OverlayStore } from "./selection.js";
import { canvasHasKeys } from "./useOverlayKeys.js";
import { textEditingOf } from "./text-editing.js";
import { typeAhead, type TypedAhead } from "./typeAhead.js";

/** The host fires this on the window when a step was undone, redone or gone to. */
export const HISTORY_MOVED_EVENT = "inspa:history-moved";

export interface DirectEditDeps {
  store: OverlayStore;
  commands: OverlayCommands;
  bridge: (frameId: string) => Bridge | undefined;
  tree: (frameId: string) => BoxTree | undefined;
  iframe: (frameId: string) => HTMLIFrameElement | null;
  /** The component instance entered (OV-10), if any: its text can be edited, where on its outside ↵ enters it. */
  inside: () => { frameId: string; src: string; nth: number } | null;
  /** `offer`: the notice's one action (OV-9: text from data offers the fixture). */
  notify: (text: string, failed?: boolean, offer?: NoticeOffer) => void;
}

const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface DirectEdit {
  onFrameMessage: (frameId: string, m: FrameMessage) => void;
  editText: (frameId: string, src: string, usage?: string) => void;
  structure: (op: "duplicate" | "delete") => void;
  reorder: (up: boolean) => void;
  isText: (first: ElementRef) => boolean;
}

/** The messages a frame's overlay sends back while its text is being edited. Call from the bridge's listener. */
export function useDirectEdit(deps: DirectEditDeps): DirectEdit {
  const d = useRef(deps);
  d.current = deps;
  /** Where the text being edited lives (`at`) and the `usage` it was found through, by src, for the commit. */
  const editing = useRef(new Map<string, { at?: string; usage?: string }>());

  /** The last text written, until History moves: undone before the page rendered it, its frame has to be told. */
  const written = useRef<{ frameId: string; src: string } | null>(null);
  useEffect(() => {
    const onMoved = () => {
      const w = written.current;
      written.current = null;
      if (w) d.current.bridge(w.frameId)?.post({ type: "inspa:text-revert", version: PROTOCOL_VERSION, src: w.src, undone: true });
    };
    window.addEventListener(HISTORY_MOVED_EVENT, onMoved);
    return () => window.removeEventListener(HISTORY_MOVED_EVENT, onMoved);
  }, []);

  /** The text edit asked for and not ended yet, to ask again when the page is replaced (a first change's new design). */
  const asking = useRef<{ frameId: string; src: string; usage?: string; stop: () => TypedAhead } | null>(null);

  const editText = (frameId: string, src: string, usage?: string, again = false, ahead?: TypedAhead) => {
    asking.current?.stop();
    const { commands, bridge, iframe, notify } = d.current;
    const b = bridge(frameId);
    if (!commands.readText || !commands.editText || !b) return notify("Text can't be typed over here. Ask for the change in the chat.", true);
    const read = commands.readText;
    // The frame's own overlay does the typing, on its own selection: select the element there (by its layers-tree
    // row) and ask for the text edit (`text-ask`). Its answer (`text-request`) carries the words on the page, which
    // let the host find where they are written (a `{title}` prop's literal at its call site); then begin.
    let askSoon: ReturnType<typeof setTimeout> | undefined;
    let answered = false;
    const keys = typeAhead(() => {
      const first = d.current.store.getState().selection[0];
      return first?.frameId === frameId && first.src === src;
    }, ahead);
    let node: string | undefined;
    const ask = () => {
      b.post({ type: "inspa:select-node", version: PROTOCOL_VERSION, id: node! });
      // The overlay selects on its next frame; ask once it has.
      clearTimeout(askSoon);
      askSoon = setTimeout(() => {
        askSoon = undefined;
        b.post({ type: "inspa:text-ask", version: PROTOCOL_VERSION, src });
      }, 120);
    };
    const off = b.onMessage((m) => {
      // Each tree until it answers: a page that takes the change before this one redraws, and what was asked while it did is lost.
      if (m.type === "inspa:tree" && !askSoon) {
        const find = (nodes: readonly LayerNode[]): LayerNode | undefined => {
          for (const n of nodes) {
            if (n.src === src && (usage === undefined || n.usage === usage || n.usage === undefined)) return n;
            const k = find(n.children);
            if (k) return k;
          }
          return undefined;
        };
        const found = find(m.nodes);
        // A page that has just loaded draws in steps: its next tree may have it.
        if (!found && (again || node)) return;
        if (!found) return (stop(), notify("Inspa lost track of that text. Reload the page and try again.", true));
        node = found.id;
        ask();
      } else if (m.type === "inspa:select" && node && m.src !== src && d.current.store.getState().selection[0]?.src === src) {
        // The page was made to select another element meanwhile, to prove where that one is written (source-rev.ts).
        ask();
      } else if (m.type === "inspa:text-request" && m.src === src) {
        answered = true;
        clearTimeout(askSoon);
        off();
        // The lookup can take seconds on a busy dev server (#1285): past 300 ms the selection says it is working (#1622).
        const text = textEditingOf(d.current.store);
        text.getState().wait(frameId, src);
        // The selection moved to another element while the lookup ran: the designer has moved on, so this lookup's
        // answer neither takes the keyboard nor raises a notice.
        const ours = () => {
          const p = text.getState().pending;
          return !!p && p.frameId === frameId && p.src === src;
        };
        const used = usage ?? m.usage;
        void read(frameId, src, used, m.text).then(
          (info) => {
            if (asking.current !== mine) return;
            if (!ours()) return void stop();
            if (!info.editable) {
              text.getState().settle(frameId, src);
              stop();
              return notify(info.message ?? "Inspa can't tell where these words come from. Ask for the change in the chat.", true, info.offer);
            }
            editing.current.set(src, { at: info.at, usage: used });
            b.post({ type: "inspa:text-begin", version: PROTOCOL_VERSION, src, ...keys.stop() });
            // OV-9: no handles while typing, and the chip says so (the layer reads this).
            text.getState().begin(frameId, src);
            // A translation edits its string in the locale file: say which (OV-9, #1005).
            if (info.where) notify(`Editing the translation: ${info.where}`);
            iframe(frameId)?.focus();
          },
          (e) => {
            if (asking.current !== mine) return;
            if (!ours()) return void stop();
            text.getState().settle(frameId, src);
            stop();
            notify(`Couldn't read the text's source: ${reason(e)}`, true);
          },
        );
      }
    });
    const timer = setTimeout(() => {
      off();
      clearTimeout(askSoon);
      if (answered) return;
      keys.stop();
      if (asking.current === mine) asking.current = null;
      if (!node) return again ? notify("Inspa lost track of that text. Double-click it again.", true) : undefined;
      // The frame didn't offer the text for editing (it isn't plain static text there): say why, from the host.
      void read(frameId, src, usage).then(
        (info) =>
          notify(
            info.editable
              ? "These words can't be typed over here. Ask for the change in the chat."
              : (info.message ?? "Inspa can't tell where these words come from. Ask for the change in the chat."),
            true,
            info.editable ? undefined : info.offer,
          ),
        (e) => notify(`Couldn't read the text's source: ${reason(e)}`, true),
      );
    }, 4000);
    const stop = () => {
      off();
      clearTimeout(askSoon);
      clearTimeout(timer);
      if (asking.current === mine) asking.current = null;
      return keys.stop();
    };
    const mine = { frameId, src, ...(usage ? { usage } : {}), stop };
    asking.current = mine;
    // Page text goes only to a window that said hello.
    b.post({ type: "inspa:hello", version: PROTOCOL_VERSION });
    b.post({ type: "inspa:get-tree", version: PROTOCOL_VERSION });
  };

  const onFrameMessage = (frameId: string, m: FrameMessage) => {
    const { commands, bridge, iframe, notify, store } = d.current;
    const a = asking.current;
    if (m.type === "inspa:ready" && a?.frameId === frameId) {
      const first = store.getState().selection[0];
      textEditingOf(store).getState().clear();
      if (first?.frameId === frameId && first.src === a.src) editText(frameId, a.src, a.usage, true, a.stop());
      else a.stop();
      return;
    }
    if (m.type !== "inspa:text-commit" && m.type !== "inspa:text-cancel") return;
    if (a?.frameId === frameId && a.src === m.src) a.stop();
    textEditingOf(store).getState().end(frameId, m.src);
    // Typing is over: the editor takes the keyboard back from the frame, so ⌘Z (and every canvas key) is its again.
    const f = iframe(frameId);
    if (f && document.activeElement === f) f.blur();
    if (m.type === "inspa:text-cancel") return void editing.current.delete(m.src);
    // Written where it was read: the use of the component that the lookup was given, not only the frame's own.
    const { at, usage = m.usage } = editing.current.get(m.src) ?? {};
    editing.current.delete(m.src);
    void commands.editText?.(frameId, { src: m.src, ...(usage ? { usage } : {}), text: m.text, before: m.before, ...(at ? { at } : {}) }).then(
      (msg) => {
        notify(msg || "Text changed");
        written.current = { frameId, src: m.src };
        // Written: what shows the element's source reads it now, not when the page's hot update comes.
        d.current.store.setState((s) => ({ rev: s.rev + 1 }));
      },
      (e) => {
        bridge(frameId)?.post({ type: "inspa:text-revert", version: PROTOCOL_VERSION, src: m.src });
        notify(`Couldn't change the text: ${reason(e)}`, true);
      },
    );
  };

  const srcOf = (el: { usage?: string; src: string }) => el.usage ?? el.src;
  const nodeOf = (t: BoxTree | undefined, first: ElementRef) =>
    t?.nodes.find((n) => n.box.src === first.src && n.box.x === first.box.x && n.box.y === first.box.y && n.box.width === first.box.width);
  /** Duplicate or delete the selection. */
  const structure = (op: "duplicate" | "delete") => {
    const { store, commands, notify } = d.current;
    const sel = store.getState().selection;
    if (!sel.length || !commands.structure) return;
    const done = op === "delete" ? "Deleted" : "Duplicated";
    void commands.structure(sel[0]!.frameId, op, sel.map(srcOf)).then(
      (m) => notify(m || done),
      (x) => notify(`Couldn't ${op}: ${reason(x)}`, true),
    );
  };
  /** Move the selected element before its previous sibling (`up`) or after its next one. */
  const reorder = (up: boolean) => {
    const { store, commands, tree, notify } = d.current;
    const first = store.getState().selection[0];
    if (!first || !commands.reorder) return;
    const t = tree(first.frameId);
    const node = nodeOf(t, first);
    if (!t || !node) return;
    const level = node.parent === null ? t.roots : t.nodes[node.parent]!.children;
    const sib = t.nodes[level[level.indexOf(node.i) + (up ? -1 : 1)] ?? -1];
    if (!sib) return notify(up ? "Already first" : "Already last");
    // Items rendered from a list share one source: the order is the data's, not the JSX's.
    if (srcOf(sib.box) === srcOf(node.box)) return notify("These items come from a list in the app's data. Ask for the new order in the chat.", true);
    void commands.reorder(first.frameId, srcOf(node.box), srcOf(sib.box), up ? "before" : "after").then(
      (m) => notify(m || "Moved"),
      (x) => notify(`Couldn't move: ${reason(x)}`, true),
    );
  };
  /** Whether the selection is text: a leaf that is not a component. */
  const isText = (first: ElementRef) => {
    const node = nodeOf(d.current.tree(first.frameId), first);
    const inside = d.current.inside();
    const entered = !!inside && inside.frameId === first.frameId && inside.src === first.src && inside.nth === first.nth;
    return !!node && !node.children.length && (!first.isComponent || entered);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { store } = d.current;
      const s = store.getState();
      if (e.defaultPrevented || isTextField(e.target) || s.interact || !s.selection.length || document.activeElement instanceof HTMLIFrameElement) return;
      const first = s.selection[0]!;
      const mod = e.metaKey || e.ctrlKey;
      if (!mod && !e.shiftKey && !e.altKey && (e.key === "Delete" || e.key === "Backspace")) {
        e.preventDefault();
        structure("delete");
      } else if (mod && !e.shiftKey && e.key.toLowerCase() === "d") {
        e.preventDefault();
        structure("duplicate");
      } else if (mod && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        e.preventDefault();
        reorder(e.key === "ArrowUp");
      } else if (e.key === "Enter" && !mod && !e.shiftKey && !e.altKey && canvasHasKeys(e.target) && isText(first)) {
        // A leaf (nothing inside it to step into) is text: ↵ edits it, where ↵ on a container enters it (OV-2). Only when
        // the canvas has the keys: on a focused control (the selection bar's ⋯) ↵ presses the control (V3-04, #1333).
        e.preventDefault();
        editText(first.frameId, first.src, first.usage);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // The handlers read the latest deps through the ref.
  }, []);

  return { onFrameMessage, editText, structure, reorder, isText };
}
