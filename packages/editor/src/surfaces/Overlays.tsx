/**
 * Three more surfaces (master doc › E12 Surfaces): the confirm dialog (SF-7, `confirm()` resolves true or false), the
 * drop overlay (SF-8: files dragged over the window say where they land and what the drop does; dropped, they attach
 * to the composer, and a folder opens as a project) and system notifications (SF-9: when a run lands or needs you while
 * inspa is in the background, the host's `notify` says so; clicking it returns to the place, notify.ts).
 */
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { attachFilesToComposer } from "../composer/attach.js";
import type { RunsStore } from "../runs/store.js";
import { useCommands, useSession, useViewApi } from "../stores.js";
import { dropTarget, dropText, droppedFolder, type DropTarget } from "./drop.js";
import { browserNotify, inBackground, runNotes, type NotifyCommand } from "./notify.js";
import { toast } from "./toasts.js";

export interface ConfirmOptions {
  title: string;
  body?: string;
  /** The action's word ("Reset"), never "OK"; Cancel is always there. */
  action: string;
  danger?: boolean;
}

interface Pending extends ConfirmOptions {
  resolve: (ok: boolean) => void;
  /** Where focus goes back to when it closes (focus returns to where it came from). */
  opener: HTMLElement | null;
}

let pending: Pending | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** Asks the person; one at a time (a second ask answers the first with no). */
export function confirm(opts: ConfirmOptions): Promise<boolean> {
  const active = typeof document === "undefined" ? null : document.activeElement;
  const opener = pending?.opener ?? (active instanceof HTMLElement && active !== document.body ? active : null);
  pending?.resolve(false);
  return new Promise<boolean>((resolve) => {
    pending = { ...opts, resolve, opener };
    emit();
  });
}

function settle(ok: boolean) {
  const p = pending;
  pending = null;
  emit();
  p?.opener?.focus();
  p?.resolve(ok);
}

/** Enters from the kit's starting pose (confirm: rise 8 px and fade, 220 ms; reduced motion keeps no movement). */
function useEnter(ref: RefObject<HTMLElement | null>, key: unknown) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !key) return;
    el.setAttribute("data-starting-style", "");
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => el.removeAttribute("data-starting-style"));
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [ref, key]);
}

export function ConfirmDialog() {
  const p = useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => pending,
    () => null,
  );
  const box = useRef<HTMLDivElement>(null);
  useEnter(box, p);
  useEffect(() => {
    if (!p) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Esc closes only this, the top surface, at once.
      e.preventDefault();
      e.stopPropagation();
      settle(false);
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [p]);
  if (!p) return null;
  return (
    <div className="ed-confirm-scrim" onPointerDown={() => settle(false)}>
      <div
        ref={box}
        className="v-confirm"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="ed-confirm-t"
        aria-describedby={p.body ? "ed-confirm-d" : undefined}
        data-testid="editor-confirm"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <b className="t" id="ed-confirm-t">
          {p.title}
        </b>
        {p.body && <p id="ed-confirm-d">{p.body}</p>}
        <div className="a">
          {/* biome-ignore lint/a11y/noAutofocus: a dialog puts focus on its safe choice */}
          <button type="button" onClick={() => settle(false)} data-testid="editor-confirm-cancel" autoFocus>
            Cancel
          </button>
          <button type="button" className={p.danger ? "danger" : "p"} onClick={() => settle(true)} data-testid="editor-confirm-ok">
            {p.action}
          </button>
        </div>
      </div>
    </div>
  );
}

const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
const sameTarget = (a: DropTarget, b: DropTarget) => a.kind === b.kind && (a.kind !== "element" || (b.kind === "element" && a.name === b.name));

type DropCommands = {
  attach?: (files?: readonly File[]) => void;
  openFolder?: (folder?: { name: string; path?: string }) => void;
};

export function DropOverlay() {
  // The composer's host command (CM-6) and the project popover's (SH-9); the host may leave either out.
  const { attach, openFolder } = useCommands() as DropCommands;
  const [over, setOver] = useState<DropTarget | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useEnter(box, over !== null);
  useEffect(() => {
    let depth = 0;
    // Says where it lands as the pointer moves; the same target keeps the same object, so nothing re-renders.
    const aim = (e: DragEvent) => {
      const next = dropTarget(e.target as Element | null);
      setOver((was) => (was && sameTarget(was, next) ? was : next));
    };
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth++;
      aim(e);
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setOver(null);
    };
    const dragover = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      aim(e);
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setOver(null);
      // A folder opens as a project, wherever it lands.
      const folder = droppedFolder(e.dataTransfer?.items);
      if (folder) {
        if (openFolder) openFolder(folder);
        else toast("Opening a folder isn't available here");
        return;
      }
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (!files.length) return;
      // Over the composer, it takes them itself.
      if ((e.target as Element | null)?.closest?.('[data-testid="composer"]')) return;
      if (attach) attach(files);
      else if (!attachFilesToComposer(files)) toast("Drop files on the composer to attach them");
    };
    document.addEventListener("dragenter", enter);
    document.addEventListener("dragleave", leave);
    document.addEventListener("dragover", dragover);
    document.addEventListener("drop", drop);
    return () => {
      document.removeEventListener("dragenter", enter);
      document.removeEventListener("dragleave", leave);
      document.removeEventListener("dragover", dragover);
      document.removeEventListener("drop", drop);
    };
  }, [attach, openFolder]);
  if (!over) return null;
  const text = dropText(over);
  return (
    <div className="ed-drop" data-testid="editor-drop" data-target={over.kind}>
      <div ref={box} className="v-drop ed-drop-box" role="status">
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
          <path d="M8 3v10M3 8h10" />
        </svg>
        <span data-testid="editor-drop-where">{text.where}</span>
        <span className="d" data-testid="editor-drop-does">
          {text.does}
        </span>
      </div>
    </div>
  );
}

/**
 * SF-9, permission: a browser host (no `notify` command) asks for the web permission the first time an agent starts
 * working, so a later landing can say so. A host with `notify` owns its own permission.
 */
export function SystemNotifications() {
  const agent = useSession((s) => s.agent);
  const { notify } = useCommands() as { notify?: NotifyCommand };
  useEffect(() => {
    if (notify || agent !== "working" || typeof Notification === "undefined") return;
    if (Notification.permission === "default") void Notification.requestPermission();
  }, [agent, notify]);
  return null;
}

/**
 * SF-9: a native notification when a run lands or needs you while inspa is in the background, through the host's
 * `notify` command (the web Notification API without one). Clicking it returns to the exact place: the landed turn in
 * History and changes, or the tray with the run's card.
 */
export function RunNotifications({ store }: { store: RunsStore }) {
  const view = useViewApi();
  const { notify } = useCommands() as { notify?: NotifyCommand };
  useEffect(
    () =>
      store.subscribe((s, prev) => {
        if (s.runs === prev.runs || !inBackground()) return;
        const send = notify ?? browserNotify;
        for (const note of runNotes(s.runs, prev.runs)) {
          const { to } = note;
          send({ title: note.title, body: note.body, tag: note.tag }, () => {
            if (to.kind === "landed") view.getState().openHistory(store.getState().runs.find((r) => r.id === to.runId)?.stepN ?? null);
            else store.getState().setTray(true);
          });
        }
      }),
    [store, view, notify],
  );
  return null;
}
