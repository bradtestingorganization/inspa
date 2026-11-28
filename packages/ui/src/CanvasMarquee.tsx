import { useView } from "./stores/viewStore.js";

/**
 * The Shift+drag marquee on the canvas (#330), in canvas px inside the camera's layer. It reads the marquee from the
 * view store itself (#15), so drawing one renders only this, never the canvas; `zoom` keeps its border 1px on screen.
 */
export function CanvasMarquee({ zoom }: { zoom: number }) {
  const marquee = useView((s) => s.marquee);
  if (!marquee) return null;
  return (
    <div
      className="ip-canvas-marquee"
      data-testid="canvas-marquee"
      style={{ left: Math.min(marquee.x, marquee.x + marquee.w), top: Math.min(marquee.y, marquee.y + marquee.h), width: Math.abs(marquee.w), height: Math.abs(marquee.h), borderWidth: 1 / zoom }}
    />
  );
}
