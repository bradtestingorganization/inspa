/**
 * The session hand-off's body rules (`POST /api/session/handoff`, api.ts `postSessionHandoff`), shared by the route and
 * the router's command check (#12) so the two can't drift apart. No daemon imports: command-check.ts imports this
 * module, and api.ts imports command-check.ts's neighbours.
 *
 * The route reads the body only once it knows there is a session with a step and no edit running (501, 409). Then it
 * reads, in this order: `exclude`, `commitPerStep`, `push`, `draft`, `pictures`, `title`, `notes`, `flowReports`, `prototypes` and `excludeNotes`
 * ({@link readSessionHandoffBody}), and only then whether each excluded step is one of the session's. The check runs the
 * same rules, so a body the schema refuses gets the route's own 400 `{ error }`. A body the schema refuses but the
 * route takes (a `null` note, a flow report's `summary` that is no object, a malformed report past the ones the route
 * keeps) is handed on, as is one whose prototype the route refuses in words that quote the path sent (#1572).
 */
import * as core from "@inspa/core";

/**
 * The most the route reads (api.ts `readJson`, which every api.ts route shares); a longer body is its 413. The command
 * check reads the body up to this; command-check-session-handoff.test.ts fails if the two drift apart.
 */
export const SESSION_HANDOFF_BODY_MAX = 1_000_000;

/** The route's refusal of an `exclude` that is no list of step numbers. */
export const SESSION_HANDOFF_BAD_EXCLUDE = `"exclude" must be a list of step numbers`;
/** The route's refusal of a `commitPerStep` that is no boolean. */
export const SESSION_HANDOFF_BAD_COMMIT_PER_STEP = `"commitPerStep" must be true or false`;
/** The route's refusal of a `push` that is no boolean (#1067). */
export const SESSION_HANDOFF_BAD_PUSH = `"push" must be true or false`;
/** The route's refusal of a `draft` or `pictures` that is no boolean, and of a `title` that is no string. */
export const SESSION_HANDOFF_BAD_DRAFT = `"draft" must be true or false`;
export const SESSION_HANDOFF_BAD_PICTURES = `"pictures" must be true or false`;
export const SESSION_HANDOFF_BAD_TITLE = `"title" must be a string`;
/** The route's refusal of `notes` that are no string (`null` and `""` are no notes). */
export const SESSION_HANDOFF_BAD_NOTES = `"notes" must be a string`;
/** The route's refusal of `flowReports` it can't read. */
export const SESSION_HANDOFF_BAD_FLOW_REPORTS = `"flowReports" must be a list of { name, summary, rows }`;
/** The route's refusal of `prototypes` that are no list of `{ slug, file, route }`. */
export const SESSION_HANDOFF_BAD_PROTOTYPES = `"prototypes" must be a list of { slug, file, route }`;
/** The route's refusal of `excludeNotes` that are no list of note ids. */
export const SESSION_HANDOFF_BAD_EXCLUDE_NOTES = `"excludeNotes" must be a list of note ids`;

/** A body the route refuses with 400. `quotesBody` when the words quote what was sent: the check leaves those to the route. */
export class SessionHandoffBodyError extends Error {
  constructor(
    message: string,
    readonly quotesBody = false,
  ) {
    super(message);
  }
}

/** The session hand-off's body as the route reads it. */
export interface SessionHandoffBody {
  exclude: number[];
  commitPerStep: boolean;
  /** Push the branch and open no PR (#1067). */
  push: boolean;
  /** Open the PR as a draft (default). */
  draft: boolean;
  /** Take before and after pictures (default). */
  pictures: boolean;
  /** The PR's title; none: the session's name. */
  title: string | undefined;
  notes: string | undefined;
  flowReports: core.FlowReportInput[];
  prototypes: core.PrototypePromotion[];
  excludeNotes: string[];
}

function excludeList(v: unknown): number[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || !v.every((n) => typeof n === "number" && Number.isInteger(n) && n > 0)) {
    throw new SessionHandoffBodyError(SESSION_HANDOFF_BAD_EXCLUDE);
  }
  return v as number[];
}

/**
 * `flowReports` (#1379): the canvas's reports of the flows the session touched, for the PR body.
 * Only the report's own words are accepted for a state cell; anything else is a 400.
 */
function flowReportList(v: unknown): core.FlowReportInput[] {
  if (v === undefined || v === null) return [];
  const bad = () => new SessionHandoffBodyError(SESSION_HANDOFF_BAD_FLOW_REPORTS);
  if (!Array.isArray(v)) throw bad();
  const cells = core.FLOW_REPORT_CELLS as readonly string[];
  const count = (n: unknown) => (typeof n === "number" && Number.isInteger(n) && n >= 0 ? n : 0);
  return (v as unknown[]).slice(0, core.MAX_FLOW_REPORTS).map((x) => {
    const o = x as Record<string, unknown> | null;
    if (!o || typeof o.name !== "string" || !Array.isArray(o.rows)) throw bad();
    const s = (o.summary ?? {}) as Record<string, unknown>;
    const rows = (o.rows as unknown[]).slice(0, core.MAX_FLOW_REPORT_ROWS + 1).map((y) => {
      const r = y as Record<string, unknown> | null;
      if (!r || typeof r.step !== "string") throw bad();
      const cell = (c: unknown) => {
        if (typeof c !== "string" || !cells.includes(c)) throw bad();
        return c as core.FlowReportCellText;
      };
      return {
        step: r.step,
        live: cell(r.live),
        loading: cell(r.loading),
        empty: cell(r.empty),
        error: cell(r.error),
        offSystem: typeof r.offSystem === "number" && Number.isInteger(r.offSystem) && r.offSystem >= 0 ? r.offSystem : null,
        changed: typeof r.changed === "string" ? r.changed : "—",
        ...(r.deadEnd === true ? { deadEnd: true } : {}),
      };
    });
    return {
      name: o.name,
      summary: {
        steps: count(s.steps),
        branches: count(s.branches),
        deadEnds: count(s.deadEnds),
      },
      rows,
    };
  });
}

