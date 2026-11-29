/**
 * Blast radius (#233; master doc › Designer panel P0-8): a thumbnail of every canvas screen an edit changes, before it
 * lands. Two places show it:
 * - the Design panel (`BlastRadius`, the inspector's Used on, E09 IN-11): every screen the selection's component is on,
 *   at every Applies to, with the ones this edit changes outlined; there while a value is previewed (no extra confirm
 *   step); a click on a thumbnail focuses that screen.
 * - the agent's plan, before it runs (`PlanBlastRadius`, in Plan first's EditPlanSheet): the screens that render any file
 *   the plan touches. Its thumbnails are view only: focusing another screen opens a new editor there, which would drop
 *   the plan the designer is about to run.
 * Each thumbnail is the screen's cached shot (CanvasShot), re-shot after a hot reload. Hidden when only the screen being
 * edited is reached, or outside the canvas.
 *
 * Named apart from ./blastRadius.ts, its selection model (the screens model is @inspa/editor's usedOn.ts), so the two never clash on a case-insensitive disk.
 *
 * Plain screen names only (no file paths), in Simple and Pro alike. It reads stores/screenSrcs.tsx in slices, so it
 * renders again only when a screen's page or the screens change, never on a hover; the card around it does not.
 */
import { useMemo } from "react";
import { affectedScreens, planTargets, usedOn, type BlastTarget } from "@inspa/editor";
import { blastLabel, blastTarget, usedOnTarget } from "./blastRadius.js";
import { CanvasShot } from "./CanvasShot.js";
import { useDepth } from "./modes/index.js";
import type { EditSelection, MultiEditSelection } from "./protocol.js";
import { useScreenSrcs } from "./stores/screenSrcs.js";

interface StripProps {
  /** What the edit writes to, as `JSON.stringify(BlastTarget[])`: a string, so a new array each render costs nothing. */
  targets: string;
  /** The line under the heading. */
  note: string;
  testId: string;
  /** At most this many thumbnails; the rest are named on one line under them. Omitted: all. */
  max?: number;
}

/** A view-only strip of the screens `targets` reach (the plan's). */
function BlastStrip({ targets, note, testId, max }: StripProps) {
  const srcs = useScreenSrcs((s) => s.srcs);
  const screens = useScreenSrcs((s) => s.screens);
  const current = useScreenSrcs((s) => s.current);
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
            {/* The kept-shot box of Changes' thumbnails (changes.css), not a button: nothing to click. */}
            <div className="ip-shot-btn ip-shot-none" style={{ position: "relative", cursor: "default" }}>
              {s.shot ? <CanvasShot src={s.shot} title={s.title} /> : null}
            </div>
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

/** Used on shows this many thumbnails at most; past that, five and a `+n` tile for the rest (E09 IN-11: "six, then +n"). */
export const USED_ON_THUMBS = 6;

/** The mark on a screen this edit changes (inline until the kit gives the old shell a class for it). */
const HIT = { position: "absolute", inset: 0, borderRadius: "inherit", boxShadow: "inset 0 0 0 1.5px var(--note)", pointerEvents: "none" } as const;

/** The line under Used on: how many of its screens this edit changes (C04: "Editing the component changes all 11."). */
export function usedOnNote(n: number, m: number, simple: boolean, instance: boolean): string {
  const unit = simple ? "page" : "screen";
  if (m >= n) return `This edit changes all ${n} ${unit}s. Click one to focus it.`;
  const which = m === 1 ? `the ${unit} outlined` : `the ${m} outlined`;
  // C04: '"All Overdue" changes 3 here', and the scope that reaches the rest. Simple has no Applies to.
  const rest = instance && !simple ? ` Applies to Component changes all ${n}.` : "";
  return `This edit changes ${which}.${rest}`;
}

/**
 * The Design panel's Used on (#233 part 3; master doc › E09 Inspector IN-11, C04 select and edit): every screen the
 * selection's component is on, at every Applies to, the ones this edit changes first and outlined, so a Component
 * edit's blast radius is in view before it lands (P0-8). Hidden when the component is on one screen. Simple counts
 * pages and, when the edit reaches all of them, says "Changes N pages" (IN-11's Simple column).
 */
export function BlastRadius({ target }: { target: EditSelection | MultiEditSelection | null | undefined }) {
  // What the selection is on and what the edit writes to, as primitives: `target` is a new object on most renders.
  const used = JSON.stringify(usedOnTarget(target));
  const edit = JSON.stringify(blastTarget(target));
  const instance = !!target?.usage && target.scope === "instance";
  const simple = useDepth() === "simple";
  const srcs = useScreenSrcs((s) => s.srcs);
  const screens = useScreenSrcs((s) => s.screens);
  const current = useScreenSrcs((s) => s.current);
  const focus = useScreenSrcs((s) => s.focus);
  const on = useMemo(
    () => usedOn(screens, srcs, JSON.parse(used) as BlastTarget | null, JSON.parse(edit) as BlastTarget | null, current),
    [screens, srcs, used, edit, current],
  );
  const n = on.screens.length;
  if (n === 0) return null;
  const m = on.changes.length;
  const unit = simple ? "page" : "screen";
  const count = `${n} ${unit}s`;
  const label = simple && m >= n ? `Changes ${count}` : `Used on ${count}`;
  const shown = n > USED_ON_THUMBS ? on.screens.slice(0, USED_ON_THUMBS - 1) : on.screens;
  const rest = on.screens.slice(shown.length);
  return (
    <section className="ip-quick ip-quick-section" aria-label={label} data-testid="blast-radius" data-count={n} data-changes={m}>
      <h3>{label}</h3>
      <p className="ip-quick-meta" data-testid="blast-note">
        {usedOnNote(n, m, simple, instance)}
      </p>
      <div className="ip-shots" data-of="screen">
        {shown.map((s) => {
          const here = s.id === current;
          const changes = on.changes.includes(s.id);
          const name = `${s.title}${here ? ` (this ${unit})` : ""}${changes ? ", changes" : ""}`;
          return (
            <figure
              key={s.id}
              className="ip-shot"
              data-testid="blast-screen"
              data-screen={s.id}
              data-current={here ? "" : undefined}
              data-changes={changes ? "" : undefined}
            >
              <button
                type="button"
                // The kept-shot box of Changes' thumbnails (changes.css).
                className="ip-shot-btn ip-shot-none"
                style={{ position: "relative" }}
                aria-label={here ? name : `Focus ${name}`}
                title={here ? `The ${unit} you are editing` : `Focus ${s.title}`}
                disabled={!focus}
                onClick={() => {
                  if (!here) focus?.(s.id);
                }}
              >
                {s.shot ? <CanvasShot src={s.shot} title={s.title} /> : null}
                {changes && (
                  // E09's `.v-blast .hit`: a 1.5 px note-colour line, on a layer after the shot (which is positioned,
                  // so it would cover the button's own shadow or outline).
                  <span data-testid="blast-hit" aria-hidden="true" style={HIT} />
                )}
              </button>
              <figcaption>{s.title}</figcaption>
            </figure>
          );
        })}
        {rest.length > 0 && (
          // E09's `+6`: the rest by count, named in its caption.
          <figure className="ip-shot" data-testid="blast-more">
            <div className="ip-shot-btn ip-shot-none" style={{ position: "relative", cursor: "default" }}>
              +{rest.length}
            </div>
            <figcaption>{rest.map((s) => s.title).join(", ")}</figcaption>
          </figure>
        )}
      </div>
    </section>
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
      testId="plan-blast-radius"
      max={PLAN_BLAST_THUMBS}
    />
  );
}
