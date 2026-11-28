import { useEffect, useRef, useState } from "react";
import type { ComponentView } from "../components.js";
import type { NoteDraft } from "../Notes.js";
import type { AppCommandContext } from "../palette/index.js";
import type { OmnibarLevel } from "../palette/omnibar.js";
import type { VerbId } from "../palette/verbs.js";
import type { KeyPointer, Selection } from "../protocol.js";
import type { RightTab } from "../shell/RightPanel.js";
import { useWheel, type WheelAction, type WheelTarget } from "../Wheel.js";
import type { ShortcutHandlers } from "./dispatch.js";

/**
 * The wheel (#1360, ui-revamp §11.6, ../Wheel.tsx): the six verbs on what is under the pointer,
 * what its Ask / Options slice opened the omnibar for, and its Check slice's request to open the
 * design check.
 */
export function useVerbWheel({
  selection,
  multiOn,
  selectedNode,
  selectNode,
  view,
  setOverlayUi,
  openTicket,
  verbKeysOn,
  setNoteDraft,
  noteToolOn,
  showRight,
  showComponent,
  onCanvas,
  variantsRunning,
  stressText,
  pending,
  queueing,
  componentView,
  appUrl,
  route,
}: {
  selection: Selection | null;
  multiOn: boolean;
  /** The selection's node in the layer tree. */
  selectedNode: string | null;
  selectNode: (id: string, toggle?: boolean) => void;
  /** The live app, or the options board over it. */
  view: "app" | "board";
  setOverlayUi: (ui: "palette" | "cheatsheet" | null) => void;
  /** Tickets (#1359): open a draft for the element or the screen. */
  openTicket: (text: string, level: OmnibarLevel) => void;
  /** The verb keys (T, Q) mean their verbs right now (not letters in a menu, not under a sheet). */
  verbKeysOn: () => boolean;
  /** Designer notes (#299): start a note on an element. */
  setNoteDraft: (draft: NoteDraft | null) => void;
  noteToolOn: boolean;
  showRight: (t: RightTab) => void;
  showComponent: (v: ComponentView | null) => void;
  /** Canvas home view (#327): back to the canvas, when there is one above this screen. */
  onCanvas: (() => void) | undefined;
  variantsRunning: boolean;
  stressText: boolean;
  /** An edit is running. */
  pending: boolean;
  /** …and the composer queues behind it (#733). */
  queueing: boolean;
  componentView: ComponentView | null;
  appUrl: string | null | undefined;
  route: string | null;
}) {
  // The wheel (#1360): what its Ask / Options slice opened the omnibar for, and its Check slice's request to open the check.
  const [omni, setOmni] = useState<{ intent: "ask" | "options"; level: "element" | "screen" } | null>(null);
  const [checkOpenRequest, setCheckOpenRequest] = useState(0);
  // ── The wheel (#1360, ui-revamp §11.6, ./Wheel.tsx): the six verbs on what is under the pointer. Each
  // runs what the omnibar runs: Ask and Options open it (on that level, Options asking for options),
  // Ticket opens the draft, Note starts a note on the element, Check opens the screen's design check,
  // Open goes into a component instance, or up to the canvas from the screen. ──
  const runVerb = (verb: VerbId, level: "element" | "screen") => {
    if (verb === "ask" || verb === "options") {
      setOmni({ intent: verb, level });
      setOverlayUi("palette");
    } else if (verb === "ticket") openTicket("", level);
    else if (verb === "check") setCheckOpenRequest((n) => n + 1);
    else if (verb === "note" && selection) {
      setNoteDraft({ src: selection.src, ...(selection.component ? { component: selection.component } : {}) });
      showRight("review");
    } else if (verb === "open") {
      if (level === "screen") onCanvas?.();
      else if (selection?.component && selection.usage) showComponent({ name: selection.component, file: selection.src.replace(/:\d+(?::\d+)?$/, "") });
    }
  };
  /** A slice chosen on an element that isn't selected yet: it runs once the overlay says it is. */
  const verbAfterSelect = useRef<{ nodeId: string; verb: VerbId; until: number } | null>(null);
  useEffect(() => {
    const p = verbAfterSelect.current;
    if (!p || !selection || selectedNode !== p.nodeId) return;
    verbAfterSelect.current = null;
    if (Date.now() <= p.until) runVerb(p.verb, "element");
  }, [selection, selectedNode]);
  const wheelTarget = (_at: { x: number; y: number } | null, under: Element | null, hint: KeyPointer | undefined): WheelTarget | null => {
    if (view !== "app") return null;
    const inFrame = !!hint || under instanceof HTMLIFrameElement;
    // Over the canvas (the app or the space around it) only: the panels and the top bar have their own menus.
    if (!inFrame && under && !under.closest(".ip-canvas")) return null;
    const sel = selection && !multiOn ? selection : null;
    const el = hint?.nodeId
      ? { nodeId: hint.nodeId, label: hint.label ?? "Element", instance: !!hint.instance, selected: !!sel && hint.nodeId === selectedNode }
      : inFrame && sel && selectedNode
        ? { nodeId: selectedNode, label: sel.component ? `<${sel.component}>` : `<${sel.tag}>`, instance: !!sel.usage, selected: true }
        : null;
    const busyReason = variantsRunning ? "Options are being created" : stressText ? "Turn off the stress test text first" : null;
    const on = (verb: VerbId): WheelAction => ({
      run: () => {
        if (!el || el.selected) return runVerb(verb, el ? "element" : "screen");
        verbAfterSelect.current = { nodeId: el.nodeId, verb, until: Date.now() + 4000 };
        selectNode(el.nodeId);
      },
    });
    const no = (reason: string): WheelAction => ({ reason });
    const actions: Record<VerbId, WheelAction> = {
      ask: busyReason ? no(busyReason) : pending && !queueing ? no("Wait for the running change to finish") : componentView && !el ? no("Select an element first") : on("ask"),
      options: !el ? no("Options need one element") : busyReason ? no(busyReason) : pending ? no("Wait for the running change to finish") : on("options"),
      note: !el ? no("Notes are pinned to elements") : !noteToolOn ? no("Notes aren't available here") : on("note"),
      ticket: on("ticket"),
      check: appUrl && !componentView ? on("check") : no("The design check needs a screen of your app"),
      open: el ? (el.instance ? on("open") : no("It isn't a component instance")) : onCanvas ? on("open") : no("There is no canvas above this screen"),
    };
    return el ? { level: "element", label: el.label, actions } : { level: "screen", label: componentView ? componentView.name : (route ?? "Screen"), actions };
  };
  const wheel = useWheel<KeyPointer>({ target: wheelTarget });
  const shortcuts = {
    wheel: () => {
      // The wheel (#1360): Q, held. Its release is heard in Wheel.tsx (or forwarded by the overlay).
      if (!verbKeysOn()) return false;
      wheel.hold();
      return true;
    },
  } satisfies ShortcutHandlers;
  const commands = {
    // The wheel's Check and Open as omnibar rows (#1360, palette/verbs.commands.ts).
    showDesignCheck: appUrl && !componentView && view === "app" ? () => setCheckOpenRequest((n) => n + 1) : null,
    openComponentInstance:
      selection?.component && selection.usage && !multiOn && !componentView
        ? () => showComponent({ name: selection.component, file: selection.src.replace(/:\d+(?::\d+)?$/, "") })
        : null,
    goUp: onCanvas ?? null,
  } satisfies Partial<AppCommandContext>;
  return { omni, setOmni, checkOpenRequest, wheel, shortcuts, commands };
}
