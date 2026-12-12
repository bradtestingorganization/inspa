/**
 * Where a draft's drawing is kept (#1150; master doc › E16 › DR-1 and DR-7 "Stored", Terms › Draft): the scene lives
 * in the draft's canvas document, `inspa/canvas.json`, never in one browser's localStorage or in the git-ignored
 * `.inspa/workspace.json` cache.
 *
 * - **A draft with no repo** ({@link SceneHome} `folder`): `<draft folder>/inspa/canvas.json` on this computer
 *   (`~/Inspa/<name>/`, `projectsRoot()`), written atomically.
 * - **Drawn frames in a repo design** (`explore`): the same document on `refs/inspa/explore/<session>` at
 *   `_canvas/canvas.json`, through explore-drafts' one ref writer, so the working tree and `git status` stay clean.
 *
 * The document is readable JSON that diffs in git: `scene` is the canvas-level scene and `frames.<id>` each draft
 * frame's own scene, both in `@inspa/protocol`'s `SceneJson` format (`sceneToJson`). Each scene is checked
 * (`sceneFromJson`) and then stored exactly as given, so a format change upstream (WF-1, #1144) only rebases. Keys this
 * module doesn't know are kept as they are.
 *
 * A document that doesn't parse opens as an empty drawing with a warning, never a crash: on disk it is moved aside to
 * `canvas.json.corrupt-<time>` (as `workspace.ts` does); on the ref the bad version stays in the ref's history.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, rename } from "node:fs/promises";
import path from "node:path";
import { type SceneJson, sceneFromJson } from "@inspa/protocol";
import { writeFileAtomic } from "./atomic-write.js";
import { readExploreCanvas, writeExploreCanvas } from "./explore-drafts.js";

/** The canvas document, relative to a draft's folder. */
export const CANVAS_DOC_PATH = "inspa/canvas.json";

/** Where one draft's canvas document lives. */
export type SceneHome = { kind: "folder"; dir: string } | { kind: "explore"; root: string; sessionId: string };

export interface LoadedDraftScene {
  /** The stored scene, or null when nothing was drawn yet (or the document was unreadable). */
  scene: SceneJson | null;
  /** Set when the stored document could not be read; says where the bad copy is. */
  warning?: string;
}

export class DraftSceneError extends Error {}

/** A draft frame's key in `frames`: the editor's frame id. */
const FRAME_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

type CanvasDoc = Record<string, unknown> & { scene?: unknown; frames?: Record<string, unknown> };

/** Check a scene and return it as given (throws {@link DraftSceneError} in plain words for one that can't be loaded). */
export function checkSceneJson(json: unknown): SceneJson {
  try {
    sceneFromJson(json);
  } catch (e) {
    throw new DraftSceneError(`That drawing can't be saved: ${(e as Error).message.replace(/^bad scene: /, "")}.`);
  }
  return json as SceneJson;
}

function checkFrame(frame: string | undefined): void {
  if (frame !== undefined && !FRAME_ID.test(frame)) throw new DraftSceneError(`There is no draft frame called ${JSON.stringify(frame)}.`);
}

function parseDoc(text: string): CanvasDoc {
  const v: unknown = JSON.parse(text);
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("not a JSON object");
  const doc = v as CanvasDoc;
  if (doc.frames !== undefined && (!doc.frames || typeof doc.frames !== "object" || Array.isArray(doc.frames))) throw new Error("frames is not an object");
  return doc;
}

const docFile = (dir: string): string => path.join(dir, CANVAS_DOC_PATH);

