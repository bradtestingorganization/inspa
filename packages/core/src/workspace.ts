/**
 * The canvas workspace (#327): which app screens the designer laid out on the canvas, kept in
 * `<project>/.inspa/workspace.json` (git-ignored scratch state, never committed).
 *
 * `schemaVersion: 2`, screens `{ id, route, viewport, x, y, w, h, label?, theme?, dataState?, branch?, states? }`.
 * Version 2 (#1375, #1377) added, all optional: a screen's `states` (the data and request states shown
 * as smaller frames beside it), `components` (component nodes: `{ id, name, file, x, y, w, h, rows? }`,
 * a card that renders the component as a grid of its variants; `rows` are the variant props and values
 * the designer confirmed, `[{ prop, values }]`) and a section's `components` (member node ids).
 * Migration: a version 1 file is read as it is and saved as version 2 (nothing in it changes meaning).
 * Optional `sections` (#330): `{ id, name, x, y, w, h, screens: [screenId], components?: [nodeId], kind? }`; unknown member ids are dropped.
 * A section's optional `kind` (Ink v8, B2) is `pages` (a route area, the default), `system`, `scratch` or `options`.
 * Optional `flows` (#331): `{ id, name, screens: [screenId] }`, screens in presenting order (each once);
 * unknown screen ids are dropped, an empty flow is kept.
 * `branch` (#386) is `main` for a screen that shows the base branch's app; absent = this design session.
 * `viewport` is a preset or `"custom"` (then `w` × `h` is the designer's own size); `theme` is a
 * forced theme (#289, absent = the system theme); `dataState` is a data state (#291, a value the
 * app declared) or a request state (#307: `loading`, `request-error`), absent = live data (#328).
 * Optional `page` (design-system canvas): the canvas page that was open, `screens` (absent, the default) or
 * `system` (the Design system page: tokens boards and component sheets, laid out by the UI, nothing else stored).
 * Optional `blankDrafts` (#236, #281; still version 2, an added optional field): blank-canvas drafts,
 * `{ id, draft, x, y, w, h, items: [{ id, component, import, props, x, y, w, h }] }`. `draft` is the folder name
 * (`isDraftName`), `items` are library components placed in the draft's own coordinates with their props
 * (string, number or boolean values). A malformed draft or item, or a repeated id, is dropped.
 * A missing file
 * gives the default layout (the app's `/` at desktop). A file that can't be read as a
 * workspace is moved aside to `workspace.json.corrupt-<time>` with a warning, never a crash.
 */
import { existsSync } from "node:fs";
import { readFile, rename } from "node:fs/promises";
import path from "node:path";
import { SceneJsonSchema, type SceneJson } from "@inspa/protocol";
import { writeFileAtomic } from "./atomic-write.js";
import { isDraftName } from "./design-workspace.js";
import { parsePins, type WorkspacePin } from "./frame-pins.js";
import { SCRATCH_IMAGE_NAME } from "./scratch-images.js";
import { ensureScratchDir, SCRATCH_DIR } from "./scratch.js";

export const WORKSPACE_FILE = "workspace.json";
export const WORKSPACE_SCHEMA_VERSION = 2;
/** Most state frames one screen keeps, and most rows (and values per row) of a component node. */
const MAX_SCREEN_STATES = 8;
const MAX_COMPONENT_ROWS = 24;
export const WORKSPACE_VIEWPORTS = ["desktop", "tablet", "phone", "custom"] as const;
export type WorkspaceViewport = (typeof WORKSPACE_VIEWPORTS)[number];
export type WorkspacePreset = Exclude<WorkspaceViewport, "custom">;

/** Logical width × height of each preset, the size a new screen gets on the canvas. */
export const VIEWPORT_SIZES: Record<WorkspacePreset, { w: number; h: number }> = {
  desktop: { w: 1280, h: 800 },
  tablet: { w: 768, h: 1024 },
  phone: { w: 390, h: 844 },
};

