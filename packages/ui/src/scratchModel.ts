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
/** A proposal's sheet: small, a strip of its variants. */
export const PROPOSAL_SIZE = { w: 560, h: 280 };

export const NOTE_SIZE = { w: 320, h: 220 };
export const DRAFT_SIZE = { w: 1280, h: 800 };
const BLOCK_H = 96;
const BLOCK_GAP = 24;
const DRAFT_PAD = 48;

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

/** A reference image centred on `at`, its longest side at most IMAGE_MAX, its shape kept. */
export function addImage(
  items: readonly ScratchItem[],
  at: { x: number; y: number },
  image: string,
  natural: { w: number; h: number },
): { items: ScratchItem[]; id: string } {
  const scale = Math.min(1, IMAGE_MAX / Math.max(natural.w, natural.h, 1));
  const w = Math.max(40, Math.round(natural.w * scale));
  const h = Math.max(40, Math.round(natural.h * scale));
  const id = newId("i");
  return { items: [...items, { id, kind: "image", x: Math.round(at.x - w / 2), y: Math.round(at.y - h / 2), w, h, image }], id };
}

/** A component proposal's sheet centred on `at`; one sheet per proposal name (an existing one is kept). */
export function addProposal(items: readonly ScratchItem[], at: { x: number; y: number }, name: string): { items: ScratchItem[]; id: string } {
  const have = items.find((i) => i.kind === "proposal" && i.name === name);
  if (have) return { items: [...items], id: have.id };
  const id = newId("p");
  return {
    items: [...items, { id, kind: "proposal", x: Math.round(at.x - PROPOSAL_SIZE.w / 2), y: Math.round(at.y - PROPOSAL_SIZE.h / 2), ...PROPOSAL_SIZE, name }],
    id,
  };
}

/** Scratch without the proposal sheets of proposals that are gone (`names`: the proposals that exist). */
export function pruneProposals(items: readonly ScratchItem[], names: ReadonlySet<string>): ScratchItem[] {
  return items.filter((i) => i.kind !== "proposal" || names.has(i.name ?? ""));
}

/**
 * "Not included: 1 proposal and 2 notes from your drafts", for Send to dev; null when the drafts hold neither. Says
 * "drafts", not "Scratch" (master doc › Terms retires Scratch for Draft).
 */
export function scratchLeftOut(items: readonly Pick<ScratchItem, "kind">[]): string | null {
  const proposals = items.filter((i) => i.kind === "proposal").length;
  const notes = items.filter((i) => i.kind === "note").length;
  const parts = [
    proposals ? `${proposals} ${proposals === 1 ? "proposal" : "proposals"}` : "",
    notes ? `${notes} ${notes === 1 ? "note" : "notes"}` : "",
  ].filter(Boolean);
  return parts.length ? `Not included: ${parts.join(" and ")} from your drafts` : null;
}

export function addNote(items: readonly ScratchItem[], at: { x: number; y: number }): { items: ScratchItem[]; id: string } {
  const id = newId("n");
  return { items: [...items, { id, kind: "note", x: Math.round(at.x - NOTE_SIZE.w / 2), y: Math.round(at.y - NOTE_SIZE.h / 2), ...NOTE_SIZE, text: "" }], id };
}

export function addDraft(items: readonly ScratchItem[], at: { x: number; y: number }, name = "New screen"): { items: ScratchItem[]; id: string } {
  const id = newId("d");
  return {
    items: [...items, { id, kind: "draft", x: Math.round(at.x - DRAFT_SIZE.w / 2), y: Math.round(at.y - DRAFT_SIZE.h / 2), ...DRAFT_SIZE, name, blocks: [] }],
    id,
  };
}

/** A new block under the draft's last one, full width; past the bottom it starts a second column. */
export function addBlock(items: readonly ScratchItem[], draftId: string, label = ""): ScratchItem[] {
  return items.map((d) => {
    if (d.id !== draftId || d.kind !== "draft") return d;
    const blocks = d.blocks ?? [];
    const bottom = blocks.reduce((m, b) => Math.max(m, b.y + b.h), DRAFT_PAD - BLOCK_GAP);
    const y = bottom + BLOCK_GAP;
    const fits = y + BLOCK_H <= d.h - DRAFT_PAD;
    const block: ScratchBlock = {
      id: newId("b"),
      label,
      x: DRAFT_PAD,
      y: fits ? y : DRAFT_PAD,
      w: fits ? d.w - DRAFT_PAD * 2 : (d.w - DRAFT_PAD * 3) / 2,
      h: BLOCK_H,
    };
    if (!fits) block.x = DRAFT_PAD * 2 + block.w;
    return { ...d, blocks: [...blocks, block] };
  });
}

export function updateItem(
  items: readonly ScratchItem[],
  id: string,
  patch: Partial<Pick<ScratchItem, "text" | "name" | "x" | "y" | "w" | "h" | "marks">>,
): ScratchItem[] {
  return items.map((i) => (i.id === id ? { ...i, ...patch } : i));
}

export function updateBlock(items: readonly ScratchItem[], draftId: string, blockId: string, label: string): ScratchItem[] {
  return items.map((d) => (d.id === draftId ? { ...d, blocks: (d.blocks ?? []).map((b) => (b.id === blockId ? { ...b, label } : b)) } : d));
}

export function removeBlock(items: readonly ScratchItem[], draftId: string, blockId: string): ScratchItem[] {
  return items.map((d) => (d.id === draftId ? { ...d, blocks: (d.blocks ?? []).filter((b) => b.id !== blockId) } : d));
}

export function removeItem(items: readonly ScratchItem[], id: string): ScratchItem[] {
  return items.filter((i) => i.id !== id);
}

/** The prompt that builds a draft: its name and its named blocks, top to bottom (core's `draftPrompt`). */
export function draftPrompt(d: Pick<ScratchItem, "name" | "blocks">): string {
  const blocks = [...(d.blocks ?? [])]
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .map((b) => b.label.trim())
    .filter(Boolean);
  const name = d.name?.trim() || "New screen";
  return blocks.length
    ? `${name}: a new screen with, from top to bottom: ${blocks.join("; ")}. Use the app's existing components and tokens.`
    : `${name}: a new screen. Use the app's existing components and tokens.`;
}

/** What the Screens sidebar calls a Scratch item: a note's first line, a draft's or sketch's name, an image's caption. */
export function scratchLabel(x: ScratchItem): string {
  if (x.kind === "note") return x.text?.trim().split("\n")[0] || "Empty note";
  if (x.kind === "draft") return x.name ?? "New screen";
  if (x.kind === "sketch") return x.name?.trim() || "Sketch";
  if (x.kind === "proposal") return `Proposal: ${x.name ?? ""}`;
  return x.text || "Reference image";
}

/** `doc` with these Scratch items (no `scratch` key when there are none). */
export function withScratch<D extends { scratch?: ScratchItem[] }>(doc: D, items: ScratchItem[]): D {
  const { scratch: _old, ...rest } = doc;
  return (items.length ? { ...rest, scratch: items } : rest) as D;
}
