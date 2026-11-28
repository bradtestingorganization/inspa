/**
 * The canvas's loading card (founder: "add loading screen if all the screens are loading only in the beginning", then
 * "make a more aesthetic loading screen"): every screen's live frame is started when the canvas opens (Canvas.tsx,
 * preload). It shows once, at the start: after it has gone, frames are never unmounted, so no screen loads again while
 * the canvas is moved around.
 *
 * Load perf + Ink (README "Y2K, on purpose"): it no longer covers the canvas. The screens sit at their real places from
 * the first frame, each showing its kept screenshot or, until one is there, a dither ghost ("not real yet"), and come
 * alive one by one as their frames load (Canvas.tsx, canvas-home.css). Over them, a small card: the LiveMark writing,
 * "Loading 9 of 16 screens", and a Progress row whose blocks appear as screens load (a block appears when its work is
 * done, no tween). The card fades out (`--dur-base`) the moment every screen shows the app. With reduced motion the
 * mark holds still and nothing fades.
 *
 * `quiet`: the frames still loading under their screenshots once the card has gone, said in a note at the top of the
 * canvas that covers nothing and takes no clicks.
 */
import { useEffect, useState } from "react";

/** Most Progress blocks: past this, a block stands for more than one screen. */
export const MAX_BLOCKS = 16;
/** The card's fade out, in ms (matches `--dur-base`; 0 with reduced motion, where it simply goes). */
export const LOADING_FADE_MS = 220;

/** How many of `blocks` Progress blocks are done when `k` of `total` screens have loaded. Never rounds up. */
export function blocksDone(k: number, total: number, blocks = Math.min(total, MAX_BLOCKS)): number {
  if (total <= 0) return blocks;
  return Math.floor((Math.min(k, total) / total) * blocks);
}

export function CanvasLoading({ loaded, total, quiet = false, leaving = false }: { loaded: number; total: number; quiet?: boolean; leaving?: boolean }) {
  const k = Math.min(loaded, total);
  if (quiet)
    return (
      <p className="ip-canvas-loading-note" data-testid="canvas-loading-note" role="status">
        <span className="ip-live" data-state="busy" aria-hidden="true" />
        Live {k} of {total}
      </p>
    );
  const blocks = Math.min(total, MAX_BLOCKS);
  const done = blocksDone(k, total, blocks);
  return (
    <div className="ip-canvas-loading" data-testid={leaving ? "canvas-loading-leaving" : "canvas-loading"} data-leaving={leaving || undefined} role="status">
      <span className="ip-live ip-live--lg" data-state="busy" aria-hidden="true" />
      <p className="ip-canvas-loading-text">
        Loading {k} of {total} screen{total === 1 ? "" : "s"}
      </p>
      <div className="ip-canvas-loading-blocks" role="progressbar" aria-label="Loading screens" aria-valuemin={0} aria-valuemax={total} aria-valuenow={k}>
        {Array.from({ length: blocks }, (_, i) => (
          <span key={i} data-done={i < done || undefined} />
        ))}
      </div>
    </div>
  );
}

/** The card while `shown`, then fading out for LOADING_FADE_MS (it no longer says it is loading once it leaves). */
export function CanvasLoadingCard({ shown, loaded, total }: { shown: boolean; loaded: number; total: number }) {
  const [mounted, setMounted] = useState(shown);
  useEffect(() => {
    if (shown) {
      setMounted(true);
      return;
    }
    const t = setTimeout(() => setMounted(false), LOADING_FADE_MS);
    return () => clearTimeout(t);
  }, [shown]);
  if (!shown && !mounted) return null;
  return <CanvasLoading loaded={loaded} total={total} leaving={!shown} />;
}
