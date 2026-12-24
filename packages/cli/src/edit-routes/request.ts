/**
 * Request parsing shared by the edit routes (split out of edit-api.ts, #957): `POST /api/edit`'s
 * body, reference images, the `route` every step records, and where a step's screenshots are taken.
 */
import {
  srcSelector,
  parseAssetUpload,
  type AssetUpload,
  parseNewToken,
  type NewToken,
  normalizeApprovedPlan,
  type ApprovedPlan,
  EDIT_IMAGE_TYPES,
  MAX_EDIT_IMAGES,
  MAX_EDIT_IMAGE_BYTES,
  type DrawnMark,
  type EditImage,
  MAX_SELECTED,
  parseRunLeash,
  type RunLeash,
  type ScreenRequest,
  type Selection,
} from "@inspa/core";
import { base64Bytes, ChatIdSchema, isBase64, type ReviewAsk, ReviewAskSchema, RunIdSchema, runEditCommand } from "@inspa/protocol";
import { BadRequest } from "./shared.js";

/** A reference image as the request sent it (#269): the bytes, or a ref to an earlier entry's. */
export type RequestImage = EditImage | { ref: string };

function mb(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

/** Validate the request's `images` (#269). Throws BadRequest with a message the designer can act on. */
export function parseRequestImages(v: unknown): RequestImage[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) throw new BadRequest("images must be an array");
  if (v.length > MAX_EDIT_IMAGES) throw new BadRequest(`Attach at most ${MAX_EDIT_IMAGES} images to one prompt`);
  return (v as unknown[]).map((raw, i) => {
    const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    if (typeof r.ref === "string") {
      if (!/^t\d+\/\d+$/.test(r.ref)) throw new BadRequest(`images[${i}].ref is not an image reference`);
      return { ref: r.ref };
    }
    if (!(EDIT_IMAGE_TYPES as readonly unknown[]).includes(r.mediaType)) {
      throw new BadRequest(`images[${i}] must be a PNG, JPEG or WebP image`);
    }
    if (typeof r.data !== "string" || !r.data) throw new BadRequest(`images[${i}].data must be base64`);
    // Size first, then the alphabet without a regexp: `data` runs to megabytes (#1278).
    const bytes = base64Bytes(r.data);
    if (bytes > MAX_EDIT_IMAGE_BYTES) {
      throw new BadRequest(`images[${i}] is too large (${mb(bytes)}); images can be at most ${mb(MAX_EDIT_IMAGE_BYTES)}`);
    }
    if (!isBase64(r.data)) throw new BadRequest(`images[${i}].data must be base64`);
    return {
      mediaType: r.mediaType as EditImage["mediaType"],
      data: r.data,
      ...(typeof r.name === "string" && r.name ? { name: r.name.slice(0, 200) } : {}),
    };
  });
}

/** The app route a step was made on (#264): a same-origin path, capped. Anything else is dropped. */
/** At most this many files in a screen request's `own` hint (#1138). */
const MAX_SCREEN_OWN = 50;

/**
 * A screen request (#1138, SR-2): `{ route, page?, own? }`, or undefined when absent or malformed. `page` and `own`
 * are hints the server re-derives (`screenScope`); `own` is only kept as root-relative paths that stay in the project.
 */
