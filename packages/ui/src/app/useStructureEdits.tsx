import { type MutableRefObject, useRef, useState } from "react";
import { ApiError, type InspaApi, parseDiffs, type ProposalInfo } from "../api.js";
import { unwrapState, wrapState } from "../commands.js";
import type { CatalogComponent, ComponentView } from "../components.js";
import { CreateComponentDialog } from "../CreateComponent.js";
import { ghost } from "../motion.js";
import { siteOf } from "../design.js";
import type { AppCommandContext } from "../palette/index.js";
import { PROTOCOL_VERSION, type Selection, type UiToOverlayMessage } from "../protocol.js";
import type { ShortcutHandlers } from "./dispatch.js";
import type { EditLanding } from "./types.js";

/**
 * Edits to the page's structure that write the JSX directly, each one History step: create a
 * component from the selection (#408), duplicate / delete (#381), wrap in a stack (#367),
 * unwrap (#491) and detach an instance (#495).
 */
export function useStructureEdits({
  api,
  pending,
  historyBusy,
  editingRef,
  selection,
  selectionRef,
  multi,
  multiOn,
  shared,
  componentView,
  catalog,
  setCatalog,
  routeField,
  send,
  clearSelection,
  deletedRef,
  selectInserted,
  setStructureNote,
  onProposal,
  landing: { setEdit, setAnchor, setUndoable, setUndoNote, setChain, setHistoryNote, refreshSession },
}: {
  /** A component proposal was made (it goes on the canvas's Scratch; the overlay outlines its origin). */
  onProposal?: ((p: ProposalInfo) => void) | undefined;
  api: InspaApi;
  /** An edit is running. */
  pending: boolean;
  historyBusy: boolean;
  /** An agent edit is running, read when a key or a response arrives. */
  editingRef: MutableRefObject<boolean>;
  selection: Selection | null;
  selectionRef: MutableRefObject<Selection | null>;
  multi: Selection[];
  multiOn: boolean;
  /** The selection when it is an instance of a shared component (it has a call site). */
  shared: Selection | null;
  componentView: ComponentView | null;
  catalog: CatalogComponent[] | null;
  setCatalog: (catalog: CatalogComponent[] | null) => void;
  routeField: () => { route?: string };
  send: (msg: UiToOverlayMessage) => void;
  clearSelection: () => void;
  /** Set when Delete cleared the selection itself, so the overlay's deselect echo keeps the result. */
  deletedRef: MutableRefObject<boolean>;
  /** Select an element once hot reload has rendered it (the Library insert's retry loop). */
  selectInserted: (src: string, name: string, text?: string) => void;
  setStructureNote: (note: string | null) => void;
  landing: EditLanding;
}) {
  // Create component from selection (#408): one direct edit, like a move.
  const [createFor, setCreateFor] = useState<{ src: string; label: string } | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const createLabel = selection && !multiOn ? `<${selection.usage ? selection.component : selection.tag}>` : null;
  const canCreateComponent = !!api.createComponent && !!createLabel && !pending && !editingRef.current;
  const openCreateComponent = () => {
    if (!selection || !createLabel) return;
    setCreateError(null);
    setCreateFor({ src: selection.usage ?? selection.src, label: createLabel });
  };
  const createComponentNow = (name: string, straight = true) => {
    if (!createFor) return;
    // Ink's Scratch rule: a proposal in `.inspa/proposals`, shown in Scratch; nothing in the repo changes until Promote.
    if (!straight && api.createProposal) {
      setCreating(true);
      setCreateError(null);
      setUndoable(false);
      setUndoNote(null);
      api.createProposal({ src: createFor.src, name, ...routeField() }).then(
        (res) => {
          setCreating(false);
          setCreateFor(null);
          setEdit({ kind: "done", summary: `Proposed <${name}> in Scratch. Nothing in your repo changed: name it, add variants, then Promote it from the canvas.`, files: res.files });
          setUndoable(res.files.length > 0 && !!api.undo);
          setChain((c) => [...c, res.message]);
          setHistoryNote(null);
          onProposal?.(res.proposal);
          void refreshSession();
        },
        (err: unknown) => {
          setCreating(false);
          setCreateError(err instanceof Error ? err.message : String(err));
        },
      );
      return;
    }
    if (!api.createComponent) return;
    setCreating(true);
    setCreateError(null);
    setUndoable(false);
    setUndoNote(null);
    api.createComponent({ src: createFor.src, name, ...routeField() }).then(
      (res) => {
        // Ink v8: a ghost of the selection flies into the System tab, where the new component now is.
        if (res.files.length) void ghost(document.querySelector('[data-testid="selection-chip"]'), document.querySelector('[role="tab"][id$="-system"], [role="tab"]:nth-of-type(2)'), "ip-ghost--comp", 620);
        setCreating(false);
        setCreateFor(null);
        setEdit({ kind: "done", summary: res.message, files: res.files, diffs: parseDiffs(res.diffs) });
        setAnchor(res.src);
        setUndoable(res.files.length > 0 && !!api.undo);
        setCatalog(null); // the new component shows up in the catalog / Library
        if (res.files.length) {
          setChain((c) => [...c, res.message]);
          setHistoryNote(null);
          void refreshSession();
        }
      },
      (err: unknown) => {
        setCreating(false);
        setCreateError(err instanceof Error ? err.message : String(err));
      },
    );
  };
  // Duplicate / delete (#381): ⌘/Ctrl+D copies the selected JSX right after itself, Delete/Backspace
  // removes it, no agent, as one History step (Undo works). A multi-selection is one step. The copy
  // is selected after hot reload; refusals (a component's root, a `.map` item, an expression) show
  // a short note and change nothing.
  const structureNow = (op: "duplicate" | "delete"): boolean => {
    const sel = selectionRef.current;
    if (!api.structureEdit || !sel || editingRef.current || historyBusy) return false;
    const targets = multi.length > 1 ? multi : [sel];
    const srcs = [...new Set(targets.map((t) => siteOf(t)))];
    setStructureNote(null);
    setUndoable(false);
    setUndoNote(null);
    const what = targets.length > 1 ? `${targets.length} elements` : `<${sel.component || sel.tag}>`;
    setEdit({ kind: "pending", progress: `${op === "duplicate" ? "Duplicating" : "Deleting"} ${what}…` });
    api.structureEdit({ op, srcs, ...routeField() }).then(
      (res) => {
        // The deleted elements are gone: drop the selection first (it resets the result, set next).
        if (op === "delete") {
          deletedRef.current = true;
          clearSelection();
        }
        setEdit({ kind: "done", summary: res.message, files: res.files, diffs: parseDiffs(res.diffs) });
        setAnchor(res.src);
        setUndoable(res.files.length > 0 && !!api.undo);
        if (res.files.length) {
          setChain((c) => [...c, res.message]);
          setHistoryNote(null);
          void refreshSession();
        }
        if (op === "duplicate" && res.srcs[0]) selectInserted(res.srcs[0], sel.component, sel.text);
      },
      (err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        const reason = err instanceof ApiError ? err.reason : undefined;
        if (reason && reason !== "busy" && reason !== "invalid-request") {
          setEdit({ kind: "idle" });
          setStructureNote(message);
        } else setEdit({ kind: "error", message: `Couldn't ${op} it: ${message}`, ...(reason ? { reason } : {}) });
      },
    );
    return true;
  };
  // Wrap in stack (#367): the multi-selected siblings wrapped in one flex container, no agent;
  // then the new container is selected (retried until the hot reload has rendered it).
  const wrapTarget = useRef<{ src: string; until: number } | null>(null);
  const wrapSel = wrapState(multiOn ? multi : selection ? [selection] : []);
  const wrapReason = !api.wrapElements ? "This server can't wrap elements" : "reason" in wrapSel ? wrapSel.reason : null;
  const wrapInStack = async (): Promise<boolean> => {
    if (!api.wrapElements || pending || "reason" in wrapSel) return false;
    setUndoable(false);
    setUndoNote(null);
    setEdit({ kind: "pending", progress: `Wrapping ${wrapSel.items.length} elements…` });
    try {
      const res = await api.wrapElements({ items: wrapSel.items, ...routeField() });
      setEdit({ kind: "done", summary: res.message, files: res.files, diffs: parseDiffs(res.diffs) });
      setAnchor(res.src);
      setUndoable(res.files.length > 0 && !!api.undo);
      if (res.files.length) {
        setChain((c) => [...c, res.message]);
        setHistoryNote(null);
        void refreshSession();
      }
      if (res.src) {
        const target = { src: res.src, until: Date.now() + 5000 };
        wrapTarget.current = target;
        const tick = () => {
          if (wrapTarget.current !== target) return;
          const cur = selectionRef.current;
          const done = !!cur && (cur.src === target.src || cur.usage === target.src);
          if (Date.now() > target.until) {
            wrapTarget.current = null;
            return;
          }
          if (!done) send({ type: "inspa:select-src", version: PROTOCOL_VERSION, src: target.src });
          setTimeout(tick, 300);
        };
        setTimeout(tick, 150);
      }
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const reason = err instanceof ApiError ? err.reason : undefined;
      setEdit({ kind: "error", message: `Couldn't wrap in a stack: ${message}`, ...(reason ? { reason } : {}) });
      return false;
    }
  };
  /** Select `src` once the hot reload has rendered it (retried for a few seconds, like wrap). */
  const selectWhenRendered = (src: string) => {
    const target = { src, until: Date.now() + 5000 };
    wrapTarget.current = target;
    const tick = () => {
      if (wrapTarget.current !== target) return;
      const cur = selectionRef.current;
      const done = !!cur && (cur.src === target.src || cur.usage === target.src);
      if (Date.now() > target.until) {
        wrapTarget.current = null;
        return;
      }
      if (!done) send({ type: "inspa:select-src", version: PROTOCOL_VERSION, src: target.src });
      setTimeout(tick, 300);
    };
    setTimeout(tick, 150);
  };
  // Unwrap (#491): the selected wrapper replaced by its children, no agent; then the first kept
  // child is selected (retried until the hot reload has rendered it, like wrap).
  const unwrapSel = unwrapState(multiOn ? multi : selection ? [selection] : []);
  const unwrapReason = !api.unwrapElement ? "This server can't unwrap elements" : "reason" in unwrapSel ? unwrapSel.reason : null;
  const unwrapNow = async (): Promise<boolean> => {
    if (!api.unwrapElement || pending || "reason" in unwrapSel) return false;
    setUndoable(false);
    setUndoNote(null);
    setEdit({ kind: "pending", progress: "Unwrapping…" });
    try {
      const res = await api.unwrapElement({ src: unwrapSel.src, ...routeField() });
      setEdit({ kind: "done", summary: res.message, files: res.files, diffs: parseDiffs(res.diffs) });
      setAnchor(res.src);
      setUndoable(res.files.length > 0 && !!api.undo);
      if (res.files.length) {
        setChain((c) => [...c, res.message]);
        setHistoryNote(null);
        void refreshSession();
      }
      if (res.src) selectWhenRendered(res.src);
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const reason = err instanceof ApiError ? err.reason : undefined;
      setEdit({ kind: "error", message: `Couldn't unwrap: ${message}`, ...(reason ? { reason } : {}) });
      return false;
    }
  };
  // Detach instance (#495): the selected repo component instance inlined as plain JSX at its call
  // site, no agent; then the inlined element is selected.
  const detachSite = shared?.usage && !multiOn && !componentView ? shared.usage : null;
  const detachReason = !api.detachInstance ? "This server can't detach instances" : !detachSite ? "Select a component instance" : null;
  const detachNow = async (): Promise<boolean> => {
    if (!api.detachInstance || pending || !detachSite) return false;
    setUndoable(false);
    setUndoNote(null);
    setEdit({ kind: "pending", progress: "Detaching…" });
    try {
      const res = await api.detachInstance({ src: detachSite, ...routeField() });
      setEdit({ kind: "done", summary: res.message, files: res.files, diffs: parseDiffs(res.diffs) });
      setAnchor(res.src);
      setUndoable(res.files.length > 0 && !!api.undo);
      if (res.files.length) {
        setChain((c) => [...c, res.message]);
        setHistoryNote(null);
        void refreshSession();
      }
      if (res.src) selectWhenRendered(res.src);
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const reason = err instanceof ApiError ? err.reason : undefined;
      setEdit({ kind: "error", message: `Couldn't detach: ${message}`, ...(reason ? { reason } : {}) });
      return false;
    }
  };
  const createDialog = createFor && (
    <CreateComponentDialog
      label={createFor.label}
      taken={(catalog ?? []).map((c) => c.name)}
      busy={creating}
      error={createError}
      canPropose={!!api.createProposal}
      onCreate={createComponentNow}
      onClose={() => !creating && setCreateFor(null)}
    />
  );
  const shortcuts = {
    "duplicate": () => {
      return structureNow("duplicate");
    },
    "delete": () => {
      return structureNow("delete");
    },
    "wrap": () => {
      if (wrapReason || pending) return false;
      void wrapInStack();
      return true;
    },
    "unwrap": () => {
      if (unwrapReason || pending) return false;
      void unwrapNow();
      return true;
    },
  } satisfies ShortcutHandlers;
  const commands = {
    createComponentLabel: api.createComponent ? createLabel : null,
    canCreateComponent,
    openCreateComponent,
    multiCount: multiOn ? multi.length : 0,
    canStructureEdit: !!api.structureEdit,
    structure: (op) => void structureNow(op),
    wrapReason,
    wrap: () => void wrapInStack(),
    unwrapReason,
    unwrap: () => void unwrapNow(),
    detachReason,
    detach: () => void detachNow(),
  } satisfies Partial<AppCommandContext>;
  return { createLabel, canCreateComponent, openCreateComponent, createDialog, wrapTarget, detachNow, shortcuts, commands };
}
