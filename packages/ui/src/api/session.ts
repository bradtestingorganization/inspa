// The design session: history steps, diff, design check, screenshots, prompt thread and handoff (`/api/session/*`).
import type { ContrastFinding } from "@inspa/core/contrast";
import { StepCheckSchema, type SessionHandoffResultSchema, type StepCheck } from "@inspa/protocol";
import { parseEditTiming, type EditTiming } from "@inspa/core/timing";
import type { HandoffInfo } from "../variantsApi.js";
import { parseThread, type ThreadEntry } from "../threadModel.js";
import { ApiError, readJson, strings, type Http } from "./http.js";
import type { Infer } from "./infer.js";
import { parseDiffs, parseFindings, type FileDiff, type Finding } from "./edit.js";
import type { PrototypePromotion } from "./prototypes.js";
import type { FlowReportPayload } from "../flowReportModel.js";

export type SessionDiffQuery = { step: number } | { exclude: number[] };

/** A design-check finding for the Hand off sheet (#452): core's `Finding` plus the element it sits in. */
export interface SessionCheckFinding extends Finding {
  /** `file:line` of the JSX element on the canvas the value sits in (none for CSS files). */
  src?: string;
}

/** A text/background pair below WCAG AA (#466): core's `ContrastFinding` plus the element it sits in. */
export interface SessionContrastFinding extends ContrastFinding {
  /** `file:line` of the JSX element on the canvas (none for CSS files). */
  src?: string;
}

/**
 * `GET /api/session/check` (#452): the PR body's design-system check, or why it couldn't run.
 * `contrast` is present only when some pair fails (#466).
 */
export type SessionCheck = { findings: SessionCheckFinding[]; contrast?: SessionContrastFinding[] } | { error: string };

/** DX-15 (#1602): one explore pick the ticked changes make real, as the Send to dev sheet says it. */
export interface SessionExplored {
  name: string;
  picked: string;
  takes: string[];
  by?: string;
  criteria: string[];
  why?: string;
  notPicked: Array<{ option: string; reasons: string[] }>;
  metric?: string;
}

/** Keep only well-formed explore picks from untrusted JSON (`GET /api/session/check`'s `explored`). */
export function parseExplored(v: unknown): SessionExplored[] {
  if (!Array.isArray(v)) return [];
  const strs = (x: unknown) => (Array.isArray(x) ? x.filter((y): y is string => typeof y === "string") : []);
  const out: SessionExplored[] = [];
  for (const raw of v) {
    if (!raw || typeof raw !== "object") continue;
    const o = raw as Record<string, unknown>;
    if (typeof o.name !== "string" || typeof o.picked !== "string") continue;
    out.push({
      name: o.name,
      picked: o.picked,
      takes: strs(o.takes),
      ...(typeof o.by === "string" && o.by ? { by: o.by } : {}),
      criteria: strs(o.criteria),
      ...(typeof o.why === "string" && o.why ? { why: o.why } : {}),
      notPicked: (Array.isArray(o.notPicked) ? o.notPicked : []).flatMap((n: unknown) => {
        const r = n as Record<string, unknown> | null;
        return r && typeof r.option === "string" ? [{ option: r.option, reasons: strs(r.reasons) }] : [];
      }),
      ...(typeof o.metric === "string" && o.metric ? { metric: o.metric } : {}),
    });
  }
  return out;
}

