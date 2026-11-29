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
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  blankDraftStyling,
  checkDraftImports,
  DRAFT_FIRST_TAKE,
  draftDir,
  DraftShotQueue,
  DRAFTS_PATH,
  draftBy,
  DraftTakeError,
  draftTakes,
  formatDraftImportFinding,
  gitUserName,
  isDraftName,
  isTakeLetter,
  MAX_TAKES,
  nextTakeLetters,
  pickTake,
  playwrightScreenshotter,
  recordDraftAsked,
  screenDraftFile,
  screenDraftSlugs,
  sketchDraft,
  SketchDraftError,
  takeFile,
  type BlankDraftStyling,
  type DraftPickReasons,
  type DraftImportFinding,
  type DraftLayoutNode,
  type DraftPlacement,
  type IntentRecord,
  type Screenshotter,
  type SketchDraft,
  type SketchLibraryComponent,
  type SketchMark,
} from "@inspa/core";
import { starterFiles } from "./launcher/starter.js";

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
 * After a prototype's takes (`letters`, default A) are written or picked: shoot each to
 * `inspa/drafts/<slug>/shots/<L>.png` (#305) from its hidden route on the running app, `appUrl` +
 * `/__inspa/proto/<slug>` for A, `?take=<L>` for the others (#138), in the
 * background. Returns at once; without a screenshot browser the shot is skipped quietly and
 * stays stale. Returns the queue so a caller (or a test) can wait for it.
 */
export function queuePrototypeShot(
  root: string,
  slug: string,
  appUrl: string,
  screenshot: Screenshotter = playwrightScreenshotter,
  letters: readonly string[] = [PROTOTYPE_TAKE],
): DraftShotQueue {
  if (!isPrototypeSlug(slug)) return prototypeShots;
  const base = appUrl.replace(/\/+$/, "");
  prototypeShots.enqueue({
    root,
    name: slug,
    letters,
    // Each take from its own page: A at the plain route, B on at `?take=B` (#138).
    takeUrl: (letter) => (isTakeLetter(letter) ? `${base}${prototypeTakeRoute(slug, letter)}` : undefined),
    screenshot,
  });
  return prototypeShots;
}

/** What a + New screen ask said: the typed description, the agent that builds it, the sketch file when Build sent one. */
export interface PrototypeAsk {
  prompt: string;
  /** The agent's name, for `by` (`Maya, with Claude Code`). */
  agent?: string;
  /** Root-relative path of the kept sketch (`.inspa/sketches/<slug>.png`), written as a reference. */
  sketch?: string;
  /** Who asked; default `git config user.name` in `root`. */
  by?: string;
  /** The takes this ask wrote (#138): `["A"]` by default, `["B", "C"]` for ×3 on a one-take draft. */
  takes?: readonly string[];
}

/**
 * + New screen's intent record (#564, master doc › MODE-Drafts › "An intent record"): writes
 * `inspa/drafts/<slug>/intent.md` with `## Asked` = the typed description, `by`, take A, and the
 * sketch as a reference. Recording never fails the run: a bad slug, an empty prompt or a write
 * error is logged and undefined comes back.
 */
export function recordPrototypeAsk(root: string, slug: string, ask: PrototypeAsk): IntentRecord | undefined {
  try {
    if (!isPrototypeSlug(slug)) throw new Error(`"${slug}" isn't a draft name`);
    const by = ask.by ?? draftBy({ person: gitUserName(root), ...(ask.agent ? { agent: ask.agent } : {}) });
    return recordDraftAsked(root, slug, {
      prompt: ask.prompt,
      ...(by ? { by } : {}),
      ...(ask.sketch ? { references: [ask.sketch] } : {}),
      takes: (ask.takes?.length ? ask.takes : [PROTOTYPE_TAKE]).map((letter) => ({ letter })),
    });
  } catch (e) {
    console.warn(`inspa: could not write ${DRAFTS_PATH}/${slug}/intent.md: ${(e as Error).message}`);
    return undefined;
  }
}

/**
 * The one call `POST /api/prototypes` makes once its run is over (#305): `status` is the thread
 * entry's (`done`, `error`, `stopped`, or `running`/undefined if it never finished) and `shots` the
 * edit API's (`EditApiOptions.shots`: the app URL and, in tests, a screenshotter). Only a run that
 * finished (`done`) on a server that takes screenshots queues the take's shot; anything else
 * queues nothing. With `ask` (#564), the draft's `intent.md` is written from it first
 * ({@link recordPrototypeAsk}) when the draft folder exists. Returns at once (the queue, when a shot was queued).
 */
export function afterPrototypeRun(
  root: string,
  slug: string,
  status: string | undefined,
  shots: { url: string; screenshot?: Screenshotter } | undefined,
  ask?: PrototypeAsk,
): DraftShotQueue | undefined {
  // A finished or stopped run whose take was written keeps its ask (#564); a failed one too, so the draft says what was asked.
  if (ask && isPrototypeSlug(slug) && existsSync(path.join(root, DRAFTS_PATH, slug))) recordPrototypeAsk(root, slug, ask);
  if (status !== "done" || !shots?.url) return undefined;
  return queuePrototypeShot(root, slug, shots.url, shots.screenshot ?? playwrightScreenshotter, ask?.takes?.length ? ask.takes : [PROTOTYPE_TAKE]);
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

/**
 * More takes (#138, master doc › Decisions › "Defaults": one result by default, ×3 a tap away). A new
 * screen's ask writes one take, `A.tsx`. Asking for ×3 (or "more takes") on a screen draft writes the
 * next letters beside it in the same folder, from the same ask: on a one-take draft `B.tsx` and
 * `C.tsx`, so the draft then holds three takes; asked again, `D.tsx` and `E.tsx`. The letters come
 * from core's one take model (`nextTakeLetters`), so a flow take's `D/` folder or a take still named
 * in `intent.md` keeps its letter.
 */
export const MORE_TAKES = 2;

/** Why a more-takes ask or a pick is refused: no such screen draft, no such take, A to Z all taken, or a bad request. */
export interface TakeRefusal {
  ok: false;
  reason: "not-found" | "no-take" | "full" | "invalid-request";
  error: string;
}

/** The plain sentence for a draft whose 26 take letters are all used: no path, no letter list. */
export const TAKES_FULL_MESSAGE = `This screen already has ${MAX_TAKES} takes, A to Z, the most one draft holds. Pick one, or make a new screen for more.`;

const notAScreen = (slug: unknown): TakeRefusal => ({ ok: false, reason: "not-found", error: `There is no screen called "${String(slug)}".` });

/**
 * The letters a more-takes ask on screen draft `slug` writes, in order (`["B", "C"]` on a one-take
 * draft), or the refusal: a slug that is no screen draft (`not-found`), or fewer than `count` letters
 * free (`full`, {@link TAKES_FULL_MESSAGE}). Reads only: a refused ask writes nothing.
 */
export function moreTakeLetters(root: string, slug: string, count: number = MORE_TAKES): string[] | TakeRefusal {
  if (!Number.isInteger(count) || count < 1 || count > MAX_TAKES) {
    return { ok: false, reason: "invalid-request", error: `takes must be a whole number from 1 to ${MAX_TAKES}` };
  }
  if (!isPrototypeSlug(slug) || !screenDraftSlugs(root).includes(slug)) return notAScreen(slug);
  try {
    return nextTakeLetters(root, slug, count);
  } catch (e) {
    if (e instanceof DraftTakeError && e.code === "full") return { ok: false, reason: "full", error: TAKES_FULL_MESSAGE };
    throw e;
  }
}

/** `inspa/drafts/<slug>/<letter>.tsx`, root-relative (take `A` is {@link prototypeFile}). Throws on a bad slug or letter. */
export function prototypeTakeFile(slug: string, letter: string): string {
  return takeFile(slug, letter);
}

/** The hidden page take `letter` is served at: A at the plain `/__inspa/proto/<slug>`, any other at `?take=<letter>`. */
export function prototypeTakeRoute(slug: string, letter: string): string {
  return letter === PROTOTYPE_TAKE ? prototypeRoute(slug) : `${prototypeRoute(slug)}?take=${encodeURIComponent(letter)}`;
}

/** The takes of screen draft `slug` (`["A", "B", "C"]`), core's one take model (`draftTakes`); empty for a bad slug. */
export function prototypeTakes(root: string, slug: string): string[] {
  return isPrototypeSlug(slug) ? draftTakes(root, slug) : [];
}

/**
 * The agent's instructions for another take of the same ask (#138): take A's description and rules
 * ({@link prototypePrompt}) for this take's own file, told to differ from the takes already there.
 */
export function prototypeTakePrompt(file: string, description: string, letter: string, others: readonly string[], sketch?: PrototypeSketch): string {
  const beside = others.filter((l) => l !== letter);
  return [
    prototypePrompt(file, description, sketch),
    ``,
    `This is take ${letter} of this screen: another answer to the same ask${beside.length ? `, beside take${beside.length === 1 ? "" : "s"} ${beside.join(", ")} in the same folder` : ""}.`,
    `- Make it a real alternative (a different layout or emphasis), not a copy. Don't change the other takes' files.`,
  ].join("\n");
}

/** Where one `POST /api/prototypes` run writes: the draft, the take's letter and file, its page, and the takes already there. */
export interface PrototypeTarget {
  slug: string;
  take: string;
  file: string;
  route: string;
  /** The draft's takes before this one (empty for a new screen). */
  others: string[];
}

/**
 * Where a `POST /api/prototypes` run writes (#138). With no `moreOf`, a new screen: a free slug for
 * `name` and its take A (one take by default). With `moreOf` (a screen draft's slug), one more take of
 * that draft: the next free letter in its folder ({@link moreTakeLetters}), or the refusal. ×3 on a
 * one-take draft is two of these runs (B, then C). Reads only.
 */
export function prototypeTarget(root: string, name: string, moreOf?: string): PrototypeTarget | TakeRefusal {
  if (moreOf === undefined) {
    const slug = freePrototypeSlug(root, name);
    return { slug, take: PROTOTYPE_TAKE, file: prototypeFile(slug), route: prototypeRoute(slug), others: [] };
  }
  const letters = moreTakeLetters(root, moreOf, 1);
  if (!Array.isArray(letters)) return letters;
  const take = letters[0]!;
  return { slug: moreOf, take, file: prototypeTakeFile(moreOf, take), route: prototypeTakeRoute(moreOf, take), others: draftTakes(root, moreOf) };
}

/** Why take `letter` of screen draft `slug` can't be picked (no such screen, a bad letter, no such take on disk), or undefined. Reads only. */
export function pickTakeRefusal(root: string, slug: unknown, letter: unknown): TakeRefusal | undefined {
  if (!isPrototypeSlug(slug) || !screenDraftSlugs(root).includes(slug)) return notAScreen(slug);
  if (!isTakeLetter(letter)) return { ok: false, reason: "invalid-request", error: "take must be one capital letter, A to Z" };
  const dir = draftDir(root, slug);
  if (!existsSync(path.join(dir, `${letter}.tsx`)) && !existsSync(path.join(dir, letter))) {
    return { ok: false, reason: "no-take", error: `This screen has no take ${letter}.` };
  }
  return undefined;
}

/**
 * Pick take `letter` of screen draft `slug` (#138): core's `pickTake`, so `intent.md` says
 * `status: picked B`, the other takes are marked `rejected` (with `reasons.rejected` where given),
 * and every take's file stays in the folder. Returns the root-relative files written and the takes,
 * or the refusal (no such screen, no such take on disk) with nothing written.
 */
export function pickPrototypeTake(
  root: string,
  slug: string,
  letter: string,
  reasons: DraftPickReasons = {},
): { ok: true; slug: string; take: string; takes: string[]; files: string[] } | TakeRefusal {
  const refused = pickTakeRefusal(root, slug, letter);
  if (refused) return refused;
  try {
    pickTake(root, slug, letter, reasons);
  } catch (e) {
    if (e instanceof DraftTakeError && e.code === "no-take") return { ok: false, reason: "no-take", error: `This screen has no take ${letter}.` };
    throw e;
  }
  return { ok: true, slug, take: letter, takes: draftTakes(root, slug), files: [`${DRAFTS_PATH}/${slug}/intent.md`] };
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

/**
 * The inspa starter kit inside an explore draft (#448, master doc › PF-Explore, P0-12): when the repo has no
 * component library, an explore project starts from the kit, and each explore draft carries its own copy of it in
 * this folder (`kit/tokens.css`, `kit/Button.tsx`, `kit/Card.tsx`). The copy lives with the draft's other files, so
 * it is never in the working tree while the draft is an explore draft (#446 keeps those on
 * `refs/inspa/explore/<session>`), and Make it real carries it into `inspa/drafts/<name>/kit/`, where a draft may
 * import its own files (`checkDraftImports`). The app never sees it.
 */
export const EXPLORE_KIT_DIR = "kit";

/** Which launcher starter file becomes which kit file (`launcher/starter.ts`'s `kit` starter: one copy of the kit). */
const EXPLORE_KIT_SOURCES: ReadonlyArray<readonly [from: string, to: string]> = [
  ["src/tokens.css", "tokens.css"],
  ["src/components/Button.tsx", "Button.tsx"],
  ["src/components/Card.tsx", "Card.tsx"],
];

/** The kit's files, relative to an explore draft's folder (`kit/tokens.css`, ...), taken from the launcher's `kit` starter. */
export function exploreStarterKitFiles(): Record<string, string> {
  const kit = starterFiles("Explore", "explore", "*", "kit");
  const out: Record<string, string> = {};
  for (const [from, to] of EXPLORE_KIT_SOURCES) {
    const text = kit[from];
    if (text === undefined) throw new Error(`The starter kit has no ${from}`);
    out[`${EXPLORE_KIT_DIR}/${to}`] = text;
  }
  return out;
}

/** The kit's components as a sketch library, imported relative to the draft (`./kit/Button`). Both take a label as children. */
export const EXPLORE_STARTER_LIBRARY: readonly SketchLibraryComponent[] = [
  { name: "Button", importPath: `./${EXPLORE_KIT_DIR}/Button`, textProp: "children" },
  { name: "Card", importPath: `./${EXPLORE_KIT_DIR}/Card`, textProp: "children" },
];

/** The line every starter take starts with, so the kit's `var(--space-*)` and colours resolve on the harness page. */
export const EXPLORE_KIT_TOKENS_IMPORT = `import "./${EXPLORE_KIT_DIR}/tokens.css";`;

export interface ExploreStarterDraftOptions {
  /** The explore draft's name (a draft name); names the component. Default `sketch`. */
  name?: string;
  /** How many takes, 1 to 3. Default 1. */
  takes?: number;
  /** Default: the repo's (`blankDraftStyling`), with Tailwind read as CSS Modules: the kit's spaces are `--space-*`, not Tailwind's scale. */
  styling?: Exclude<BlankDraftStyling, "tailwind">;
}

export interface ExploreStarterDraft extends SketchDraft {
  /**
   * Every file of the explore draft, relative to its folder: each take (`A.tsx`, its `A.module.css` or `A.css`) and
   * the kit under `kit/`. What `createExploreDraft(..., { files })` (#446) stores; `intent` is its record's intent.
   */
  files: Record<string, string>;
}

/**
 * "Make this" in an explore project that starts from the inspa starter kit (#448): `sketchDraft` (#449) with the kit
 * as the library, so a repo with no component library still gets lo-fi takes built only from components, with every
 * gap a kit spacing token. Placements import `./kit/Button` and `./kit/Card`, and each take starts with
 * {@link EXPLORE_KIT_TOKENS_IMPORT}.
 *
 * Writes nothing to `root` (it only reads its styling system): the kit is laid out in a scratch folder, removed before
 * this returns, so the layout snaps to the kit's tokens and imports resolve to the draft's own `kit/` folder. Throws
 * `SketchDraftError` on a bad name or a selection with no box.
 */
export function exploreStarterSketchDraft(root: string, marks: readonly SketchMark[], options: ExploreStarterDraftOptions = {}): ExploreStarterDraft {
  const name = options.name ?? "sketch";
  if (!isDraftName(name)) throw new SketchDraftError(`"${name}" can't name a draft: use lower-case letters, digits and hyphens.`);
  const repoStyling = options.styling ?? blankDraftStyling(root);
  const styling: BlankDraftStyling = repoStyling === "tailwind" ? "css-modules" : repoStyling;
  const kit = exploreStarterKitFiles();

  const scratch = mkdtempSync(path.join(tmpdir(), "inspa-explore-kit-"));
  try {
    const dir = draftDir(scratch, name);
    for (const [file, text] of Object.entries(kit)) {
      const at = path.join(dir, file);
      mkdirSync(path.dirname(at), { recursive: true });
      writeFileSync(at, text, "utf8");
    }
    // In the scratch folder the kit sits inside the draft, so `blankDraftSource` writes `./kit/Button` itself.
    const inScratch = path.relative(scratch, dir).split(path.sep).join("/");
    const fromScratch = new Map(EXPLORE_STARTER_LIBRARY.map((c) => [`${inScratch}/${c.importPath.slice(2)}`, c.importPath]));
    const library = EXPLORE_STARTER_LIBRARY.map((c) => ({ ...c, importPath: `${inScratch}/${c.importPath.slice(2)}` }));
    const out = sketchDraft(scratch, marks, library, { name, styling, ...(options.takes !== undefined ? { takes: options.takes } : {}) });

    // Hand back draft-relative import paths, never the scratch folder's.
    const draftRelative = (p: DraftPlacement): DraftPlacement => ({ ...p, importPath: fromScratch.get(p.importPath) ?? p.importPath });
    const relayout = (n: DraftLayoutNode): DraftLayoutNode =>
      n.kind === "item" ? { ...n, placement: draftRelative(n.placement) } : { ...n, children: n.children.map(relayout) };
    const files: Record<string, string> = {};
    const takes = out.takes.map((t) => {
      const source = { ...t.source, code: `${EXPLORE_KIT_TOKENS_IMPORT}\n${t.source.code}` };
      files[`${t.letter}.tsx`] = source.code;
      if (source.cssFile && source.css !== undefined) files[source.cssFile] = source.css;
      return { ...t, placements: t.placements.map(draftRelative), layout: { ...t.layout, root: relayout(t.layout.root) }, source };
    });
    return { ...out, takes, files: { ...files, ...kit } };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
