/**
 * Prototype screens (#436): "+ New screen" on the canvas. The designer describes a page; the
 * agent writes it as `.inspa/prototypes/<slug>.tsx` (git-ignored, out of the app's source
 * tree until handoff), and the Vite plugin serves it at `/__inspa/proto/<slug>` (#332).
 *
 *   GET  /api/prototypes                       → { prototypes: [{ slug, file, route }] }
 *   POST /api/prototypes { prompt, name?, sketch? }
 *                                              → the same stream / JSON answer as POST /api/edit,
 *                                                plus `{ type: "prototype", slug, file, route }` first
 *
 * `sketch` (Build from a sketch on the canvas, change list H3) is the drawing:
 * `{ mediaType, data (base64), name?, blocks?: [{ n, label, x, y, w, h }] }`, the picture checked as an
 * edit's reference image (PNG, JPEG or WebP, at most 4 MB) and its numbered boxes in % of the sketch.
 * It is kept at `.inspa/sketches/<slug>.<ext>` (git-ignored with the rest of `.inspa/`; not in
 * `.inspa/prototypes/`, whose files checkpoints force-add), goes to the agent as an image input, and
 * shows on the thread entry. The prompt asks for the page laid out as the sketch is.
 *
 * The POST creates a placeholder page (a `<main>` with the title) as part of the edit, then
 * runs the normal edit flow on its root element with a prompt that asks for the described
 * screen built from the app's own components and tokens. So the thread, session step, undo,
 * diffs and Design Check all work as for any edit.
 *
 * The slug logic mirrors `listPrototypes` / `prototypeSlug` in @inspa/vite-plugin
 * (cli doesn't depend on the plugin); keep them in step.
 */
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { proposalDraftFolders } from "@inspa/core";

export const PROTOTYPES_DIR = ".inspa/prototypes";
/** Where a sketch Build sent is kept, by the prototype's slug (git-ignored: `.inspa/` ignores itself). */
export const SKETCHES_DIR = ".inspa/sketches";
/** Most numbered boxes one sketch sends (a sketch keeps at most 200 marks). */
export const MAX_SKETCH_BLOCKS = 200;
const MAX_SKETCH_LABEL = 300;
export const PROTO_PATH = "/__inspa/proto";
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
export const MAX_PROTOTYPE_NAME = 80;

export function isPrototypeSlug(slug: unknown): slug is string {
  return typeof slug === "string" && SLUG.test(slug);
}

export function prototypeSlug(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/g, "");
}

export function prototypeFile(slug: string): string {
  return `${PROTOTYPES_DIR}/${slug}.tsx`;
}

export function prototypeRoute(slug: string): string {
  return `${PROTO_PATH}/${slug}`;
}

export interface PrototypeInfo {
  slug: string;
  file: string;
  route: string;
}

export function listPrototypes(root: string): PrototypeInfo[] {
  let names: string[];
  try {
    names = readdirSync(path.join(root, PROTOTYPES_DIR));
  } catch {
    return [];
  }
  return names
    .filter((n) => n.endsWith(".tsx"))
    .map((n) => n.slice(0, -4))
    .filter(isPrototypeSlug)
    .sort()
    .map((slug) => ({ slug, file: prototypeFile(slug), route: prototypeRoute(slug) }));
}

/** A short name from the description: its first few words. */
export function nameFromPrompt(prompt: string): string {
  const words = prompt.replace(/\s+/g, " ").trim().split(" ").slice(0, 5).join(" ");
  return words.slice(0, MAX_PROTOTYPE_NAME) || "New screen";
}

/**
 * A slug for `name` that no prototype uses yet (`name`, `name-2`, …). A slug is also a draft folder
 * name (#28, `inspa/drafts/<slug>/`), so one a component proposal's folder takes (`status-cell` for
 * `StatusCell`) is skipped too: a screen draft and a proposal never share a folder.
 */
export function freePrototypeSlug(root: string, name: string): string {
  const base = (prototypeSlug(name) || "screen").slice(0, 60).replace(/-+$/g, "") || "screen";
  const proposals = proposalDraftFolders(root);
  for (let i = 1; ; i++) {
    const slug = i === 1 ? base : `${base}-${i}`;
    if (!proposals.has(slug) && !existsSync(path.join(root, prototypeFile(slug)))) return slug;
  }
}

