/**
 * Blast radius (#233; master doc › Designer panel P0-8): "Changes N screens", with a thumbnail of every canvas screen an
 * edit changes, before it lands. Two places show it:
 * - the Design panel (`BlastRadius`): as soon as the selection and its Applies to reach another screen, so it is there
 *   while a value is previewed (no extra confirm step); a click on a thumbnail focuses that screen.
 * - the agent's plan, before it runs (`PlanBlastRadius`, in Plan first's EditPlanSheet): the screens that render any file
 *   the plan touches. Its thumbnails are view only: focusing another screen opens a new editor there, which would drop
 *   the plan the designer is about to run.
 * Each thumbnail is the screen's cached shot (CanvasShot), re-shot after a hot reload. Hidden when the edit changes only
 * the screen being edited, or outside the canvas.
 *
 * Named apart from ./blastRadius.ts, its model, so the two never clash on a case-insensitive disk.
 *
 * Plain screen names only (no file paths), in Simple and Pro alike. It reads stores/screenSrcs.tsx in slices, so it
 * renders again only when a screen's page or the screens change, never on a hover; the card around it does not.
 */
import { useMemo } from "react";
import { affectedScreens, blastLabel, blastTarget, planTargets, type BlastTarget } from "./blastRadius.js";
import { CanvasShot } from "./CanvasShot.js";
import type { EditSelection, MultiEditSelection } from "./protocol.js";
import { useScreenSrcs } from "./stores/screenSrcs.js";

interface StripProps {
  /** What the edit writes to, as `JSON.stringify(BlastTarget[])`: a string, so a new array each render costs nothing. */
  targets: string;
  /** The line under the heading. */
  note: string;
  /** A thumbnail click focuses its screen (else they are view only). */
  focusable: boolean;
  testId: string;
  /** At most this many thumbnails; the rest are named on one line under them. Omitted: all. */
  max?: number;
}

function BlastStrip({ targets, note, focusable, testId, max }: StripProps) {
  const srcs = useScreenSrcs((s) => s.srcs);
  const screens = useScreenSrcs((s) => s.screens);
  const current = useScreenSrcs((s) => s.current);
  const focus = useScreenSrcs((s) => s.focus);
  const hit = useMemo(() => affectedScreens(screens, srcs, JSON.parse(targets) as BlastTarget[], current), [screens, srcs, targets, current]);
  if (hit.length === 0) return null;
  const label = blastLabel(hit.length);
  const shown = max === undefined ? hit : hit.slice(0, max);
  const rest = hit.slice(shown.length);
  return (
    <section className="ip-quick ip-quick-section" aria-label={label} data-testid={testId} data-count={hit.length}>
      <h3>{label}</h3>
      <p className="ip-quick-meta">{note}</p>
      <div className="ip-shots" data-of="screen">
        {shown.map((s) => (
          <figure key={s.id} className="ip-shot" data-testid="blast-screen" data-screen={s.id} data-current={s.id === current ? "" : undefined}>
            {focusable ? (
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
            ) : (
              // The same box, not a button: nothing to click.
              <div className="ip-shot-btn ip-shot-none" style={{ position: "relative", cursor: "default" }}>
                {s.shot ? <CanvasShot src={s.shot} title={s.title} /> : null}
              </div>
            )}
            <figcaption>{s.title}</figcaption>
          </figure>
        ))}
      </div>
      {rest.length > 0 && (
        <p className="ip-quick-meta" data-testid="blast-more">
          And {rest.length} more: {rest.map((s) => s.title).join(", ")}
        </p>
      )}
    </section>
  );
}

/** The Design panel's strip: the screens the selection's edit changes, at its Applies to. */
export function BlastRadius({ target }: { target: EditSelection | MultiEditSelection | null | undefined }) {
  // What the edit writes to, as primitives: `target` is a new object on most renders of the panel.
  const where = blastTarget(target);
  return (
    <BlastStrip
      targets={JSON.stringify(where ? [where] : [])}
      note="This edit changes every screen below. Click one to focus it."
      focusable
      testId="blast-radius"
    />
  );
}

/** Thumbnails in the plan's strip: two rows, so the sheet keeps Run plan in reach on a laptop; the rest are named. */
export const PLAN_BLAST_THUMBS = 4;

/** The plan's strip (Plan first): the screens that render any file the agent's plan touches, before it runs. */
export function PlanBlastRadius({ files }: { files: readonly string[] }) {
  return (
    <BlastStrip
      targets={JSON.stringify(planTargets(files))}
      note="Running this plan changes every screen below."
      focusable={false}
      testId="plan-blast-radius"
      max={PLAN_BLAST_THUMBS}
    />
  );
}