/** Keep only well-formed contrast findings from untrusted JSON. */
export function parseContrastFindings(v: unknown): SessionContrastFinding[] {
  if (!Array.isArray(v)) return [];
  const out: SessionContrastFinding[] = [];
  for (const raw of v) {
    if (!raw || typeof raw !== "object") continue;
    const f = raw as Record<string, unknown>;
    if (
      typeof f.file !== "string" ||
      typeof f.line !== "number" ||
      typeof f.foreground !== "string" ||
      typeof f.background !== "string" ||
      typeof f.ratio !== "number" ||
      typeof f.required !== "number" ||
      typeof f.large !== "boolean"
    )
      continue;
    const s = f.suggestion as Record<string, unknown> | undefined;
    const suggestion =
      s && typeof s === "object" && typeof s.token === "string" && typeof s.ratio === "number" && (s.property === "color" || s.property === "background-color")
        ? { property: s.property as "color" | "background-color", token: s.token, ratio: s.ratio }
        : undefined;
    out.push({
      file: f.file,
      line: f.line,
      foreground: f.foreground,
      background: f.background,
      ratio: f.ratio,
      required: f.required,
      large: f.large,
      ...(suggestion ? { suggestion } : {}),
      ...(typeof f.src === "string" && f.src ? { src: f.src } : {}),
    });
  }
  return out;
}

/** Keep only a well-formed design check from untrusted JSON. */
export function parseSessionCheck(v: unknown): SessionCheck | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  if (typeof o.error === "string") return { error: o.error };
  const findings = parseFindings(o.findings);
  if (!findings) return undefined;
  const contrast = parseContrastFindings(o.contrast);
  return {
    findings: findings.map((f) => {
      const src: unknown = (f as SessionCheckFinding).src;
      return {
        file: f.file,
        line: f.line,
        kind: f.kind,
        value: f.value,
        ...(f.suggestion !== undefined ? { suggestion: f.suggestion } : {}),
        ...(typeof src === "string" && src ? { src } : {}),
      };
    }),
    ...(contrast.length ? { contrast } : {}),
  };
}

export interface SessionHandoffRequest {
  /** Steps the designer unticked. */
  exclude: number[];
  notes?: string;
  /** Ids of pinned designer notes (#290) the designer unticked. */
  excludeNotes?: string[];
  commitPerStep?: boolean;
  /** Push only (#1067, "I ship code"'s Push): push the branch and open no pull request. */
  push?: boolean;
  /** Prototype screens (#437) to promote to real pages; the others stay local. */
  prototypes?: PrototypePromotion[];
  /** Flow reports (#1379) of the flows the session touched; the server adds them to the PR body. */
  flowReports?: FlowReportPayload[];
}

/**
 * A session handoff (`SessionHandoffResultSchema` in @inspa/protocol, core's `SessionHandoffResult`): a `HandoffResult`
 * plus the steps on the branch. The schema leaves `steps` and `promoted` loose; their element shapes here are what the
 * UI reads (listed on #1493 for engine).
 */
export interface SessionHandoffResponse {
  handoff: HandoffInfo &
    Partial<Pick<Infer<typeof SessionHandoffResultSchema>, "excluded">> & {
      steps?: Array<{ n: number; text: string; files: string[] }>;
      /** Prototype screens promoted to real pages (#437). */
      promoted?: Array<{ slug: string; file: string; route: string }>;
    };
  kept: string;
}

export type SessionAction = "undo" | "redo" | "goto" | "drop" | "revert" | "new" | "rename" | "fork" | "switch" | "discard" | "star";

/** A session's status (#1378). Read by the server from the handoff and the PR; never set from the UI. */
export type SessionStatus = "draft" | "in-review" | "approved" | "shipped" | "closed" | "handed-off";

const SESSION_STATUSES: readonly SessionStatus[] = ["draft", "in-review", "approved", "shipped", "closed", "handed-off"];

/** A pull request's checks as one answer (#1510). Mirrors core's `PrChecks`. */
export interface PrChecks {
  state: "passing" | "failing" | "running";
  total: number;
  failed: number;
  /** The first failing check's name. */
  failing?: string;
}

/** Keep only a well-formed check roll-up from untrusted JSON. */
export function parsePrChecks(v: unknown): PrChecks | undefined {
  if (!v || typeof v !== "object") return undefined;
  const c = v as Record<string, unknown>;
  if (c.state !== "passing" && c.state !== "failing" && c.state !== "running") return undefined;
  return {
    state: c.state,
    total: typeof c.total === "number" ? c.total : 0,
    failed: typeof c.failed === "number" ? c.failed : 0,
    ...(typeof c.failing === "string" && c.failing ? { failing: c.failing } : {}),
  };
}

