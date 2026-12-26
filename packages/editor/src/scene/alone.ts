/**
 * Drawings and focus mode: which drawings show while one page, or one screen drawn on the canvas, is open alone, and the
 * drawn screens themselves. The drawings that don't show are hidden in what the canvas draws and picks from, never in the
 * document.
 */
import type { Layer, Scene } from "@inspa/protocol";
import { useSyncExternalStore } from "react";
import { isGroup } from "./arrange.js";
import { canvasScene } from "./canvasScene.js";
import { drawingName } from "./message.js";
import { readScene } from "./yscene.js";

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A frame drawn on the canvas itself is a screen; one inside it, or a group, is not. */
export const isDrawnScreen = (l: Layer | undefined): boolean => !!l && l.kind === "frame" && l.parent === null && !isGroup(l);

export interface Alone {
  /** The page or drawn screen open alone. */
  id: string;
  /** The page's place on the canvas; none for a drawn screen. */
  page?: Box | undefined;
  /** A drawing tool is in hand, or a drawing is picked. */
  drawing: boolean;
  /** The drawings there were when it was opened: what is drawn since shows wherever it is, while drawing. */
  before: ReadonlySet<string>;
}

/**
 * The scene as focus mode shows it. A drawn screen shows with what is in it. Over a page nothing shows until you draw;
 * then what is on that page does, with what you add.
 */
export function sceneAlone(scene: Scene, alone: Alone | null): Scene {
  if (!alone) return scene;
  const { page, drawing } = alone;
  const shows = (l: Layer) => {
    if (l.id === alone.id) return true;
    if (!drawing) return false;
    if (!alone.before.has(l.id)) return true;
    const b = l.box;
    return !!page && b.x < page.x + page.w && b.x + b.w > page.x && b.y < page.y + page.h && b.y + b.h > page.y;
  };
  const layers = { ...scene.layers };
  for (const id of scene.children[""] ?? []) {
    const l = layers[id];
    if (l && !l.hidden && !shows(l)) layers[id] = { ...l, hidden: true };
  }
  return { ...scene, layers };
}

export interface DrawnScreen extends Box {
  id: string;
  name: string;
}

let known: readonly DrawnScreen[] = [];
/** The document `known` was read from; null once it has changed since. */
let readFrom: object | null = null;

/** The screens drawn on the canvas, in drawing order. The same array until one of them changes. */
export function drawnScreens(): readonly DrawnScreen[] {
  const { doc } = canvasScene();
  if (readFrom === doc) return known;
  readFrom = doc;
  doc.once("afterTransaction", () => {
    if (readFrom === doc) readFrom = null;
  });
  const scene = readScene(doc);
  const now = (scene.children[""] ?? []).flatMap((id): DrawnScreen[] => {
    const l = scene.layers[id];
    return l && !l.hidden && isDrawnScreen(l) ? [{ id, name: drawingName(scene, l), x: l.box.x, y: l.box.y, w: l.box.w, h: l.box.h }] : [];
  });
  const same = now.length === known.length && now.every((s, i) => (Object.keys(s) as (keyof DrawnScreen)[]).every((k) => s[k] === known[i]![k]));
  if (!same) known = now;
  return known;
}

function subscribe(changed: () => void): () => void {
  const { doc } = canvasScene();
  doc.on("afterTransaction", changed);
  return () => doc.off("afterTransaction", changed);
}

export const useDrawnScreens = (): readonly DrawnScreen[] => useSyncExternalStore(subscribe, drawnScreens, drawnScreens);
