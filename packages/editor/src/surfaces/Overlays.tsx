/**
 * Three more surfaces (master doc › E12 Surfaces): the confirm dialog (SF-5, `confirm()` resolves true or false), the
 * drop overlay (SF-8: files dragged over the window say where they go; dropped, they attach to the composer) and
 * system notifications (SF-9: when the agent finishes while this window is hidden, the OS says so, once permission
 * is given; it is asked for the first time an agent starts working).
 */
import { useEffect, useState, useSyncExternalStore } from "react";
import { useCommands, useSession } from "../stores.js";
import { toast } from "./toasts.js";

export interface ConfirmOptions {
  title: string;
  body?: string;
  /** The action's word ("Reset"); Cancel is always there. */
  action: string;
  danger?: boolean;
}

interface Pending extends ConfirmOptions {
  resolve: (ok: boolean) => void;
}

let pending: Pending | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** Asks the person; one at a time (a second ask answers the first with no). */
export function confirm(opts: ConfirmOptions): Promise<boolean> {
  pending?.resolve(false);
  return new Promise<boolean>((resolve) => {
    pending = { ...opts, resolve };
    emit();
  });
}

function settle(ok: boolean) {
  const p = pending;
  pending = null;
  emit();
  p?.resolve(ok);
}

export function ConfirmDialog() {
  const p = useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => pending,
    () => null,
  );
  useEffect(() => {
    if (!p) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      settle(false);
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [p]);
  if (!p) return null;
  return (
    <div className="e-scrim ed-confirm-scrim" onPointerDown={() => settle(false)}>
      <div
        className="e-sheet e-sheet--md ed-confirm-box"
        role="alertdialog"
        aria-modal="true"
        aria-label={p.title}
        data-testid="editor-confirm"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="e-sheet-b ed-col">
          <b>{p.title}</b>
          {p.body && <span className="ed-quiet">{p.body}</span>}
          <div className="ed-row">
            <button type="button" className="ip-kit-btn ip-kit-btn--ghost" onClick={() => settle(false)} data-autofocus autoFocus>
              Cancel
            </button>
            <button
              type="button"
              className={p.danger ? "ip-kit-btn ip-kit-btn--danger" : "ip-kit-btn ip-kit-btn--primary"}
              onClick={() => settle(true)}
              data-testid="editor-confirm-ok"
            >
              {p.action}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");

export function DropOverlay() {
  // The composer's host command (CM-6); the host may leave it out.
  const { attach } = useCommands() as { attach?: (files?: readonly File[]) => void };
  const [over, setOver] = useState(false);
  useEffect(() => {
    let depth = 0;
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth++;
      setOver(true);
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setOver(false);
    };
    const dragover = (e: DragEvent) => hasFiles(e) && e.preventDefault();
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setOver(false);
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (!files.length) return;
      // Over the composer, it takes them itself.
      if ((e.target as Element | null)?.closest?.('[data-testid="composer"]')) return;
      if (attach) attach(files);
      else toast("Drop files on the composer to attach them");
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
  }, [attach]);
  if (!over) return null;
  return (
    <div className="ed-drop" role="status" data-testid="editor-drop">
      <span className="v-banner v-banner--live">Drop to attach to your prompt</span>
    </div>
  );
}

/** SF-9: a system notification when the agent finishes in a window nobody is looking at. */
export function SystemNotifications() {
  const agent = useSession((s) => s.agent);
  const [was, setWas] = useState(agent);
  useEffect(() => {
    if (agent === was) return;
    setWas(agent);
    if (typeof Notification === "undefined") return;
    if (agent === "working" && Notification.permission === "default") void Notification.requestPermission();
    if (agent === "idle" && was === "working" && document.hidden && Notification.permission === "granted") {
      try {
        new Notification("inspa", { body: "Your agent finished", silent: false });
      } catch {
        // A browser that can't notify: the window's own surfaces still say it.
      }
    }
  }, [agent, was]);
  return null;
}