/** One card of the Sessions view (#1378). Mirrors the CLI's `GET /api/session/overview`. */
export interface SessionCard extends SessionSummary {
  /** It can be put on the canvas (it starts from the commit that is checked out). */
  openable: boolean;
  /** Changes up to the current step: what a handoff would send. */
  changes: number;
  /** The pages its changes were made on. */
  screens: string[];
  /** Starred changes, with the designer's one-line reason. */
  starred: Array<{ n: number; title: string; reason: string }>;
  status: SessionStatus;
  /** The status in words, e.g. "In review". */
  label: string;
  /** The handoff branch, once handed off. */
  branch?: string;
  /** The handoff's pull request. `title`, `draft` and `checks` (#1510) are there only when the server could read it. */
  pr?: { number: number; url?: string; title?: string; draft?: boolean; checks?: PrChecks };
  changedSinceHandoff: boolean;
  /** How many changes were made after the handoff (0 when the session moved another way). */
  changesSinceHandoff: number;
  /** The design check of its changes: counts, or why it couldn't run. Absent for a session with no changes. */
  check?: { findings: number; contrast: number } | { error: string };
}

/** Validate `GET /api/session/overview` cards (drops malformed ones). */
export function parseSessionCards(v: unknown): SessionCard[] {
  if (!Array.isArray(v)) return [];
  const out: SessionCard[] = [];
  for (const raw of v) {
    const [base] = parseSessionList([raw]);
    if (!base) continue;
    const r = raw as Record<string, unknown>;
    const status = SESSION_STATUSES.find((x) => x === r.status);
    if (!status) continue;
    const pr = r.pr as Record<string, unknown> | undefined;
    const prChecks = pr && typeof pr === "object" ? parsePrChecks(pr.checks) : undefined;
    const c = r.check as Record<string, unknown> | undefined;
    const check: SessionCard["check"] =
      c && typeof c === "object"
        ? typeof c.error === "string"
          ? { error: c.error }
          : typeof c.findings === "number"
            ? { findings: c.findings, contrast: typeof c.contrast === "number" ? c.contrast : 0 }
            : undefined
        : undefined;
    const starred: SessionCard["starred"] = [];
    for (const x of Array.isArray(r.starred) ? (r.starred as unknown[]) : []) {
      const o = x as Record<string, unknown> | null;
      if (o && typeof o.n === "number" && typeof o.reason === "string")
        starred.push({ n: o.n, title: typeof o.title === "string" ? o.title : `Change ${o.n}`, reason: o.reason });
    }
    out.push({
      ...base,
      openable: r.openable === true,
      changes: typeof r.changes === "number" ? r.changes : base.cur,
      screens: strings(r.screens),
      starred,
      status,
      label: typeof r.label === "string" && r.label ? r.label : status,
      ...(typeof r.branch === "string" && r.branch ? { branch: r.branch } : {}),
      ...(pr && typeof pr === "object" && typeof pr.number === "number"
        ? {
            pr: {
              number: pr.number,
              ...(typeof pr.url === "string" && /^https?:\/\//.test(pr.url) ? { url: pr.url } : {}),
              ...(typeof pr.title === "string" && pr.title ? { title: pr.title } : {}),
              ...(pr.draft === true ? { draft: true } : {}),
              ...(prChecks ? { checks: prChecks } : {}),
            },
          }
        : {}),
      changedSinceHandoff: r.changedSinceHandoff === true,
      changesSinceHandoff: typeof r.changesSinceHandoff === "number" ? r.changesSinceHandoff : 0,
      ...(check ? { check } : {}),
    });
  }
  return out;
}

/** A session of this repo, for the History panel's switcher (#493). Mirrors the CLI's `GET /api/session/list`. */
export interface SessionSummary {
  id: string;
  name: string;
  /** Steps after the session start. */
  steps: number;
  cur: number;
  /** ISO time of the newest step. */
  updatedAt: string;
  /** The session on the canvas. */
  current: boolean;
  forkedFrom?: { id: string; step: number };
}

/** Validate `GET /api/session/list` rows (drops malformed ones). */
export function parseSessionList(v: unknown): SessionSummary[] {
  if (!Array.isArray(v)) return [];
  const out: SessionSummary[] = [];
  for (const raw of v) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    if (typeof r.id !== "string" || typeof r.steps !== "number" || typeof r.cur !== "number") continue;
    const f = r.forkedFrom as Record<string, unknown> | undefined;
    out.push({
      id: r.id,
      name: typeof r.name === "string" ? r.name : "Design session",
      steps: r.steps,
      cur: r.cur,
      updatedAt: typeof r.updatedAt === "string" ? r.updatedAt : "",
      current: r.current === true,
      ...(f && typeof f === "object" && typeof f.id === "string" && typeof f.step === "number" ? { forkedFrom: { id: f.id, step: f.step } } : {}),
    });
  }
  return out;
}