export interface WorkspaceScreen {
  id: string;
  route: string;
  viewport: WorkspaceViewport;
  x: number;
  y: number;
  w: number;
  h: number;
  label?: string;
  /** Forced theme (#328, from the theme preview #289); absent = the system theme. */
  theme?: string;
  /** Data state (#328): a declared data state (#291) or `loading` / `request-error` (#307); absent = live data. */
  dataState?: string;
  /** Branch (#386): `main` = the base branch's app (Compare with main, #303); absent = the design session. */
  branch?: "main";
  /** States beside the screen (#1375): state names shown as sibling frames; absent = none. */
  states?: string[];
  /** Pinned states (FR-10, #440; `frame-pins.ts`): modals and drawers reopened by replaying a recipe; absent = none. */
  pinned?: WorkspacePin[];
}

/** One row group of a component node's grid (#1377): a variant prop and the values shown. */
export interface WorkspaceComponentRow {
  prop: string;
  values: string[];
}

/** A component node (#1377): a component drawn on the canvas as a grid of its variants. */
export interface WorkspaceComponent {
  id: string;
  name: string;
  /** The component's file, relative to the project root. */
  file: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** The rows the designer confirmed or edited; absent = not confirmed yet. */
  rows?: WorkspaceComponentRow[];
}

/** Theme and data-state names: short identifiers, as the overlay accepts them. */
const NAME = /^[\w.-]{1,64}$/;

/** A section (#330): a named area around a group of screens; `screens` are member ids (one section each). */
export interface WorkspaceSection {
  id: string;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  screens: string[];
  /** Component nodes in the section (#1377); absent = none. */
  components?: string[];
  /** What kind of group it is (Ink v8, B2); absent = `pages`, a route area. */
  kind?: WorkspaceSectionKind;
}

export type WorkspaceSectionKind = "pages" | "system" | "scratch" | "options";
const SECTION_KINDS: readonly string[] = ["pages", "system", "scratch", "options"];

/** A flow (#331): a named, ordered list of screens to present (Present mode), drawn as arrows on the canvas. */
export interface WorkspaceFlow {
  id: string;
  name: string;
  screens: string[];
}

