import { type Dispatch, type MutableRefObject, type RefObject, type SetStateAction, useRef, useState } from "react";
import { ApiError, type InspaApi, parseDiffs, type TextInfo } from "../api.js";
import { type MultiEditSelection, PROTOCOL_VERSION, type StressMode, type UiToOverlayMessage } from "../protocol.js";
import type { RightTab } from "../shell/RightPanel.js";
import { STRESS_TEXT_REASON, stressTextOn } from "../StressTest.js";
import type { MessageHandlers } from "./dispatch.js";
import type { EditLanding, RunEdit } from "./types.js";

/** #337: the text being edited inline: where its literal lives, or that the agent will change it. */
type TextSourceState =
  | { src: string; info: Extract<TextInfo, { editable: true }>; count: number }
  | { src: string; agent: string; count: number };

/** `src/data/invoices.ts:14` for the editor chip. */
export function textWhere(info: Extract<TextInfo, { editable: true }>): string {
  if (info.at) return info.at.replace(/^(.+?:\d+):\d+$/, "$1");
  return info.file ? `${info.file}${info.line ? `:${info.line}` : ""}` : info.src;
}

/**
 * Inline text editing (#236, #337): a double-click in the app asks whether the text is static in
 * the source; if so the overlay edits it in place and the commit is a deterministic code edit.
 */