/** Read the document; a bad one is set aside (folder) or skipped (ref), with a warning. */
async function readDoc(home: SceneHome): Promise<{ doc: CanvasDoc; warning?: string }> {
  if (home.kind === "folder") {
    const file = docFile(home.dir);
    if (!existsSync(file)) return { doc: {} };
    const text = await readFile(file, "utf8");
    try {
      return { doc: parseDoc(text) };
    } catch {
      const aside = `${file}.corrupt-${Date.now()}`;
      await rename(file, aside).catch(() => undefined);
      return {
        doc: {},
        warning: `Your saved drawing couldn't be read, so this draft opened empty. The old file is kept beside it as ${path.basename(aside)}.`,
      };
    }
  }
  const text = await readExploreCanvas(home.root, home.sessionId);
  if (text === undefined) return { doc: {} };
  try {
    return { doc: parseDoc(text) };
  } catch {
    return { doc: {}, warning: "Your saved drawing couldn't be read, so it opened empty. The old copy is kept in this design's history." };
  }
}

/** Pick one scene out of the document; a scene that doesn't check out is a warning, not a crash. */
function sceneOf(doc: CanvasDoc, frame: string | undefined): LoadedDraftScene {
  const raw = frame === undefined ? doc.scene : doc.frames?.[frame];
  if (raw === undefined || raw === null) return { scene: null };
  try {
    return { scene: checkSceneJson(raw) };
  } catch (e) {
    return { scene: null, warning: `${(e as Error).message.replace("can't be saved", "couldn't be opened")} Opened an empty drawing.` };
  }
}

/** The canvas-level scene (no `frame`) or one draft frame's scene. */
export async function readDraftScene(home: SceneHome, frame?: string): Promise<LoadedDraftScene> {
  checkFrame(frame);
  const { doc, warning } = await readDoc(home);
  const got = sceneOf(doc, frame);
  return warning ? { scene: got.scene, warning } : got;
}

/** Save the canvas-level scene (no `frame`) or one draft frame's scene, keeping the rest of the document. */
export async function writeDraftScene(home: SceneHome, scene: unknown, frame?: string): Promise<SceneJson> {
  checkFrame(frame);
  const json = checkSceneJson(scene);
  const { doc } = await readDoc(home);
  const next: CanvasDoc = { ...doc };
  if (frame === undefined) next.scene = json;
  else next.frames = { ...(doc.frames ?? {}), [frame]: json };
  await writeDoc(home, next);
  return json;
}

// ---------------------------------------------------------------------------------------------------------------------
// Motion on draft elements (#1600; master doc › PM-Specs-MO MO-1/MO-2, PM-Specs-DX › DX-13). A draft element's hover,
// press, focus and enter states and its transitions are kept in the same canvas document, under `motion`, keyed by the
// scene (`_canvas` for the canvas-level scene, else the draft frame's id) and then the layer id. The shape follows
// MO-2's `MotionPatch` (`transition`, `states.hover|active|focusVisible`, a declaration `""` removes it) so the
// inspector's Motion section (MO-1) sends a draft the same change it sends a screen; drafts add `enter`, the styles an
// element starts from when it appears (played on Replay). Versioned so a later format only rebases.
// ---------------------------------------------------------------------------------------------------------------------

/** The `motion` block's format version in `inspa/canvas.json`. */
export const DRAFT_MOTION_VERSION = 1;
/** The canvas-level scene's key under `motion.scenes` (a frame id can't start with `_`). */
export const CANVAS_MOTION_KEY = "_canvas";

/** A draft element's states: MO-2's three, plus `enter`. */
export type DraftMotionState = "hover" | "active" | "focusVisible" | "enter";
export const DRAFT_MOTION_STATES: readonly DraftMotionState[] = ["hover", "active", "focusVisible", "enter"];

/** One transition, as MO-2's `MotionTransition`: a CSS property, times in ms, a CSS easing. */
export interface DraftMotionTransition {
  property: string;
  durationMs: number;
  easing: string;
  delayMs: number;
}

export interface DraftMotionDecl {
  prop: string;
  value: string;
}

/** One draft element's motion. */
export interface DraftMotion {
  transition: DraftMotionTransition[];
  states: Partial<Record<DraftMotionState, DraftMotionDecl[]>>;
}

