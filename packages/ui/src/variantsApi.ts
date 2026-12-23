import { ApiError, type FileDiff, type Finding, type OpenEditTarget, parseDiffs, parseFindings } from "./api.js";
import type { EditSelection } from "./protocol.js";
import type { ApprovedEditPlanSchema, HandoffResultSchema } from "@inspa/protocol";
import type { Infer } from "./api/infer.js";

/**
 * Typed client for the variants + handoff API served by the local Inspa server
 * (`packages/cli/src/api.ts`, PR #58):
 *
 *   POST /api/variants/plan { prompt, selection | context, n? } → { directions, planned, note? }
 *   POST /api/variants { prompt, selection | context, n?, slug?, directions? } → { variants: [...], plan }
 *   GET  /api/variants                               → { variants: [...], plan }
 *   POST /api/edit-plan { prompt, selection | context } → { plan: { steps, files, components, tokens, questions } } (#736)
 *   POST /api/handoff  { id, notes?, prompt? }       → { handoff, kept }   ("Pick and hand off")
 *   POST /api/variants/continue { id, notes? }       → { step, session, note? } ("Pick", #208/#335)
 *   POST /api/variants/regenerate { id, mode }       → { variants, replaced, failures } (Retry / More like this, #444)
 *   POST /api/variants/combine { picks, note? }      → { variants, combined } (Combine options, #472)
 *   POST /api/component-preview { prompt, selection, pagePath? } → { preview }   (#260)
 *   POST /api/component-preview/keep | /discard
 */

/** Lifecycle of one variant as the board shows it. */
export type VariantState = "starting" | "running" | "ready" | "failed";

/** A variant as the API returns it (no absolute paths). */
export interface VariantInfo {
  /** Stable id, e.g. `dense-pill-a`. */
  id: string;
  /** `a`, `b`, `c`, … (derived from the id/branch when the server omits it). */
  letter?: string;
  /** Git branch, e.g. `inspa/dense-pill-a`. */
  branch: string;
  /** Dev server URL of this variant. */
  url: string;
  changedFiles?: string[];
  summary?: string;
  /** One plain-language line (#334), shown before the technical details. */
  headline?: string;
  /** Optional server-reported state. Without it the board infers it from the preview loading. */
  state?: VariantState;
  /** Error message when `state` is `failed`. */
  error?: string;
  /** The planned direction this option was built from (#188). */
  direction?: Direction;
  /** Changed files outside the selected component (#188). */
  outsideScope?: string[];
  /** Per-file diffs (#188), like a single edit's. */
  diffs?: FileDiff[];
  /** Off-system values the option added; undefined when not checked. */
  findings?: Finding[];
  /** Retry (#444): which attempt at this option it is (2 = retried once). */
  attempt?: number;
  /** More like this (#444): the letter of the option this one is a variation of. */
  basedOn?: string;
  /** Combine (#472): letters of the options this one was combined from. */
  combinedFrom?: string[];
  /** #524: the model the agent ran on (`default` = the provider's default) and how long it took (ms). */
  model?: string;
  elapsedMs?: number;
  /**
   * OP-3 (#1308): an option of an open run (nothing selected): the screens it changed (`*`: every screen) and its files.
   * Protocol `OptionSchema.openPlan`.
   */
  openPlan?: { screens: string[]; files: string[] };
}

/** Combine (#472): what to keep from one option (hunk keys from `optionHunks`). */
export interface CombinePickInfo {
  id: string;
  hunks: string[];
}

/** `POST /api/variants/combine` answer: the whole set (the new option last) and its id. */
export interface CombineResponse {
  variants: VariantSet;
  combined: string;
}

/** Retry one option, or More like this (#444). */
export type RegenerateMode = "retry" | "more";

/** `POST /api/variants/regenerate` answer: the whole set in board order, and which tiles were replaced. */
export interface RegenerateResponse {
  variants: VariantSet;
  /** Old id → new id. */
  replaced: Record<string, string>;
  /** Tiles that couldn't be replaced and stay as they were. */
  failures: string[];
}

/** One planned option (#188): a short name and its concrete change list. */
export interface Direction {
  name: string;
  changes: string[];
}

/** How the directions were made: planned by the agent, or the generic fallback (with a note why). */
export interface PlanInfo {
  planned: boolean;
  note?: string;
}

/** `POST /api/variants/plan` answer. */
export interface PlanResponse extends PlanInfo {
  directions: Direction[];
}