/** A block in a draft (Ink v8): a rough box the designer names ("table", "form"), in the draft's own coordinates. */
export interface WorkspaceBlock {
  id: string;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A mark on a sketch (Ink v8, H3), in the sketch's own coordinates: the editor's pen, box, arrow and note. */
export type WorkspaceMark =
  | { kind: "pen"; points: Array<{ x: number; y: number }> }
  | { kind: "box"; x: number; y: number; w: number; h: number }
  | { kind: "arrow"; from: { x: number; y: number }; to: { x: number; y: number } }
  | { kind: "note"; at: { x: number; y: number }; text: string };

/**
 * Scratch on the canvas (Ink v8, ui-revamp §12.11): things that are not code and never go in the repo.
 * A `note` is a sticky for the team; a `draft` is a frame the designer blocks out and the agent builds into a route;
 * a `sketch` (H3) is a frame drawn on by hand (its `marks`), built the same way.
 */
export interface WorkspaceScratch {
  id: string;
  kind: "note" | "draft" | "image" | "sketch" | "proposal";
  x: number;
  y: number;
  w: number;
  h: number;
  /** An image's stored name in `.inspa/scratch-images/` (scratch-images.ts). */
  image?: string;
  /** A note's text, or an image's caption. */
  text?: string;
  /** A draft's name, e.g. "Settings". */
  name?: string;
  /** A draft's blocks, top to bottom. */
  blocks?: WorkspaceBlock[];
  /** A sketch's marks, in drawing order. */
  marks?: WorkspaceMark[];
}

/** A component placed in a blank draft (#236), in the draft's own coordinates (its top-left corner is 0, 0). */
export interface WorkspaceBlankDraftItem {
  id: string;
  /** The component's name (`Button`). */
  component: string;
  /** The file it is imported from, relative to the project root (`src/components/Button.tsx`). */
  import: string;
  /** The props it renders with. */
  props: Record<string, string | number | boolean>;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A blank-canvas draft (#236): an empty frame library components are dragged into, in canvas coordinates. */
export interface WorkspaceBlankDraft {
  id: string;
  /** The draft's folder name, `inspa/drafts/<draft>/` (`isDraftName`). */
  draft: string;
  x: number;
  y: number;
  w: number;
  h: number;
  items: WorkspaceBlankDraftItem[];
}

/** The canvas page open (design-system canvas): the screens, or the Design system page. */
export type WorkspacePage = "screens" | "system";

export interface Workspace {
  schemaVersion: 2;
  screens: WorkspaceScreen[];
  /** The page that was open; absent = `screens`. */
  page?: "system";
  /** Sections (#330); absent = none. */
  sections?: WorkspaceSection[];
  /** Flows (#331); absent = none. */
  flows?: WorkspaceFlow[];
  /** Component nodes (#1377); absent = none. */
  components?: WorkspaceComponent[];
  /** Scratch notes and drafts (Ink v8); absent = none. */
  scratch?: WorkspaceScratch[];
  /** Blank-canvas drafts (#236); absent = none. */
  blankDrafts?: WorkspaceBlankDraft[];
  /** What is drawn on the canvas (E16 "Draw anywhere", DR-1): the one scene, as `sceneToJson` writes it; absent = nothing drawn. */
  scene?: SceneJson;
}

export interface LoadedWorkspace {
  workspace: Workspace;
  /** Set when the file on disk was unreadable and was moved aside. */
  warning?: string;
  /**
   * True on the project's first run (#1374): there is no `.inspa/workspace.json` yet, so
   * `workspace` is the default one. The canvas then lays itself out from the app's routes; once a
   * layout is saved (or a corrupt file moved aside) it is never set again.
   */
  fresh?: true;
}

export function defaultWorkspace(): Workspace {
  return { schemaVersion: 2, screens: [{ id: "s1", route: "/", viewport: "desktop", x: 0, y: 0, ...VIEWPORT_SIZES.desktop }] };
}

export const workspacePath = (root: string) => path.join(path.resolve(root), SCRATCH_DIR, WORKSPACE_FILE);

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** One screen from untrusted JSON, or null when it isn't one. */
function parseScreen(v: unknown, pinIds?: Set<string>): WorkspaceScreen | null {
  if (!v || typeof v !== "object") return null;
  const s = v as Record<string, unknown>;
  if (typeof s.id !== "string" || !s.id || typeof s.route !== "string" || !s.route.startsWith("/")) return null;
  if (!WORKSPACE_VIEWPORTS.includes(s.viewport as WorkspaceViewport)) return null;
  if (!num(s.x) || !num(s.y) || !num(s.w) || !num(s.h) || s.w <= 0 || s.h <= 0) return null;
  const out: WorkspaceScreen = { id: s.id, route: s.route, viewport: s.viewport as WorkspaceViewport, x: s.x, y: s.y, w: s.w, h: s.h };
  if (typeof s.label === "string" && s.label.trim()) out.label = s.label.trim().slice(0, 200);
  if (typeof s.theme === "string" && NAME.test(s.theme)) out.theme = s.theme;
  if (typeof s.dataState === "string" && NAME.test(s.dataState)) out.dataState = s.dataState;
  if (s.branch === "main") out.branch = "main";
  if (Array.isArray(s.states)) {
    const states = [...new Set(s.states.filter((x): x is string => typeof x === "string" && NAME.test(x)))].slice(0, MAX_SCREEN_STATES);
    if (states.length) out.states = states;
  }
  const pinned = parsePins(s.pinned, pinIds);
  if (pinned) out.pinned = pinned;
  return out;
}

/** Well-formed component nodes (#1377); a duplicate id is dropped. */
function parseComponents(v: unknown): WorkspaceComponent[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) throw new Error(`workspace "components" must be an array`);
  const ids = new Set<string>();
  const out: WorkspaceComponent[] = [];
  for (const raw of v) {
    if (!raw || typeof raw !== "object") continue;
    const o = raw as Record<string, unknown>;
    if (typeof o.id !== "string" || !o.id || ids.has(o.id)) continue;
    if (typeof o.name !== "string" || !o.name || typeof o.file !== "string" || !o.file) continue;
    if (!num(o.x) || !num(o.y) || !num(o.w) || !num(o.h) || o.w <= 0 || o.h <= 0) continue;
    ids.add(o.id);
    const node: WorkspaceComponent = { id: o.id, name: o.name.slice(0, 200), file: o.file.slice(0, 500), x: o.x, y: o.y, w: o.w, h: o.h };
    if (Array.isArray(o.rows)) {
      const rows: WorkspaceComponentRow[] = [];
      for (const r of o.rows) {
        if (!r || typeof r !== "object") continue;
        const row = r as Record<string, unknown>;
        const prop = row.prop;
        if (typeof prop !== "string" || !prop || rows.some((x) => x.prop === prop)) continue;
        const values = [
          ...new Set((Array.isArray(row.values) ? row.values : []).filter((x): x is string => typeof x === "string" && x.length > 0 && x.length <= 200)),
        ];
        if (values.length) rows.push({ prop: prop.slice(0, 200), values: values.slice(0, MAX_COMPONENT_ROWS) });
      }
      node.rows = rows.slice(0, MAX_COMPONENT_ROWS);
    }
    out.push(node);
  }
  return out;
}

/**
 * Validate (and migrate) a workspace from JSON. Throws on something that isn't a workspace.
 * Migration: a file without `schemaVersion` (pre-release drafts) is read as version 1; a
 * version 1 file becomes version 2 unchanged (2 only added optional fields: `states`,
 * `components`, a section's `components`). A newer version is refused, never guessed at.
 * Screens missing a size get their viewport's default size. Duplicate ids are dropped.
 */
export function parseWorkspace(v: unknown): Workspace {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("workspace must be a JSON object");
  const o = v as Record<string, unknown>;
  const version = o.schemaVersion ?? 1;
  if (version !== 1 && version !== 2) throw new Error(`unsupported workspace schemaVersion ${JSON.stringify(version)}`);
  if (!Array.isArray(o.screens)) throw new Error(`workspace "screens" must be an array`);
  const seen = new Set<string>();
  const pinIds = new Set<string>();
  const screens: WorkspaceScreen[] = [];
  for (const raw of o.screens) {
    const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const size = VIEWPORT_SIZES[r.viewport as WorkspacePreset];
    const s = parseScreen(size && (r.w === undefined || r.h === undefined) ? { ...size, ...r } : raw, pinIds);
    if (!s || seen.has(s.id)) continue;
    seen.add(s.id);
    screens.push(s);
  }
  const components = parseComponents(o.components);
  const sections = parseSections(o.sections, seen, new Set(components.map((c) => c.id)));
  const flows = parseFlows(o.flows, seen);
  const scratch = parseScratch(o.scratch);
  const blankDrafts = parseBlankDrafts(o.blankDrafts);
  const drawn = SceneJsonSchema.safeParse(o.scene);
  return {
    schemaVersion: 2,
    screens,
    // Only the Design system page is stored: `screens` is the default, so an old file and a new one mean the same.
    ...(o.page === "system" ? { page: "system" as const } : {}),
    ...(sections.length ? { sections } : {}),
    ...(flows.length ? { flows } : {}),
    ...(components.length ? { components } : {}),
    ...(scratch.length ? { scratch } : {}),
    ...(blankDrafts.length ? { blankDrafts } : {}),
    ...(drawn.success && drawn.data.layers.length ? { scene: drawn.data } : {}),
  };
}

const MAX_SCRATCH = 200;
const MAX_BLOCKS = 40;
const MAX_MARKS = 200;
const MAX_POINTS = 2000;
const MAX_MARK_TEXT = 300;

/** Well-formed sketch marks (H3); anything else is dropped. */
function parseMarks(v: unknown): WorkspaceMark[] {
  const pt = (p: unknown) => {
    const o = p && typeof p === "object" ? (p as Record<string, unknown>) : null;
    return o && num(o.x) && num(o.y) ? { x: o.x, y: o.y } : null;
  };
  const out: WorkspaceMark[] = [];
  for (const raw of Array.isArray(v) ? v : []) {
    if (out.length >= MAX_MARKS) break;
    if (!raw || typeof raw !== "object") continue;
    const o = raw as Record<string, unknown>;
    if (o.kind === "pen") {
      const points = (Array.isArray(o.points) ? o.points.slice(0, MAX_POINTS) : []).map(pt).filter((p): p is { x: number; y: number } => !!p);
      if (points.length >= 2) out.push({ kind: "pen", points });
    } else if (o.kind === "box") {
      if (num(o.x) && num(o.y) && num(o.w) && num(o.h) && o.w >= 0 && o.h >= 0) out.push({ kind: "box", x: o.x, y: o.y, w: o.w, h: o.h });
    } else if (o.kind === "arrow") {
      const from = pt(o.from);
      const to = pt(o.to);
      if (from && to) out.push({ kind: "arrow", from, to });
    } else if (o.kind === "note") {
      const at = pt(o.at);
      const text = typeof o.text === "string" ? o.text.trim().slice(0, MAX_MARK_TEXT) : "";
      if (at && text) out.push({ kind: "note", at, text });
    }
  }
  return out;
}

/** Well-formed Scratch notes and drafts (Ink v8); a duplicate id or a malformed one is dropped. */
function parseScratch(v: unknown): WorkspaceScratch[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) throw new Error(`workspace "scratch" must be an array`);
  const ids = new Set<string>();
  const out: WorkspaceScratch[] = [];
  const box = (o: Record<string, unknown>) => num(o.x) && num(o.y) && num(o.w) && num(o.h) && o.w > 0 && o.h > 0;
  for (const raw of v.slice(0, MAX_SCRATCH)) {
    if (!raw || typeof raw !== "object") continue;
    const o = raw as Record<string, unknown>;
    if (
      typeof o.id !== "string" ||
      !o.id ||
      ids.has(o.id) ||
      (o.kind !== "note" && o.kind !== "draft" && o.kind !== "image" && o.kind !== "sketch" && o.kind !== "proposal") ||
      !box(o)
    )
      continue;
    // A component proposal's sheet (./proposals.ts): its file is `inspa/drafts/<kebab-name>/<name>.tsx` (#28).
    if (o.kind === "proposal" && !(typeof o.name === "string" && /^[A-Z][A-Za-z0-9]{0,79}$/.test(o.name))) continue;
    if (o.kind === "image" && !(typeof o.image === "string" && SCRATCH_IMAGE_NAME.test(o.image))) continue;
    ids.add(o.id);
    const item: WorkspaceScratch = { id: o.id.slice(0, 100), kind: o.kind, x: o.x as number, y: o.y as number, w: o.w as number, h: o.h as number };
    if (o.kind === "note") item.text = typeof o.text === "string" ? o.text.slice(0, 2000) : "";
    else if (o.kind === "proposal") item.name = o.name as string;
    else if (o.kind === "sketch") {
      item.name = typeof o.name === "string" && o.name.trim() ? o.name.trim().slice(0, 120) : "Sketch";
      item.marks = parseMarks(o.marks);
    } else if (o.kind === "image") {
      item.image = o.image as string;
      if (typeof o.text === "string" && o.text) item.text = o.text.slice(0, 300);
    } else {
      item.name = typeof o.name === "string" && o.name.trim() ? o.name.trim().slice(0, 120) : "New screen";
      const blocks: WorkspaceBlock[] = [];
      for (const b of Array.isArray(o.blocks) ? o.blocks.slice(0, MAX_BLOCKS) : []) {
        if (!b || typeof b !== "object") continue;
        const r = b as Record<string, unknown>;
        if (typeof r.id !== "string" || !r.id || blocks.some((x) => x.id === r.id) || !box(r)) continue;
        blocks.push({
          id: r.id.slice(0, 100),
          label: typeof r.label === "string" ? r.label.slice(0, 120) : "",
          x: r.x as number,
          y: r.y as number,
          w: r.w as number,
          h: r.h as number,
        });
      }
      item.blocks = blocks;
    }
    out.push(item);
  }
  return out;
}

/** The prompt that builds a draft (Ink v8): its name and its blocks, top to bottom, as the agent should lay them out. */
export function draftPrompt(d: Pick<WorkspaceScratch, "name" | "blocks">): string {
  const blocks = [...(d.blocks ?? [])]
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .map((b) => b.label.trim())
    .filter(Boolean);
  const name = d.name?.trim() || "New screen";
  return blocks.length
    ? `${name}: a new screen with, from top to bottom: ${blocks.join("; ")}. Use the app's existing components and tokens.`
    : `${name}: a new screen. Use the app's existing components and tokens.`;
}

/** Most blank drafts one canvas keeps, and most items one blank draft keeps (as the editor's blankDraftModel). */
const MAX_BLANK_DRAFTS = 40;
const MAX_BLANK_DRAFT_ITEMS = 60;
const MAX_PROP_TEXT = 500;
const PROP_KEY = /^[A-Za-z_$][\w$-]{0,63}$/;

/** A blank draft item's props: identifier-like keys with string (cut to 500), finite number or boolean values. */
function parseBlankDraftProps(v: unknown): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  if (!v || typeof v !== "object" || Array.isArray(v)) return out;
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (!PROP_KEY.test(k)) continue;
    if (typeof x === "string") out[k] = x.slice(0, MAX_PROP_TEXT);
    else if (typeof x === "boolean" || num(x)) out[k] = x;
  }
  return out;
}