/** `prototypes` (#437): `[{ slug, file, route }]`, the prototype screens to promote to real pages. */
function promotionList(v: unknown): core.PrototypePromotion[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) throw new SessionHandoffBodyError(SESSION_HANDOFF_BAD_PROTOTYPES);
  const out: core.PrototypePromotion[] = [];
  for (const x of v as unknown[]) {
    const o = x as Record<string, unknown> | null;
    if (!o || typeof o.slug !== "string" || typeof o.file !== "string" || typeof o.route !== "string")
      throw new SessionHandoffBodyError(SESSION_HANDOFF_BAD_PROTOTYPES);
    const file = o.file.trim().replace(/^\.\//, "");
    const route = o.route.trim();
    if (!core.validPromotionFile(file)) throw new SessionHandoffBodyError(`"${o.file}" isn't a page file path (a .tsx or .jsx file inside the project).`, true);
    if (!core.validPromotionRoute(route)) throw new SessionHandoffBodyError(`"${o.route}" isn't a route like /billing.`, true);
    if (out.some((p) => p.slug === o.slug || p.file === file)) throw new SessionHandoffBodyError(`Each prototype and page file can be promoted once.`, true);
    out.push({ slug: o.slug, file, route });
  }
  return out;
}

/** Read the body in the route's order; throws {@link SessionHandoffBodyError} at the first rule it breaks. */
export function readSessionHandoffBody(body: Record<string, unknown>): SessionHandoffBody {
  const exclude = excludeList(body.exclude);
  if (body.commitPerStep !== undefined && typeof body.commitPerStep !== "boolean") {
    throw new SessionHandoffBodyError(SESSION_HANDOFF_BAD_COMMIT_PER_STEP);
  }
  if (body.push !== undefined && typeof body.push !== "boolean") throw new SessionHandoffBodyError(SESSION_HANDOFF_BAD_PUSH);
  if (body.draft !== undefined && typeof body.draft !== "boolean") throw new SessionHandoffBodyError(SESSION_HANDOFF_BAD_DRAFT);
  if (body.pictures !== undefined && typeof body.pictures !== "boolean") throw new SessionHandoffBodyError(SESSION_HANDOFF_BAD_PICTURES);
  if (body.title !== undefined && typeof body.title !== "string") throw new SessionHandoffBodyError(SESSION_HANDOFF_BAD_TITLE);
  const rawNotes = body.notes;
  if (rawNotes !== undefined && rawNotes !== null && rawNotes !== "" && typeof rawNotes !== "string") {
    throw new SessionHandoffBodyError(SESSION_HANDOFF_BAD_NOTES);
  }
  const notes = typeof rawNotes === "string" && rawNotes !== "" ? rawNotes : undefined;
  const flowReports = flowReportList(body.flowReports);
  const prototypes = promotionList(body.prototypes);
  // Pinned designer notes (#290): all ticked by default; `excludeNotes` lists unticked note ids.
  if (body.excludeNotes !== undefined && (!Array.isArray(body.excludeNotes) || body.excludeNotes.some((x) => typeof x !== "string"))) {
    throw new SessionHandoffBodyError(SESSION_HANDOFF_BAD_EXCLUDE_NOTES);
  }
  const excludeNotes = (body.excludeNotes as string[] | undefined) ?? [];
  return {
    exclude,
    commitPerStep: body.commitPerStep === true,
    push: body.push === true,
    draft: body.draft !== false,
    pictures: body.pictures !== false,
    title: body.title?.trim() || undefined,
    notes,
    flowReports,
    prototypes,
    excludeNotes,
  };
}

/**
 * `handoff.session`'s refusal in the route's words: 400 `{ error }` for a body the route refuses, else `undefined`
 * (the route answers). A body that is no JSON object is the route's own 400 "Body must be a JSON object"; the check
 * leaves it, and a refusal that quotes the body, to the route.
 */
function sessionHandoffRefusal(body: unknown): { status: 400; body: { error: string } } | undefined {
  if (!body || typeof body !== "object" || Array.isArray(body)) return undefined;
  try {
    readSessionHandoffBody(body as Record<string, unknown>);
    return undefined;
  } catch (e) {
    if (e instanceof SessionHandoffBodyError && !e.quotesBody) return { status: 400, body: { error: e.message } };
    return undefined;
  }
}

export const SESSION_HANDOFF_REFUSALS: ReadonlyMap<string, (body: unknown) => { status: 400; body: { error: string } } | undefined> = new Map([
  ["handoff.session", sessionHandoffRefusal],
]);