/** The variants of one run, plus how they were planned (`plan`, when the server says). */
export type VariantSet = VariantInfo[] & {
  plan?: PlanInfo;
  /** "Your uncommitted changes in N files are not included (variants start from HEAD)." (#192) */
  uncommittedNote?: string;
};

/** Edit context for the agent (the selection's target and surroundings); passed through as-is. */
export interface VariantsContext {
  target: { file: string; line: number; column?: number; component?: string };
  [key: string]: unknown;
}

export interface CreateVariantsRequest {
  prompt: string;
  /** A ready-made agent context. Send this or `selection`. */
  context?: VariantsContext;
  /** The overlay selection (as `POST /api/edit` takes it); the server builds the full context from it. */
  selection?: EditSelection;
  /** Nothing selected (#1270, OP-3): an open run's target; each option plans its own screens and files (#1308). */
  target?: OpenEditTarget;
  n?: number;
  slug?: string;
  /** Directions the designer reviewed (#188); the server then skips planning and `n` is their count. */
  directions?: Direction[];
  /** Plan first (#736): the approved plan every option carries out, each its own way. */
  plan?: ApprovedPlan;
  /** CM-3e (#1009): the run's leash, kept with the set for its options and the pick (never saved). */
  mode?: "ask" | "visual" | "auto";
  /** The chat it is a message of, and the page it is about. */
  chat?: string;
  route?: string;
}

/** Plan first (#736): what the agent proposes before editing. Mirrors core's `EditPlan`. */
export interface EditPlanInfo {
  steps: string[];
  files: string[];
  components: string[];
  tokens: string[];
  questions: string[];
}

/** The plan the designer approved: edited steps plus answers (#736): `ApprovedEditPlanSchema` in @inspa/protocol. */
export type ApprovedPlan = Infer<typeof ApprovedEditPlanSchema>;

/** `{ plan }` from `POST /api/edit-plan`, read defensively. */
export function parseEditPlan(v: unknown): EditPlanInfo {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  const list = (x: unknown) => (Array.isArray(x) ? x.filter((s): s is string => typeof s === "string" && !!s.trim()) : []);
  const steps = list(o["steps"]);
  if (!steps.length) throw new ApiError("response has no plan steps", 500);
  return { steps, files: list(o["files"]), components: list(o["components"]), tokens: list(o["tokens"]), questions: list(o["questions"]) };
}

export type PlanRequest = Omit<CreateVariantsRequest, "slug" | "directions" | "plan">;
export type EditPlanRequest = Omit<PlanRequest, "n">;

export interface HandoffRequest {
  id: string;
  notes?: string;
  prompt?: string;
}

/**
 * What a handoff made: the fields the UI reads of `HandoffResultSchema` in @inspa/protocol (core's `HandoffResult`),
 * plus three the CLI's `/api/handoff` adds that the schema doesn't describe yet (listed on #1493 for engine).
 */
export type HandoffInfo = Pick<HandoffResult, "branch" | "prUrl" | "screenshots" | "manualSteps" | "manualReason" | "warning"> & {
  /** Raw git/gh output, for a collapsed "Details" section (#192). */
  manualDetails?: string;
  /** Why the handoff completed without screenshots (e.g. offline; #184). */
  screenshotsSkipped?: string;
  /** Raw (shortened) browser error behind `screenshotsSkipped`; shown here, never in the PR body (#288). */
  screenshotsSkippedDetails?: string;
};

type HandoffResult = Infer<typeof HandoffResultSchema>;

export interface HandoffResponse {
  handoff: HandoffInfo;
  /** The branch that was kept. */
  kept: string;
  /** Set when the designer's uncommitted work isn't part of the handoff (#192). */
  uncommittedNote?: string;
}

/** `POST /api/variants/continue` (#208): the option became this session step. */
export interface ContinueResponse {
  step: { n: number; kind: string; prompt?: string; summary?: string };
  /** Number of steps in the session after continuing (not counting the start). */
  steps: number;
  /** True when the picked tile's notes were kept as a session note (#335). */
  noteKept?: boolean;
}

/** One usage of the component in a preview (#260); `before`/`after` are close-up image URLs. */
export interface PreviewUsageInfo {
  src: string;
  text?: string;
  before?: string;
  after?: string;
}

/** `POST /api/component-preview` (#260): the component edit, live in a scratch worktree. */
export interface ComponentPreviewInfo {
  id: string;
  branch: string;
  /** The preview's dev server (the harness page lives here too). */
  url: string;
  component: string;
  /** Several components (#1368): every component the edit changes, `component` first. Absent for one. */
  components?: string[];
  /** File defining the component (for the harness page), when known. */
  file?: string;
  prompt: string;
  pagePath: string;
  summary?: string;
  changedFiles: string[];
  diffs: FileDiff[];
  findings?: Finding[];
  usages: PreviewUsageInfo[];
  shotsSkipped?: string;
  uncommittedNote?: string;
}

