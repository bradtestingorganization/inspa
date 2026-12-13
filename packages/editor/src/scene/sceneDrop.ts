/**
 * The canvas-level scene's door for the Library: a card dropped where no live screen is (or on a drawn frame, which wins over
 * the screen under it) becomes a component layer in the scene. CanvasDraw registers it; the Library panel asks it.
 */
export interface SceneDrop {
  /** Whether a drawn frame is under this client point (it takes the drop even over a live screen). */
  frameUnder: (x: number, y: number) => boolean;
  /** Puts the component in the scene, centred on the client point, and selects it. */
  put: (component: { name: string; from?: string; props?: Record<string, string | number | boolean> }, x: number, y: number) => void;
}

let current: SceneDrop | null = null;

export function registerSceneDrop(d: SceneDrop): () => void {
  current = d;
  return () => {
    if (current === d) current = null;
  };
}

export const sceneDrop = (): SceneDrop | null => current;

/** A component layer's size on the canvas until the person resizes it. */
export const COMPONENT_DROP_SIZE = { w: 240, h: 96 };