/** One step of the design session. Step 0 is the session start. Mirrors the CLI's session-state. */
export interface SessionStep {
  n: number;
  kind: "prompt" | "inspector" | "variant" | "manual" | "text" | "move" | "tokens" | string;
  prompt?: string;
  summary?: string;
  /** Source location the step targeted, e.g. `src/App.tsx:12:5`. */
  src?: string;
  component?: string;
  /** Multi-select (#277): the other elements the step's edit ran on, besides `src`. */
  also?: Array<{ src: string; component?: string }>;
  /** Select matching (#445): how many elements the step's edit covered (several may share one `src`). */
  count?: number;
  /** Pages (#264): the app route the step was made on, e.g. `/settings`. */
  route?: string;
  /** Starred change (#1378): the designer's one-line reason. */
  star?: string;
  /** #524: the model the agent ran on, and how long it took (ms). */
  model?: string;
  /** #141: which adapter made the step ("claude", "fake"); History names it ("Claude Code", AU-11). */
  agent?: string;
  elapsedMs?: number;
  /** Direct write (#1373): a typed request Inspa wrote itself, with no agent. */
  direct?: boolean;
  /** Where the edit's time went (#1372): queued, first tool call, first write, agent finished, reload, mode. */
  timing?: EditTiming;
  /** Files the step changed. */
  files?: string[];
  /** #879: the run (edit job) that made the step; a run's steps are one prompt turn in History (C11). */
  runId?: string;
  /** #879: a revert step's earlier steps it took back. */
  reverts?: number[];
  /** The check pass the step landed with (#444, RN-11/RN-12): its last look, on-system score and "needs a look". */
  check?: StepCheck;
  /** ISO time. */
  at: string;
}

export interface SessionInfo {
  id: string;
  name: string;
  /** The step the files are at. Steps after it are undone (redo brings them back). */
  cur: number;
  steps: SessionStep[];
}

export interface SessionActionResult {
  session: SessionInfo | null;
  /** Files that changed on disk. */
  files: string[];
  /** Reset to the start: where a copy of what was discarded is kept (under `.inspa/recovered/`). */
  recovered?: string;
}

/** Multi-select (#277): keep the well-formed `{ src, component? }` entries of a step's `also`. */
function parseAlso(v: unknown): Array<{ src: string; component?: string }> {
  if (!Array.isArray(v)) return [];
  const out: Array<{ src: string; component?: string }> = [];
  for (const raw of v) {
    if (!raw || typeof raw !== "object") continue;
    const a = raw as Record<string, unknown>;
    if (typeof a.src !== "string" || !a.src) continue;
    out.push({ src: a.src, ...(typeof a.component === "string" && a.component ? { component: a.component } : {}) });
  }
  return out;
}

