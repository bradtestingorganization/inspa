/**
 * SF-8 drop (master doc › E12 Surfaces): what a drop on the window does, decided from where it lands (while dragging,
 * the browser only says "Files"; whether one is a folder is known at the drop). Free of React so it is tested alone.
 */

import { ATTACHMENT_TYPES } from "../composer/store.js";
import type { ElementRef } from "../overlay/selection.js";

export type DropTarget = { kind: "composer" } | { kind: "element"; name: string; frame?: string; el?: ElementRef } | { kind: "canvas" };

/**
 * What is under the pointer: the composer takes files itself; a frame's element gets them as a reference. `frame` is
 * the frame's id, so the overlay's box can sit over it and the drop can make it the prompt's target.
 */
export function dropTarget(el: Element | null): DropTarget {
  if (!el?.closest) return { kind: "canvas" };
  if (el.closest('[data-testid="composer"]')) return { kind: "composer" };
  const frame = el.closest<HTMLElement>("[data-frame]");
  if (frame) {
    const name = frame.getAttribute("data-frame-name") ?? frame.getAttribute("aria-label")?.split(",")[0] ?? "";
    // A frame named only by its route ("/") reads as a screen, not a slash.
    const named = name.trim().replace(/^\/+$/, "");
    const id = frame.getAttribute("data-frame");
    return id ? { kind: "element", name: named || "this screen", frame: id } : { kind: "element", name: named || "this screen" };
  }
  return { kind: "canvas" };
}

/**
 * The frame target narrowed to the element under the pointer (found on the frame's box tree, as hover finds it): the
 * overlay says its name ("Drop on InvoiceTable") and the drop makes it the prompt's target. No element: the frame.
 */
export function onElement(target: DropTarget, el: ElementRef | null): DropTarget {
  if (target.kind !== "element" || !target.frame || !el || el.frameId !== target.frame) return target;
  return { kind: "element", name: el.name, frame: target.frame, el };
}

const sameEl = (a?: ElementRef, b?: ElementRef): boolean => a === b || (!!a && !!b && a.src === b.src && a.nth === b.nth);

/** Two aims at the same target (the overlay keeps the same object, so moving within one element re-renders nothing). */
export const sameTarget = (a: DropTarget, b: DropTarget): boolean =>
  a.kind === b.kind && (a.kind !== "element" || (b.kind === "element" && a.name === b.name && a.frame === b.frame && sameEl(a.el, b.el)));

/**
 * The overlay's two lines: where it lands, then what the drop does (a folder always opens as a project). `images`:
 * every dragged item is an image and the host can put one on the canvas, so a drop on empty canvas makes image notes.
 */
export function dropText(target: DropTarget, images = false, link = false): { where: string; does: string } {
  if (target.kind === "composer") return { where: "Drop on the composer", does: link ? "to attach the link to your prompt" : "to attach to your prompt" };
  if (target.kind === "element") return { where: `Drop on ${target.name}`, does: "to attach as a reference" };
  // A link is never a folder or an image note (its bytes are another site's): it goes to the prompt. The link itself
  // isn't shown, since an address can carry any word.
  if (link) return { where: "Drop on the canvas", does: "to attach the link to your prompt" };
  if (images) return { where: "Drop on the canvas", does: "to make an image note" };
  return { where: "Drop on the canvas", does: "to attach to your prompt · a folder opens as a project" };
}

/**
 * A link dragged in from another app or a browser tab: it carries `text/uri-list` and no files (a browser's image drag
 * carries both, and then the files win). A drag that began inside the editor (a Library card, a Layers row, a link in
 * the chrome) is the editor's own, never a drop: `internal` says one is under way.
 */
export function isLinkDrag(types: ArrayLike<string> | null | undefined, internal = false): boolean {
  const list = Array.from(types ?? []);
  return !internal && !list.includes("Files") && list.includes("text/uri-list");
}

