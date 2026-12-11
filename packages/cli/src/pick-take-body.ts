/**
 * Pick a take's body rules (`POST /api/prototypes/pick`, `edit.pickPrototypeTake`, #138), shared by the route
 * (proposals-api.ts `handlePick`) and the router's command check (command-check.ts, through
 * {@link PICK_TAKE_REFUSALS}) so the two can't drift apart (#12). No imports from the daemon's routes, so the check can
 * load it without edit-api.ts (which imports the check).
 *
 * Every refusal is one of the route's fixed sentences, so none quotes a sent key or value back (#1572): `rejected` is a
 * record keyed by the letters sent, and a bad one is "rejected must map take letters to reasons".
 */
import type { DraftPickReasons } from "@inspa/core";
import { pickPrototypeTakeCommand } from "@inspa/protocol";
import { BadRequest } from "./edit-routes/shared.js";

/** The route's refusal of a body that is JSON but not an object (a JSON `null`, number, string or array). */
export const PICK_TAKE_BODY_NOT_OBJECT = "Body must be a JSON object";
const MAX_REASON = 300;

/** `why` and `rejected` from a pick request, checked: strings only, letters only, capped. */
export function pickReasons(
  o: Record<string, unknown>,
  now: () => Date = () => new Date(),
): DraftPickReasons {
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
    if (
      !o.rejected ||
      typeof o.rejected !== "object" ||
      Array.isArray(o.rejected)
    )
      throw new BadRequest("rejected must map take letters to reasons");
    const rejected: Record<string, string> = {};
    for (const [k, v] of Object.entries(
      o.rejected as Record<string, unknown>,
    )) {
      if (!/^[A-Z]$/.test(k) || typeof v !== "string")
        throw new BadRequest("rejected must map take letters to reasons");
      if (v.trim()) rejected[k] = v.trim().slice(0, MAX_REASON);
    }
    out.rejected = rejected;
  }
  // Decision memory (#657): what it was judged on (RN-13), the votes with their reasons, and when.
  if (o.criteria !== undefined) {
    if (
      !Array.isArray(o.criteria) ||
      o.criteria.length > MAX_CRITERIA ||
      o.criteria.some((c) => typeof c !== "string")
    )
      throw new BadRequest(
        `criteria must be a list of at most ${MAX_CRITERIA} words or phrases`,
      );
    const criteria = (o.criteria as string[])
      .map((c) => c.replace(/\s+/g, " ").trim().slice(0, MAX_REASON))
      .filter(Boolean);
    if (criteria.length) out.criteria = criteria;
  }
  if (o.votes !== undefined) {
    if (!Array.isArray(o.votes) || o.votes.length > MAX_VOTES)
      throw new BadRequest(
        `votes must be a list of at most ${MAX_VOTES} votes`,
      );
    out.votes = o.votes.map((v: unknown) => {
      const x = v as Record<string, unknown> | null;
      if (
        !x ||
        typeof x !== "object" ||
        typeof x.letter !== "string" ||
        !/^[A-Z]$/.test(x.letter)
      )
        throw new BadRequest("each vote needs the take letter it went to");
      if (
        (x.who !== undefined && typeof x.who !== "string") ||
        (x.reason !== undefined && typeof x.reason !== "string")
      )
        throw new BadRequest("a vote's who and reason must be text");
      const who =
        typeof x.who === "string"
          ? x.who
              .replace(/\s+/g, " ")
              .replace(/(^|\s)#(?=\s|$)/g, "")
              .trim()
              .slice(0, MAX_REASON)
          : "";
      const reason =
        typeof x.reason === "string"
          ? x.reason.replace(/\s+/g, " ").trim().slice(0, MAX_REASON)
          : "";
      return {
        letter: x.letter,
        ...(who ? { who } : {}),
        ...(reason ? { reason } : {}),
      };
    });
  }
  // Every pick is stamped, so the Decisions panel's newest-first order survives a checkout or a clone (file times don't).
  out.at = now().toISOString();
  return out;
}

/** Most criteria and votes one pick takes. */
const MAX_CRITERIA = 12;
const MAX_VOTES = 100;
/**
 * Read a pick body the way the route does, in its order: the object, then {@link pickReasons}. `slug` and `take` are
 * judged by the route alone (prototypes.ts `pickTakeRefusal`), against the drafts on disk. Throws {@link BadRequest}
 * with the route's sentence.
 */
export function parsePickTakeBody(value: unknown): {
  body: Record<string, unknown>;
  reasons: DraftPickReasons;
} {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new BadRequest(PICK_TAKE_BODY_NOT_OBJECT);
  const body = value as Record<string, unknown>;
  return { body, reasons: pickReasons(body) };
}

/**
 * The router's command check refuses a pick body in the route's words (#12): a body {@link parsePickTakeBody}
 * refuses gets the route's 400 `{ ok: false, error: <its sentence>, reason: "invalid-request" }`. A body the schema
 * refuses but the reasons take (a missing, empty or non-string `slug`, a `take` that is no capital letter) is handed
 * on, so the route answers it as it always has: 400 or 422 `not-found` in prototypes.ts `pickTakeRefusal`'s words.
 */
export const PICK_TAKE_REFUSALS: ReadonlyMap<
  string,
  (
    body: unknown,
  ) =>
    | {
        status: 400;
        body: { ok: false; error: string; reason: "invalid-request" };
      }
    | undefined
> = new Map([
  [
    pickPrototypeTakeCommand.name,
    (body: unknown) => {
      try {
        parsePickTakeBody(body);
        return undefined;
      } catch (e) {
        if (!(e instanceof BadRequest)) throw e;
        return {
          status: 400 as const,
          body: {
            ok: false as const,
            error: e.message,
            reason: "invalid-request" as const,
          },
        };
      }
    },
  ],
]);
