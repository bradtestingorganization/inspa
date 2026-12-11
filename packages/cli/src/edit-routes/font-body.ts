/**
 * Add font's body rules (`POST /api/fonts`), in one place for the route (edit-routes/assets.ts) and the router's
 * command check (command-check.ts, through {@link ADD_FONT_REFUSALS}) (#12). No imports from the daemon's routes, so
 * the check can load it without edit-api.ts (which imports the check).
 */
import { MAX_FONT_BYTES, parseAddFont } from "@inspa/core";
import { addFontCommand } from "@inspa/protocol";
import { MAX_BODY } from "./shared.js";

/** The largest body the route reads: a local font file (up to 5 MB, in base64) and the JSON around it. */
export const ADD_FONT_BODY_MAX = MAX_BODY + Math.ceil((MAX_FONT_BYTES * 4) / 3);

/**
 * The router's command check refuses an Add font body in the route's words (#12): core's `parseAddFont` is the
 * route's own reader, so a body it refuses gets the route's 400 `{ ok: false, error: <core's sentence>, reason:
 * "invalid-request" }`. A body the schema refuses but core takes (an unknown `category` core drops, a `route` the
 * route drops) is handed on, so the route answers it as it always has.
 */
export const ADD_FONT_REFUSALS: ReadonlyMap<
  string,
  (body: unknown) =>
    | {
        status: 400;
        body: { ok: false; error: string; reason: "invalid-request" };
      }
    | undefined
> = new Map([
  [
    addFontCommand.name,
    (body: unknown) => {
      try {
        parseAddFont(body);
        return undefined;
      } catch (e) {
        // The route answers anything its reader throws with that message (FontError's, in practice).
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