/** A change from the inspector's Motion section (MO-2's `MotionPatch` plus `enter`). */
export interface DraftMotionPatch {
  transition?: DraftMotionTransition[];
  states?: Partial<Record<DraftMotionState, DraftMotionDecl[]>>;
}

/** Layer id → its motion, for one scene. */
export type DraftSceneMotion = Record<string, DraftMotion>;

const LAYER_ID = /^[A-Za-z0-9_.:-]{1,128}$/;
/** A CSS property name (or custom property). */
const CSS_PROP = /^(--[A-Za-z0-9_-]{1,80}|-?[a-z][a-z-]{0,60})$/;
/** Values are written into CSS on Make it real: no quotes, brackets, braces, semicolons or backticks to close a rule. */
const SAFE_VALUE = /^[^"'`;{}<>\\]*$/;
/** A CSS easing: a keyword, cubic-bezier(), steps() or linear() (POL-Motion springs are linear()). */
const EASING =
  /^(linear|ease|ease-in|ease-out|ease-in-out|step-start|step-end|(cubic-bezier|steps|linear)\([0-9.,%\s-]{1,280}\)|var\(--[A-Za-z0-9_-]{1,80}\))$/;
const MAX_TRANSITIONS = 12;
const MAX_DECLS = 40;

const motionErr = (why: string) => new DraftSceneError(`That motion can't be saved: ${why}.`);

function checkTransition(raw: unknown): DraftMotionTransition {
  const t = raw as Partial<DraftMotionTransition> | null;
  if (!t || typeof t !== "object") throw motionErr("a transition is { property, durationMs, easing, delayMs }");
  const property = t.property;
  if (typeof property !== "string" || !(property === "all" || CSS_PROP.test(property))) throw motionErr(`${JSON.stringify(property)} isn't a CSS property`);
  const ms = (v: unknown, name: string) => {
    if (v === undefined) return 0;
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 60_000) throw motionErr(`${name} is a time in ms from 0 to 60000`);
    return Math.round(v);
  };
  const easing = t.easing ?? "ease";
  if (typeof easing !== "string" || !EASING.test(easing.trim())) throw motionErr(`${JSON.stringify(easing)} isn't an easing`);
  return { property, durationMs: ms(t.durationMs, "duration"), easing: easing.trim(), delayMs: ms(t.delayMs, "delay") };
}

function checkDecls(raw: unknown, state: string): DraftMotionDecl[] {
  if (!Array.isArray(raw)) throw motionErr(`${state} is a list of { prop, value }`);
  if (raw.length > MAX_DECLS) throw motionErr(`${state} has more than ${MAX_DECLS} styles`);
  return raw.map((d: unknown) => {
    const o = d as Partial<DraftMotionDecl> | null;
    if (!o || typeof o.prop !== "string" || !CSS_PROP.test(o.prop)) throw motionErr(`${JSON.stringify(o?.prop)} isn't a CSS property`);
    if (typeof o.value !== "string" || o.value.length > 300 || !SAFE_VALUE.test(o.value)) throw motionErr(`the value for ${o.prop} can't be written to CSS`);
    return { prop: o.prop, value: o.value.trim() };
  });
}

/** Check a Motion-section change (throws {@link DraftSceneError} in plain words). */
export function checkDraftMotionPatch(raw: unknown): DraftMotionPatch {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw motionErr("send { transition?, states? }");
  const p = raw as Record<string, unknown>;
  const out: DraftMotionPatch = {};
  if (p.transition !== undefined) {
    if (!Array.isArray(p.transition) || p.transition.length > MAX_TRANSITIONS) throw motionErr(`transition is a list of up to ${MAX_TRANSITIONS}`);
    out.transition = p.transition.map(checkTransition);
  }
  if (p.states !== undefined) {
    if (!p.states || typeof p.states !== "object" || Array.isArray(p.states)) throw motionErr("states is { hover?, active?, focusVisible?, enter? }");
    out.states = {};
    for (const [k, v] of Object.entries(p.states)) {
      if (!(DRAFT_MOTION_STATES as readonly string[]).includes(k)) throw motionErr(`a draft has no ${JSON.stringify(k)} state`);
      out.states[k as DraftMotionState] = checkDecls(v, k);
    }
  }
  if (out.transition === undefined && out.states === undefined) throw motionErr("send transition or states");
  return out;
}

