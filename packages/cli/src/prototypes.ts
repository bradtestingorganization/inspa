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
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  assertInDesignerScope,
  blankDraftStyling,
  checkDraftImports,
  checkpoint,
  componentCatalog,
  DRAFT_ARRANGEMENT_FILE,
  DRAFT_FIRST_TAKE,
  DRAFT_INTENT_FILE,
  draftDir,
  DraftShotQueue,
  DRAFTS_PATH,
  draftBy,
  draftPick,
  DraftTakeError,
  draftTakes,
  formatDraftImportFinding,
  gitUserName,
  handEditedFiles,
  historyStep,
  isDraftName,
  isEditRunning,
  isTakeLetter,
  loadConfig,
  MAX_TAKES,
  nextTakeLetters,
  OutOfScopeError,
  pickTake,
  playwrightScreenshotter,
  prototypeHref,
  readBlankArrangement,
  recordDraftAsked,
  screenDraftFile,
  screenDraftSlugs,
  sketchDraft,
  SketchDraftError,
  takeFile,
  WIREFRAME_KIT_CSS,
  WIREFRAME_KIT_IMPORT,
  writeBlankDraft,
  type BlankDraftStyling,
  type DraftPickReasons,
  type DraftImportFinding,
  type DraftLayout,
  type DraftLayoutNode,
  type DraftOffToken,
  type DraftPlacement,
  type IntentRecord,
  type Screenshotter,
  type SketchDraft,
  type SketchLibraryComponent,
  type SketchMark,
} from "@inspa/core";
import { type ContextEntry, moveDraftContextToProject } from "./context-store.js";
import type { EditApiOptions } from "./edit-api.js";
import { editState, readBody, sendJson } from "./edit-routes/shared.js";
import { readRecents, recentsPath } from "./launcher/recents.js";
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
  /** Its takes' letters, A first (#138): `["A"]` for one ask, `["A", "B", "C"]` after ×3. Always set by `listPrototypes`. */
  takes?: string[];
  /** The picked take's letter (intent.md `status: picked B`), absent until one is picked. */
  picked?: string;
}

/**
 * The prototype screens in the project: draft folders with an `A.tsx` and no proposal sidecar, each with its takes
 * and its pick (#138), so the canvas can show the takes side by side (`DraftTakes`) from this one list.
 */