/**
 * Well-formed blank-canvas drafts (#236, #281). A malformed draft or item, or a repeated id, is dropped; so is
 * anything but an array (an optional field the editor owns should never cost the designer the whole canvas).
 */
function parseBlankDrafts(v: unknown): WorkspaceBlankDraft[] {
  if (!Array.isArray(v)) return [];
  const box = (o: Record<string, unknown>) => num(o.x) && num(o.y) && num(o.w) && num(o.h) && o.w > 0 && o.h > 0;
  const out: WorkspaceBlankDraft[] = [];
  for (const raw of v.slice(0, MAX_BLANK_DRAFTS)) {
    if (!raw || typeof raw !== "object") continue;
    const o = raw as Record<string, unknown>;
    if (typeof o.id !== "string" || !o.id || out.some((d) => d.id === o.id)) continue;
    if (!isDraftName(o.draft) || !box(o)) continue;
    const items: WorkspaceBlankDraftItem[] = [];
    for (const r of Array.isArray(o.items) ? o.items.slice(0, MAX_BLANK_DRAFT_ITEMS) : []) {
      if (!r || typeof r !== "object") continue;
      const i = r as Record<string, unknown>;
      if (typeof i.id !== "string" || !i.id || items.some((x) => x.id === i.id)) continue;
      if (typeof i.component !== "string" || !i.component || typeof i.import !== "string" || !i.import || !box(i)) continue;
      items.push({
        id: i.id,
        component: i.component,
        import: i.import,
        props: parseBlankDraftProps(i.props),
        x: i.x as number,
        y: i.y as number,
        w: i.w as number,
        h: i.h as number,
      });
    }
    out.push({ id: o.id, draft: o.draft, x: o.x as number, y: o.y as number, w: o.w as number, h: o.h as number, items });
  }
  return out;
}