export interface PreviewRequest {
  prompt: string;
  selection: EditSelection;
  /** Page the usage close-ups are taken on (the canvas's page). */
  pagePath?: string;
}

export interface VariantsClient {
  create(req: CreateVariantsRequest): Promise<VariantSet>;
  /** Plan directions without creating anything (#188), for "Review directions first". */
  plan?(req: PlanRequest): Promise<PlanResponse>;
  /** Plan first (#736): a numbered plan plus up to 3 questions for a broad prompt, nothing edited. */
  planEdit?(req: EditPlanRequest): Promise<EditPlanInfo>;
  /** Stop the ones being made now. */
  cancel?(): Promise<void>;
  list(): Promise<VariantInfo[]>;
  handoff(req: HandoffRequest): Promise<HandoffResponse>;
  /**
   * **Pick** (#208, #335): apply the option to the working tree as a session step (no push, no PR).
   * `notes` are kept as a session note, so they land in the session handoff PR.
   * `route` / `view` (#1369): the screen and frame the designer is on, so the step's before / after are shot there.
   */
  continueWith?(id: string, opts?: { notes?: string; route?: string; view?: { width: number; height: number; theme?: string } }): Promise<ContinueResponse>;
  /**
   * **Retry** (`retry`) one option with its same direction, or **More like this** (`more`): keep it and
   * replace the other options with close variations of it (#444).
   */
  regenerate?(id: string, mode: RegenerateMode): Promise<RegenerateResponse>;
  /** **Combine** (#472): build one new option from the ticked changes of 2+ options. */
  combine?(picks: CombinePickInfo[], note?: string): Promise<CombineResponse>;
  /** Component scope (#260): run the edit in a scratch worktree to preview it across usages. */
  previewComponent?(req: PreviewRequest): Promise<ComponentPreviewInfo>;
  /** Keep the preview: one session step in the working tree. */
  keepPreview?(): Promise<ContinueResponse>;
  /** Discard the preview: the working tree is untouched. */
  discardPreview?(): Promise<void>;
}

async function readJson(res: Response): Promise<Record<string, unknown>> {
  const text = await res.text();
  if (!text) return {};
  try {
    const v = JSON.parse(text) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return { error: text };
  }
}

/** A `{ name, changes }` direction, or undefined. */
export function parseDirection(v: unknown): Direction | undefined {
  if (!v || typeof v !== "object") return undefined;
  const d = v as Record<string, unknown>;
  if (typeof d["name"] !== "string" || !d["name"].trim()) return undefined;
  const changes = Array.isArray(d["changes"]) ? d["changes"].filter((c): c is string => typeof c === "string") : [];
  return { name: d["name"], changes };
}

function parsePlanInfo(v: unknown): PlanInfo | undefined {
  if (!v || typeof v !== "object") return undefined;
  const p = v as Record<string, unknown>;
  return { planned: p["planned"] === true, ...(typeof p["note"] === "string" && p["note"] ? { note: p["note"] } : {}) };
}

function optString(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v : undefined;
}

function asVariants(body: Record<string, unknown>): VariantSet {
  const list = body["variants"];
  if (!Array.isArray(list)) throw new ApiError("response has no variants", 500);
  const out: VariantSet = list
    .filter((v): v is VariantInfo => !!v && typeof v === "object" && typeof v.id === "string" && typeof v.branch === "string" && typeof v.url === "string")
    .map((v) => {
      const { direction: rawDirection, outsideScope: rawOutside, diffs: rawDiffs, findings: rawFindings, ...rest } = v;
      const direction = parseDirection(rawDirection);
      const findings = parseFindings(rawFindings);
      return {
        ...rest,
        ...(direction ? { direction } : {}),
        ...(Array.isArray(rawOutside) ? { outsideScope: rawOutside.filter((f): f is string => typeof f === "string") } : {}),
        ...(rawDiffs !== undefined ? { diffs: parseDiffs(rawDiffs) } : {}),
        ...(findings ? { findings } : {}),
      };
    });
  const plan = parsePlanInfo(body["plan"]);
  if (plan) out.plan = plan;
  const note = optString(body["uncommittedNote"]);
  if (note) out.uncommittedNote = note;
  return out;
}

