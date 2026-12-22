/**
 * Three more surfaces (master doc › E12 Surfaces): the confirm dialog (SF-7, `confirm()` resolves true or false), the
 * drop overlay (SF-8: files dragged over the window say where they land and what the drop does; dropped, they attach
 * to the composer, and a folder opens as a project) and system notifications (SF-9: when a run lands or needs you while
 * inspa is in the background, the host's `notify` says so; clicking it returns to the place, notify.ts).
 */
import { flipTo, liquid, springs } from "@inspa/kit/motion";
import { useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { attachFilesToComposer, attachToComposer } from "../composer/attach.js";
import { panelLink } from "../panels/panelLink.js";
import type { RunsStore } from "../runs/store.js";
import { useCommands, useDocApi, useSession, useSessionApi, useViewApi, type ContextInput } from "../stores.js";
import { addContextFile } from "../context/ContextChips.js";
import { hitTest, refOf, type BoxTree } from "../overlay/hit.js";
import { OverlayContext } from "../overlay/selection.js";
import { boxTreeOf, frameAt } from "../panels/libraryDrag.js";
import { iframeOf } from "../layers/frameTree.js";
import { toCanvas } from "../camera.js";
import {
  allImages,
  droppedFolder,
  droppedLinks,
  dropTarget,
  dropText,
  imageAt,
  isLinkDrag,
  onElement,
  sameTarget,
  splitImages,
  splitReferences,
  contextToast,
  type DropTarget,
} from "./drop.js";
import { browserNotify, inBackground, runNotes, type NotifyCommand } from "./notify.js";
import { toast } from "./toasts.js";

export interface ConfirmOptions {
  title: string;
  body?: string;
  /** The action's word ("Reset"), never "OK"; Cancel is always there. */
  action: string;
  danger?: boolean;
  /**
   * Where focus goes back to, and what the dialog rises from, when the control that asked is gone by then (a popover
   * row that closed its popover). Defaults to the focused element.
   */
  opener?: HTMLElement | null;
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
  const opener = pending?.opener ?? opts.opener ?? (active instanceof HTMLElement && active !== document.body ? active : null);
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

/**
 * V3-11 MO-SF-10: the confirm rises out of the button that asked (liquid.morph from its rect, the dialog's 20 px
 * corners kept by the clip); with no opener on screen it enters on glide. Reduced motion: liquid's fade.
 */
function useConfirmMotion(ref: RefObject<HTMLElement | null>, p: unknown) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !p) return;
    const opener = (p as { opener?: HTMLElement | null }).opener;
    const r = opener?.isConnected ? opener.getBoundingClientRect() : null;
    if (r && r.width > 0 && r.height > 0)
      void liquid.morph(el, { left: r.left, top: r.top, width: r.width, height: r.height }, { spring: "glide", radius: 20 });
    else void liquid.enter(el, { spring: "glide" });
  }, [ref, p]);
}