export function parseScreenRequest(v: unknown): ScreenRequest | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const raw = v as { route?: unknown; own?: unknown };
  const route = parseRoute(raw.route);
  if (!route) return undefined;
  const own = Array.isArray(raw.own)
    ? raw.own
        .filter((f): f is string => typeof f === "string" && f.length > 0 && f.length <= 500 && !/[\r\n]/.test(f))
        .map((f) => f.replace(/\\/g, "/").replace(/^\.\//, ""))
        .filter((f) => !/^([A-Za-z]:|\/)/.test(f) && !f.split("/").includes(".."))
        .slice(0, MAX_SCREEN_OWN)
    : undefined;
  return { route, ...(own ? { own } : {}) };
}

export function parseRoute(v: unknown): string | undefined {
  if (typeof v !== "string" || v.length > 500 || !/^\/(?![/\\])/.test(v)) return undefined;
  for (let i = 0; i < v.length; i++) if (v.charCodeAt(i) < 0x20) return undefined;
  return v;
}

/** The other call sites of a multi-select (#277), as the session checkpoint records them. */
export function checkpointAlso(also: NonNullable<Selection["also"]>): Array<{ src: string; component?: string }> {
  return also.map((a) => ({
    src: a.src,
    ...(a.component ? { component: a.component } : {}),
  }));
}

/**
 * CSS selector for a step's element close-up (#230). An instance edit of a shared
 * component (`<Button>`) has `src` = the call site, which the Vite plugin stamps as
 * `data-inspa-usage` on the rendered element (its `data-inspa-src` points into the
 * component definition). Anything else is matched by `data-inspa-src`.
 */
export function shotSelector(selection: Pick<Selection, "src"> & { scope?: string }): string {
  if (selection.scope === "instance") {
    const esc = selection.src.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    return /:\d+:\d+$/.test(selection.src) ? `[data-inspa-usage="${esc}"]` : `[data-inspa-usage^="${esc}:"]`;
  }
  return srcSelector(selection.src);
}

/**
 * Where a step's screenshots are taken: the app at the route the step was made on, so a
 * step made on another page or with a data state shown (#291, e.g. `/invoices?state=empty`)
 * is shot in that same state. No route (or a bad one): the app's URL as before.
 */
export function shotUrl(appUrl: string, route: string | undefined): string {
  if (!route) return appUrl;
  try {
    const u = new URL(route, appUrl);
    return u.origin === new URL(appUrl).origin ? u.toString() : appUrl;
  } catch {
    return appUrl;
  }
}

/** The designer's frame when a step was made (#1369): its size in CSS px and the theme forced in it. */
export interface ShotView {
  width: number;
  height: number;
  theme?: string;
}

/** Validate the request's `view` (#1369). Anything out of range is dropped: the step is then shot at the default size. */
export function parseShotView(v: unknown): ShotView | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  const side = (n: unknown) => (typeof n === "number" && Number.isFinite(n) && n >= 100 && n <= 4000 ? Math.round(n) : undefined);
  const width = side(o.width);
  const height = side(o.height);
  if (!width || !height) return undefined;
  const theme = typeof o.theme === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(o.theme) ? o.theme : undefined;
  return { width, height, ...(theme ? { theme } : {}) };
}

/**
 * The frame states a request's `view` names (#444, RN-11 › Render): `state`, the one the frame shows, and `states`, its
 * other states on the canvas. Kept apart from {@link ShotView}, so the step's before/after shots don't change. A pinned
 * state (`pin-…`) is kept: the check pass replays its recipe from the canvas workspace (and leaves it out when there is
 * none). Any id that isn't a state id is dropped; at most {@link MAX_VIEW_STATES} others. `usedOn` (IN-11): the routes of the other canvas
 * screens the selection's component is on, each a same-origin path ({@link parseRoute}; anything else is dropped), at
 * most {@link MAX_VIEW_USED_ON}; the check pass renders the step on them too.
 */
export interface ViewStates {
  state?: string;
  states?: string[];
  usedOn?: string[];
}

/** The most other states of the frame the check pass is told about. */
export const MAX_VIEW_STATES = 4;
/** The most Used on screens the check pass is told about. */
export const MAX_VIEW_USED_ON = 3;
const STATE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const stateId = (s: unknown): s is string => typeof s === "string" && STATE_ID_RE.test(s);

