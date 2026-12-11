/**
 * Add asset's body rules (`POST /api/assets`, asset drop's "Add to <folder>"), for the router's command check
 * (command-check.ts, through {@link ADD_ASSET_REFUSALS}) (#12). The route (edit-routes/assets.ts) reads its body with
 * edit-routes/shared.ts `readBody` up to MAX_EDIT_BODY and parses it with core's `parseAssetUpload`, then
 * `prepareAsset`. No imports from the daemon's routes, so the check can load it without edit-api.ts (which imports the
 * check).
 */
import { parseAssetUpload } from "@inspa/core";
import { addAssetCommand } from "@inspa/protocol";
import { MAX_EDIT_BODY } from "./shared.js";

/** The largest body the route reads (edit-routes/assets.ts `handleAddAsset`). */
export const ADD_ASSET_BODY_MAX = MAX_EDIT_BODY;

/**
 * The router's command check refuses an Add asset body in the route's words (#12): core's `parseAssetUpload` is the
 * route's own reader, so a body it refuses gets the route's 400 `{ ok: false, error: <core's sentence> }` (the route
 * adds no `reason`). A body the schema refuses but core takes (a `name` that is not a string, which core reads as no
 * name) is handed on, so the route answers it as it always has. What only `prepareAsset` judges (an empty file, an
 * unsafe SVG, a bad assets folder) needs the project, so it stays the route's.
 */
export const ADD_ASSET_REFUSALS: ReadonlyMap<string, (body: unknown) => { status: 400; body: { ok: false; error: string } } | undefined> =
  new Map([
    [
      addAssetCommand.name,
      (body: unknown) => {
        try {
          parseAssetUpload(body);
          return undefined;
        } catch (e) {
          // The route answers anything its reader throws with that message (AssetError's, in practice).
          return { status: 400 as const, body: { ok: false as const, error: (e as Error).message } };
        }
      },
    ],
  ]);
