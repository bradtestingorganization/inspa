import { useEffect, useRef, useState } from "react";
import { ApiError, type InspaApi, parseDiffs } from "../api.js";
import { insertNeedsAgent, insertPrompt, type InsertSpec } from "../library.js";
import { type InsertDropTarget, type InsertWhere, PROTOCOL_VERSION, type UiToOverlayMessage } from "../protocol.js";
import type { MessageHandlers } from "./dispatch.js";
import type { EditLanding, RunEdit } from "./types.js";

/**
 * Insert from the Library (#339): Insert → click a spot in the app → the JSX is written there (no
 * agent when it's plain JSX, else the agent does it) → the new element is selected for its props.
 */
export function useInsert({
  api,
  pending,
  historyBusy,
  send,
  broadcast,
  routeField,
  runEdit,
  rightTab,
  landing: { setEdit, setAnchor, setUndoable, setUndoNote, setChain, setHistoryNote, refreshSession },
}: {
  api: InspaApi;
  /** An edit is running. */
  pending: boolean;
  historyBusy: boolean;
  send: (msg: UiToOverlayMessage) => void;
  broadcast: (msg: UiToOverlayMessage) => void;
  routeField: () => { route?: string };
  runEdit: RunEdit;
  /** The right panel's tab now: the result opens Design only if the person hasn't picked another one meanwhile (#618). */
  rightTab: () => string;
  landing: EditLanding;
}) {
  /** Insert from the Library (#339): the drop handler, and the inserted element we're selecting once hot reload lands. */
  const insertDropRef = useRef<(target: InsertDropTarget, where: InsertWhere) => void>(() => {});
  const insertCancelRef = useRef<() => void>(() => {});
  /** `tab`: the right panel's tab when the result was asked for (#618). */
  const insertSelectRef = useRef<{ src: string; name: string; text?: string; tab: string; timer?: ReturnType<typeof setTimeout> } | null>(null);
  // Insert from the Library (#339): Insert → click a spot in the app → the JSX is written there (no
  // agent when it's plain JSX, else the agent does it) → the new element is selected for its props.
  const [inserting, setInserting] = useState<InsertSpec | null>(null);
  const insertingRef = useRef<InsertSpec | null>(null);
  insertingRef.current = inserting;
  const beginInsert = (spec: InsertSpec) => {
    if (!api.insert || pending || historyBusy) return;
    setInserting(spec);
    send({ type: "inspa:insert-begin", version: PROTOCOL_VERSION, label: `<${spec.name}>` });
  };
  const cancelInsert = () => {
    setInserting(null);
    broadcast({ type: "inspa:insert-cancel", version: PROTOCOL_VERSION });
  };
  insertCancelRef.current = () => setInserting(null);
  const insertOn = !!inserting;
  useEffect(() => {
    if (!insertOn) return;
    // Esc with focus in this window (the overlay handles it when the app has focus).
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      setInserting(null);
      broadcast({ type: "inspa:insert-cancel", version: PROTOCOL_VERSION });
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [insertOn, broadcast]);
  /**
   * Select the inserted element once hot reload has rendered it (retrying for up to ~20s). `text`
   * (a duplicate's copy, #381): until hot reload, another element may still sit at `src`; only an
   * element with the original's text counts as found.
   */
  const selectInserted = (src: string, name: string, text?: string) => {
    const prev = insertSelectRef.current;
    if (prev?.timer) clearTimeout(prev.timer);
    const ins: { src: string; name: string; text?: string; tab: string; timer?: ReturnType<typeof setTimeout> } = {
      src,
      name,
      ...(text !== undefined ? { text } : {}),
      tab: rightTab(),
    };
    insertSelectRef.current = ins;
    let tries = 0;
    const tick = () => {
      if (insertSelectRef.current !== ins) return;
      if (++tries > 40) {
        insertSelectRef.current = null;
        return;
      }
      send({ type: "inspa:select-src", version: PROTOCOL_VERSION, src });
      ins.timer = setTimeout(tick, 500);
    };
    ins.timer = setTimeout(tick, 400);
  };
  insertDropRef.current = (target, where) => {
    const spec = insertingRef.current;
    setInserting(null);
    if (!spec || !api.insert) return;
    void (async () => {
      setUndoable(false);
      setUndoNote(null);
      setEdit({ kind: "pending", progress: `Inserting <${spec.name}>…` });
      try {
        const res = await api.insert!({
          target: target.site,
          where,
          component: { name: spec.name, file: spec.file },
          props: spec.props,
          ...(spec.children ? { children: spec.children } : {}),
          ...routeField(),
        });
        setEdit({ kind: "done", summary: res.message, files: res.files, diffs: parseDiffs(res.diffs) });
        setAnchor(res.src);
        setUndoable(res.files.length > 0 && !!api.undo);
        if (res.files.length) {
          setChain((c) => [...c, res.message]);
          setHistoryNote(null);
          void refreshSession();
        }
        selectInserted(res.src, spec.name);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const reason = err instanceof ApiError ? err.reason : undefined;
        if (insertNeedsAgent(reason)) {
          // Not plain JSX (a list item, inside a component, a name clash): the agent does the same insert.
          const sel = { src: target.src, ...(target.component ? { component: target.component } : {}), ...(target.usage ? { usage: target.usage } : {}) };
          void runEdit(sel, insertPrompt(spec, where));
          return;
        }
        setEdit({ kind: "error", message: `Couldn't insert <${spec.name}>: ${message}`, ...(reason ? { reason } : {}) });
      }
    })();
  };
  const onMessage = {
    "inspa:insert-drop": (msg) => {
      if (msg.target && typeof msg.target.site === "string" && ["before", "after", "inside"].includes(msg.where)) insertDropRef.current(msg.target, msg.where);
    },
    "inspa:insert-cancel": () => {
      insertCancelRef.current();
    },
  } satisfies MessageHandlers;
  return { inserting, beginInsert, cancelInsert, selectInserted, insertSelectRef, onMessage };
}