/** {@link ViewStates} from the request's raw `view`; undefined when it names none. */
export function parseViewStates(v: unknown): ViewStates | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  const state = stateId(o.state) ? o.state : undefined;
  const states = Array.isArray(o.states) ? [...new Set(o.states.filter(stateId))].filter((s) => s !== state).slice(0, MAX_VIEW_STATES) : [];
  const usedOn = Array.isArray(o.usedOn) ? [...new Set(o.usedOn.map(parseRoute).filter((r): r is string => !!r))].slice(0, MAX_VIEW_USED_ON) : [];
  if (!state && !states.length && !usedOn.length) return undefined;
  return {
    ...(state ? { state } : {}),
    ...(states.length ? { states } : {}),
    ...(usedOn.length ? { usedOn } : {}),
  };
}

/** A step's shot conditions (#1369): the view, plus the route it was made on. */
export function shotConditions(view: ShotView | undefined, route: string | undefined): (ShotView & { route?: string }) | undefined {
  return view ? { ...view, ...(route ? { route } : {}) } : undefined;
}

/** Draw on the page (#734): at most this many marks per edit, each note at most this long. */
export const MAX_DRAWN_MARKS = 20;
const MAX_MARK_TEXT = 300;
const MARK_KINDS: ReadonlySet<string> = new Set(["pen", "box", "arrow", "note"]);

/** Validate the request's `marks` (#734): `[{ n, kind, text?, src?, component?, tag?, rect? }]`. Throws BadRequest. */
export function parseDrawnMarks(v: unknown): DrawnMark[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new BadRequest("marks must be an array");
  if (v.length > MAX_DRAWN_MARKS) throw new BadRequest(`Draw at most ${MAX_DRAWN_MARKS} marks for one prompt`);
  const str = (x: unknown, max: number) => (typeof x === "string" && x && x.length <= max && ![...x].some((c) => c.charCodeAt(0) < 0x20) ? x : undefined);
  const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? Math.round(x) : 0);
  return v.map((raw, i) => {
    const m = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    if (typeof m.kind !== "string" || !MARK_KINDS.has(m.kind)) throw new BadRequest(`marks[${i}].kind must be pen, box, arrow or note`);
    const src = str(m.src, 1000);
    if (src && !/^[^:]+:\d+(:\d+)?$/.test(src)) throw new BadRequest(`marks[${i}].src must be a file:line:col string`);
    const text = typeof m.text === "string" ? m.text.replace(/\s+/g, " ").trim().slice(0, MAX_MARK_TEXT) : "";
    const component = str(m.component, 100);
    const tag = str(m.tag, 40);
    const r = m.rect && typeof m.rect === "object" ? (m.rect as Record<string, unknown>) : null;
    return {
      n: i + 1,
      kind: m.kind as DrawnMark["kind"],
      ...(text ? { text } : {}),
      ...(src ? { src } : {}),
      ...(component ? { component } : {}),
      ...(tag ? { tag } : {}),
      ...(r
        ? {
            rect: {
              x: num(r.x),
              y: num(r.y),
              width: num(r.width),
              height: num(r.height),
            },
          }
        : {}),
    };
  });
}

/** Validate the request's approved `plan` (#736). Throws BadRequest. */
export function parseApprovedPlan(v: unknown): ApprovedPlan | undefined {
  if (v === undefined) return undefined;
  try {
    return normalizeApprovedPlan(v);
  } catch (e) {
    throw new BadRequest(`Bad plan: ${(e as Error).message}`);
  }
}

/** At most this many files an approved open plan names (agents `MAX_OPEN_PLAN_FILES` is lower). */
const MAX_PLAN_FILES = 50;

/**
 * The files of an approved open-run plan (#1308, OP-3): root-relative paths that stay in the project, as
 * `POST /api/edit-plan` named them. Throws BadRequest for anything else, so a run is never wider than asked.
 */