export function useTextEditing({
  api,
  pending,
  stressRef,
  setMoveNote,
  send,
  target,
  runEdit,
  routeField,
  landing: { setEdit, setAnchor, setUndoable, setUndoNote, setChain, setHistoryNote, refreshSession },
  setRightTab,
  setRightCollapsed,
  setPrompt,
  inputRef,
}: {
  api: InspaApi;
  /** An edit is running. */
  pending: boolean;
  /** The stress modes on in the active frame (#428): pseudo-text is never edited. */
  stressRef: MutableRefObject<StressMode[]>;
  setMoveNote: Dispatch<SetStateAction<{ message: string; prompt?: string } | null>>;
  send: (msg: UiToOverlayMessage) => void;
  /** The selection's edit target: what the agent changes when the text has no single literal. */
  target: MultiEditSelection | null;
  runEdit: RunEdit;
  routeField: () => { route?: string };
  landing: EditLanding;
  setRightTab: (t: RightTab) => void;
  setRightCollapsed: (collapsed: boolean) => void;
  setPrompt: Dispatch<SetStateAction<string>>;
  inputRef: RefObject<HTMLInputElement | null>;
}) {
  /** Inline text editing (#236): why a double-clicked text can't be edited in place. */
  const [textNote, setTextNote] = useState<{ message: string; text: string } | null>(null);
  /** #337: where the text being edited lives (or that the agent will change it), and how many elements share it. */
  const [textSource, setTextSource] = useState<TextSourceState | null>(null);
  /** #337: a committed edit of shared text, waiting for "This one only" vs "Everywhere (N)". */
  const [textChoice, setTextChoice] = useState<{ src: string; usage?: string; text: string; before: string } | null>(null);
  /** The latest inline-text handlers (#236), so the message listener needn't re-subscribe. */
  const textRef = useRef<{
    request: (src: string, usage: string | undefined, text: string, count?: number) => void;
    commit: (src: string, usage: string | undefined, text: string, before: string) => void;
  }>({ request: () => {}, commit: () => {} });
  // Inline text editing (#236): a double-click in the app asks whether the text is static in the
  // source; if so the overlay edits it in place and the commit is a deterministic code edit (no agent).
  const requestText = async (src: string, usage: string | undefined, text: string, count = 1) => {
    if (pending) return;
    if (stressTextOn(stressRef.current)) {
      setMoveNote({ message: STRESS_TEXT_REASON }); // the page shows pseudo-text (#428); shown over the canvas, whichever tab is open
      return;
    }
    setTextChoice(null);
    setTextSource(null);
    if (!api.readText || !api.editText) {
      setTextNote({ message: "This Inspa server can't edit text in place; use the prompt.", text });
      return;
    }
    try {
      const info = await api.readText(src, usage, text);
      if (info.editable || info.agent) {
        setTextNote(null);
        setTextSource(info.editable ? { src, info, count } : { src, agent: info.message, count });
        send({ type: "inspa:text-begin", version: PROTOCOL_VERSION, src });
        if (!info.editable || info.kind !== "jsx-text" || count > 1) {
          setRightTab("prompt");
          setRightCollapsed(false);
        }
        return;
      }
      setTextNote({ message: info.message, text });
    } catch (err) {
      setTextNote({ message: `Couldn't read the text's source: ${err instanceof Error ? err.message : String(err)}`, text });
    }
    setRightTab("prompt");
    setRightCollapsed(false);
  };
  const commitText = async (src: string, usage: string | undefined, text: string, before: string) => {
    if (!api.editText || pending) {
      send({ type: "inspa:text-revert", version: PROTOCOL_VERSION, src });
      return;
    }
    const where = textSource && textSource.src === src ? textSource : null;
    if (where && "agent" in where) {
      // No single literal (#337): the agent makes the change, labelled as such.
      send({ type: "inspa:text-revert", version: PROTOCOL_VERSION, src });
      setTextSource(null);
      if (target) void runEdit(target, `Change the text "${before}" to "${text}" on this element.`);
      return;
    }
    if (where && where.count > 1) {
      // Shared text (#337): ask before changing every element that shows it.
      setTextChoice({ src, ...(usage ? { usage } : {}), text, before });
      setRightTab("prompt");
      setRightCollapsed(false);
      return;
    }
    await applyText(src, usage, text, before, where?.info.at);
  };
  /** #337: "This one only" on shared text: the agent changes just the selected element. */
  const textThisOne = () => {
    const c = textChoice;
    const where = textSource;
    if (!c) return;
    setTextChoice(null);
    setTextSource(null);
    send({ type: "inspa:text-revert", version: PROTOCOL_VERSION, src: c.src });
    if (!target) return;
    const lives = where && !("agent" in where) ? ` The text comes from ${textWhere(where.info)}, which ${where.count} elements on the page show.` : "";
    void runEdit(target, `Change the text "${c.before}" to "${c.text}" on this element only.${lives} Leave the other elements' text as it is.`);
  };
  const textEverywhere = () => {
    const c = textChoice;
    if (!c) return;
    setTextChoice(null);
    void applyText(c.src, c.usage, c.text, c.before, textSource && !("agent" in textSource) ? textSource.info.at : undefined);
  };
  const textCancelChoice = () => {
    const c = textChoice;
    setTextChoice(null);
    setTextSource(null);
    if (c) send({ type: "inspa:text-revert", version: PROTOCOL_VERSION, src: c.src });
  };
  const applyText = async (src: string, usage: string | undefined, text: string, before: string, at?: string) => {
    if (!api.editText) return;
    setTextSource(null);
    setUndoable(false);
    setUndoNote(null);
    setTextNote(null);
    setEdit({ kind: "pending", progress: "Changing the text…" });
    try {
      const res = await api.editText({ src, ...(usage ? { usage } : {}), text, expect: before, ...(at ? { at } : {}), ...routeField() });
      setEdit({ kind: "done", summary: res.message, files: res.files, diffs: parseDiffs(res.diffs) });
      setAnchor(res.src);
      setUndoable(res.files.length > 0 && !!api.undo);
      if (res.files.length) {
        setChain((c) => [...c, res.message]);
        setHistoryNote(null);
        void refreshSession();
      }
    } catch (err) {
      send({ type: "inspa:text-revert", version: PROTOCOL_VERSION, src });
      const message = err instanceof Error ? err.message : String(err);
      const reason = err instanceof ApiError ? err.reason : undefined;
      if (reason === "unchanged") setEdit({ kind: "idle" });
      else if (reason === "expression" || reason === "mixed" || reason === "empty") {
        setEdit({ kind: "idle" });
        setTextNote({ message, text: before });
      } else setEdit({ kind: "error", message: `Couldn't change the text: ${message}`, ...(reason ? { reason } : {}) });
    }
  };
  const textToPrompt = () => {
    if (!textNote) return;
    setPrompt(`Change the text "${textNote.text}" to: `);
    setTextNote(null);
    setRightTab("prompt");
    setRightCollapsed(false);
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (el && !el.disabled) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    });
  };
  textRef.current = {
    request: (src, usage, text, count) => void requestText(src, usage, text, count),
    commit: (src, usage, text, before) => void commitText(src, usage, text, before),
  };
  const onMessage = {
    "inspa:text-request": (msg) => {
      textRef.current.request(msg.src, msg.usage, msg.text, msg.count);
    },
    "inspa:text-commit": (msg) => {
      textRef.current.commit(msg.src, msg.usage, msg.text, msg.before);
    },
    "inspa:text-cancel": (msg) => {
      setTextSource((t) => (t && t.src === msg.src ? null : t));
    },
  } satisfies MessageHandlers;
  return { textNote, setTextNote, textSource, textChoice, textThisOne, textEverywhere, textCancelChoice, textToPrompt, onMessage };
}