/** Well-formed flows (#331): screens must be known, each at most once per flow (first place wins). */
function parseFlows(v: unknown, screenIds: Set<string>): WorkspaceFlow[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) throw new Error(`workspace "flows" must be an array`);
  const ids = new Set<string>();
  const out: WorkspaceFlow[] = [];
  for (const raw of v) {
    if (!raw || typeof raw !== "object") continue;
    const o = raw as Record<string, unknown>;
    if (typeof o.id !== "string" || !o.id || ids.has(o.id)) continue;
    const screens = [...new Set((Array.isArray(o.screens) ? o.screens : []).filter((m): m is string => typeof m === "string" && screenIds.has(m)))];
    ids.add(o.id);
    const name = typeof o.name === "string" && o.name.trim() ? o.name.trim().slice(0, 200) : "Flow";
    out.push({ id: o.id, name, screens });
  }
  return out;
}

/** Well-formed sections (#330); members must be known screens, each in at most one section. */
function parseSections(v: unknown, screenIds: Set<string>, componentIds: Set<string> = new Set()): WorkspaceSection[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) throw new Error(`workspace "sections" must be an array`);
  const taken = new Set<string>();
  const takenNodes = new Set<string>();
  const ids = new Set<string>();
  const out: WorkspaceSection[] = [];
  for (const raw of v) {
    if (!raw || typeof raw !== "object") continue;
    const o = raw as Record<string, unknown>;
    if (typeof o.id !== "string" || !o.id || ids.has(o.id)) continue;
    if (!num(o.x) || !num(o.y) || !num(o.w) || !num(o.h) || o.w <= 0 || o.h <= 0) continue;
    const members: string[] = [];
    for (const m of Array.isArray(o.screens) ? o.screens : []) {
      if (typeof m !== "string" || !screenIds.has(m) || taken.has(m)) continue;
      taken.add(m);
      members.push(m);
    }
    ids.add(o.id);
    const name = typeof o.name === "string" && o.name.trim() ? o.name.trim().slice(0, 200) : "Section";
    // Component nodes (#1377): known ones, each in at most one section.
    const nodes: string[] = [];
    for (const m of Array.isArray(o.components) ? o.components : []) {
      if (typeof m !== "string" || !componentIds.has(m) || takenNodes.has(m)) continue;
      takenNodes.add(m);
      nodes.push(m);
    }
    out.push({
      id: o.id,
      name,
      x: o.x,
      y: o.y,
      w: o.w,
      h: o.h,
      screens: members,
      ...(nodes.length ? { components: nodes } : {}),
      ...(typeof o.kind === "string" && SECTION_KINDS.includes(o.kind) ? { kind: o.kind as WorkspaceSectionKind } : {}),
    });
  }
  return out;
}

/** Read `.inspa/workspace.json`; default layout when missing; a corrupt file is moved aside. */
export async function loadWorkspace(root: string): Promise<LoadedWorkspace> {
  const file = workspacePath(root);
  if (!existsSync(file)) return { workspace: defaultWorkspace(), fresh: true };
  const text = await readFile(file, "utf8");
  try {
    return { workspace: parseWorkspace(JSON.parse(text)) };
  } catch (e) {
    const aside = `${file}.corrupt-${Date.now()}`;
    await rename(file, aside).catch(() => undefined);
    return {
      workspace: defaultWorkspace(),
      warning: `.inspa/${WORKSPACE_FILE} could not be read (${(e as Error).message}); moved it to ${path.basename(aside)} and started a fresh canvas.`,
    };
  }
}

/** Validate and write the workspace atomically. Returns what was saved. */
export async function saveWorkspace(root: string, v: unknown): Promise<Workspace> {
  const ws = parseWorkspace(v);
  await ensureScratchDir(root);
  await writeFileAtomic(workspacePath(root), JSON.stringify(ws, null, 2) + "\n", "utf8");
  return ws;
}
