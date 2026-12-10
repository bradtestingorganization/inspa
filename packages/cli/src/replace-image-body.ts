/**
 * Replace image's body rules (`POST /api/replace-image`), in one place for the route (replace-image-api.ts) and the
 * router's command check (command-check.ts, through {@link REPLACE_IMAGE_REFUSALS}) (#12). Kept in a module of its
 * own, with no imports from the daemon, so the check can load it without the route's import of edit-api.ts (which
 * imports the check).
 */
import { replaceImageCommand } from "@inspa/protocol";

/** The largest body the route reads: an upload (up to 2 MB, in base64) and the JSON around it. */
export const REPLACE_IMAGE_BODY_MAX = 3 * 1024 * 1024;

/** What the route takes from a body; `route` is read by the route itself (an unusable one is dropped, never refused). */
export type ReplaceImageBody = { target: string; asset?: string; upload?: unknown };

/**
 * The route's own reading of a body: what it takes, or the sentence it refuses the body with (400 `invalid-request`).
 * Only these shapes are the route's; what is wrong with the image itself (an asset path that is no image, an upload
 * that is no PNG or too large) is core's to say, with its 422.
 */
export function readReplaceImageBody(raw: unknown): ReplaceImageBody | { error: string } {
  if (!raw || typeof raw !== "object") return { error: "Body must be a JSON object" };
  const r = raw as Record<string, unknown>;
  if (typeof r.target !== "string" || !r.target.trim()) return { error: "target is required" };
  let asset: string | undefined;
  let upload: unknown;
  if (r.asset !== undefined) {
    if (typeof r.asset !== "string" || !r.asset) return { error: "asset must be a repo path" };
    asset = r.asset;
  }
  if (r.upload !== undefined) {
    if (!r.upload || typeof r.upload !== "object") return { error: "upload must be { name, mediaType, data }" };
    upload = r.upload;
  }
  if (!asset === !upload) return { error: "Send either asset or upload" };
  return { target: r.target, ...(asset ? { asset } : {}), ...(upload ? { upload } : {}) };
}

/**
 * The router's command check refuses a Replace image body in the route's words (#12): 400
 * `{ ok: false, error: <the route's sentence>, reason: "invalid-request" }`. A body the schema refuses but the route
 * takes (an asset path that is no image file, an upload core will judge, a `route` the route drops) is handed on, so
 * the route and core answer it as they always have.
 */
export const REPLACE_IMAGE_REFUSALS: ReadonlyMap<
  string,
  (body: unknown) => { status: 400; body: { ok: false; error: string; reason: "invalid-request" } } | undefined
> = new Map([
  [
    replaceImageCommand.name,
    (body: unknown) => {
      const read = readReplaceImageBody(body);
      return "error" in read ? { status: 400 as const, body: { ok: false as const, error: read.error, reason: "invalid-request" as const } } : undefined;
    },
  ],
]);
