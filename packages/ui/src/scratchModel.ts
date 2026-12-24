/**
 * Scratch on the canvas (Ink v8, ui-revamp §12.11): sticky notes and draft frames that live in the canvas layout
 * (`.inspa/workspace.json`, `scratch`) and never in the repo. A draft is blocked out with named boxes and Build asks the
 * agent for a real route from them (`draftPrompt`, the same words as core's). Pure; unit-tested.
 */
import { type Mark, parseMarks } from "@inspa/editor";

export interface ScratchBlock {
  id: string;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** `proposal`: a component proposal's sheet (inspa/drafts/<kebab>/<name>.tsx, ./CanvasProposals.tsx). */
export type ScratchKind = "note" | "draft" | "image" | "sketch" | "proposal";

export interface ScratchItem {
  id: string;
  kind: ScratchKind;
  x: number;
  y: number;
  w: number;
  h: number;
  text?: string;
  name?: string;
  blocks?: ScratchBlock[];
  /** A reference image's stored name (`/api/scratch/images/<name>`). */
  image?: string;
  /** A sketch's marks (Ink v8 H3, ./sketchCanvasModel.ts), in the sketch's own coordinates. */
  marks?: Mark[];
}

/** Most marks one sketch keeps. */
export const MAX_SKETCH_MARKS = 200;

/** A stored reference image's name, as the server makes it. */
export const IMAGE_NAME = /^[0-9a-f]{16}\.(png|jpg|webp|gif)$/;
/** The longest side a reference image takes on the canvas when it is added. */
export const IMAGE_MAX = 640;

/** A component proposal's name (a PascalCase identifier, its file `inspa/drafts/<kebab>/<name>.tsx`). */
export const PROPOSAL_NAME = /^[A-Z][A-Za-z0-9]{0,79}$/;

export const DRAFT_SIZE = { w: 1280, h: 800 };

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Well-formed Scratch items from untrusted JSON (the server validates too). */
export function parseScratch(v: unknown): ScratchItem[] {
  if (!Array.isArray(v)) return [];
  const out: ScratchItem[] = [];
  for (const raw of v) {
    if (!raw || typeof raw !== "object") continue;
    const o = raw as Record<string, unknown>;
    if (
      typeof o.id !== "string" ||
      (o.kind !== "note" && o.kind !== "draft" && o.kind !== "image" && o.kind !== "sketch" && o.kind !== "proposal") ||
      !finite(o.x) ||
      !finite(o.y) ||
      !finite(o.w) ||
      !finite(o.h)
    )
      continue;
    if (out.some((x) => x.id === o.id)) continue;
    const item: ScratchItem = { id: o.id, kind: o.kind, x: o.x, y: o.y, w: o.w, h: o.h };
    if (o.kind === "note") item.text = typeof o.text === "string" ? o.text : "";
    else if (o.kind === "proposal") {
      if (typeof o.name !== "string" || !PROPOSAL_NAME.test(o.name)) continue;
      item.name = o.name;
    } else if (o.kind === "sketch") {
      item.name = typeof o.name === "string" && o.name.trim() ? o.name : "Sketch";
      item.marks = parseMarks(o.marks, MAX_SKETCH_MARKS);
    } else if (o.kind === "image") {
      if (typeof o.image !== "string" || !IMAGE_NAME.test(o.image)) continue;
      item.image = o.image;
      if (typeof o.text === "string" && o.text) item.text = o.text;
    } else {
      item.name = typeof o.name === "string" ? o.name : "New screen";
      item.blocks = (Array.isArray(o.blocks) ? o.blocks : []).filter(
        (b): b is ScratchBlock =>
          !!b &&
          typeof b === "object" &&
          typeof (b as ScratchBlock).id === "string" &&
          typeof (b as ScratchBlock).label === "string" &&
          [b.x, b.y, b.w, b.h].every(finite),
      );
    }
    out.push(item);
  }
  return out;
}

let seq = 0;
const newId = (prefix: string) => `${prefix}${Date.now().toString(36)}${(seq++).toString(36)}`;

export function addDraft(items: readonly ScratchItem[], at: { x: number; y: number }, name = "New screen"): { items: ScratchItem[]; id: string } {
  const id = newId("d");
  return {
    items: [...items, { id, kind: "draft", x: Math.round(at.x - DRAFT_SIZE.w / 2), y: Math.round(at.y - DRAFT_SIZE.h / 2), ...DRAFT_SIZE, name, blocks: [] }],
    id,
  };
}

export function removeItem(items: readonly ScratchItem[], id: string): ScratchItem[] {
  return items.filter((i) => i.id !== id);
}