/**
 * The web links a drop carries, one per line: `text/uri-list` (its `#` lines are comments), else `text/plain`. Only
 * http and https: a `javascript:` or `file:` address is never put in a prompt. Empty when none is left.
 */
export function droppedLinks(data: { getData(type: string): string } | null | undefined): string[] {
  if (!data) return [];
  const read = (type: string) => {
    try {
      return data.getData(type) ?? "";
    } catch {
      return "";
    }
  };
  const lines = (read("text/uri-list") || read("text/plain"))
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
  const out: string[] = [];
  for (const l of lines) {
    try {
      const u = new URL(l);
      if ((u.protocol === "http:" || u.protocol === "https:") && !out.includes(u.href)) out.push(u.href);
    } catch {
      // Not an address: plain text dragged in.
    }
  }
  return out;
}

/** Image types the canvas keeps as image notes (the layout's stored images: PNG, JPEG, WebP, GIF). */
export const NOTE_IMAGE_TYPES: readonly string[] = ["image/png", "image/jpeg", "image/webp", "image/gif"];

/** Every dragged item is an image a note can hold (while dragging, the browser gives each item's type, not its bytes). */
export function allImages(items: ArrayLike<{ kind?: string; type?: string }> | null | undefined): boolean {
  const list = Array.from(items ?? []);
  return list.length > 0 && list.every((i) => (!i.kind || i.kind === "file") && NOTE_IMAGE_TYPES.includes(i.type ?? ""));
}

/** The dropped files split into the images a note can hold and the rest (which attach to the prompt as before). */
export function splitImages<F extends { type: string }>(files: readonly F[]): { images: F[]; others: F[] } {
  const images: F[] = [];
  const others: F[] = [];
  for (const f of files) (NOTE_IMAGE_TYPES.includes(f.type) ? images : others).push(f);
  return { images, others };
}

/**
 * The dropped files split into what the composer attaches itself (CM-6: PNG, JPEG or WebP, `attachable`) and the
 * rest (a PDF, a GIF, a doc), which goes to the project's context as a reference every run can read.
 */
export function splitReferences<F extends { type: string }>(files: readonly F[]): { attach: F[]; context: F[] } {
  const attach: F[] = [];
  const context: F[] = [];
  for (const f of files) (ATTACHMENT_TYPES.includes(f.type) ? attach : context).push(f);
  return { attach, context };
}

/** What the toast says once the references are saved: past tense, no full stop (SF-4). */
export function contextToast(names: readonly string[]): string {
  if (names.length === 1) return `Added ${names[0]} to the project's context`;
  return `Added ${names.length} files to the project's context`;
}

/** Where the n-th of several dropped images goes: a step down and right of the last, so none hides another. */
export const IMAGE_STEP = 32;
export const imageAt = (at: { x: number; y: number }, n: number): { x: number; y: number } => ({
  x: Math.round(at.x + n * IMAGE_STEP),
  y: Math.round(at.y + n * IMAGE_STEP),
});

interface EntryLike {
  isDirectory?: boolean;
}
interface ItemLike {
  kind?: string;
  webkitGetAsEntry?: () => EntryLike | null;
  getAsFile?: () => (File & { path?: string }) | null;
}

/**
 * The first dropped folder, or null. Its path is the host's to resolve (a desktop host's File carries `path`); a
 * browser gives only the name, so the host is passed what there is and opens its picker when that is not enough.
 */
export function droppedFolder(items: ArrayLike<ItemLike> | null | undefined): { name: string; path?: string } | null {
  for (const item of Array.from(items ?? [])) {
    if (item.kind && item.kind !== "file") continue;
    const entry = item.webkitGetAsEntry?.();
    if (!entry?.isDirectory) continue;
    const file = item.getAsFile?.() ?? null;
    const name = (entry as { name?: string }).name ?? file?.name ?? "";
    return file?.path ? { name, path: file.path } : { name };
  }
  return null;
}
