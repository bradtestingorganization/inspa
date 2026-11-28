/**
 * Reference images in prompts (#269): the designer pastes, drops or picks a screenshot or
 * mock; it goes with this one edit as visual context for the agent (never into the project).
 * The server keeps a sent image in memory for the thread, so Retry / Edit and rerun send it
 * again by `ref`.
 */

/** Mirrors core's EDIT_IMAGE_TYPES / MAX_EDIT_IMAGES / MAX_EDIT_IMAGE_BYTES. */
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];
export const MAX_IMAGES = 4;
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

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

/** Why a file can't be attached (a message for the designer), or null when it can. */
export function imageProblem(file: { type: string; size: number; name?: string }, attached: number): string | null {
  const name = file.name ? `${file.name}: ` : "";
  if (attached >= MAX_IMAGES) return `You can attach up to ${MAX_IMAGES} images to one prompt.`;
  if (!(IMAGE_TYPES as readonly string[]).includes(file.type)) return `${name}only PNG, JPEG or WebP images can be attached.`;
  if (file.size > MAX_IMAGE_BYTES) {
    return `${name}that image is ${(file.size / (1024 * 1024)).toFixed(1)} MB; images can be at most ${MAX_IMAGE_BYTES / (1024 * 1024)} MB.`;
  }
  return null;
}

/** A `data:<type>;base64,<data>` URL → its base64 part (or null if it isn't one). */
export function dataUrlBase64(url: string): string | null {
  const m = /^data:[^;,]+;base64,(.*)$/.exec(url);
  return m ? m[1]! : null;
}

/** The request payload for the attached images. */
export function requestImages(images: PromptImage[]): RequestImage[] {
  return images.flatMap((img): RequestImage[] => {
    if (img.data) return [{ mediaType: img.mediaType, data: img.data, ...(img.name ? { name: img.name } : {}) }];
    if (img.ref) return [{ ref: img.ref }];
    return [];
  });
}

/** Read a File into a PromptImage (a data URL for the thumbnail, base64 for the request). */
export function readImageFile(file: File): Promise<PromptImage> {
  return new Promise((ok, fail) => {
    const r = new FileReader();
    r.onerror = () => fail(r.error ?? new Error("Couldn't read the image"));
    r.onload = () => {
      const src = String(r.result);
      const data = dataUrlBase64(src);
      if (!data) return fail(new Error("Couldn't read the image"));
      ok({ mediaType: file.type as ImageType, src, data, ...(file.name && file.name !== "image.png" ? { name: file.name } : {}) });
    };
    r.readAsDataURL(file);
  });
}

/** The image files among a paste/drop's items. */
export function imageFiles(list: FileList | File[] | null | undefined): File[] {
  return list ? Array.from(list).filter((f) => f.type.startsWith("image/")) : [];
}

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
