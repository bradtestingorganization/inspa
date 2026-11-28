/**
 * Blank-canvas drafts (#236, master doc › MODE-Drafts and C03-Canvas, Designer panel P0-7): an empty draft frame on the
 * canvas that library components are dragged into and arranged freely. Each placed item is the real component (its
 * Library harness render) with its default props, at a free position and size inside the draft. "Make code" hands the
 * arrangement (`draftLayout`) to the drafts lane's codegen (./draftCodegen.ts), which turns it into on-system flex/grid
 * code in `inspa/drafts/<draft>/`.
 *
 * Saved with the canvas layout as the workspace's `blankDrafts`. Pure; unit-tested. Every change returns a new list, so
 * the canvas's Undo takes back one step at a time.
 */
import type { LibraryProps } from "./library.js";

/** One component placed in a blank draft, in the draft's own coordinates (its top-left corner is 0, 0). */
export interface BlankDraftItem {
  id: string;
  /** The component's name (`Button`). */
  component: string;
  /** The file it is imported from, relative to the project root (`src/components/Button.tsx`). */
  import: string;
  /** The props it renders with: its Library defaults when dropped. */
  props: LibraryProps;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A blank draft frame on the canvas, in canvas coordinates. */
export interface BlankDraft {
  id: string;
  /** The draft's name, also its folder: `inspa/drafts/<draft>/` (lower-case letters, digits and hyphens). */
  draft: string;
  x: number;
  y: number;
  w: number;
  h: number;
  items: BlankDraftItem[];
}

/** What "Make code" sends to the codegen port: the draft's name and its items, in the draft's coordinates. */
export interface BlankDraftLayout {
  draft: string;
  items: Array<Pick<BlankDraftItem, "component" | "import" | "props" | "x" | "y" | "w" | "h">>;
}

export const BLANK_DRAFT_SIZE = { w: 1280, h: 800 };
/** The size a dropped component gets until it is resized. */
export const ITEM_SIZE = { w: 320, h: 160 };
/** The smallest an item can be resized to. */
export const MIN_ITEM = 24;
/** Most items one draft keeps, and most drafts a canvas keeps. */
export const MAX_ITEMS = 60;
export const MAX_BLANK_DRAFTS = 40;

/** Draft folder names: what core's `isDraftName` accepts (`inspa/drafts/<name>/`). */
export const DRAFT_NAME = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const positive = (v: unknown): v is number => finite(v) && v > 0;
const PROP_KEY = /^[A-Za-z_$][\w$-]{0,63}$/;

function parseProps(v: unknown): LibraryProps {
  const out: LibraryProps = {};
  if (!v || typeof v !== "object" || Array.isArray(v)) return out;
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (!PROP_KEY.test(k)) continue;
    if (typeof x === "string") out[k] = x.slice(0, 500);
    else if (typeof x === "boolean" || finite(x)) out[k] = x;
  }
  return out;
}

function parseItem(v: unknown): BlankDraftItem | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (typeof o.id !== "string" || !o.id || typeof o.component !== "string" || !o.component || typeof o.import !== "string" || !o.import) return null;
  if (!finite(o.x) || !finite(o.y) || !positive(o.w) || !positive(o.h)) return null;
  return { id: o.id, component: o.component, import: o.import, props: parseProps(o.props), x: o.x, y: o.y, w: o.w, h: o.h };
}

/** Well-formed blank drafts from untrusted JSON: a malformed draft or item, or a repeated id, is dropped. */
export function parseBlankDrafts(v: unknown): BlankDraft[] {
  if (!Array.isArray(v)) return [];
  const out: BlankDraft[] = [];
  for (const raw of v.slice(0, MAX_BLANK_DRAFTS)) {
    if (!raw || typeof raw !== "object") continue;
    const o = raw as Record<string, unknown>;
    if (typeof o.id !== "string" || !o.id || out.some((d) => d.id === o.id)) continue;
    if (typeof o.draft !== "string" || !DRAFT_NAME.test(o.draft)) continue;
    if (!finite(o.x) || !finite(o.y) || !positive(o.w) || !positive(o.h)) continue;
    const items: BlankDraftItem[] = [];
    for (const r of Array.isArray(o.items) ? o.items.slice(0, MAX_ITEMS) : []) {
      const item = parseItem(r);
      if (item && !items.some((x) => x.id === item.id)) items.push(item);
    }
    out.push({ id: o.id, draft: o.draft, x: o.x, y: o.y, w: o.w, h: o.h, items });
  }
  return out;
}

let seq = 0;
const newId = (prefix: string) => `${prefix}${Date.now().toString(36)}${(seq++).toString(36)}`;

/** A draft folder name from what the designer typed ("Welcome screen" → `welcome-screen`); empty when nothing is left. */
export function draftSlug(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/, "");
}

/** `base`, or `base-2`, `base-3`… : the first name no other draft in `drafts` (but `except`) has. */
export function uniqueDraftName(drafts: readonly BlankDraft[], base: string, except?: string): string {
  const root = draftSlug(base) || "blank-draft";
  const taken = new Set(drafts.filter((d) => d.id !== except).map((d) => d.draft));
  if (!taken.has(root)) return root;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const name = `${root.slice(0, 64 - suffix.length).replace(/-+$/, "")}${suffix}`;
    if (!taken.has(name)) return name;
  }
}

/** A new empty draft centred on `at`, named `blank-draft` (or the next free name). */
export function addBlankDraft(drafts: readonly BlankDraft[], at: { x: number; y: number }, name = "blank-draft"): { drafts: BlankDraft[]; id: string } {
  const id = newId("bd");
  const { w, h } = BLANK_DRAFT_SIZE;
  const draft: BlankDraft = { id, draft: uniqueDraftName(drafts, name), x: Math.round(at.x - w / 2), y: Math.round(at.y - h / 2), w, h, items: [] };
  return { drafts: [...drafts, draft], id };
}

