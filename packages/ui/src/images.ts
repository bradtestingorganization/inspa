/**
 * Reference images in prompts (#269): the designer pastes, drops or picks a screenshot or
 * mock; it goes with this one edit as visual context for the agent (never into the project).
 * The server keeps a sent image in memory for the thread, so Retry / Edit and rerun send it
 * again by `ref`.
 */

/** Mirrors core's EDIT_IMAGE_TYPES / MAX_EDIT_IMAGES / MAX_EDIT_IMAGE_BYTES. */
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];

/** One attached image: shown as a thumbnail (`src`) and sent as bytes (`data`) or by `ref`. */
export interface PromptImage {
  mediaType: ImageType;
  /** What an `<img>` shows: a `data:` URL (attached here) or the server's URL. */
  src: string;
  name?: string;
  /** Base64 bytes, for an image attached in this tab. */
  data?: string;
  /** The server's `entry/index`, for an image of an earlier prompt. */
  ref?: string;
}

/** What `POST /api/edit` takes for one image. */
export type RequestImage = { mediaType: ImageType; data: string; name?: string } | { ref: string };

/** Keep only well-formed images from the server's thread JSON (they come by ref + url). */
export function parseImages(v: unknown): PromptImage[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: PromptImage[] = [];
  for (const raw of v as unknown[]) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    if (!(IMAGE_TYPES as readonly unknown[]).includes(r.mediaType) || typeof r.ref !== "string") continue;
    out.push({
      mediaType: r.mediaType as ImageType,
      ref: r.ref,
      // A dropped image (no url) still shows as a placeholder; resending it fails with a clear message.
      src: typeof r.url === "string" ? r.url : "",
      ...(typeof r.name === "string" ? { name: r.name } : {}),
    });
  }
  return out.length ? out : undefined;
}