/** Variant letter: the server's `letter`, else the id's last `-x` part, else its position. */
export function variantLetter(v: VariantInfo, index: number): string {
  if (v.letter) return v.letter.toUpperCase();
  const m = /-([a-z])$/i.exec(v.id);
  return (m ? m[1]! : String.fromCharCode(97 + (index % 26))).toUpperCase();
}

/** Parse a `preview` object from the server, or throw. */
export function parsePreview(v: unknown): ComponentPreviewInfo {
  if (!v || typeof v !== "object") throw new ApiError("response has no preview", 500);
  const p = v as Record<string, unknown>;
  if (typeof p["id"] !== "string" || typeof p["url"] !== "string" || typeof p["component"] !== "string") {
    throw new ApiError("response has no preview", 500);
  }
  const strs = (x: unknown) => (Array.isArray(x) ? x.filter((f): f is string => typeof f === "string") : []);
  const findings = parseFindings(p["findings"]);
  const usages = Array.isArray(p["usages"])
    ? p["usages"]
        .filter((u): u is Record<string, unknown> => !!u && typeof u === "object" && typeof (u as { src?: unknown }).src === "string")
        .map((u) => ({
          src: u["src"] as string,
          ...(optString(u["text"]) ? { text: optString(u["text"])! } : {}),
          ...(optString(u["before"]) ? { before: optString(u["before"])! } : {}),
          ...(optString(u["after"]) ? { after: optString(u["after"])! } : {}),
        }))
    : [];
  return {
    id: p["id"],
    branch: typeof p["branch"] === "string" ? p["branch"] : "",
    url: p["url"],
    component: p["component"],
    ...(strs(p["components"]).length > 1 ? { components: strs(p["components"]) } : {}),
    ...(optString(p["file"]) ? { file: optString(p["file"])! } : {}),
    prompt: typeof p["prompt"] === "string" ? p["prompt"] : "",
    pagePath: typeof p["pagePath"] === "string" ? p["pagePath"] : "/",
    ...(optString(p["summary"]) ? { summary: optString(p["summary"])! } : {}),
    changedFiles: strs(p["changedFiles"]),
    diffs: parseDiffs(p["diffs"]),
    ...(findings ? { findings } : {}),
    usages,
    ...(optString(p["shotsSkipped"]) ? { shotsSkipped: optString(p["shotsSkipped"])! } : {}),
    ...(optString(p["uncommittedNote"]) ? { uncommittedNote: optString(p["uncommittedNote"])! } : {}),
  };
}

function parseContinue(body: Record<string, unknown>, kind: string): ContinueResponse {
  const step = body["step"] as Record<string, unknown> | undefined;
  const session = body["session"] as { steps?: unknown[] } | undefined;
  if (!step || typeof step !== "object") throw new ApiError("response has no step", 500);
  return {
    step: {
      n: typeof step["n"] === "number" ? step["n"] : 0,
      kind: typeof step["kind"] === "string" ? step["kind"] : kind,
      ...(optString(step["prompt"]) ? { prompt: optString(step["prompt"])! } : {}),
      ...(optString(step["summary"]) ? { summary: optString(step["summary"])! } : {}),
    },
    steps: Array.isArray(session?.steps) ? Math.max(0, session.steps.length - 1) : 0,
    ...(body["note"] && typeof body["note"] === "object" ? { noteKept: true } : {}),
  };
}

