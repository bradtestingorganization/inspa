/**
 * Prototype screens (#436): "+ New screen" on the canvas. The designer describes a page; the
 * agent writes it as a one-take screen draft, `inspa/drafts/<slug>/A.tsx` (#28: committed with the
 * project, never imported by the app, left out of a handoff unless promoted), and the Vite plugin
 * serves it at `/__inspa/proto/<slug>` (#332).
 *
 *   GET  /api/prototypes                       → { prototypes: [{ slug, file, route }] }
 *   POST /api/prototypes { prompt, name?, sketch? }
 *                                              → the same stream / JSON answer as POST /api/edit,
 *                                                plus `{ type: "prototype", slug, file, route }` first
 *
 * `sketch` (Build from a sketch on the canvas, change list H3) is the drawing:
 * `{ mediaType, data (base64), name?, blocks?: [{ n, label, x, y, w, h }] }`, the picture checked as an
 * edit's reference image (PNG, JPEG or WebP, at most 4 MB) and its numbered boxes in % of the sketch.
 * It is kept at `.inspa/sketches/<slug>.<ext>` (git-ignored with the rest of `.inspa/`; not in the
 * committed draft folder), goes to the agent as an image input, and
 * shows on the thread entry. The prompt asks for the page laid out as the sketch is.
 *
 * The POST creates a placeholder page (a `<main>` with the title) as part of the edit, then
 * runs the normal edit flow on its root element with a prompt that asks for the described
 * screen built from the app's own components and tokens. So the thread, session step, undo,
 * diffs and Design Check all work as for any edit.
 *
 * The slug logic mirrors `prototypeSlug` in @inspa/vite-plugin (cli doesn't depend on the plugin);
 * keep them in step. Which draft folders are screens is @inspa/core's `screenDraftSlugs`, the same
 * rule as the plugin's `listPrototypes`.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import {
  checkDraftImports,
  DRAFT_FIRST_TAKE,
  DraftShotQueue,
  DRAFTS_PATH,
  formatDraftImportFinding,
  isDraftName,
  playwrightScreenshotter,
  screenDraftFile,
  screenDraftSlugs,
  type DraftImportFinding,
  type Screenshotter,
} from "@inspa/core";

/** Where a sketch Build sent is kept, by the prototype's slug (git-ignored: `.inspa/` ignores itself). */
export const SKETCHES_DIR = ".inspa/sketches";
/** Most numbered boxes one sketch sends (a sketch keeps at most 200 marks). */
export const MAX_SKETCH_BLOCKS = 200;
const MAX_SKETCH_LABEL = 300;
export const PROTO_PATH = "/__inspa/proto";
export const MAX_PROTOTYPE_NAME = 80;

