/**
 * Blast radius in the Design panel (#233; master doc › Designer panel P0-8): "Changes N screens", with a thumbnail of
 * every canvas screen the selection's edit changes, before it lands. It shows as soon as the selection and its
 * Applies to reach another screen, so it is there while a value is previewed (no extra confirm step). Each thumbnail is
 * the screen's cached shot (CanvasShot), re-shot after a hot reload; a click focuses that screen. Hidden when the edit
 * changes only the screen being edited, or outside the canvas.
 *
 * Named apart from ./blastRadius.ts, its model, so the two never clash on a case-insensitive disk.
 *
 * Plain screen names only (no file paths), in Simple and Pro alike. It reads stores/screenSrcs.tsx in slices, so it
 * renders again only when a screen's page or the screens change, never on a hover.
 */
import { useMemo } from "react";
import { affectedScreens, blastLabel, blastTarget } from "./blastRadius.js";
import { CanvasShot } from "./CanvasShot.js";
import type { EditSelection, MultiEditSelection } from "./protocol.js";
import { useScreenSrcs } from "./stores/screenSrcs.js";

export function BlastRadius({ target }: { target: EditSelection | MultiEditSelection | null | undefined }) {
  const srcs = useScreenSrcs((s) => s.srcs);
  const screens = useScreenSrcs((s) => s.screens);
  const current = useScreenSrcs((s) => s.current);
  const focus = useScreenSrcs((s) => s.focus);
  // What the edit writes to, as primitives: `target` is a new object on most renders of the panel.
  const where = blastTarget(target);
  const file = where?.file;
  const line = where?.line;
  const hit = useMemo(
    () => affectedScreens(screens, srcs, file ? { file, ...(line !== undefined ? { line } : {}) } : null, current),
    [screens, srcs, file, line, current],
  );
  if (hit.length === 0) return null;
  const label = blastLabel(hit.length);
  return (
    <section className="ip-quick ip-quick-section" aria-label={label} data-testid="blast-radius" data-count={hit.length}>
      <h3>{label}</h3>
      <p className="ip-quick-meta">This edit changes every screen below. Click one to focus it.</p>
      <div className="ip-shots" data-of="screen">
        {hit.map((s) => (
          <figure key={s.id} className="ip-shot" data-testid="blast-screen" data-screen={s.id} data-current={s.id === current ? "" : undefined}>
            <button
              type="button"
              // The kept-shot box of Changes' thumbnails (changes.css); the shot fills it once it has loaded.
              className="ip-shot-btn ip-shot-none"
              style={{ position: "relative" }}
              aria-label={s.id === current ? `${s.title} (this screen)` : `Focus ${s.title}`}
              title={s.id === current ? "The screen you are editing" : `Focus ${s.title}`}
              disabled={!focus}
              onClick={() => {
                if (s.id !== current) focus?.(s.id);
              }}
            >
              {s.shot ? <CanvasShot src={s.shot} title={s.title} /> : null}
            </button>
            <figcaption>{s.title}</figcaption>
          </figure>
        ))}
      </div>
    </section>
  );
}
