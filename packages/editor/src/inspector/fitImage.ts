/** A picture from this computer, small enough for the project: the daemon takes files up to 2 MB, and a photo is often larger. */
import { readBase64 } from "./readFile.js";

export interface ImageUpload {
  name: string;
  mediaType: "image/svg+xml" | "image/png" | "image/jpeg" | "image/webp";
  data: string;
}

const TYPES = ["image/svg+xml", "image/png", "image/jpeg", "image/webp"];
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
/** The longest side to try, in px: sharp across a whole page on a dense screen, then less. */
const SIDES = [2880, 2000, 1400];

export async function fitImage(file: File): Promise<ImageUpload> {
  if (!TYPES.includes(file.type)) throw new Error("Pick a PNG, JPEG, WebP or SVG picture.");
  const type = file.type as ImageUpload["mediaType"];
  if (file.size <= MAX_IMAGE_BYTES) return { name: file.name, mediaType: type, data: await readBase64(file) };
  const tooBig = new Error(`That picture is ${(file.size / 1024 / 1024).toFixed(1)} MB. Save it smaller than 2 MB and pick it again.`);
  if (type === "image/svg+xml") throw tooBig;
  const picture = await createImageBitmap(file).catch(() => {
    throw new Error("That picture couldn't be opened.");
  });
  try {
    for (const side of SIDES) {
      const scale = Math.min(1, side / Math.max(picture.width, picture.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(picture.width * scale));
      canvas.height = Math.max(1, Math.round(picture.height * scale));
      canvas.getContext("2d")!.drawImage(picture, 0, 0, canvas.width, canvas.height);
      // A PNG may be see-through, which a JPEG can't be.
      const small = await new Promise<Blob | null>((done) => canvas.toBlob(done, type === "image/jpeg" ? type : "image/webp", 0.86));
      if (small && small.size <= MAX_IMAGE_BYTES) return { name: file.name, mediaType: small.type as ImageUpload["mediaType"], data: await readBase64(small) };
    }
  } finally {
    picture.close();
  }
  throw tooBig;
}