/** A prototype slug is a draft folder name (`isDraftName`). */
export function isPrototypeSlug(slug: unknown): slug is string {
  return isDraftName(slug);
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

/** `inspa/drafts/<slug>/A.tsx`, root-relative. Throws on a slug that isn't a draft name. */
export function prototypeFile(slug: string): string {
  return screenDraftFile(slug);
}

export function prototypeRoute(slug: string): string {
  return `${PROTO_PATH}/${slug}`;
}

export interface PrototypeInfo {
  slug: string;
  file: string;
  route: string;
}

/** The prototype screens in the project: draft folders with an `A.tsx` and no proposal sidecar. */
export function listPrototypes(root: string): PrototypeInfo[] {
  return screenDraftSlugs(root).map((slug) => ({ slug, file: prototypeFile(slug), route: prototypeRoute(slug) }));
}

/** The take a prototype screen has: it is a one-take draft (`A.tsx`). */
const PROTOTYPE_TAKE = DRAFT_FIRST_TAKE.replace(/\.tsx$/, "");

/** One queue for the process, so draft shots are taken one at a time (#305). */
const prototypeShots = new DraftShotQueue();

/**
 * After a prototype's take is written or picked: shoot it to `inspa/drafts/<slug>/shots/A.png`
 * (#305) from its hidden route on the running app, `appUrl` + `/__inspa/proto/<slug>`, in the
 * background. Returns at once; without a screenshot browser the shot is skipped quietly and
 * stays stale. Returns the queue so a caller (or a test) can wait for it.
 */
export function queuePrototypeShot(root: string, slug: string, appUrl: string, screenshot: Screenshotter = playwrightScreenshotter): DraftShotQueue {
  if (!isPrototypeSlug(slug)) return prototypeShots;
  const base = appUrl.replace(/\/+$/, "");
  prototypeShots.enqueue({
    root,
    name: slug,
    letters: [PROTOTYPE_TAKE],
    takeUrl: (letter) => (letter === PROTOTYPE_TAKE ? `${base}${prototypeRoute(slug)}` : undefined),
    screenshot,
  });
  return prototypeShots;
}

/**
 * The one call `POST /api/prototypes` makes once its run is over (#305): `status` is the thread
 * entry's (`done`, `error`, `stopped`, or `running`/undefined if it never finished) and `shots` the
 * edit API's (`EditApiOptions.shots`: the app URL and, in tests, a screenshotter). Only a run that
 * finished (`done`) on a server that takes screenshots queues the take's shot; anything else
 * queues nothing. Returns at once (the queue, when a shot was queued).
 */
export function afterPrototypeRun(
  root: string,
  slug: string,
  status: string | undefined,
  shots: { url: string; screenshot?: Screenshotter } | undefined,
): DraftShotQueue | undefined {
  if (status !== "done" || !shots?.url) return undefined;
  return queuePrototypeShot(root, slug, shots.url, shots.screenshot ?? playwrightScreenshotter);
}

/**
 * The on-write draft import check (#392, master doc › MODE-Drafts › "Rules that keep drafts honest"):
 * what goes back on a run or step after a draft is written, when the draft crosses the boundary.
 */
export interface DraftImportWarning {
  /** core `checkDraftImports` for this draft only: its files' imports and the app's imports of it. */
  findings: DraftImportFinding[];
  /** Pro: one line per finding, `file:line specifier (rule: why)`. */
  lines: string[];
  /** Simple: one plain sentence, no path or file name. */
  sentence: string;
}

/** Simple's sentence for each rule, and for both at once. */
export const DRAFT_IMPORT_SENTENCE = {
  outside: "This draft uses something the app doesn't have.",
  appImports: "The app uses this draft directly, but a draft stays out of the app until it's made real.",
  both: "This draft uses something the app doesn't have, and the app uses this draft directly.",
} as const;

/**
 * After an agent or Inspa writes the draft `draft` (a folder under `inspa/drafts/`: a new screen's
 * take, a ×3 take, a component proposal): `checkDraftImports` for that draft and the app files that
 * import it. Undefined when it is clean, so a clean write carries no warning and no extra step text.
 * Only reads, and never throws: a check that can't run is no warning.
 */
export function draftImportWarning(root: string, draft: string): DraftImportWarning | undefined {
  let findings: DraftImportFinding[];
  try {
    findings = checkDraftImports(root, { draft });
  } catch {
    return undefined;
  }
  if (!findings.length) return undefined;
  const outside = findings.some((f) => f.rule === "draft-imports-outside");
  const appImports = findings.some((f) => f.rule === "app-imports-draft");
  const sentence = outside && appImports ? DRAFT_IMPORT_SENTENCE.both : outside ? DRAFT_IMPORT_SENTENCE.outside : DRAFT_IMPORT_SENTENCE.appImports;
  return { findings, lines: findings.map(formatDraftImportFinding), sentence };
}

/**
 * The warning for a new screen's run (#392), for the engine hook beside {@link afterPrototypeRun}
 * (#361): only a run that finished (`done`) is checked; undefined otherwise or when the take is clean.
 */
export function prototypeImportWarning(root: string, slug: string, status: string | undefined): DraftImportWarning | undefined {
  if (status !== "done" || !isPrototypeSlug(slug)) return undefined;
  return draftImportWarning(root, slug);
}

/** A short name from the description: its first few words. */
export function nameFromPrompt(prompt: string): string {
  const words = prompt.replace(/\s+/g, " ").trim().split(" ").slice(0, 5).join(" ");
  return words.slice(0, MAX_PROTOTYPE_NAME) || "New screen";
}

/**
 * A slug for `name` whose draft folder (#28, `inspa/drafts/<slug>/`) doesn't exist yet (`name`,
 * `name-2`, …). Any draft's folder counts, so a screen never lands in another screen's, a component
 * proposal's (`status-cell` for `StatusCell`) or a many-take draft's folder.
 */
export function freePrototypeSlug(root: string, name: string): string {
  const base = (prototypeSlug(name) || "screen").slice(0, 60).replace(/-+$/g, "") || "screen";
  for (let i = 1; ; i++) {
    const slug = i === 1 ? base : `${base}-${i}`;
    if (!existsSync(path.join(root, DRAFTS_PATH, slug))) return slug;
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
