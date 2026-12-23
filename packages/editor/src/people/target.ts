/** What a new comment is about, from what is selected: a live element, a drawn layer or a frame (see `CommentTarget`). */
import { plainName } from "../inspector/context.js";
import type { ElementRef } from "../overlay/selection.js";
import type { CommentTarget } from "../view.js";
import { frameAnchor, layerAnchor } from "./place.js";

export function commentTargetOf(t: {
  els?: readonly ElementRef[];
  layers?: readonly { id: string; name?: string; kind: string }[];
  frame?: { id: string; name: string };
}): CommentTarget | null {
  const e = t.els?.[0];
  if (e) return { src: e.src, nth: e.nth, name: e.isComponent ? e.name : plainName(e.name, false), isComponent: e.isComponent, frameId: e.frameId };
  const l = t.layers?.[0];
  if (l) return { src: layerAnchor(l.id), name: l.name || l.kind };
  return t.frame ? { src: frameAnchor(t.frame.id), name: t.frame.name, frameId: t.frame.id } : null;
}
