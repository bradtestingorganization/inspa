/**
 * The older Pick and hand off's body rules (`POST /api/handoff`, api.ts `postHandoff`), shared by the route and the
 * router's command check (#12) so the two can't drift apart. No daemon imports: command-check.ts imports this module,
 * and api.ts imports command-check.ts's neighbours.
 *
 * The route reads the option's `id` first (missing, `null` or `""` is "required", anything but a string is "must be a
 * string"), then looks the option up (404 when there is none), and only then reads `prompt`, `beforeUrl`, `notes` and
 * `selector`. So the check refuses only a bad `id`, with the route's own 400 `{ error }`; every other body the schema
 * refuses (a `null` note, which the route reads as no note; a non-string `prompt`, which the route refuses after its
 * 404) is handed on for the route to answer, as before the check.
 */

/** The route's refusal of a body whose `id` is missing, `null` or `""`. */
export const HANDOFF_ID_REQUIRED = `"id" is required`;
/** The route's refusal of a body whose `id` is not a string. */
export const HANDOFF_ID_NOT_STRING = `"id" must be a string`;

/** Why the route refuses this body's `id`, or `undefined` when the `id` is one it reads. */
export function handoffIdProblem(body: Record<string, unknown>): string | undefined {
  const id = body.id;
  if (id === undefined || id === null || id === "") return HANDOFF_ID_REQUIRED;
  if (typeof id !== "string") return HANDOFF_ID_NOT_STRING;
  return undefined;
}

/**
 * `handoff.variant`'s refusal in the route's words: 400 `{ error }` for a bad `id`, else `undefined` (the route
 * answers). The route reads a body that is no JSON object as its own 400 "Body must be a JSON object"; the check
 * leaves non-objects to it too.
 */
function handoffRefusal(body: unknown): { status: 400; body: { error: string } } | undefined {
  if (!body || typeof body !== "object" || Array.isArray(body)) return undefined;
  const problem = handoffIdProblem(body as Record<string, unknown>);
  return problem ? { status: 400, body: { error: problem } } : undefined;
}

export const HANDOFF_REFUSALS: ReadonlyMap<string, (body: unknown) => { status: 400; body: { error: string } } | undefined> = new Map([
  ["handoff.variant", handoffRefusal],
]);