export function ConfirmDialog() {
  const p = useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => pending,
    () => null,
  );
  const box = useRef<HTMLDivElement>(null);
  useConfirmMotion(box, p);
  useEffect(() => {
    if (!p) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Esc closes only this, the top surface, at once.
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      settle(false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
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
        data-surface="dialog"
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

/** The element's box on screen: its frame-px box scaled by how big the frame's page is drawn. */
function elementRect(frameId: string, box: { x: number; y: number; width: number; height: number }): Pick<DOMRect, "left" | "top" | "right" | "bottom"> | null {
  const iframe = iframeOf(frameId);
  if (!iframe?.offsetWidth) return null;
  const r = iframe.getBoundingClientRect();
  const k = r.width / iframe.offsetWidth;
  const left = r.left + box.x * k;
  const top = r.top + box.y * k;
  // Only the part the frame shows: a long table runs on below the frame's page.
  const clip = {
    left: Math.max(left, r.left),
    top: Math.max(top, r.top),
    right: Math.min(left + box.width * k, r.right),
    bottom: Math.min(top + box.height * k, r.bottom),
  };
  return clip.right > clip.left && clip.bottom > clip.top ? clip : null;
}

/**
 * Where the box goes over a frame: the element's box when one is under the pointer, else that frame's box, in the
 * overlay's own coordinates; null for a centred box.
 */
function boxOver(over: DropTarget | null, layer: HTMLElement | null): { left: number; top: number; width: number; height: number } | null {
  if (!over || !layer) return null;
  const l = layer.getBoundingClientRect();
  if (over.kind === "composer") {
    const comp = document.querySelector<HTMLElement>('[data-testid="composer"]');
    if (!comp) return null;
    const c = comp.getBoundingClientRect();
    return c.width > 0 && c.height > 0 ? { left: c.left - l.left, top: c.top - l.top, width: c.width, height: c.height } : null;
  }
  if (over.kind !== "element" || !over.frame) return null;
  const frame = document.querySelector<HTMLElement>(`[data-frame="${CSS.escape(over.frame)}"]`);
  if (!frame) return null;
  const f = (over.el && elementRect(over.frame, over.el.box)) || frame.getBoundingClientRect();
  // Kept inside the overlay, so a frame partly off screen still shows its whole message.
  const left = Math.max(f.left, l.left) - l.left;
  const top = Math.max(f.top, l.top) - l.top;
  const width = Math.min(f.right, l.right) - l.left - left;
  const height = Math.min(f.bottom, l.bottom) - l.top - top;
  return width > 0 && height > 0 ? { left, top, width, height } : null;
}

/** A box smaller than this can't hold its words: they go on one line just below it. */
const SMALL_BOX = { w: 240, h: 120 };

type DropCommands = {
  attach?: (files?: readonly File[]) => void;
  openFolder?: (folder?: { name: string; path?: string }) => void;
  addImageNote?: (file: File, at: { x: number; y: number }) => Promise<void>;
  /** `/api/context` POST also gives back the entry it saved, by its name in the context folder. */
  addContext?: (project: string, input: ContextInput) => Promise<{ count: number; entry?: { name?: string } }>;
};

/** Canvas point under client point (x, y), or null when it isn't over the canvas. */
function canvasPoint(x: number, y: number, camera: { x: number; y: number; zoom: number }): { x: number; y: number } | null {
  const el = document.querySelector<HTMLElement>('[data-testid="editor-canvas"]');
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (x < r.left || x > r.right || y < r.top || y > r.bottom) return null;
  return toCanvas(camera, x - r.left, y - r.top);
}

export function DropOverlay() {
  // The composer's host command (CM-6), the project popover's (SH-9) and the canvas notes' (SF-8 image note); the
  // host may leave any out.
  const { attach, openFolder, addImageNote, addContext } = useCommands() as DropCommands;
  // The project the references are saved to (Decisions › Context), read at the drop.
  const session = useSessionApi();
  const view = useViewApi();
  const doc = useDocApi();
  const overlay = useContext(OverlayContext);
  const [over, setOver] = useState<DropTarget | null>(null);
  // Every dragged item is an image the canvas can keep (only said when the host can keep one).
  const [images, setImages] = useState(false);
  // The drag carries a link from another app or tab (no files): it goes to the prompt.
  const [link, setLink] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const [rect, setRect] = useState<ReturnType<typeof boxOver>>(null);
  const prevBoxRect = useRef<{ left: number; top: number; width: number; height: number } | null>(null);
  useEnter(box, over !== null);
  // The drag shield lives exactly as long as the overlay: on with the first file drag, off at the drop or the leave.
  const dragging = over !== null;
  useEffect(() => {
    if (!dragging) {
      prevBoxRect.current = null;
      return;
    }
    document.documentElement.setAttribute("data-ed-dropping", "");
    return () => document.documentElement.removeAttribute("data-ed-dropping");
  }, [dragging]);
  useLayoutEffect(() => {
    setRect(boxOver(over, layer.current));
  }, [over]);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !over) return;
    const next = el.getBoundingClientRect();
    const prev = prevBoxRect.current;
    prevBoxRect.current = { left: next.left, top: next.top, width: next.width, height: next.height };
    if (prev && prev.width > 0 && (Math.abs(prev.left - next.left) > 1 || Math.abs(prev.top - next.top) > 1 || Math.abs(prev.width - next.width) > 1)) {
      flipTo(el, prev, { spring: springs.snap });
    }
  }, [over, rect]);
  useEffect(() => {
    let depth = 0;
    // Each frame's box tree, asked once per drag (the drag shield keeps the page from answering hit tests itself).
    let trees = new Map<string, BoxTree | null>();
    let last: { x: number; y: number } | null = null;
    // A drag that began in this window (a Library card, a Layers row, a link in the chrome) is the editor's own.
    let internal = false;
    // Files, or a link dragged in from elsewhere: what the overlay is for.
    const ours = (e: DragEvent) => hasFiles(e) || isLinkDrag(e.dataTransfer?.types, internal);
    // The element under a screen point, hit-tested as hover does (the component instance around the deepest box).
    const elementAt = (x: number, y: number, frameId: string) => {
      const canvas = document.querySelector<HTMLElement>('[data-testid="editor-canvas"]');
      if (!canvas) return null;
      const at = frameAt(doc.getState().frames, view.getState().camera, canvas.getBoundingClientRect(), x, y);
      if (!at || at.frame.id !== frameId) return null;
      if (!trees.has(frameId)) {
        trees.set(frameId, null);
        const mine = trees;
        void boxTreeOf(at.frame).then((tree) => {
          // A reply after the drag ended (or a new drag began) is dropped.
          if (mine !== trees || !tree) return;
          trees.set(frameId, tree);
          if (last) target(last.x, last.y, document.elementFromPoint(last.x, last.y));
        });
        return null;
      }
      const tree = trees.get(frameId);
      const hit = tree ? hitTest(tree, at.x, at.y) : null;
      return tree && hit ? refOf(frameId, tree, hit.i) : null;
    };
    const target = (x: number, y: number, el: Element | null): DropTarget => {
      const t = dropTarget(el);
      const next = t.kind === "element" && t.frame ? onElement(t, elementAt(x, y, t.frame)) : t;
      setOver((was) => (was && sameTarget(was, next) ? was : next));
      return next;
    };
    const reset = () => {
      depth = 0;
      trees = new Map();
      last = null;
      setOver(null);
    };
    // Says where it lands as the pointer moves; the same target keeps the same object, so nothing re-renders.
    const aim = (e: DragEvent) => {
      last = { x: e.clientX, y: e.clientY };
      target(e.clientX, e.clientY, e.target as Element | null);
      setImages(!!addImageNote && allImages(e.dataTransfer?.items));
      setLink(!hasFiles(e));
    };
    const enter = (e: DragEvent) => {
      if (!ours(e)) return;
      depth++;
      aim(e);
    };
    const leave = (e: DragEvent) => {
      if (!ours(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) reset();
    };
    const dragover = (e: DragEvent) => {
      if (!ours(e)) return;
      e.preventDefault();
      aim(e);
    };
    const drop = (e: DragEvent) => {
      if (!ours(e)) {
        internal = false;
        return;
      }
      e.preventDefault();
      // Where it landed, read before the drag's state goes (the element comes from this drag's box trees).
      const at = dropTarget(e.target as Element | null);
      const target = at.kind === "element" && at.frame ? onElement(at, elementAt(e.clientX, e.clientY, at.frame)) : at;
      reset();
      // A link (no files): it goes into the prompt, wherever it lands; on a frame, the element under it becomes the
      // prompt's target first, as for a file. The composer takes only files itself, so this puts the link there.
      if (!hasFiles(e)) {
        const links = droppedLinks(e.dataTransfer);
        if (!links.length) return;
        if (target.kind === "element" && target.el && overlay) overlay.getState().select(target.el);
        else if (target.kind === "element" && target.frame) view.getState().select(target.frame);
        if (!attachToComposer(links.join("\n"))) toast("Open the composer to attach a link");
        return;
      }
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
      if (target.kind === "composer") return;
      // On empty canvas, each image becomes an image note centred where it landed (SF-8); anything else attaches.
      if (target.kind === "canvas" && addImageNote) {
        const at = canvasPoint(e.clientX, e.clientY, view.getState().camera);
        const { images: pictures, others } = splitImages(files);
        if (at && pictures.length) {
          pictures.forEach((f, n) => void addImageNote(f, imageAt(at, n)));
          if (others.length) refer(others);
          return;
        }
      }
      // On a frame, a reference for a prompt about it: the element under the drop (else the frame) becomes the
      // prompt's target (CM-4 follows the selection; selecting the element selects its frame too), then the files
      // attach as for any drop.
      if (target.kind === "element" && target.el && overlay) overlay.getState().select(target.el);
      else if (target.kind === "element" && target.frame) view.getState().select(target.frame);
      refer(files);
    };
    // The files as references for the prompt: the images the composer takes are attached to it (CM-6); anything else
    // (a PDF, a GIF, a doc) is saved to the project's context, which every run reads (Decisions › Context), and the
    // prompt names it, so the run about this element reads it.
    const refer = (files: readonly File[]) => {
      const { attach: pics, context } = splitReferences(files);
      if (pics.length) {
        if (attach) attach(pics);
        else if (!attachFilesToComposer(pics)) toast("Drop files on the composer to attach them");
      }
      if (!context.length) return;
      if (!addContext) return void toast("Only PNG, JPEG or WebP images can be attached here");
      const project = session.getState().project ?? "";
      void Promise.all(context.map((f) => addContextFile((i) => addContext(project, i), f))).then(
        (saved) => {
          // The name it was saved under (the store slugs it and numbers a taken one), so the prompt points at this file.
          const names = saved.map((r, n) => r.entry?.name || context[n]!.name);
          toast(contextToast(names));
          attachToComposer(names.length === 1 ? `Use ${names[0]} from the project's context.` : `Use ${names.join(", ")} from the project's context.`);
        },
        (err: unknown) => toast(err instanceof Error ? err.message.replace(/\.$/, "") : "Couldn't add it to the project's context"),
      );
    };
    // A drag that ends without a drop or a last leave (it went back to another app): the next pointer move clears it.
    const settle = () => reset();
    const started = () => {
      internal = true;
    };
    const ended = () => {
      internal = false;
      reset();
    };
    // Capture, so a drag source that stops its own event is still seen.
    document.addEventListener("dragstart", started, true);
    document.addEventListener("dragenter", enter);
    document.addEventListener("dragleave", leave);
    document.addEventListener("dragover", dragover);
    document.addEventListener("drop", drop);
    document.addEventListener("dragend", ended);
    document.addEventListener("pointermove", settle);
    return () => {
      document.removeEventListener("dragenter", enter);
      document.removeEventListener("dragleave", leave);
      document.removeEventListener("dragover", dragover);
      document.removeEventListener("drop", drop);
      document.removeEventListener("dragstart", started, true);
      document.removeEventListener("dragend", ended);
      document.removeEventListener("pointermove", settle);
    };
  }, [attach, openFolder, addImageNote, addContext, session, view, doc, overlay]);
  if (!over) return null;
  const text = dropText(over, images, link);
  return (
    <div ref={layer} className="ed-drop" data-testid="editor-drop" data-surface="drop" data-state="open" data-motion="snap" data-target={over.kind}>
      <div
        ref={box}
        className="v-drop ed-drop-box"
        role="status"
        style={rect ?? undefined}
        data-small={rect && (rect.width < SMALL_BOX.w || rect.height < SMALL_BOX.h) ? "" : undefined}
        data-testid="editor-drop-box"
      >
        <span className="ed-drop-label">
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
            <path d="M8 3v10M3 8h10" />
          </svg>
          <span data-testid="editor-drop-where">{text.where}</span>
          <span className="d" data-testid="editor-drop-does">
            {text.does}
          </span>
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
 * History and changes, or Chat, where the run asks.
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
            else panelLink(view)?.getState().setOpen("chat");
          });
        }
      }),
    [store, view, notify],
  );
  return null;
}