/** Rename a draft (its folder name): slugged and made unique; an empty name keeps the old one. */
export function renameDraft(drafts: readonly BlankDraft[], id: string, text: string): BlankDraft[] {
  const d = drafts.find((x) => x.id === id);
  if (!d || !draftSlug(text)) return [...drafts];
  const draft = uniqueDraftName(drafts, text, id);
  return draft === d.draft ? [...drafts] : drafts.map((x) => (x.id === id ? { ...x, draft } : x));
}

export function removeDraft(drafts: readonly BlankDraft[], id: string): BlankDraft[] {
  return drafts.filter((d) => d.id !== id);
}

/** Move a whole draft frame (its items keep their places inside it). */
export function moveDraft(drafts: readonly BlankDraft[], id: string, dx: number, dy: number): BlankDraft[] {
  return drafts.map((d) => (d.id === id ? { ...d, x: Math.round(d.x + dx), y: Math.round(d.y + dy) } : d));
}

/** `box` kept inside a draft of size `w` × `h`: shrunk to fit, then moved in. */
function clampBox(box: { x: number; y: number; w: number; h: number }, w: number, h: number) {
  const bw = Math.round(Math.min(Math.max(box.w, MIN_ITEM), w));
  const bh = Math.round(Math.min(Math.max(box.h, MIN_ITEM), h));
  return { x: Math.round(Math.min(Math.max(box.x, 0), w - bw)), y: Math.round(Math.min(Math.max(box.y, 0), h - bh)), w: bw, h: bh };
}

/**
 * Drop a component into a draft: centred on `at` (the drop point, in the draft's coordinates) at `ITEM_SIZE` (or
 * `size`), kept inside the draft. Over `MAX_ITEMS` nothing is added (`id` is null).
 */
export function dropItem(
  drafts: readonly BlankDraft[],
  draftId: string,
  c: { component: string; import: string; props?: LibraryProps },
  at: { x: number; y: number },
  size: { w: number; h: number } = ITEM_SIZE,
): { drafts: BlankDraft[]; id: string | null } {
  const d = drafts.find((x) => x.id === draftId);
  if (!d || d.items.length >= MAX_ITEMS) return { drafts: [...drafts], id: null };
  const id = newId("bi");
  // No pointer position (a keyboard drop): the middle of the draft.
  if (!finite(at.x) || !finite(at.y)) at = { x: d.w / 2, y: d.h / 2 };
  const box = clampBox({ x: at.x - size.w / 2, y: at.y - size.h / 2, w: size.w, h: size.h }, d.w, d.h);
  const item: BlankDraftItem = { id, component: c.component, import: c.import, props: { ...(c.props ?? {}) }, ...box };
  return { drafts: drafts.map((x) => (x.id === draftId ? { ...x, items: [...x.items, item] } : x)), id };
}

const patchItem = (drafts: readonly BlankDraft[], draftId: string, itemId: string, f: (i: BlankDraftItem, d: BlankDraft) => BlankDraftItem | null): BlankDraft[] =>
  drafts.map((d) => {
    if (d.id !== draftId || !d.items.some((i) => i.id === itemId)) return d;
    return { ...d, items: d.items.flatMap((i) => (i.id === itemId ? (f(i, d) ?? []) : [i])) };
  });

/** Move an item by (dx, dy), kept inside its draft. */
export function moveItem(drafts: readonly BlankDraft[], draftId: string, itemId: string, dx: number, dy: number): BlankDraft[] {
  return patchItem(drafts, draftId, itemId, (i, d) => ({ ...i, ...clampBox({ x: i.x + dx, y: i.y + dy, w: i.w, h: i.h }, d.w, d.h) }));
}

/** Resize an item from its top-left corner (at least `MIN_ITEM`, never past the draft's edge). */
export function resizeItem(drafts: readonly BlankDraft[], draftId: string, itemId: string, size: { w: number; h: number }): BlankDraft[] {
  return patchItem(drafts, draftId, itemId, (i, d) => ({
    ...i,
    w: Math.round(Math.min(Math.max(size.w, MIN_ITEM), d.w - i.x)),
    h: Math.round(Math.min(Math.max(size.h, MIN_ITEM), d.h - i.y)),
  }));
}

export function deleteItem(drafts: readonly BlankDraft[], draftId: string, itemId: string): BlankDraft[] {
  return patchItem(drafts, draftId, itemId, () => null);
}

/** The draft's arrangement for the codegen port: its items in reading order (top to bottom, then left to right). */
export function draftLayout(d: BlankDraft): BlankDraftLayout {
  const items = [...d.items]
    .sort((a, b) => a.y - b.y || a.x - b.x || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map(({ component, import: from, props, x, y, w, h }) => ({ component, import: from, props: { ...props }, x, y, w, h }));
  return { draft: d.draft, items };
}

/** The workspace's blank drafts (none when absent). */
export const blankDraftsOf = (doc: { blankDrafts?: BlankDraft[] }): BlankDraft[] => doc.blankDrafts ?? [];

/** `doc` with these blank drafts (no `blankDrafts` key when there are none). */
export function withBlankDrafts<D extends { blankDrafts?: BlankDraft[] }>(doc: D, drafts: BlankDraft[]): D {
  const { blankDrafts: _old, ...rest } = doc;
  return (drafts.length ? { ...rest, blankDrafts: drafts } : rest) as D;
}