/** Validate a session from the server (drops malformed steps). */
/** The adapter in a step's `author` (#141), when it names one. */
function agentOf(author: unknown): string | undefined {
  if (!author || typeof author !== "object") return undefined;
  const a = (author as Record<string, unknown>).agent;
  return typeof a === "string" && a ? a : undefined;
}

export function parseSession(v: unknown): SessionInfo | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (typeof o.id !== "string" || typeof o.cur !== "number" || !Array.isArray(o.steps)) return null;
  const steps: SessionStep[] = [];
  for (const raw of o.steps as unknown[]) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    if (typeof r.n !== "number" || typeof r.kind !== "string") continue;
    const also = parseAlso(r.also);
    const timing = parseEditTiming(r.timing);
    // A check that doesn't hold together (a share with no values, a retry with no first look) is dropped, not drawn.
    const check = r.check === undefined ? undefined : StepCheckSchema.safeParse(r.check);
    steps.push({
      n: r.n,
      kind: r.kind,
      ...(typeof r.prompt === "string" ? { prompt: r.prompt } : {}),
      ...(typeof r.summary === "string" ? { summary: r.summary } : {}),
      ...(typeof r.src === "string" ? { src: r.src } : {}),
      ...(typeof r.component === "string" ? { component: r.component } : {}),
      ...(also.length ? { also } : {}),
      ...(typeof r.count === "number" && Number.isInteger(r.count) && r.count > 1 ? { count: r.count } : {}),
      ...(typeof r.route === "string" && r.route.startsWith("/") ? { route: r.route } : {}),
      ...(typeof r.star === "string" && r.star ? { star: r.star } : {}),
      ...(typeof r.model === "string" && r.model ? { model: r.model } : {}),
      ...(agentOf(r.author) ? { agent: agentOf(r.author)! } : {}),
      ...(typeof r.elapsedMs === "number" && r.elapsedMs >= 0 ? { elapsedMs: r.elapsedMs } : {}),
      ...(r.direct === true ? { direct: true } : {}),
      ...(timing ? { timing } : {}),
      ...(Array.isArray(r.files) ? { files: strings(r.files) } : {}),
      ...(typeof r.runId === "string" && r.runId ? { runId: r.runId } : {}),
      ...(Array.isArray(r.reverts) && r.reverts.some((x) => Number.isInteger(x)) ? { reverts: r.reverts.filter((x): x is number => Number.isInteger(x)) } : {}),
      ...(check?.success ? { check: check.data } : {}),
      at: typeof r.at === "string" ? r.at : "",
    });
  }
  return { id: o.id, name: typeof o.name === "string" ? o.name : "Design session", cur: o.cur, steps };
}

/** One side of a step: image URLs, or why there are none. Mirrors the CLI's session-state. */
export interface ShotSide {
  page?: string;
  element?: string;
  skipped?: string;
}

/** What a step was shot in (#1369): the designer's frame, the forced theme, the route (with its data state). */
export interface ShotConditions {
  width: number;
  height: number;
  theme?: string;
  route?: string;
}

/** One step's before / after shots. */
export interface StepShots {
  n: number;
  before?: ShotSide;
  after?: ShotSide;
  conditions?: ShotConditions;
  /** The after shot is still being taken (only with `sessionShots({ wait: false })`). */
  pending?: boolean;
}

export interface SessionShots {
  /** Session id, or null before the first edit. */
  session: string | null;
  cur: number;
  steps: StepShots[];
  /** The whole session: base (before the first shot step) vs. final. */
  compare: { before?: string; after?: string; fromStep?: number; toStep?: number };
  /** How to get a screenshot browser, for a step that says it has none (#1369). */
  fix?: string;
}

