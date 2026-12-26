import type { Camera, Frame } from "../doc.js";
import { selectFrame, type FramesData } from "../frames/facts.js";
import type { ElementRef } from "../overlay/selection.js";
import type { ExportImage } from "../stores.js";

/** The window sizes an image can be taken at; a taller page is in it whole anyway. */
const side = (v: number) => Math.min(4000, Math.max(50, v));

/** What can be an image: everything on the canvas with a page in it. */
export const imageFrames = (frames: readonly Frame[]) => frames.filter((f) => f.src);

/** A frame's name on its own: a state or size of a page says which page. */
export function imageName(frames: readonly Frame[], f: Frame): string {
  const page = f.stateOf && frames.find((x) => x.id === f.stateOf)?.name;
  return page ? `${page} · ${f.name}` : f.name;
}

/** An image of a frame's page, or of one element on it, as it looks on the canvas. */
export function imageOf(frames: readonly Frame[], frame: Frame, facts: FramesData, element?: Pick<ElementRef, "src" | "usage" | "name">): ExportImage {
  const { pathname, search, hash } = new URL(frame.src!, "http://app");
  const theme = selectFrame(facts, frame.id)?.theme ?? "system";
  return {
    name: imageName(frames, frame) + (element ? ` ${element.name}` : ""),
    route: `${pathname}${search}${hash}`,
    width: side(frame.w),
    height: side(frame.h),
    ...(theme === "system" ? {} : { theme }),
    ...(frame.recipe === undefined ? {} : { recipe: frame.recipe }),
    ...(element ? { src: element.src, ...(element.usage ? { usage: element.usage } : {}) } : {}),
  };
}

/** The pages picked to begin with: the selected ones, else the one nearest the middle of the window. */
export function firstPicked(o: { frames: readonly Frame[]; selection: readonly string[]; camera: Camera; size: { width: number; height: number } }): string[] {
  const pages = imageFrames(o.frames);
  const selected = pages.filter((f) => o.selection.includes(f.id));
  if (selected.length) return selected.map((f) => f.id);
  const middle = { x: (o.size.width / 2 - o.camera.x) / o.camera.zoom, y: (o.size.height / 2 - o.camera.y) / o.camera.zoom };
  const away = (f: Frame) => Math.hypot(Math.max(f.x - middle.x, 0, middle.x - f.x - f.w), Math.max(f.y - middle.y, 0, middle.y - f.y - f.h));
  return [...pages]
    .sort((a, b) => away(a) - away(b))
    .slice(0, 1)
    .map((f) => f.id);
}
