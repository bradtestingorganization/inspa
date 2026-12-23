import type { Camera, Frame } from "../doc.js";
import type { ElementRef } from "../overlay/selection.js";
import type { ExportPicture } from "../stores.js";

/** What a picture would be of, before its size is picked. */
export type PictureTarget = Omit<ExportPicture, "scale"> & { of: string };

const slug = (v: string) =>
  v
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);

/** The window sizes a picture can be taken at; a taller page is in it whole anyway. */
const side = (v: number) => Math.min(4000, Math.max(50, v));

/** A picture of one page, or of an element on it. Null for a frame with no page in it. */
export function pictureOf(frame: Frame, element?: Pick<ElementRef, "src" | "usage" | "name">): PictureTarget | null {
  if (!frame.src) return null;
  const { pathname, search, hash } = new URL(frame.src, "http://app");
  return {
    of: element ? "what you selected" : frame.name,
    name: [frame.name, ...(element ? [element.name] : [])].map(slug).filter(Boolean).join("-") || "page",
    route: `${pathname}${search}${hash}`,
    width: side(frame.w),
    height: side(frame.h),
    ...(element ? { element: { src: element.src, ...(element.usage ? { usage: element.usage } : {}) } } : {}),
  };
}

/** What Picture takes: the selected element, else the open or selected page, else the page nearest the middle of the window. */
export function pictureTarget(o: {
  frames: readonly Frame[];
  element?: ElementRef | undefined;
  selected: string | null;
  camera: Camera;
  size: { width: number; height: number };
}): PictureTarget | null {
  const pages = o.frames.filter((f) => f.src);
  const at = o.element && pages.find((f) => f.id === o.element!.frameId);
  if (at) return pictureOf(at, o.element);
  const middle = { x: (o.size.width / 2 - o.camera.x) / o.camera.zoom, y: (o.size.height / 2 - o.camera.y) / o.camera.zoom };
  const away = (f: Frame) => Math.hypot(Math.max(f.x - middle.x, 0, middle.x - f.x - f.w), Math.max(f.y - middle.y, 0, middle.y - f.y - f.h));
  const page = pages.find((f) => f.id === o.selected) ?? [...pages].sort((a, b) => away(a) - away(b))[0];
  return page ? pictureOf(page) : null;
}
