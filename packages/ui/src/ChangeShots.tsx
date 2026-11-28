/**
 * Before and after on a change (#1369): two small thumbnails in the change's row in Changes, the
 * selected element before the change and after it (the screen when the change had no element).
 * While the after shot is being taken its slot is a skeleton. Clicking either opens Visual
 * compare on that change. Without a screenshot browser the row says why and how to fix it, once
 * (`sayWhy`: the newest change's row only).
 *
 * The shots come from `GET /api/session/shots?wait=0` (core's `session/shots.ts`); App passes
 * each row its step.
 */
import type { ShotConditions, StepShots } from "./api.js";

export interface ChangeShotsProps {
  /** The change's number. */
  n: number;
  /** Its shots; undefined when the server has none for it. */
  shots: StepShots | undefined;
  /** Say why there are no shots (and the fix) here; only one row does. */
  sayWhy?: boolean;
  /** How to get a screenshot browser, from the server. */
  fix?: string;
  /** Open Visual compare on this change. */
  onOpen: () => void;
}

/** The picture of one side: the element close-up when there is one, else the screen. */
export function thumbOf(side: StepShots["before"]): { src: string; of: "element" | "screen" } | null {
  if (side?.element) return { src: side.element, of: "element" };
  if (side?.page) return { src: side.page, of: "screen" };
  return null;
}

/** `1280 × 800 · dark theme · /invoices?state=empty`: what both sides were shot in. */
export function conditionsText(c: ShotConditions | undefined): string {
  if (!c) return "";
  return [`${c.width} × ${c.height}`, c.theme ? `${c.theme} theme` : "the app's own theme", ...(c.route ? [c.route] : [])].join(" · ");
}

/**
 * A reason that means there is no screenshot browser to be had (so the fix applies). One that is
 * still being looked for or downloaded needs no fix: the next change will have its shots.
 */
const noBrowser = (reason: string) => /^no screenshot browser/.test(reason);

export function ChangeShots({ n, shots, sayWhy = false, fix, onOpen }: ChangeShotsProps) {
  if (!shots) return null;
  const before = thumbOf(shots.before);
  const after = thumbOf(shots.after);
  const pending = !!shots.pending && !after;
  if (!before && !after && !pending) {
    const reason = shots.before?.skipped ?? shots.after?.skipped;
    if (!sayWhy || !reason) return null;
    return (
      <p className="ip-shots-why" role="note" data-testid={`change-shots-why-${n}`}>
        No before and after: {reason}.{fix && noBrowser(reason) ? ` ${fix}` : ""}
      </p>
    );
  }
  const slot = (side: "before" | "after", thumb: typeof before, why: string | undefined) => {
    const label = side === "before" ? "Before" : "After";
    return (
      <figure className="ip-shot" data-side={side}>
        {thumb ? (
          <button
            type="button"
            className="ip-shot-btn"
            onClick={onOpen}
            title={`Compare before and after of change ${n}`}
            aria-label={`${label} of change ${n}: compare before and after`}
            data-testid={`change-shot-${side}-${n}`}
          >
            <img src={thumb.src} alt="" loading="lazy" draggable={false} />
          </button>
        ) : side === "after" && pending ? (
          <span className="ip-shot-skeleton" role="img" aria-label={`Taking the after shot of change ${n}`} data-testid={`change-shot-pending-${n}`} />
        ) : (
          <span className="ip-shot-none" title={why ?? "No shot"} data-testid={`change-shot-none-${side}-${n}`}>
            None
          </span>
        )}
        <figcaption>{label}</figcaption>
      </figure>
    );
  };
  return (
    <div className="ip-shots" data-testid={`change-shots-${n}`} data-of={(after ?? before)?.of}>
      {slot("before", before, shots.before?.skipped)}
      {slot("after", after, shots.after?.skipped)}
    </div>
  );
}
