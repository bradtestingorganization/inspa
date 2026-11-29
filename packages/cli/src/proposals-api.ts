/**
 * Component proposals (Ink's Scratch rule; core's proposals.ts): Make component writes a proposal
 * as a draft in `inspa/drafts/<kebab>/` (#28) instead of the app's source, and Promote is the one
 * way it becomes code.
 *
 *   GET  /api/proposals                              → { proposals: ProposalInfo[] }
 *   POST /api/proposals { src, name, route? }        → { ok, proposal, files, message, step }
 *   POST /api/proposals/rename { name, to }          → { ok, proposal, files, message, step }
 *   POST /api/proposals/discard { name }             → { ok, name, files, message, step }
 *   GET  /api/proposals/matches?name=X               → { matches: ProposalSpot[] } (other spots with the same markup)
 *   POST /api/proposals/promote { name, also?, route? }
 *        → { ok, name, componentFile, file, src, spots, files, diffs, message, step }
 *
 * No agent runs here: create is core's deterministic extraction written to the proposal file,
 * and promote finds the markup again and swaps it. Iterating a proposal (Add variant) is an
 * ordinary agent edit (`POST /api/edit`) on its file. Each write is one session step (the session
 * tracks `inspa/drafts/` like any file, and the handoff leaves every draft out), so Undo
 * works; only Promote's step changes the app. Refusals answer 422 `{ ok: false, reason, error }`
 * (`invalid-name`, `exists`, `not-found`, `moved`, `unsafe`, `invalid`); busy is 409.
 *
 * Create and rename then check the draft import boundary for that proposal's draft (#392): when the
 * draft imports something the app couldn't, or an app file imports the draft, the reply also carries
 * `draftImports: { findings, lines, sentence }` (`DraftImportWarning`, prototypes.ts) and the step's
 * summary ends with the plain sentence. A clean proposal's reply and step are as before. The list
 * (`GET /api/proposals`) carries the same `draftImports` on each proposal whose draft crosses the
 * boundary now, so its Design panel can say so after the reply is gone (`proposalsWithImports`).
 *
 * Explore project (#448, master doc › PF-Explore, P0-12), served here so it needs no new line in the
 * engine's route registry:
 *
 *   GET  /api/explore                                → { designSystem: ExploreDesignSystem }
 *
 * core's `exploreDesignSystem`: the repo's components and tokens when it has a component library, else
 * `source: "starter"` with the inspa starter kit. Read-only and route-free: it writes nothing to the
 * working tree, the index or any ref, and no session step is made. Any other method answers 405.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  checkDraftImports,
  checkpoint,
  createProposal,
  discardProposal,
  draftBy,
  exploreDesignSystem,
  gitUserName,
  handEditedFiles,
  historyStep,
  isEditRunning,
  listProposals,
  type ProposalInfo,
  promoteProposal,
  proposalDraftName,
  proposalMatches,
  ProposalError,
  recordDraftAsked,
  recordEdit,
  renameProposal,
  snapshot,
  type DraftPickReasons,
} from "@inspa/core";
import type { EditApiOptions } from "./edit-api.js";
import { parseRoute } from "./edit-routes/request.js";
import { BadRequest, editState, readBody, sendJson } from "./edit-routes/shared.js";
import { draftImportWarning, pickPrototypeTake, pickTakeRefusal, type DraftImportWarning } from "./prototypes.js";

/**
 * Pick a take of a screen draft (#138), served here beside proposals so it needs no new line in the
 * engine's route registry: `POST /api/prototypes/pick { slug, take, why?, rejected?: { [letter]: reason } }`
 * → `{ ok, slug, take, takes, files, message, step }`. intent.md gets `status: picked <take>` and the
 * others `rejected`; every take's file stays. 422 `not-found` / `no-take`, 400 `invalid-request`, 409 busy.
 */
export const PICK_TAKE_PATH = "/api/prototypes/pick";
const MAX_REASON = 300;