export interface SessionApi {
  /** History (#205): the design session's steps (`GET /api/session`); null before the first edit. */
  getSession?(): Promise<SessionInfo | null>;
  /**
   * History (#205): `POST /api/session/<action>`. Resolves with the session afterwards and the
   * files that changed on disk; rejects with an ApiError (`reason`: `conflict` with `files`,
   * `busy`, `nothing-to-undo`, `nothing-to-redo`, …) when nothing changed. `revert` ({ n } or { steps }) undoes
   * earlier steps without losing later ones, as one new `revert` step (`conflict` when a later step changed the same lines).
   */
  sessionAction?(
    action: SessionAction,
    body?: { n?: number; steps?: number[]; name?: string; id?: string; reason?: string | null; discard?: boolean },
  ): Promise<SessionActionResult>;
  /** Fork session (#493): the repo's sessions to switch between (`GET /api/session/list`). */
  listSessions?(): Promise<SessionSummary[]>;
  /** Sessions view (#1378): every session with its status read from the handoff and the PR (`GET /api/session/overview`). */
  sessionCards?(): Promise<SessionCard[]>;
  /**
   * Session handoff (#221): `POST /api/session/handoff`. One branch + draft PR for the whole
   * session minus `exclude`d steps. Rejects with an ApiError (`reason: "conflict"` with
   * `files` when an unticked step is built on by a later one).
   */
  sessionHandoff?(req: SessionHandoffRequest): Promise<SessionHandoffResponse>;
  /**
   * Diff viewer (#241): `GET /api/session/diff`. `{ step }` → what that step changed;
   * `{ exclude }` → session start to the current step without those steps (the session
   * handoff's diff). Rejects with an ApiError (`reason: "conflict"` with `files`).
   */
  sessionDiff?(q: SessionDiffQuery): Promise<FileDiff[]>;
  /**
   * History and changes (#880, engine #879): `GET /api/session/history`, only the behaviour changes the designer
   * skipped (held runs said no to). They made no step, so the session's steps don't show them: History lists them as
   * "not made", with Run it now (`rerun`: the same prompt and target as a new run).
   */
  sessionSkipped?(): Promise<SkippedChange[]>;
  /**
   * Hand off sheet design check (#452): `GET /api/session/check?exclude=…`, the design-system
   * check the PR body will carry for the ticked steps, and (DX-15) the explore picks they make real. Rejects with an
   * ApiError (`reason: "conflict"`).
   */
  sessionCheck?(exclude: number[]): Promise<SessionCheck & { explored?: SessionExplored[] }>;
  /**
   * Visual compare (#214): the design session's before/after screenshots (`GET /api/session/shots`).
   * `wait: false` (#1369) answers at once: steps still being shot are marked `pending`.
   */
  sessionShots?(opts?: { wait?: boolean }): Promise<SessionShots>;
  /**
   * Before / after (#1369): `POST /api/session/shots/warm`. Tells the server which screen the designer is on,
   * so the next edit's before shot is taken from a page that is already showing it. Best effort.
   */
  warmShots?(req: { route?: string; view?: { width: number; height: number; theme?: string } }): Promise<void>;
  /** Prompt thread (#256): `GET /api/session/thread`, the session's prompts with progress and results. */
  getThread?(): Promise<ThreadEntry[]>;
}

