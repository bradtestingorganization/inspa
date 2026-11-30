/**
 * Blank-canvas draft frames (#236, FR-9, P0-7; master doc › MODE-Drafts): the pure part. A draft frame takes Library
 * components dropped on it; each is placed at a free position and size inside the frame (its own coordinates, top-left
 * 0,0), moved, resized and deleted, then "Make code" turns the arrangement into on-system flex/grid code. Moved from the
 * classic editor's `blankDraftModel.ts` (the item operations on one draft; the host keeps the list of drafts).
 */

export type BlankProps = Record<string, string | number | boolean>;

/** One placed component, in the draft's coordinates. `src` is its Library harness render (the host builds it). */
export interface BlankItem {
  id: string;
  component: string;
  import: string;
  props: BlankProps;
  x: number;
  y: number;
  w: number;
  h: number;
  src?: string | null;
}

/** What a draft frame's facts carry: its folder name (`inspa/drafts/<draft>/`) and what is placed in it. */
export interface BlankDraftFact {
  draft: string;
  items: readonly BlankItem[];
}

/** What a blank draft frame asks the host (FrameCommands.blank). */
export interface BlankCommands {
  /** A Library component dropped at `at` (the frame's coordinates): the host resolves its import and props defaults. */
  drop?: (frameId: string, c: { name: string; file: string }, at: { x: number; y: number }) => Promise<void> | void;
  /** The frame's items after a move, resize or delete. */
  setItems?: (frameId: string, items: readonly BlankItem[]) => void;
  /** "Make code": writes the arrangement as on-system flex/grid code; resolves with the file and the item count. */
  makeCode?: (frameId: string) => Promise<{ file: string; items: number; offToken: number }>;
  /**
   * Make it real (FR-19; Decisions › Words): the projects this draft can be linked to, this project first. Linking
   * writes the draft first when it has no code yet.
   */
  linkTargets?: (frameId: string) => Promise<readonly { path: string; name: string; here: boolean }[]>;
  /**
   * Make it real: link the draft to the project at `to`. Its wireframe parts become that project's components and its
   * context moves into the project's context; the canvas never moves. Resolves with what changed.
   */
  makeReal?: (frameId: string, to: string) => Promise<{ name: string; swapped: number; kept: number; context: number }>;
  /** The Draft frame tool (D): a new blank draft centred on `at` (canvas px); resolves with the new frame's id. */
  create?: (at: { x: number; y: number }) => Promise<string | null>;
  /** The explore project card (#448): what an explore project starts from, or null when the daemon has none. */
  exploreProject?: () => Promise<{ source: "repo" | "starter"; components: number; tokens: number } | null>;
}

/** The drag type a Library card sets (`{ name, file }` as JSON); the draft frame accepts it. */
export const COMPONENT_DRAG_TYPE = "application/x-inspa-component";

export const ITEM_SIZE = { w: 320, h: 160 };
export const MIN_ITEM = 24;
export const MAX_ITEMS = 60;
export const BLANK_DRAFT_SIZE = { w: 1280, h: 800 };

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** `box` kept inside a frame of size `w` × `h`: shrunk to fit, then moved in. */
function clampBox(box: { x: number; y: number; w: number; h: number }, w: number, h: number) {
  const bw = Math.round(Math.min(Math.max(box.w, MIN_ITEM), w));
  const bh = Math.round(Math.min(Math.max(box.h, MIN_ITEM), h));
  return { x: Math.round(Math.min(Math.max(box.x, 0), w - bw)), y: Math.round(Math.min(Math.max(box.y, 0), h - bh)), w: bw, h: bh };
}

let seq = 0;
const newId = () => `bi${Date.now().toString(36)}${(seq++).toString(36)}`;

/** Drop a component centred on `at` (the frame's coordinates), kept inside the frame. Over `MAX_ITEMS` nothing is added. */
export function dropItem(
  items: readonly BlankItem[],
  frame: { w: number; h: number },
  c: Pick<BlankItem, "component" | "import" | "props">,
  at: { x: number; y: number },
): { items: BlankItem[]; id: string | null } {
  if (items.length >= MAX_ITEMS) return { items: [...items], id: null };
  if (!finite(at.x) || !finite(at.y)) at = { x: frame.w / 2, y: frame.h / 2 };
  const box = clampBox({ x: at.x - ITEM_SIZE.w / 2, y: at.y - ITEM_SIZE.h / 2, ...ITEM_SIZE }, frame.w, frame.h);
  const id = newId();
  return { items: [...items, { id, component: c.component, import: c.import, props: { ...c.props }, ...box }], id };
}

const patch = (items: readonly BlankItem[], id: string, f: (i: BlankItem) => BlankItem | null): BlankItem[] =>
  items.flatMap((i) => (i.id === id ? (f(i) ?? []) : [i]));

export const moveItem = (items: readonly BlankItem[], frame: { w: number; h: number }, id: string, dx: number, dy: number) =>
  patch(items, id, (i) => ({ ...i, ...clampBox({ x: i.x + dx, y: i.y + dy, w: i.w, h: i.h }, frame.w, frame.h) }));

/** Resize from the top-left corner: at least `MIN_ITEM`, never past the frame's edge. */
export const resizeItem = (items: readonly BlankItem[], frame: { w: number; h: number }, id: string, size: { w: number; h: number }) =>
  patch(items, id, (i) => ({
    ...i,
    w: Math.round(Math.min(Math.max(size.w, MIN_ITEM), frame.w - i.x)),
    h: Math.round(Math.min(Math.max(size.h, MIN_ITEM), frame.h - i.y)),
  }));

export const deleteItem = (items: readonly BlankItem[], id: string) => patch(items, id, () => null);
