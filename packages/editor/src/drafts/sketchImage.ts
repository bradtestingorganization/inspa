/**
 * The sketch as a picture (classic `sketchImage.ts`, on editor 2's sketch marks): a frame's marks painted on paper at the
 * frame's size, as a PNG the agent can look at. Rings, arrows, scribbles and words, in the pencil's ink. Build sends the
 * drawing itself, not only its words.
 */
import type { SketchMark } from "../overlay/sketch-marks.js";

/** The sketch picture's ground and ink, read from the inspa tokens when it is painted (white and black when there is no page). */
export const sketchPaper = (): string => tokenOr("--white", "white");
export const sketchInk = (): string => tokenOr("--ink", "black");
function tokenOr(name: string, fallback: string): string {
  if (typeof document === "undefined") return fallback;
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}
/** The longest side of the sent image, in px. */
export const SKETCH_IMAGE_MAX = 1600;

/** What the marks say in words (their typed words, in reading order), for the prompt. */
export function sketchWords(marks: readonly SketchMark[]): string[] {
  return marks
    .filter((m) => m.kind === "word" && m.text)
    .sort((a, b) => a.points[0]!.y - b.points[0]!.y || a.points[0]!.x - b.points[0]!.x)
    .map((m) => m.text!);
}

/** The prompt that goes with the picture: one result by default (Decisions: "One result by default everywhere"). */
export function sketchPrompt(name: string, marks: readonly SketchMark[]): string {
  const words = sketchWords(marks);
  return `Build the screen in the attached sketch as a new draft, "${name}". Use the app's own components and tokens.${words.length ? ` Notes on the sketch: ${words.join("; ")}.` : ""}`;
}

/** Paint the marks at the frame's size (scaled down to SKETCH_IMAGE_MAX); null when there is no canvas to paint on. */
export async function renderSketchPng(marks: readonly SketchMark[], frame: { w: number; h: number }, name = "sketch.png"): Promise<File | null> {
  if (typeof document === "undefined") return null;
  const k = Math.min(1, SKETCH_IMAGE_MAX / Math.max(frame.w, frame.h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(frame.w * k));
  canvas.height = Math.max(1, Math.round(frame.h * k));
  const g = canvas.getContext("2d");
  if (!g) return null;
  g.fillStyle = sketchPaper();
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.strokeStyle = sketchInk();
  g.fillStyle = sketchInk();
  g.lineWidth = 2.5;
  g.lineCap = "round";
  g.lineJoin = "round";
  g.font = `${Math.round(16 / Math.max(k, 0.5))}px sans-serif`;
  g.scale(k, k);
  for (const m of marks) {
    const [a, b] = m.points;
    if (!a) continue;
    g.beginPath();
    if (m.kind === "word") g.fillText(m.text ?? "", a.x, a.y);
    else if (m.kind === "ring" && b) {
      g.ellipse((a.x + b.x) / 2, (a.y + b.y) / 2, Math.abs(b.x - a.x) / 2, Math.abs(b.y - a.y) / 2, 0, 0, Math.PI * 2);
      g.stroke();
    } else if (m.kind === "arrow" && b) {
      const ang = Math.atan2(b.y - a.y, b.x - a.x);
      g.moveTo(a.x, a.y);
      g.lineTo(b.x, b.y);
      for (const s of [-1, 1]) {
        g.moveTo(b.x, b.y);
        g.lineTo(b.x - 12 * Math.cos(ang + (s * Math.PI) / 7), b.y - 12 * Math.sin(ang + (s * Math.PI) / 7));
      }
      g.stroke();
    } else {
      m.points.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
      g.stroke();
    }
  }
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/png"));
  return blob ? new File([blob], name, { type: "image/png" }) : null;
}