export function listPrototypes(root: string): PrototypeInfo[] {
  return screenDraftSlugs(root).map((slug) => {
    const picked = draftPick(root, slug);
    return { slug, file: prototypeFile(slug), route: prototypeRoute(slug), takes: prototypeTakes(root, slug), ...(picked ? { picked } : {}) };
  });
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
  // The wireframe kit ships with inspa: a blank draft with no repo imports its parts and its stylesheet (#639, #649), so
  // neither is ever an undeclared package.
  findings = findings.filter((f) => !(f.rule === "draft-imports-outside" && (f.specifier === WIREFRAME_IMPORT || f.specifier === WIREFRAME_KIT_CSS)));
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
export function prototypeTakePrompt(
  file: string,
  description: string,
  letter: string,
  others: readonly string[],
  sketch?: PrototypeSketch,
  library: DraftPromptLibrary = "repo",
): string {
  const beside = others.filter((l) => l !== letter);
  return [
    prototypePrompt(file, description, sketch, library),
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

/**
 * Where the sketch of the prototype `slug` is kept, by its media type: `<slug>.png` for take A, `<slug>.B.png` for a
 * later take (#138), so a ×3 run with a sketch never overwrites the one take A was built from.
 */
export function sketchFile(slug: string, mediaType: string, take: string = "A"): string {
  const ext = mediaType === "image/jpeg" ? "jpg" : mediaType === "image/webp" ? "webp" : "png";
  return `${SKETCHES_DIR}/${slug}${take === "A" ? "" : `.${take}`}.${ext}`;
}

/** What the prompt says about a sketch sent with the description. */
export interface PrototypeSketch {
  /** Where the picture is kept (root-relative). */
  file: string;
  blocks: SketchBlock[];
}

/** The agent's instructions for a new screen (with the sketch it is to follow, when Build sent one). */
export function prototypePrompt(file: string, description: string, sketch?: PrototypeSketch, library: DraftPromptLibrary = "repo"): string {
  const parts =
    library === "kit"
      ? `- This draft has no repo linked yet, so build it from the wireframe kit: import its parts (${WIREFRAME_KIT.map((c) => c.name).join(", ")}) from "${WIREFRAME_IMPORT}" and its stylesheet once with \`import "${WIREFRAME_KIT_CSS}";\`. Never write lookalike markup or hard-coded colours and spacing.`
      : `- Import and use the app's own components, layout and design tokens (relative imports from ${file} into the app's source). Never write lookalike markup or hard-coded colours and spacing.`;
  const lines = [
    `Create a new screen (a prototype page) in ${file}, replacing its placeholder content: ${description.trim()}`,
    ``,
    `Rules for this file:`,
    `- Keep it one React module whose default export is the page component.`,
    parts,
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

// ---- Blank-canvas drafts: the local API (#227, master doc › PANEL-Actions P0-7) ----

/**
 * Blank-canvas drafts, part 3 (#227): the editor makes an empty draft and sends it placements; core's
 * `writeBlankDraft` (#222) writes the code, and the draft is a screen draft like any other (an `A.tsx`, no
 * proposal sidecar), so `GET /api/prototypes` lists it and the Vite plugin serves it at its hidden route.
 *
 *   POST /api/drafts/blank { name? }                → { ok, name, href, file, files, step? }
 *   PUT  /api/drafts/<name>/arrangement { placements } (or the editor's `{ draft, items }`)
 *                                                    → { ok, name, file, files, layout, offToken, step? }
 *   GET  /api/drafts/<name>/arrangement             → { name, placements }
 *   GET  /api/drafts/<name>/link                    → { name, targets: [{ path, name, here }] } (the repo picker's list)
 *   POST /api/drafts/<name>/link { to? }            → { ok, name, root, file, files, context, placements, swapped, kept, step? }
 *   GET  /api/drafts/file                           → { repoLinked } (the canvas's file depth, {@link projectRepoLinked})
 *     Make it real ({@link makeDraftReal}): `to` is an absolute project folder from {@link draftLinkTargets} (this
 *     project when left out); any other path is a 403 and nothing is written.
 *
 * A placement is core's `DraftPlacement` (`{ id, component, importPath, x, y, width, height, props? }`) or the
 * editor's item (`{ component, import, props, x, y, w, h }`, `draftLayout` in packages/ui/src/blankDraftModel.ts);
 * {@link parseBlankPlacements} is the one place that maps them. Each must name a component of the draft's library
 * ({@link blankDraftLibrary}: the project's own by name and file, or the wireframe kit's from `@inspa/kit/wireframe`
 * when it has none, #639), with finite numbers; at most {@link MAX_BLANK_PLACEMENTS}.
 *
 * Each write is one session step, like + New screen's (the session tracks `inspa/drafts/`; the designer scope
 * applies), so Undo takes back the last arrangement change; with no session there is no undo point. Bad input is
 * a 400 with a plain sentence, a name that is not a draft name a 400, an unknown blank draft a 404, a taken name or
 * a busy server a 409. No reply quotes the request body: messages name a placement by its number, never by its content.
 */
/** The prefix of the blank-draft routes, with its slash: nothing is served at `/api/drafts` itself. */
export const BLANK_DRAFTS_PATH = "/api/drafts/";
export const MAX_BLANK_PLACEMENTS = 200;
/** The name a blank draft gets when none is given (`blank`, `blank-2`, ...). */
export const BLANK_DRAFT_NAME = "blank";
const MAX_PROP_TEXT = 2000;
const MAX_PROPS = 50;
const PROP_NAME = /^[A-Za-z_$][\w$-]{0,63}$/;
const BAD_NAME = "A draft name uses lower-case letters, digits and hyphens.";

/** A refusal with a status and a sentence that holds nothing from the request body. */
export class BlankDraftError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "BlankDraftError";
  }
}

/** A component a blank draft may place: its name and its file (root-relative, POSIX), or the kit's module. */
export interface BlankLibraryEntry {
  name: string;
  file: string;
  /** The wireframe kit part (`WF-Box` ...), for a kit entry. */
  id?: string;
}

/** The module a draft imports the wireframe kit from (master doc › Decisions › Wireframe kit, #569). */
export const WIREFRAME_IMPORT = WIREFRAME_KIT_IMPORT;
/** The design workspace folder (`inspa/`): drafts, scratch and proposals, never the project's own library. */
const WORKSPACE_DIR = DRAFTS_PATH.split("/")[0]!;

/**
 * The wireframe kit's parts and export names, in `WIREFRAME_COMPONENTS` order (`@inspa/kit/wireframe`). The cli
 * doesn't load the kit (it is React code); `drafts-blank-api.test.ts` checks this list against the kit's manifest.
 */
export const WIREFRAME_KIT: ReadonlyArray<{ id: string; name: string }> = Object.freeze(
  ["Box", "Text", "Button", "Input", "Checkbox", "Nav", "Tabs", "Table", "Image", "Card", "Avatar"].map((n) => ({ id: `WF-${n}`, name: `WF${n}` })),
);

/**
 * True when a project with its own library opts in to the wireframe kit too: `"wireframeKit": true` in
 * `inspa.config.json` (core's `InspaConfig.wireframeKit`, #649). A missing or invalid file is false, so a bad config
 * never fails a draft write.
 */
export function wireframeKitOptIn(root: string): boolean {
  try {
    return loadConfig(root).wireframeKit === true;
  } catch {
    return false;
  }
}

/**
 * What a blank draft may place: the project's library, as core's `componentCatalog` finds it (empty when it can't
 * be read). A draft with no library of its own (no repo, or no components) gets the wireframe kit instead, each part
 * imported from {@link WIREFRAME_IMPORT}; a project with its own library gets the kit too only when it opts in
 * ({@link wireframeKitOptIn}). Master doc › Decisions › Wireframe kit: a draft linked to a repo swaps to its components.
 */
export function blankDraftLibrary(root: string): BlankLibraryEntry[] {
  let own: BlankLibraryEntry[];
  try {
    // A draft's own take (`inspa/drafts/<name>/A.tsx`) is not the project's library, or a folder of drafts would have one.
    own = componentCatalog(root)
      .filter((c) => !c.file.replace(/\\/g, "/").startsWith(`${WORKSPACE_DIR}/`))
      .map((c) => ({ name: c.name, file: c.file }));
  } catch {
    own = [];
  }
  if (own.length && !wireframeKitOptIn(root)) return own;
  return [...own, ...WIREFRAME_KIT.map((c) => ({ name: c.name, file: WIREFRAME_IMPORT, id: c.id }))];
}

/**
 * Which library the agent's draft prompt names (#569 on #565, master doc › Decisions › Wireframe kit): the wireframe
 * kit while the draft has no repo (no library of its own), the repo's components once one is linked.
 */
export type DraftPromptLibrary = "kit" | "repo";

/** `"kit"` when `root` has no component library of its own (a repo-less draft), else `"repo"`. */
export function draftPromptLibrary(root: string): DraftPromptLibrary {
  return blankDraftLibrary(root).some((c) => c.id === undefined) ? "repo" : "kit";
}

/** A placed wireframe kit part matched to the repo component that takes its place. */
export interface KitSwap {
  /** The placement's id. */
  id: string;
  /** The kit part (`WF-Button`). */
  from: string;
  /** The repo's component and its file. */
  to: { name: string; file: string };
}

/**
 * The repo component a kit part becomes: the one named like the part (`WFButton` → `Button`), else the one whose name
 * ends with it (`PrimaryButton`), else none. Ties go to the first in the catalog.
 */
function repoPartFor(kitName: string, own: readonly BlankLibraryEntry[]): BlankLibraryEntry | undefined {
  const base = kitName.replace(/^WF/, "").toLowerCase();
  return own.find((c) => c.name.toLowerCase() === base) ?? own.find((c) => c.name.toLowerCase().endsWith(base));
}

/**
 * The wireframe kit swapped for the repo's components (master doc › Decisions › Wireframe kit: "a draft linked to a
 * repo swaps to that repo's components"). Each placed kit part with a repo match takes that component, its file and
 * only its text as `children` (other kit props are the kit's); one with no match stays a kit part, so nothing on the
 * canvas is lost.
 * Positions and sizes never change: linking doesn't move the canvas.
 */
export function swapKitPlacements(
  placements: readonly DraftPlacement[],
  library: readonly BlankLibraryEntry[],
): { placements: DraftPlacement[]; swapped: KitSwap[]; kept: string[] } {
  const own = library.filter((c) => c.id === undefined);
  const swapped: KitSwap[] = [];
  const kept: string[] = [];
  const out = placements.map((p) => {
    if (noExt(p.importPath) !== noExt(WIREFRAME_IMPORT)) return { ...p };
    const kit = WIREFRAME_KIT.find((c) => c.name === p.component);
    const to = repoPartFor(p.component, own);
    if (!to) {
      kept.push(p.id);
      return { ...p };
    }
    swapped.push({ id: p.id, from: kit?.id ?? p.component, to: { name: to.name, file: to.file } });
    const next: DraftPlacement = { ...p, component: to.name, importPath: to.file };
    delete next.props;
    // The kit's text (`label`, `text`) becomes the component's children, so a swapped button still says "Save".
    const children = p.props?.children ?? p.props?.label ?? p.props?.text;
    if (typeof children === "string" || typeof children === "number") next.props = { children };
    return next;
  });
  return { placements: out, swapped, kept };
}

/** What linking a draft to a repo did. */
export interface DraftLink {
  /** The draft's own context, now in the repo's `inspa/context/`, by its new names. */
  context: ContextEntry[];
  /** The draft's placements with the kit swapped for the repo's components (`swapKitPlacements`). */
  placements: DraftPlacement[];
  swapped: KitSwap[];
  /** Kit parts the repo has nothing like: they stay kit parts. */
  kept: string[];
}

/**
 * Make it real for a draft (FR-19; master doc › Decisions › Words, Context, Wireframe kit): link draft `draft` (held
 * in `from`, the project or computer that keeps it) to the repo at `toRoot`. It never converts or moves the canvas:
 * the draft's own context moves into the repo's `inspa/context/` (#595's store), and its placed kit parts become the
 * repo's components. From then on the draft is a repo file (`fileDepth({ repoLinked: true })`).
 */
export function linkDraftToRepo(opts: { from: string; draft: string; toRoot: string; placements: readonly DraftPlacement[] }): DraftLink {
  const swap = swapKitPlacements(opts.placements, blankDraftLibrary(opts.toRoot));
  const context = moveDraftContextToProject(opts.from, opts.draft, opts.toRoot);
  return { context, ...swap };
}

/** What Make it real wrote for a blank draft: the link, plus the draft's files in the repo (root-relative to it). */
export interface DraftMadeReal extends DraftLink {
  name: string;
  /** The repo the draft is now linked to. */
  root: string;
  /** The draft's take in the repo: `inspa/drafts/<name>/A.tsx`. */
  file: string;
  files: string[];
}

/**
 * Make it real, written (FR-19): link blank draft `draft`, held in `from`, to the repo at `toRoot`
 * ({@link linkDraftToRepo}: its context moves into the repo's `inspa/context/`, its kit parts become the repo's
 * components), then write it into that repo's `inspa/drafts/<draft>/` with the swapped arrangement, so it renders
 * with the repo's components. The arrangement's positions and sizes never change, and its intent record comes with
 * it. The copy in `from` is left as it was (apart from the context, which moved): nothing is deleted.
 * Refuses (BlankDraftError) a draft that isn't a blank draft (404), or a repo that already holds a draft by that
 * name (409), before anything moves.
 */
export async function makeDraftReal(opts: { from: string; draft: string; toRoot: string }): Promise<DraftMadeReal> {
  const { from, draft, toRoot } = opts;
  if (!isDraftName(draft)) throw new BlankDraftError(400, "invalid-name", BAD_NAME);
  const placements = isBlankDraft(from, draft) ? readBlankArrangement(from, draft) : undefined;
  if (!placements) throw new BlankDraftError(404, "not-found", "There is no blank draft with that name.");
  const same = path.resolve(from) === path.resolve(toRoot);
  if (!same && existsSync(draftDir(toRoot, draft))) throw new BlankDraftError(409, "exists", "That project already has a draft with this name.");
  const link = linkDraftToRepo({ from, draft, toRoot, placements });
  // The intent record first: the write below makes a fresh one only when the draft has none.
  const intent = path.join(draftDir(from, draft), DRAFT_INTENT_FILE);
  const copied = !same && existsSync(intent);
  if (copied) {
    mkdirSync(draftDir(toRoot, draft), { recursive: true });
    copyFileSync(intent, path.join(draftDir(toRoot, draft), DRAFT_INTENT_FILE));
  }
  const w = await writeBlankDraft(toRoot, draft, link.placements);
  const files = copied ? [...w.files, `${DRAFTS_PATH}/${draft}/${DRAFT_INTENT_FILE}`] : w.files;
  return { ...link, name: draft, root: toRoot, file: screenDraftFile(draft), files };
}

/**
 * The repos a draft served from `root` may be linked to: `root` itself and the projects this computer has opened
 * (the launcher's recents, `recentsPath()`), by real path. Make it real picks one of them (Terms › Make it real:
 * "link it to a repo and choose where it lands"); a path that is none of them is never written to.
 */
export function draftLinkTargets(root: string, recentsFile: string = recentsPath()): string[] {
  const real = (p: string) => {
    try {
      return realpathSync(p);
    } catch {
      return path.resolve(p);
    }
  };
  const out = [real(root)];
  let recents: ReturnType<typeof readRecents> = [];
  try {
    recents = readRecents(recentsFile);
  } catch {
    /* an unreadable recents file: only this project */
  }
  for (const r of recents) {
    const p = real(r.path);
    if (!out.includes(p) && existsSync(p)) out.push(p);
  }
  return out;
}

/**
 * The fact the editor's depth follows (master doc › Decisions › "Files, not modes"; E14 SY-3): is the canvas served
 * from `root` linked to a repo? A canvas opened from a repo (a git work tree at `root` or above) is a repo file; any
 * other canvas is a draft. Never a choice a person makes, and never remembered.
 */
export function projectRepoLinked(root: string): boolean {
  let dir = path.resolve(root);
  for (;;) {
    if (existsSync(path.join(dir, ".git"))) return true;
    const up = path.dirname(dir);
    if (up === dir) return false;
    dir = up;
  }
}

const noExt = (f: string) =>
  f
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/\.[cm]?[jt]sx?$/, "");

/** True when `component` from `importPath` is in the library: its file, with or without the extension. */
export function isLibraryComponent(library: readonly BlankLibraryEntry[], component: string, importPath: string): boolean {
  const want = noExt(importPath);
  return library.some((c) => c.name === component && noExt(c.file) === want);
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const invalid = (message: string) => new BlankDraftError(400, "invalid-placement", message);

function parseProps(v: unknown, n: number): Record<string, string | number | boolean> | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "object" || Array.isArray(v)) throw invalid(`Placement ${n}'s props must be an object.`);
  const entries = Object.entries(v as Record<string, unknown>);
  if (entries.length > MAX_PROPS) throw invalid(`Placement ${n} has more than ${MAX_PROPS} props.`);
  const out: Record<string, string | number | boolean> = {};
  for (const [k, x] of entries) {
    if (!PROP_NAME.test(k)) throw invalid(`Placement ${n} has a prop name that can't be written as code.`);
    if (typeof x === "string") {
      if (x.length > MAX_PROP_TEXT) throw invalid(`Placement ${n} has a prop longer than ${MAX_PROP_TEXT} characters.`);
      out[k] = x;
    } else if (typeof x === "boolean" || finite(x)) out[k] = x;
    else throw invalid(`Placement ${n}'s props may only be text, numbers or true/false.`);
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * The placements of a `PUT .../arrangement` body: `{ placements: [...] }`, or the editor's layout `{ items: [...] }`.
 * Each is checked (a library component, finite numbers, no negative size) and turned into core's `DraftPlacement`;
 * one without an id gets `p<n>`. Throws {@link BlankDraftError} (400) with a sentence that names placements by number.
 */
export function parseBlankPlacements(body: unknown, library: readonly BlankLibraryEntry[]): DraftPlacement[] {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new BlankDraftError(400, "invalid-request", "The body must be a JSON object.");
  const o = body as Record<string, unknown>;
  const list = o.placements ?? o.items;
  if (!Array.isArray(list)) throw new BlankDraftError(400, "invalid-request", "The placements must be a list.");
  if (list.length > MAX_BLANK_PLACEMENTS) throw new BlankDraftError(400, "too-many", `A blank draft holds at most ${MAX_BLANK_PLACEMENTS} components.`);
  const ids = new Set<string>();
  return list.map((raw: unknown, i) => {
    const n = i + 1;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw invalid(`Placement ${n} is not an object.`);
    const p = raw as Record<string, unknown>;
    const component = p.component;
    const importPath = p.importPath ?? p.import;
    if (typeof component !== "string" || !component || typeof importPath !== "string" || !importPath)
      throw invalid(`Placement ${n} needs a component and the file it comes from.`);
    const width = p.width ?? p.w;
    const height = p.height ?? p.h;
    if (!finite(p.x) || !finite(p.y) || !finite(width) || !finite(height)) throw invalid(`Placement ${n} needs a finite x, y, width and height.`);
    if (width < 0 || height < 0) throw invalid(`Placement ${n} can't have a negative size.`);
    if (!isLibraryComponent(library, component, importPath))
      throw new BlankDraftError(400, "unknown-component", `Placement ${n} is not a component in this project's library.`);
    const given = typeof p.id === "string" && p.id ? p.id.slice(0, 100) : undefined;
    if (given && ids.has(given)) throw invalid(`Placement ${n} has the same id as an earlier one.`);
    let id = given ?? `p${n}`;
    for (let k = 2; ids.has(id); k++) id = `p${n}-${k}`;
    ids.add(id);
    const props = parseProps(p.props, n);
    const out: DraftPlacement = { id, component, importPath, x: p.x, y: p.y, width, height };
    if (props) out.props = props;
    return out;
  });
}

/** `blank`, `blank-2`, ...: the first draft name whose folder doesn't exist yet. */
export function freeBlankDraftName(root: string, base = BLANK_DRAFT_NAME): string {
  for (let i = 1; ; i++) {
    const name = i === 1 ? base : `${base}-${i}`;
    if (!existsSync(path.join(root, DRAFTS_PATH, name))) return name;
  }
}

/** True when `inspa/drafts/<name>/` is a blank draft: it has an `arrangement.json`. */
export function isBlankDraft(root: string, name: string): boolean {
  return isDraftName(name) && existsSync(path.join(draftDir(root, name), DRAFT_ARRANGEMENT_FILE));
}

/** The files a blank-draft write may touch, for the designer scope check: `A.tsx`, its stylesheet, `arrangement.json`, `intent.md`. */
function blankDraftFiles(root: string, name: string): string[] {
  const styling = blankDraftStyling(root);
  const css = styling === "css-modules" ? ["A.module.css"] : styling === "css" ? ["A.css"] : [];
  return [DRAFT_FIRST_TAKE, ...css, DRAFT_ARRANGEMENT_FILE, "intent.md"].map((f) => `${DRAFTS_PATH}/${name}/${f}`);
}

export interface BlankArrangementReply {
  ok: true;
  name: string;
  /** The draft's take, root-relative: `inspa/drafts/<name>/A.tsx`. */
  file: string;
  files: string[];
  layout: DraftLayout;
  offToken: DraftOffToken[];
  draftImports?: DraftImportWarning;
}

function methodNotAllowed(res: ServerResponse, allow: string): void {
  res.writeHead(405, { allow, "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify({ ok: false, error: `Use ${allow.replace(", ", " or ")}`, reason: "method" }));
}

/** The routes under {@link BLANK_DRAFTS_PATH}. Registered in edit-routes.ts, so they exist only when editing is on. */
export function createBlankDraftApi(opts: EditApiOptions) {
  const st = editState(opts);

  /** Runs `write` as one session step: busy check, hand edits first, then a checkpoint. */
  async function step<T extends { files: string[] }>(res: ServerResponse, meta: { prompt: string; summary: string }, write: () => Promise<T>): Promise<void> {
    if (st.busy || isEditRunning(opts.root) || opts.session?.isBusy()) {
      return sendJson(res, 409, { ok: false, error: "Another edit is still running. Wait for it to finish.", reason: "busy" });
    }
    st.busy = true;
    try {
      const session = await opts.session?.ensure().catch(() => undefined);
      if (session) {
        try {
          if ((await handEditedFiles(session)).length) await checkpoint(session, { kind: "manual", summary: "Edits made outside Inspa" });
        } catch {
          /* best effort */
        }
      }
      const result = await write();
      st.history.add(historyStep({ prompt: meta.prompt, files: result.files, diffs: [] }));
      let n: number | undefined;
      if (session) {
        try {
          await checkpoint(session, { kind: "manual", prompt: meta.prompt, summary: meta.summary });
          n = session.cur;
        } catch {
          /* written; just not a step */
        }
      } else {
        // Undo is the session's (a draft lives in `inspa/drafts/`, which only a session tracks). Without one, the
        // older undo point is dropped, so Undo never skips over this write to take back an earlier edit.
        st.lastEdit = undefined;
      }
      return sendJson(res, 200, { ...result, ...(n !== undefined ? { step: n } : {}) });
    } finally {
      st.busy = false;
    }
  }

  async function body(req: IncomingMessage, empty: unknown): Promise<unknown> {
    let raw: string;
    try {
      raw = await readBody(req);
    } catch {
      throw new BlankDraftError(400, "invalid-request", "The request body is too large.");
    }
    if (!raw.trim()) return empty;
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      // Never V8's message: it quotes the body (#1572).
      throw new BlankDraftError(400, "invalid-request", "The request body is not valid JSON");
    }
  }

  /** `POST /api/drafts/<name>/link { to? }`: Make it real for a blank draft ({@link makeDraftReal}). */
  async function link(req: IncomingMessage, res: ServerResponse, raw: string): Promise<void> {
    if (req.method !== "POST" && req.method !== "GET") return methodNotAllowed(res, "GET, POST");
    let name: string;
    try {
      name = decodeURIComponent(raw);
    } catch {
      throw new BlankDraftError(400, "invalid-name", BAD_NAME);
    }
    if (!isDraftName(name)) throw new BlankDraftError(400, "invalid-name", BAD_NAME);
    if (req.method === "GET") {
      // The repo picker's list: this project first, then the projects this computer has opened.
      if (!isBlankDraft(opts.root, name)) throw new BlankDraftError(404, "not-found", "There is no blank draft with that name.");
      const targets = draftLinkTargets(opts.root).map((p, i) => ({ path: p, name: path.basename(p), here: i === 0 }));
      return sendJson(res, 200, { name, targets });
    }
    const o = await body(req, {});
    if (!o || typeof o !== "object" || Array.isArray(o)) throw new BlankDraftError(400, "invalid-request", "The body must be a JSON object.");
    const to = (o as Record<string, unknown>).to;
    if (to !== undefined && (typeof to !== "string" || !to || !path.isAbsolute(to)))
      throw new BlankDraftError(400, "invalid-request", "Pick the project to link the draft to.");
    const targets = draftLinkTargets(opts.root);
    let toRoot = targets[0]!;
    if (typeof to === "string") {
      let real: string;
      try {
        real = realpathSync(to);
      } catch {
        real = path.resolve(to);
      }
      if (!targets.includes(real)) throw new BlankDraftError(403, "unknown-project", "That isn't a project inspa has opened on this computer.");
      toRoot = real;
    }
    if (!isBlankDraft(opts.root, name)) throw new BlankDraftError(404, "not-found", "There is no blank draft with that name.");
    assertInDesignerScope(toRoot, blankDraftFiles(toRoot, name));
    const meta = { prompt: `Made draft ${name} real`, summary: "Linked to a project; its context moved with it" };
    return step(res, meta, async () => ({ ok: true as const, ...(await makeDraftReal({ from: opts.root, draft: name, toRoot })) }));
  }

  async function handle(req: IncomingMessage, res: ServerResponse, p: string): Promise<void> {
    if (p === `${BLANK_DRAFTS_PATH}file`) {
      if (req.method !== "GET") return methodNotAllowed(res, "GET");
      return sendJson(res, 200, { repoLinked: projectRepoLinked(opts.root) });
    }
    if (p === `${BLANK_DRAFTS_PATH}blank`) {
      if (req.method !== "POST") return methodNotAllowed(res, "POST");
      const o = await body(req, {});
      if (!o || typeof o !== "object" || Array.isArray(o)) throw new BlankDraftError(400, "invalid-request", "The body must be a JSON object.");
      const given = (o as Record<string, unknown>).name;
      if (given !== undefined && given !== null && given !== "" && !isDraftName(given)) throw new BlankDraftError(400, "invalid-name", BAD_NAME);
      const name = typeof given === "string" && given ? given : freeBlankDraftName(opts.root);
      if (existsSync(draftDir(opts.root, name))) throw new BlankDraftError(409, "exists", "A draft with that name already exists.");
      assertInDesignerScope(opts.root, blankDraftFiles(opts.root, name));
      return step(res, { prompt: `New blank draft ${name}`, summary: "Drafts only; the app is unchanged" }, async () => {
        const w = await writeBlankDraft(opts.root, name, []);
        return { ok: true, name, href: prototypeHref(name), file: screenDraftFile(name), files: w.files };
      });
    }
    const l = /^\/api\/drafts\/([^/]+)\/link$/.exec(p);
    if (l) return link(req, res, l[1]!);
    const m = /^\/api\/drafts\/([^/]+)\/arrangement$/.exec(p);
    if (!m) throw new BlankDraftError(404, "not-found", "No such route.");
    let name: string;
    try {
      name = decodeURIComponent(m[1]!);
    } catch {
      throw new BlankDraftError(400, "invalid-name", BAD_NAME);
    }
    if (!isDraftName(name)) throw new BlankDraftError(400, "invalid-name", BAD_NAME);
    if (!isBlankDraft(opts.root, name)) throw new BlankDraftError(404, "not-found", "There is no blank draft with that name.");
    if (req.method === "GET") return sendJson(res, 200, { name, placements: readBlankArrangement(opts.root, name) ?? [] });
    if (req.method !== "PUT") return methodNotAllowed(res, "GET, PUT");
    const placements = parseBlankPlacements(await body(req, undefined), blankDraftLibrary(opts.root));
    assertInDesignerScope(opts.root, blankDraftFiles(opts.root, name));
    const count = placements.length;
    const meta = { prompt: `Arranged ${count} component${count === 1 ? "" : "s"} in draft ${name}`, summary: "Drafts only; the app is unchanged" };
    return step(res, meta, async (): Promise<BlankArrangementReply> => {
      let w: Awaited<ReturnType<typeof writeBlankDraft>>;
      try {
        w = await writeBlankDraft(opts.root, name, placements);
      } catch {
        // core's message can quote a placement; this one doesn't.
        throw new BlankDraftError(400, "unwritable", "These components can't be written as code: check their files and props.");
      }
      const warning = draftImportWarning(opts.root, name);
      if (warning) meta.summary = `${meta.summary}. ${warning.sentence}`;
      return {
        ok: true,
        name,
        file: screenDraftFile(name),
        files: w.files,
        layout: w.layout,
        offToken: w.offToken,
        ...(warning ? { draftImports: warning } : {}),
      };
    });
  }

  return function route(req: IncomingMessage, res: ServerResponse, p: string): boolean {
    if (
      p !== `${BLANK_DRAFTS_PATH}blank` &&
      p !== `${BLANK_DRAFTS_PATH}file` &&
      !(p.startsWith(BLANK_DRAFTS_PATH) && (p.endsWith("/arrangement") || p.endsWith("/link")))
    )
      return false;
    handle(req, res, p).catch((e: unknown) => {
      if (res.headersSent) return;
      if (e instanceof BlankDraftError) return sendJson(res, e.status, { ok: false, error: e.message, reason: e.reason });
      if (e instanceof OutOfScopeError) return sendJson(res, 403, { ok: false, error: e.message, reason: e.reason, files: e.files });
      sendJson(res, 500, { ok: false, error: "The blank draft couldn't be saved.", reason: "blank-draft-failed" });
    });
    return true;
  };
}