export function parsePlanFiles(v: unknown): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new BadRequest("plan.files must be an array");
  if (v.length > MAX_PLAN_FILES) throw new BadRequest(`A plan names at most ${MAX_PLAN_FILES} files`);
  const files = v.map((f, i) => {
    if (typeof f !== "string" || !f || f.length > 500 || /[\r\n]/.test(f)) throw new BadRequest(`plan.files[${i}] must be a file path`);
    const rel = f.replace(/\\/g, "/").replace(/^\.\//, "");
    if (/^([A-Za-z]:|\/)/.test(rel) || rel.split("/").includes("..")) throw new BadRequest(`plan.files[${i}] must stay inside the project`);
    return rel;
  });
  return [...new Set(files)];
}

/** An open run's target (#1133): the routes on the canvas and the one in focus. */
export interface OpenTarget {
  kind: "open";
  visible?: string[];
  focus?: string;
}

/** At most this many routes an open run names as on the canvas (protocol `EditTargetSchema`). */
const MAX_OPEN_VISIBLE = 40;

/** Validate an edit's `target` (#1133): undefined when absent; only kind `open`; bad routes are dropped. Throws BadRequest. */
export function parseOpenTarget(v: unknown): OpenTarget | undefined {
  if (v === undefined || v === null) return undefined;
  const t = (typeof v === "object" ? v : {}) as Record<string, unknown>;
  if (t.kind !== "open") throw new BadRequest('target.kind must be "open"');
  const visible = Array.isArray(t.visible) ? [...new Set(t.visible.map(parseRoute).filter((r): r is string => !!r))].slice(0, MAX_OPEN_VISIBLE) : [];
  const focus = parseRoute(t.focus);
  return {
    kind: "open",
    ...(visible.length ? { visible } : {}),
    ...(focus ? { focus } : {}),
  };
}

/** A route a screenshot can open as is: a same-origin path with no `:param` or `*` segment. */
const concreteRoute = (r: string | undefined): r is string => !!parseRoute(r) && !r!.split("/").some((seg) => seg.startsWith(":") || seg.includes("*"));

/**
 * The screen an open run's plan changes (#1582, V3-10 History): the route its step records and its before/after
 * pictures are taken at. The first plan line that names a screen; a plan with no screens (Plan first's approved
 * files) by the screen whose page file it changes; a plan for every screen (`*`) by the screen in focus. Undefined
 * when none of these names a route a picture can open (an app with no router, a `/invoices/:id` screen).
 */
export function plannedRoute(
  plan: { items: ReadonlyArray<{ file: string; screen?: string }> },
  screens: ReadonlyArray<{ route: string; file?: string }>,
  focus?: string,
): string | undefined {
  const named = plan.items.map((i) => i.screen).find((s) => s !== "*" && concreteRoute(s));
  if (named) return named;
  for (const { file, screen } of plan.items) {
    if (screen === "*") continue;
    const drawn = screens.find((s) => s.file === file && concreteRoute(s.route));
    if (drawn) return drawn.route;
  }
  return concreteRoute(focus) ? focus : undefined;
}

/** Validate and normalise the request body into runEdit's inputs. Throws BadRequest. */
export function parseEditRequest(raw: string): {
  selection: Selection;
  prompt: string;
  fresh?: boolean;
  /** RN-10 (#443): the agent tries one fix itself before the failure card. */
  oneFix?: boolean;
  /** The agent works in its own copy of the app, beside what else is going. */
  background?: boolean;
  replaces?: string;
  /** The chat the message goes to. */
  chat?: string;
  images?: RequestImage[];
  asset?: AssetUpload;
  route?: string;
  token?: NewToken;
  marks?: DrawnMark[];
  plan?: ApprovedPlan;
  view?: ShotView;
  /** The frame's state and its other states on the canvas, from `view` (RN-11 › Render, #444): the check pass's alone. */
  viewStates?: ViewStates;
  /** RN-10 `fix` (#443): the failed run whose held step this edit starts from. */
  fromHeldStep?: string;
  /** Open run (#1133): sent with nothing selected. `selection.src` is then empty until the route anchors the run. */
  target?: OpenTarget;
  /** Screen run (#1138): the prompt is aimed at this screen. edit-api resolves it (`screenScope`) and sets `selection.src`. */
  screen?: ScreenRequest;
  /** Plan first on an open run (#1308): the files the approved plan names; the run edits only these, with no new plan. */
  planFiles?: string[];
  /** The answer to "Only here, or everywhere?", when it was already given. */
  reach?: "here" | "all";
  /** The pull request comment it asks to fix. */
  review?: ReviewAsk;
  /** CM-3e (#1009): the body's `mode`, this run's leash over the project's controls (never saved). */
  leash?: RunLeash;
} {
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new BadRequest(EDIT_BODY_NOT_JSON);
  }
  return parseEditBody(body);
}