export function createVariantsClient(base = "", fetchImpl: typeof fetch = (...a) => fetch(...a)): VariantsClient {
  async function call(path: string, init?: RequestInit): Promise<Record<string, unknown>> {
    const res = await fetchImpl(base + path, init);
    const body = await readJson(res);
    if (!res.ok) {
      const msg = typeof body.error === "string" ? body.error : `${res.status} ${res.statusText}`.trim();
      const files = Array.isArray(body.files) ? body.files.filter((f): f is string => typeof f === "string") : undefined;
      throw new ApiError(msg, res.status, typeof body.reason === "string" ? body.reason : undefined, files);
    }
    return body;
  }
  const post = (path: string, body: unknown) => call(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  return {
    async create(req) {
      return asVariants(await post("/api/variants", req));
    },
    async cancel() {
      await post("/api/variants/cancel", {});
    },
    async list() {
      return asVariants(await call("/api/variants"));
    },
    async plan(req) {
      const body = await post("/api/variants/plan", req);
      const list = Array.isArray(body["directions"]) ? body["directions"] : null;
      if (!list) throw new ApiError("response has no directions", 500);
      const directions = list.map(parseDirection).filter((d): d is Direction => !!d);
      return { directions, ...parsePlanInfo(body)! };
    },
    async planEdit(req) {
      return parseEditPlan((await post("/api/edit-plan", req))["plan"]);
    },
    async continueWith(id, opts) {
      const notes = opts?.notes?.trim();
      return parseContinue(
        await post("/api/variants/continue", {
          id,
          ...(notes ? { notes } : {}),
          ...(opts?.route ? { route: opts.route } : {}),
          ...(opts?.view ? { view: opts.view } : {}),
        }),
        "variant",
      );
    },
    async regenerate(id, mode) {
      const body = await post("/api/variants/regenerate", { id, mode });
      const replaced: Record<string, string> = {};
      const raw = body["replaced"];
      if (raw && typeof raw === "object") {
        for (const [k, v] of Object.entries(raw as Record<string, unknown>)) if (typeof v === "string") replaced[k] = v;
      }
      const failures = Array.isArray(body["failures"]) ? body["failures"].filter((f): f is string => typeof f === "string") : [];
      return { variants: asVariants(body), replaced, failures };
    },
    async combine(picks, note) {
      const n = note?.trim();
      const body = await post("/api/variants/combine", { picks, ...(n ? { note: n } : {}) });
      const combined = typeof body["combined"] === "string" ? body["combined"] : "";
      if (!combined) throw new ApiError("response has no combined option", 500);
      return { variants: asVariants(body), combined };
    },
    async previewComponent(req) {
      return parsePreview((await post("/api/component-preview", req))["preview"]);
    },
    async keepPreview() {
      return parseContinue(await post("/api/component-preview/keep", {}), "prompt");
    },
    async discardPreview() {
      await post("/api/component-preview/discard", {});
    },
    async handoff(req) {
      const body = await post("/api/handoff", req);
      const h = body["handoff"] as Partial<HandoffInfo> | undefined;
      if (!h || typeof h !== "object") throw new ApiError("response has no handoff", 500);
      const uncommittedNote = optString(body["uncommittedNote"]);
      return {
        ...(uncommittedNote ? { uncommittedNote } : {}),
        kept: typeof body["kept"] === "string" ? body["kept"] : (h.branch ?? ""),
        handoff: {
          branch: typeof h.branch === "string" ? h.branch : String(body["kept"] ?? ""),
          prUrl: typeof h.prUrl === "string" && h.prUrl ? h.prUrl : null,
          screenshots: Array.isArray(h.screenshots) ? h.screenshots.filter((s): s is string => typeof s === "string") : [],
          ...(typeof h.manualSteps === "string" && h.manualSteps ? { manualSteps: h.manualSteps } : {}),
          ...(optString(h.manualReason) ? { manualReason: optString(h.manualReason)! } : {}),
          ...(optString(h.manualDetails) ? { manualDetails: optString(h.manualDetails)! } : {}),
          ...(optString(h.warning) ? { warning: optString(h.warning)! } : {}),
          ...(typeof h.screenshotsSkipped === "string" && h.screenshotsSkipped ? { screenshotsSkipped: h.screenshotsSkipped } : {}),
          ...(optString(h.screenshotsSkippedDetails) ? { screenshotsSkippedDetails: optString(h.screenshotsSkippedDetails)! } : {}),
        },
      };
    },
  };
}

/** Branch slug: the same function the server uses (`@inspa/core/naming`), so the UI can show branch names before it answers. */
export { slugify } from "@inspa/core/naming";

/** `inspa/<slug>-a`, `-b`, … for `n` variants. */
export function variantBranches(slug: string, n: number): string[] {
  return Array.from({ length: n }, (_, i) => `inspa/${slug}-${String.fromCharCode(97 + i)}`);
}

export const MAX_OPTIONS = 6;

const WORDS: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, six: 6 };
const OPTIONS_RE = /\b(\d+|two|three|four|five|six)\s+(?:different\s+|more\s+)?(?:options|variants|versions|alternatives|variations|takes)\b/i;

/**
 * The number of options asked for in a prompt ("give me 3 options", "two variants",
 * "4 versions"), clamped to 2…MAX_OPTIONS, or undefined when the prompt doesn't ask.
 */
export function optionsFromPrompt(prompt: string): number | undefined {
  const m = OPTIONS_RE.exec(prompt);
  if (!m) return undefined;
  const raw = m[1]!.toLowerCase();
  const n = WORDS[raw] ?? Number(raw);
  if (!Number.isFinite(n) || n < 2) return undefined;
  return Math.min(n, MAX_OPTIONS);
}