export function sessionApi({ base, fetchImpl, call }: Http): SessionApi {
  return {
    async getSession() {
      const body = await call<{ session?: unknown }>("/api/session");
      return parseSession(body.session);
    },
    async listSessions() {
      const body = await call<{ sessions?: unknown }>("/api/session/list");
      return parseSessionList(body.sessions);
    },
    async sessionCards() {
      const body = await call<{ sessions?: unknown }>("/api/session/overview");
      return parseSessionCards(body.sessions);
    },
    async sessionAction(action, payload = {}) {
      const res = await fetchImpl(`${base}/api/session/${action}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = (await readJson(res)) as Record<string, unknown>;
      if (!res.ok || body.ok === false) {
        const msg = typeof body.error === "string" ? body.error : `${res.status} ${res.statusText}`.trim();
        const files = Array.isArray(body.files) ? strings(body.files) : undefined;
        throw new ApiError(msg, res.ok ? 500 : res.status, typeof body.reason === "string" ? body.reason : undefined, files);
      }
      return {
        session: parseSession(body.session),
        files: strings(body.files),
        ...(typeof body.recovered === "string" ? { recovered: body.recovered } : {}),
      };
    },
    async sessionHandoff(req) {
      const res = await fetchImpl(`${base}/api/session/handoff`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(req),
      });
      const body = (await readJson(res)) as Record<string, unknown>;
      const h = body.handoff as SessionHandoffResponse["handoff"] | undefined;
      if (!res.ok || body.ok === false || !h || typeof h.branch !== "string") {
        const msg = typeof body.error === "string" ? body.error : `${res.status} ${res.statusText}`.trim();
        const files = Array.isArray(body.files) ? strings(body.files) : undefined;
        throw new ApiError(msg, res.ok ? 500 : res.status, typeof body.reason === "string" ? body.reason : undefined, files);
      }
      return { handoff: h, kept: typeof body.kept === "string" ? body.kept : h.branch };
    },
    async sessionDiff(q) {
      const qs = "step" in q ? `step=${q.step}` : `exclude=${q.exclude.join(",")}`;
      const res = await fetchImpl(`${base}/api/session/diff?${qs}`);
      const body = (await readJson(res)) as Record<string, unknown>;
      if (!res.ok || body.ok === false || !Array.isArray(body.diffs)) {
        const msg = typeof body.error === "string" ? body.error : `${res.status} ${res.statusText}`.trim();
        const files = Array.isArray(body.files) ? strings(body.files) : undefined;
        throw new ApiError(msg, res.ok ? 500 : res.status, typeof body.reason === "string" ? body.reason : undefined, files);
      }
      return parseDiffs(body.diffs);
    },
    async sessionSkipped() {
      const res = await fetchImpl(`${base}/api/session/history`);
      const body = (await readJson(res)) as Record<string, unknown>;
      if (!res.ok || body.ok === false || !Array.isArray(body.days)) {
        const msg = typeof body.error === "string" ? body.error : `${res.status} ${res.statusText}`.trim();
        throw new ApiError(msg, res.ok ? 500 : res.status);
      }
      return parseSkipped(body.days);
    },
    async sessionCheck(exclude) {
      const res = await fetchImpl(`${base}/api/session/check?exclude=${exclude.join(",")}`);
      const body = (await readJson(res)) as Record<string, unknown>;
      const check = res.ok && body.ok !== false ? parseSessionCheck(body.check) : undefined;
      if (!check) {
        const msg = typeof body.error === "string" ? body.error : `${res.status} ${res.statusText}`.trim();
        const files = Array.isArray(body.files) ? strings(body.files) : undefined;
        throw new ApiError(msg, res.ok ? 500 : res.status, typeof body.reason === "string" ? body.reason : undefined, files);
      }
      const explored = parseExplored(body.explored);
      return explored.length ? { ...check, explored } : check;
    },
    async warmShots(req) {
      await call("/api/session/shots/warm", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(req) });
    },
    async sessionShots(opts) {
      const body = await call<Partial<SessionShots>>(opts?.wait === false ? "/api/session/shots?wait=0" : "/api/session/shots");
      const side = (v: unknown): ShotSide | undefined => {
        if (!v || typeof v !== "object") return undefined;
        const o = v as Record<string, unknown>;
        const out: ShotSide = {};
        if (typeof o.page === "string") out.page = base + o.page;
        if (typeof o.element === "string") out.element = base + o.element;
        if (typeof o.skipped === "string") out.skipped = o.skipped;
        return out;
      };
      const steps = (Array.isArray(body.steps) ? body.steps : [])
        .filter((s): s is SessionShots["steps"][number] => !!s && typeof s.n === "number")
        .map((s) => {
          const before = side(s.before);
          const after = side(s.after);
          const c = s.conditions;
          const conditions =
            c && typeof c === "object" && typeof c.width === "number" && typeof c.height === "number"
              ? {
                  width: c.width,
                  height: c.height,
                  ...(typeof c.theme === "string" && c.theme ? { theme: c.theme } : {}),
                  ...(typeof c.route === "string" && c.route ? { route: c.route } : {}),
                }
              : undefined;
          return {
            n: s.n,
            ...(before ? { before } : {}),
            ...(after ? { after } : {}),
            ...(conditions ? { conditions } : {}),
            ...(s.pending === true ? { pending: true } : {}),
          };
        });
      const c = body.compare && typeof body.compare === "object" ? body.compare : {};
      return {
        session: typeof body.session === "string" ? body.session : null,
        cur: typeof body.cur === "number" ? body.cur : 0,
        steps,
        compare: {
          ...(typeof c.before === "string" ? { before: base + c.before } : {}),
          ...(typeof c.after === "string" ? { after: base + c.after } : {}),
          ...(typeof c.fromStep === "number" ? { fromStep: c.fromStep } : {}),
          ...(typeof c.toStep === "number" ? { toStep: c.toStep } : {}),
        },
        ...(typeof body.fix === "string" && body.fix ? { fix: body.fix } : {}),
      };
    },
    async getThread() {
      return parseThread(await call<unknown>("/api/session/thread"));
    },
  };
}

/** A behaviour change the designer skipped (#879): no step, so History shows it as "not made", with Run it now. */
export interface SkippedChange {
  /** The change's id (`k<run id>`). */
  id: string;
  /** Its turn's id (`r<run id>`). */
  entry: string;
  /** When its run started (ms). */
  at: number;
  title: string;
  /** Who asked, and which agent ran it. */
  person?: string;
  agent?: string;
  component?: string;
  /** Repo files only: the files it would have changed (the engine leaves them out on a draft). */
  files: string[];
  /** Run it now: a new run with the same prompt and target. */
  rerun: { prompt: string; src?: string; component?: string; route?: string };
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

/** The skipped changes of `GET /api/session/history`'s days, oldest first. Anything malformed is left out. */
export function parseSkipped(days: unknown[]): SkippedChange[] {
  const out: SkippedChange[] = [];
  for (const d of days) {
    const entries = (d as { entries?: unknown }).entries;
    if (!Array.isArray(entries)) continue;
    for (const e of entries as Array<Record<string, unknown>>) {
      const at = Date.parse(String(e.at));
      const who = (e.who ?? {}) as Record<string, unknown>;
      if (typeof e.id !== "string" || !Array.isArray(e.changes) || Number.isNaN(at)) continue;
      for (const c of e.changes as Array<Record<string, unknown>>) {
        const rerun = (c.rerun ?? {}) as Record<string, unknown>;
        if (c.status !== "skipped" || typeof c.id !== "string" || typeof rerun.prompt !== "string") continue;
        const element = (c.element ?? {}) as Record<string, unknown>;
        const person = str(who.person);
        const agent = str(who.agent);
        const component = str(element.component);
        const src = str(rerun.src);
        const rComponent = str(rerun.component);
        const route = str(rerun.route);
        out.push({
          id: c.id,
          entry: e.id,
          at,
          title: str(c.title) ?? rerun.prompt,
          ...(person ? { person } : {}),
          ...(agent ? { agent } : {}),
          ...(component ? { component } : {}),
          files: Array.isArray(c.files) ? strings(c.files) : [],
          rerun: { prompt: rerun.prompt, ...(src ? { src } : {}), ...(rComponent ? { component: rComponent } : {}), ...(route ? { route } : {}) },
        });
      }
    }
  }
  return out.sort((a, b) => a.at - b.at);
}