/** The placeholder page the agent starts from; its `<main>` (line 6, column 5) is the selection. */
export function prototypeSeed(name: string): { content: string; src: (file: string) => string } {
  const content = [
    `// Prototype screen made with Inspa. It is served at /__inspa/proto/<slug> in dev only.`,
    `// Build the page from the app's own components, layout and design tokens.`,
    ``,
    `export default function Prototype() {`,
    `  return (`,
    `    <main>`,
    `      <h1>{${JSON.stringify(name)}}</h1>`,
    `    </main>`,
    `  );`,
    `}`,
    ``,
  ].join("\n");
  return { content, src: (file) => `${file}:6:5` };
}

/** One numbered box of a sketch: its number on the picture, its label, and where it is (% of the sketch). */
export interface SketchBlock {
  n: number;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

const pct = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : undefined);

/** A sketch's numbered boxes from untrusted JSON: malformed ones are dropped, labels are capped. */
export function parseSketchBlocks(v: unknown): SketchBlock[] {
  if (!Array.isArray(v)) return [];
  const out: SketchBlock[] = [];
  for (const raw of v.slice(0, MAX_SKETCH_BLOCKS)) {
    if (!raw || typeof raw !== "object") continue;
    const o = raw as Record<string, unknown>;
    const [x, y, w, h] = [pct(o.x), pct(o.y), pct(o.w), pct(o.h)];
    if (typeof o.n !== "number" || !Number.isInteger(o.n) || o.n < 1 || x === undefined || y === undefined || w === undefined || h === undefined) continue;
    const label = typeof o.label === "string" ? o.label.replace(/\s+/g, " ").trim().slice(0, MAX_SKETCH_LABEL) : "";
    out.push({ n: o.n, label, x, y, w, h });
  }
  return out;
}

/** Where the sketch of the prototype `slug` is kept, by its media type. */
export function sketchFile(slug: string, mediaType: string): string {
  const ext = mediaType === "image/jpeg" ? "jpg" : mediaType === "image/webp" ? "webp" : "png";
  return `${SKETCHES_DIR}/${slug}.${ext}`;
}

/** What the prompt says about a sketch sent with the description. */
export interface PrototypeSketch {
  /** Where the picture is kept (root-relative). */
  file: string;
  blocks: SketchBlock[];
}

/** The agent's instructions for a new screen (with the sketch it is to follow, when Build sent one). */
export function prototypePrompt(file: string, description: string, sketch?: PrototypeSketch): string {
  const lines = [
    `Create a new screen (a prototype page) in ${file}, replacing its placeholder content: ${description.trim()}`,
    ``,
    `Rules for this file:`,
    `- Keep it one React module whose default export is the page component.`,
    `- Import and use the app's own components, layout and design tokens (relative imports from ${file} into the app's source). Never write lookalike markup or hard-coded colours and spacing.`,
    `- Use realistic sample data inline. Don't change any other file.`,
  ];
  if (sketch) {
    lines.push(
      ``,
      `The designer drew this screen by hand. The sketch is attached as an image (it is also at ${sketch.file}; don't import or copy it).`,
      `- Lay the page out following the sketch's structure: the same regions, in the same order and places, with roughly the same proportions (side by side where they are drawn side by side).`,
      `- Notes written on the sketch say what goes where; arrows show flow or a link between parts. Freehand lines are rough marks, not content.`,
      `- The sketch is a wireframe, not a style: build each region from the app's own components and tokens, never by copying its pencil lines, paper colour or handwriting.`,
    );
    if (sketch.blocks.length) {
      lines.push(`- Its numbered boxes (the numbers are drawn on the image), as % of the sketch's width and height:`);
      for (const b of sketch.blocks) {
        lines.push(`  ${b.n}. ${b.label ? JSON.stringify(b.label) : "(no label)"}: left ${b.x}%, top ${b.y}%, ${b.w}% wide, ${b.h}% tall`);
      }
    }
  }
  return lines.join("\n");
}