/** Apply a change to an element's motion: `transition` replaces the list; each state merges by `prop`, `""` removes. Null when nothing is left. */
export function applyDraftMotionPatch(prev: DraftMotion | undefined, patch: DraftMotionPatch): DraftMotion | null {
  const next: DraftMotion = { transition: patch.transition ?? prev?.transition ?? [], states: { ...(prev?.states ?? {}) } };
  for (const [state, decls] of Object.entries(patch.states ?? {}) as [DraftMotionState, DraftMotionDecl[]][]) {
    const merged = new Map((next.states[state] ?? []).map((d) => [d.prop, d.value]));
    for (const d of decls) {
      if (d.value === "") merged.delete(d.prop);
      else merged.set(d.prop, d.value);
    }
    if (merged.size) next.states[state] = [...merged].map(([prop, value]) => ({ prop, value }));
    else delete next.states[state];
  }
  return next.transition.length || Object.keys(next.states).length ? next : null;
}

/** Well-formed motion entries for one scene from stored JSON; anything that doesn't check out is dropped. */
export function parseDraftSceneMotion(raw: unknown): DraftSceneMotion {
  const out: DraftSceneMotion = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [layer, v] of Object.entries(raw)) {
    if (!LAYER_ID.test(layer)) continue;
    try {
      const patch = checkDraftMotionPatch({ transition: (v as DraftMotion)?.transition ?? [], states: (v as DraftMotion)?.states ?? {} });
      const entry = applyDraftMotionPatch(undefined, patch);
      if (entry) out[layer] = entry;
    } catch {
      // A bad entry is skipped, never a crash.
    }
  }
  return out;
}

/**
 * ×3: the source's motion copied onto a take. `ids` maps the source's layer ids to the take's (a take that keeps the
 * same ids passes none); layers the take doesn't have are left out.
 */
export function copyDraftSceneMotion(from: DraftSceneMotion, ids?: Readonly<Record<string, string>>): DraftSceneMotion {
  const out: DraftSceneMotion = {};
  for (const [layer, entry] of Object.entries(from)) {
    const to = ids ? ids[layer] : layer;
    if (to) out[to] = structuredClone(entry);
  }
  return out;
}

const fmtMs = (ms: number) => `${ms}ms`;

/**
 * Plain CSS for a made-real draft element, used by Make it real until MO-2's writer (#1533) takes the stored motion:
 * the transition on the element, `:hover`, `:active` and `:focus-visible` rules, and `enter` as a keyframe the element
 * plays from when it appears. `tokens` (a token's value → its CSS variable, e.g. `150ms` → `var(--duration-fast)`)
 * swaps a duration or easing for the repo's motion token, so the file has no off-token values where one exists.
 */