/** `why` and `rejected` from a pick request, checked: strings only, letters only, capped. */
export function pickReasons(o: Record<string, unknown>, now: () => Date = () => new Date()): DraftPickReasons {
  const out: {
    why?: string;
    rejected?: Record<string, string>;
    criteria?: string[];
    votes?: { letter: string; who?: string; reason?: string }[];
    at?: string;
  } = {};
  if (o.why !== undefined) {
    if (typeof o.why !== "string") throw new BadRequest("why must be a string");
    if (o.why.trim()) out.why = o.why.trim().slice(0, MAX_REASON);
  }
  if (o.rejected !== undefined) {
    if (!o.rejected || typeof o.rejected !== "object" || Array.isArray(o.rejected)) throw new BadRequest("rejected must map take letters to reasons");
    const rejected: Record<string, string> = {};
    for (const [k, v] of Object.entries(o.rejected as Record<string, unknown>)) {
      if (!/^[A-Z]$/.test(k) || typeof v !== "string") throw new BadRequest("rejected must map take letters to reasons");
      if (v.trim()) rejected[k] = v.trim().slice(0, MAX_REASON);
    }
    out.rejected = rejected;
  }
  // Decision memory (#657): what it was judged on (RN-13), the votes with their reasons, and when.
  if (o.criteria !== undefined) {
    if (!Array.isArray(o.criteria) || o.criteria.length > MAX_CRITERIA || o.criteria.some((c) => typeof c !== "string"))
      throw new BadRequest(`criteria must be a list of at most ${MAX_CRITERIA} words or phrases`);
    const criteria = (o.criteria as string[]).map((c) => c.replace(/\s+/g, " ").trim().slice(0, MAX_REASON)).filter(Boolean);
    if (criteria.length) out.criteria = criteria;
  }
  if (o.votes !== undefined) {
    if (!Array.isArray(o.votes) || o.votes.length > MAX_VOTES) throw new BadRequest(`votes must be a list of at most ${MAX_VOTES} votes`);
    out.votes = o.votes.map((v: unknown) => {
      const x = v as Record<string, unknown> | null;
      if (!x || typeof x !== "object" || typeof x.letter !== "string" || !/^[A-Z]$/.test(x.letter))
        throw new BadRequest("each vote needs the take letter it went to");
      if ((x.who !== undefined && typeof x.who !== "string") || (x.reason !== undefined && typeof x.reason !== "string"))
        throw new BadRequest("a vote's who and reason must be text");
      const who =
        typeof x.who === "string"
          ? x.who
              .replace(/\s+/g, " ")
              .replace(/(^|\s)#(?=\s|$)/g, "")
              .trim()
              .slice(0, MAX_REASON)
          : "";
      const reason = typeof x.reason === "string" ? x.reason.replace(/\s+/g, " ").trim().slice(0, MAX_REASON) : "";
      return { letter: x.letter, ...(who ? { who } : {}), ...(reason ? { reason } : {}) };
    });
  }
  // Every pick is stamped, so the Decisions panel's newest-first order survives a checkout or a clone (file times don't).
  out.at = now().toISOString();
  return out;
}

/** Most criteria and votes one pick takes. */
const MAX_CRITERIA = 12;
const MAX_VOTES = 100;
import { failure } from "./scope-refusal.js";

const MAX_ALSO = 50;

/** The explore project's design system (#448). */
export const EXPLORE_PATH = "/api/explore";

/** `GET /api/explore`: what an explore project starts from. Reads only; a failed read answers through `failure`. */
function exploreRoute(root: string, req: IncomingMessage, res: ServerResponse): void {
  if (req.method !== "GET") {
    res.writeHead(405, { allow: "GET", "content-type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: "Use GET" }));
    return;
  }
  try {
    sendJson(res, 200, { designSystem: exploreDesignSystem(root) });
  } catch (e) {
    sendJson(res, ...failure(e, { ok: false, error: (e as Error).message, reason: "explore-failed" }));
  }
}

/**
 * The draft import check after a proposal is written (#392): the proposal's draft folder and the app
 * files that import it. Clean: nothing (no `draftImports`, the step's summary as it was). Otherwise the
 * step's summary gets Simple's plain sentence and the reply carries `draftImports` (Pro's lines too).
 */
function checkWritten(root: string, meta: { summary: string }, proposalName: string): { draftImports?: DraftImportWarning } {
  const draft = proposalDraftName(proposalName);
  const warning = draft ? draftImportWarning(root, draft) : undefined;
  if (!warning) return {};
  meta.summary = `${meta.summary}. ${warning.sentence}`;
  return { draftImports: warning };
}

/**
 * The proposals for `GET /api/proposals` (#392): each one whose draft folder crosses the import
 * boundary right now (its own imports, or an app file importing it) carries `draftImports`, so the
 * panel shows the warning whenever the proposal is selected, not only on the step that wrote it.
 * One whole-project check first; only when it finds anything is each proposal's draft checked on
 * its own, so a clean project (the usual case) reads its sources once. Never throws.
 */
export function proposalsWithImports(root: string): Array<ProposalInfo & { draftImports?: DraftImportWarning }> {
  const list = listProposals(root);
  if (!list.length) return list;
  let any: boolean;
  try {
    any = checkDraftImports(root).length > 0;
  } catch {
    return list;
  }
  if (!any) return list;
  return list.map((p) => {
    const draft = proposalDraftName(p.name);
    const warning = draft ? draftImportWarning(root, draft) : undefined;
    return warning ? { ...p, draftImports: warning } : p;
  });
}

/**
 * Make component's intent record (#564): the proposal's draft folder gets `intent.md` with
 * `## Asked` saying what was made from where, and `by`. Never fails the create: an error is logged.
 */
export function recordProposalAsk(root: string, name: string, src: string): void {
  const draft = proposalDraftName(name);
  if (!draft) return;
  try {
    const by = draftBy({ person: gitUserName(root) });
    recordDraftAsked(root, draft, { prompt: `Make component ${name} from ${src}`, ...(by ? { by } : {}) });
  } catch (e) {
    console.warn(`inspa: could not write inspa/drafts/${draft}/intent.md: ${(e as Error).message}`);
  }
}

export function createProposalsApi(opts: EditApiOptions) {
  const st = editState(opts);

  /** Runs `write` as one step: busy check, hand edits first, then a checkpoint (or an undo point without a session). */
  async function step<T extends { files: string[] }>(
    res: ServerResponse,
    meta: { prompt: string; summary: string; src?: string; component?: string; route?: string },
    write: (at: { step?: { n: number; session: string } }) => Promise<T>,
  ): Promise<void> {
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
      const snap = session ? undefined : await snapshot(opts.root).catch(() => undefined);
      // The step this write becomes: the checkpoint below adds it after the current one (hand edits are already in).
      const next = session ? { step: { n: session.cur + 1, session: session.id } } : {};
      let result: T;
      try {
        result = await write(next);
      } catch (e) {
        if (e instanceof ProposalError) return sendJson(res, 422, { ok: false, error: e.message, reason: e.reason });
        throw e;
      }
      st.history.add(
        historyStep({
          prompt: meta.prompt,
          ...(meta.src ? { src: meta.src } : {}),
          ...(meta.component ? { component: meta.component } : {}),
          files: result.files,
          diffs: (result as { diffs?: never[] }).diffs ?? [],
        }),
      );
      let n: number | undefined;
      if (session) {
        try {
          await checkpoint(session, {
            kind: "component",
            prompt: meta.prompt,
            summary: meta.summary,
            ...(meta.src ? { src: meta.src } : {}),
            ...(meta.component ? { component: meta.component } : {}),
            ...(meta.route ? { route: meta.route } : {}),
          });
          n = session.cur;
        } catch {
          /* written; just not a step */
        }
      } else if (snap) {
        st.lastEdit = await recordEdit(snap).catch(() => undefined);
      }
      return sendJson(res, 200, { ok: true, ...result, message: meta.prompt, ...(n !== undefined ? { step: n } : {}) });
    } finally {
      st.busy = false;
    }
  }

  async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
    let raw: unknown;
    try {
      raw = JSON.parse(await readBody(req));
    } catch {
      throw new BadRequest("Body must be JSON");
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new BadRequest("Body must be a JSON object");
    return raw as Record<string, unknown>;
  }
  const str = (o: Record<string, unknown>, k: string) => {
    const v = o[k];
    if (typeof v !== "string" || !v.trim()) throw new BadRequest(`${k} is required`);
    return v.trim();
  };

  async function handle(req: IncomingMessage, res: ServerResponse, path: string, url: URL): Promise<void> {
    if (path === "/api/proposals" && req.method === "GET") return sendJson(res, 200, { proposals: proposalsWithImports(opts.root) });
    if (path === "/api/proposals/matches" && req.method === "GET") {
      try {
        return sendJson(res, 200, { matches: proposalMatches(opts.root, url.searchParams.get("name") ?? "") });
      } catch (e) {
        if (e instanceof ProposalError) return sendJson(res, 422, { ok: false, error: e.message, reason: e.reason });
        throw e;
      }
    }
    if (req.method !== "POST") {
      res.writeHead(405, { allow: path === "/api/proposals" ? "GET, POST" : "POST", "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Use POST" }));
      return;
    }
    let o: Record<string, unknown>;
    let route: string | undefined;
    try {
      o = await body(req);
      route = parseRoute(o.route);
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e instanceof BadRequest ? e.message : "Bad request", reason: "invalid-request" });
    }
    try {
      if (path === "/api/proposals") {
        const src = str(o, "src");
        const name = str(o, "name");
        const meta = {
          prompt: `Proposed <${name}> (a draft, not in the app)`,
          summary: `Proposal ${name} in inspa/drafts; the app's source is unchanged`,
          component: name,
          ...(route ? { route } : {}),
        };
        return step(res, meta, async () => {
          const proposal = await createProposal(opts.root, { src, name });
          recordProposalAsk(opts.root, proposal.name, src);
          return { proposal, files: [proposal.proposalFile], ...checkWritten(opts.root, meta, proposal.name) };
        });
      }
      if (path === "/api/proposals/rename") {
        const name = str(o, "name");
        const to = str(o, "to");
        const meta = { prompt: `Renamed proposal <${name}> to <${to}>`, summary: "Drafts only", component: to };
        return step(res, meta, async () => {
          const proposal = await renameProposal(opts.root, name, to);
          return { proposal, files: [proposal.proposalFile], ...checkWritten(opts.root, meta, proposal.name) };
        });
      }
      if (path === "/api/proposals/discard") {
        const name = str(o, "name");
        return step(res, { prompt: `Discarded proposal <${name}>`, summary: "Drafts only; the app's source never changed", component: name }, async () => {
          await discardProposal(opts.root, name);
          return { name, files: [] as string[] };
        });
      }
      if (path === "/api/proposals/promote") {
        const name = str(o, "name");
        const also = o.also === undefined ? [] : o.also;
        if (!Array.isArray(also) || also.length > MAX_ALSO || also.some((s) => typeof s !== "string" || !s))
          throw new BadRequest(`also must be a list of at most ${MAX_ALSO} file:line:col spots`);
        const meta: { prompt: string; summary: string; src?: string; component: string; route?: string } = {
          prompt: `Promoted <${name}> to a component`,
          summary: "Wrote the component and used it in place",
          component: name,
          ...(route ? { route } : {}),
        };
        return step(res, meta, async () => {
          const r = await promoteProposal(opts.root, name, { also: also as string[] });
          // The step points at the new call site and says what was written.
          meta.src = r.src;
          meta.summary = `Wrote ${r.componentFile} and used <${name}> in ${r.spots === 1 ? `place of the <${r.tag}> in ${r.file}` : `${r.spots} places`}`;
          return r;
        });
      }
    } catch (e) {
      if (e instanceof BadRequest) return sendJson(res, 400, { ok: false, error: e.message, reason: "invalid-request" });
      throw e;
    }
    sendJson(res, 404, { ok: false, error: `No route ${path}` });
  }

  /** `POST /api/prototypes/pick { slug, take, why?, rejected? }` (#138): one session step that writes the pick to intent.md. */
  async function handlePick(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== "POST") {
      res.writeHead(405, { allow: "POST", "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Use POST" }));
      return;
    }
    let o: Record<string, unknown>;
    let reasons: DraftPickReasons;
    try {
      o = await body(req);
      reasons = pickReasons(o);
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e instanceof BadRequest ? e.message : "Bad request", reason: "invalid-request" });
    }
    // Refuse before the step, so a bad pick makes no step and writes nothing.
    const refused = pickTakeRefusal(opts.root, o.slug, o.take);
    if (refused) return sendJson(res, refused.reason === "invalid-request" ? 400 : 422, refused);
    const slug = o.slug as string;
    const take = o.take as string;
    return step(res, { prompt: `Picked take ${take} of ${slug}`, summary: "Drafts only: the other takes are kept", component: slug }, async (at) => {
      // The pick's History step goes in intent.md, so the Decisions panel links to it (E15 › PN-10, #657).
      const r = pickPrototypeTake(opts.root, slug, take, { ...reasons, ...(at.step ? { step: at.step } : {}) });
      if (!r.ok) throw new Error(r.error);
      return r;
    });
  }

  return function route(req: IncomingMessage, res: ServerResponse, path: string): boolean {
    if (path === EXPLORE_PATH) {
      exploreRoute(opts.root, req, res);
      return true;
    }
    if (path === PICK_TAKE_PATH) {
      handlePick(req, res).catch((e: unknown) => {
        if (!res.headersSent) sendJson(res, ...failure(e, { ok: false, error: (e as Error).message, reason: "pick-failed" }));
      });
      return true;
    }
    if (path !== "/api/proposals" && !path.startsWith("/api/proposals/")) return false;
    const url = new URL(req.url ?? path, "http://localhost");
    handle(req, res, path, url).catch((e: unknown) => {
      if (!res.headersSent) sendJson(res, ...failure(e, { ok: false, error: (e as Error).message, reason: "proposal-failed" }));
    });
    return true;
  };
}
