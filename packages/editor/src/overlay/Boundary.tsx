/**
 * The component boundary's mark (OV-10): a one-pixel purple edge round the entered instance, the rest of its frame
 * dimmed to 35% under the kit's scrim, clipped to that frame (`@inspa/kit/overlay.css` .k-boundary-clip > .k-boundary).
 * The overlay layer places both from the camera outside React, like the selection box (OverlayLayer.tsx's draw).
 */
import "@inspa/kit/overlay.css";
import type { Inside } from "./boundary-geometry.js";

export function BoundaryMark({ inside }: { inside: Inside | null }) {
  if (!inside) return null;
  return (
    <div className="k-boundary-clip ed-ov-at" data-testid="editor-boundary-clip" data-name={inside.name}>
      <span className="k-boundary" data-testid="editor-boundary" />
    </div>
  );
}