export function draftMotionCss(selector: string, motion: DraftMotion, tokens: Readonly<Record<string, string>> = {}): string {
  const tok = (v: string) => tokens[v] ?? v;
  const rules: string[] = [];
  const base: string[] = [];
  if (motion.transition.length) {
    const list = motion.transition.map((t) => [t.property, tok(fmtMs(t.durationMs)), tok(t.easing), ...(t.delayMs ? [tok(fmtMs(t.delayMs))] : [])].join(" "));
    base.push(`  transition: ${list.join(", ")};`);
  }
  const enter = motion.states.enter;
  const name = `inspa-enter-${selector.replace(/[^A-Za-z0-9_-]/g, "")}`;
  if (enter?.length) {
    const t = motion.transition[0];
    base.push(`  animation: ${name} ${tok(fmtMs(t?.durationMs ?? 200))} ${tok(t?.easing ?? "ease-out")} both;`);
  }
  if (base.length) rules.push(`${selector} {\n${base.join("\n")}\n}`);
  const pseudo: [DraftMotionState, string][] = [
    ["hover", ":hover"],
    ["active", ":active"],
    ["focusVisible", ":focus-visible"],
  ];
  for (const [state, sel] of pseudo) {
    const decls = motion.states[state];
    if (decls?.length) rules.push(`${selector}${sel} {\n${decls.map((d) => `  ${d.prop}: ${d.value};`).join("\n")}\n}`);
  }
  if (enter?.length) rules.push(`@keyframes ${name} {\n  from {\n${enter.map((d) => `    ${d.prop}: ${d.value};`).join("\n")}\n  }\n}`);
  return rules.length ? `${rules.join("\n\n")}\n` : "";
}

type MotionBlock = { version: number; scenes: Record<string, unknown> };

function motionBlock(doc: CanvasDoc): MotionBlock {
  const m = doc.motion as Partial<MotionBlock> | undefined;
  if (!m || typeof m !== "object" || m.version !== DRAFT_MOTION_VERSION || !m.scenes || typeof m.scenes !== "object")
    return { version: DRAFT_MOTION_VERSION, scenes: {} };
  return { version: DRAFT_MOTION_VERSION, scenes: { ...m.scenes } };
}

async function writeDoc(home: SceneHome, doc: CanvasDoc): Promise<void> {
  const text = `${JSON.stringify(doc, null, 2)}\n`;
  if (home.kind === "folder") {
    const file = docFile(home.dir);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFileAtomic(file, text, "utf8");
  } else {
    await writeExploreCanvas(home.root, home.sessionId, text);
  }
}

const motionKey = (frame: string | undefined) => frame ?? CANVAS_MOTION_KEY;

/** The motion on one scene's elements (canvas level with no `frame`). */
export async function readDraftMotion(home: SceneHome, frame?: string): Promise<DraftSceneMotion> {
  checkFrame(frame);
  const { doc } = await readDoc(home);
  return parseDraftSceneMotion(motionBlock(doc).scenes[motionKey(frame)]);
}

/** Apply a Motion-section change to one draft element, keeping the rest of the document. Answers the element's motion (null: none left). */
export async function writeDraftMotion(home: SceneHome, layer: string, patch: unknown, frame?: string): Promise<DraftMotion | null> {
  checkFrame(frame);
  if (typeof layer !== "string" || !LAYER_ID.test(layer)) throw new DraftSceneError(`There is no draft element called ${JSON.stringify(layer)}.`);
  const change = checkDraftMotionPatch(patch);
  const { doc } = await readDoc(home);
  const block = motionBlock(doc);
  const scene = parseDraftSceneMotion(block.scenes[motionKey(frame)]);
  const entry = applyDraftMotionPatch(scene[layer], change);
  if (entry) scene[layer] = entry;
  else delete scene[layer];
  if (Object.keys(scene).length) block.scenes[motionKey(frame)] = scene;
  else delete block.scenes[motionKey(frame)];
  await writeDoc(home, { ...doc, motion: block });
  return entry;
}

/** ×3 and Make this: copy one frame's motion onto each take's frame (same layer ids unless `ids` maps them). */
export async function copyDraftMotion(home: SceneHome, fromFrame: string, toFrames: readonly string[], ids?: Readonly<Record<string, string>>): Promise<void> {
  checkFrame(fromFrame);
  toFrames.forEach(checkFrame);
  const { doc } = await readDoc(home);
  const block = motionBlock(doc);
  const from = parseDraftSceneMotion(block.scenes[fromFrame]);
  if (!Object.keys(from).length) return;
  for (const to of toFrames) block.scenes[to] = copyDraftSceneMotion(from, ids);
  await writeDoc(home, { ...doc, motion: block });
}