/** The request's `chat`. Throws BadRequest for anything that is not a chat id. */
export function parseChatId(v: unknown): string | undefined {
  if (v === undefined) return undefined;
  const id = ChatIdSchema.safeParse(v);
  if (!id.success) throw new BadRequest("chat must be the id of a chat");
  return id.data;
}

/** The route's refusal of a body that is not JSON (`POST /api/edit`). */
export const EDIT_BODY_NOT_JSON = "Body must be JSON: { selection: { src }, prompt }";
/** The route's refusal of a JSON body that is not an object (a `null`, number or string). */
export const EDIT_BODY_NOT_OBJECT = "Body must be a JSON object";

/**
 * {@link parseEditRequest} on a body already parsed from JSON: the rules the route runs, and the ones the router's
 * command check runs (command-check.ts, through `EDIT_RUN_REFUSALS`) so the two can't drift apart (#12). Throws BadRequest.
 */
export function parseEditBody(body: unknown): ReturnType<typeof parseEditRequest> {
  if (!body || typeof body !== "object") throw new BadRequest(EDIT_BODY_NOT_OBJECT);
  const held = (body as { fromHeldStep?: unknown }).fromHeldStep;
  // As the command (protocol `edit.run`) refuses it.
  if (held !== undefined && !RunIdSchema.safeParse(held).success)
    throw new BadRequest("fromHeldStep must be the id of the failed run whose step was held back");
  const {
    selection: sel,
    prompt,
    fresh,
    replaces,
    images: rawImages,
    asset: rawAsset,
    route: rawRoute,
    token: rawToken,
    marks: rawMarks,
    plan: rawPlan,
    view: rawView,
  } = body as {
    selection?: unknown;
    prompt?: unknown;
    fresh?: unknown;
    replaces?: unknown;
    images?: unknown;
    asset?: unknown;
    route?: unknown;
    token?: unknown;
    marks?: unknown;
    plan?: unknown;
    view?: unknown;
  };
  const chat = parseChatId((body as { chat?: unknown }).chat);
  let leash: RunLeash | undefined;
  try {
    leash = parseRunLeash((body as { mode?: unknown }).mode);
  } catch (e) {
    throw new BadRequest((e as Error).message);
  }
  const { reach: rawReach } = body as { reach?: unknown };
  const reach = rawReach === "here" || rawReach === "all" ? { reach: rawReach as "here" | "all" } : {};
  const { review: rawReview } = body as { review?: unknown };
  const asked = rawReview === undefined ? undefined : ReviewAskSchema.safeParse(rawReview);
  if (asked && !asked.success) throw new BadRequest("review must be a comment of the pull request");
  const review = asked ? { review: asked.data } : {};
  const route = parseRoute(rawRoute);
  const view = parseShotView(rawView);
  const viewStates = view ? parseViewStates(rawView) : undefined;
  // Open run (#1133): nothing selected, `target: { kind: "open", visible?, focus? }`. The route anchors it (edit-api).
  const target = parseOpenTarget((body as { target?: unknown }).target);
  const screen = parseScreenRequest((body as { screen?: unknown }).screen);
  if (target && sel === undefined) {
    if (typeof prompt !== "string" || !prompt.trim()) throw new BadRequest("prompt is required");
    // OP-3 (#1308): reference images, marks and an approved plan are kept exactly as on a selection.
    const images = parseRequestImages(rawImages);
    const marks = parseDrawnMarks(rawMarks);
    const plan = parseApprovedPlan(rawPlan);
    const planFiles = rawPlan !== undefined ? parsePlanFiles((rawPlan as { files?: unknown } | null)?.files) : [];
    return {
      selection: { src: "" },
      target,
      prompt: prompt.trim(),
      ...(images.length ? { images } : {}),
      ...(marks.length ? { marks } : {}),
      ...(plan ? { plan } : {}),
      ...(planFiles.length ? { planFiles } : {}),
      ...(fresh === true ? { fresh: true } : {}),
      ...((body as { oneFix?: unknown }).oneFix === true ? { oneFix: true } : {}),
      ...((body as { background?: unknown }).background === true ? { background: true } : {}),
      ...(typeof replaces === "string" && replaces ? { replaces: replaces.slice(0, 64) } : {}),
      ...(chat ? { chat } : {}),
      ...(route ? { route } : {}),
      ...(view ? { view } : {}),
      ...(viewStates ? { viewStates } : {}),
      ...(leash ? { leash } : {}),
      ...reach,
      ...review,
    };
  }
  // Screen run (#1138): a screen target may come with no selection; edit-api anchors it on the screen's page.
  if (screen && sel === undefined) {
    if (typeof prompt !== "string" || !prompt.trim()) throw new BadRequest("prompt is required");
  }
  if ((!sel || typeof sel !== "object") && !screen) throw new BadRequest("selection is required");
  const s = (sel && typeof sel === "object" ? sel : { src: "" }) as Record<string, unknown>;
  if (typeof s.src !== "string" || (!s.src.trim() && !screen)) throw new BadRequest("selection.src is required");
  if (typeof prompt !== "string" || !prompt.trim()) throw new BadRequest("prompt is required");
  // Keep only what the edit job uses; the overlay also sends rect, text, label, …
  const selection: Selection = { src: s.src };
  if (typeof s.component === "string" && s.component) selection.component = s.component;
  if (typeof s.usage === "string" && s.usage) selection.usage = s.usage;
  if (s.scope === "instance" || s.scope === "component") selection.scope = s.scope;
  if (typeof s.definition === "string" && s.definition) selection.definition = s.definition;
  // #1611: `src` is the usage of a component with no source in the project; the agent is told so.
  const of = s.usageOf as Record<string, unknown> | undefined;
  if (
    of &&
    typeof of === "object" &&
    typeof of.component === "string" &&
    of.component &&
    (of.from === "outside" || of.from === "package" || of.from === "unknown")
  ) {
    const short = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 1024 && !/[\r\n]/.test(v);
    selection.usageOf = {
      component: of.component.slice(0, 200).replace(/[\r\n]/g, " "),
      from: of.from,
      ...(of.from === "outside" && short(of.definedIn) ? { definedIn: of.definedIn } : {}),
      ...(of.from === "package" && short(of.package) ? { package: of.package } : {}),
    };
  }
  if (typeof s.uses === "number" && Number.isInteger(s.uses) && s.uses >= 0) selection.uses = s.uses;
  if (s.props && typeof s.props === "object" && !Array.isArray(s.props)) {
    selection.props = s.props as Record<string, unknown>;
  }
  // Multi-select (#257): the other selected elements, applied in the same job.
  if (s.also !== undefined) {
    if (!Array.isArray(s.also)) throw new BadRequest("selection.also must be an array");
    if (s.also.length > MAX_SELECTED - 1) throw new BadRequest(`Select at most ${MAX_SELECTED} elements at once`);
    const also: NonNullable<Selection["also"]> = [];
    for (const raw of s.also as unknown[]) {
      const a = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
      if (typeof a.src !== "string" || !a.src.trim()) throw new BadRequest("selection.also[].src is required");
      also.push({
        src: a.src,
        ...(typeof a.component === "string" && a.component ? { component: a.component } : {}),
        ...(typeof a.usage === "string" && a.usage ? { usage: a.usage } : {}),
        ...(a.props && typeof a.props === "object" && !Array.isArray(a.props) ? { props: a.props as Record<string, unknown> } : {}),
        // Their components (#1368): this element is a shared component edited at its definition, or one call site.
        ...(a.scope === "instance" || a.scope === "component" ? { scope: a.scope } : {}),
        ...(typeof a.definition === "string" && a.definition ? { definition: a.definition } : {}),
        ...(typeof a.uses === "number" && Number.isInteger(a.uses) && a.uses >= 0 ? { uses: a.uses } : {}),
      });
    }
    if (also.length) selection.also = also;
  }
  // Select matching (#445): how many elements, for the History step's name.
  if (typeof s.count === "number" && Number.isInteger(s.count) && s.count > 1 && s.count <= MAX_SELECTED) selection.count = s.count;
  const images = parseRequestImages(rawImages);
  let asset: AssetUpload | undefined;
  if (rawAsset !== undefined) {
    try {
      asset = parseAssetUpload(rawAsset);
    } catch (e) {
      throw new BadRequest((e as Error).message);
    }
  }
  // Make token (#409): a new design token the edit writes to the tokens file first.
  let token: NewToken | undefined;
  if (rawToken !== undefined) {
    try {
      token = parseNewToken(rawToken);
    } catch (e) {
      throw new BadRequest((e as Error).message);
    }
  }
  const marks = parseDrawnMarks(rawMarks);
  // Plan first (#736): the plan the designer approved; the agent carries it out in this edit.
  const plan = parseApprovedPlan(rawPlan);
  return {
    ...(asset ? { asset } : {}),
    ...(token ? { token } : {}),
    ...(marks.length ? { marks } : {}),
    ...(plan ? { plan } : {}),
    selection,
    prompt: prompt.trim(),
    ...(images.length ? { images } : {}),
    ...(fresh === true ? { fresh: true } : {}),
    ...((body as { oneFix?: unknown }).oneFix === true ? { oneFix: true } : {}),
    ...((body as { background?: unknown }).background === true ? { background: true } : {}),
    ...(typeof replaces === "string" && replaces ? { replaces: replaces.slice(0, 64) } : {}),
    ...(chat ? { chat } : {}),
    ...(route ? { route } : screen ? { route: screen.route } : {}),
    ...(screen ? { screen } : {}),
    ...(view ? { view } : {}),
    ...(viewStates ? { viewStates } : {}),
    ...(typeof held === "string" ? { fromHeldStep: held } : {}),
    ...(leash ? { leash } : {}),
    ...reach,
    ...review,
  };
}

/**
 * The router's command check refuses an agent edit's body in the route's words (#12): a body {@link parseEditBody}
 * refuses gets the route's 400 `{ ok: false, error: <its sentence>, reason: "invalid-request" }`, so no reply quotes a
 * sent prop or file name the route doesn't (#1572). A body the schema refuses but the route takes (a `route` that is no
 * same-origin path, a selection the route trims) is handed on, so the route answers it as it always has.
 */
export const EDIT_RUN_REFUSALS: ReadonlyMap<
  string,
  (body: unknown) =>
    | {
        status: 400;
        body: { ok: false; error: string; reason: "invalid-request" };
      }
    | undefined
> = new Map([
  [
    runEditCommand.name,
    (body: unknown) => {
      try {
        parseEditBody(body);
        return undefined;
      } catch (e) {
        // edit-api.ts `handleEdit` answers whatever the parse throws as this 400, so the check does too.
        return {
          status: 400 as const,
          body: {
            ok: false as const,
            error: (e as Error).message,
            reason: "invalid-request" as const,
          },
        };
      }
    },
  ],
]);
