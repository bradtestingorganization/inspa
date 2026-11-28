/**
 * "Review directions first" (#188): the planned directions for "give me N options",
 * editable before anything is created. Rename a direction, tweak or delete a change,
 * add or remove a direction, then press **Create options**.
 */
import { useState } from "react";
import type { Direction } from "./variantsApi.js";

export interface PlanEditorProps {
  directions: Direction[];
  /** Why the plan is the generic fallback, when it is. */
  note?: string;
  /** At most this many directions. */
  max: number;
  onCreate: (directions: Direction[]) => void;
  onCancel: () => void;
}

/** Trim names and change lines, drop empty change lines and directions without a name. */
export function tidyDirections(directions: Direction[]): Direction[] {
  return directions
    .map((d) => ({ name: d.name.trim(), changes: d.changes.map((c) => c.trim()).filter(Boolean) }))
    .filter((d) => d.name);
}

export function PlanEditor({ directions: initial, note, max, onCreate, onCancel }: PlanEditorProps) {
  const [dirs, setDirs] = useState<Direction[]>(() => initial.map((d) => ({ name: d.name, changes: [...d.changes] })));
  const update = (i: number, fn: (d: Direction) => Direction) => setDirs((all) => all.map((d, k) => (k === i ? fn(d) : d)));
  const ready = tidyDirections(dirs);

  return (
    <section className="ip-board ip-plan" aria-label="Directions" data-testid="plan-editor">
      <p className="ip-plan-intro">
        Review the {dirs.length} directions for your options. Rename them, tweak the changes, then create them.
      </p>
      {note && (
        <p className="ip-plan-note" role="status" data-testid="plan-note">
          {note}
        </p>
      )}
      <div className="ip-board-grid">
        {dirs.map((d, i) => {
          const letter = String.fromCharCode(65 + i);
          return (
            <article key={i} className="ip-tile ip-plan-dir" data-testid={`plan-dir-${letter.toLowerCase()}`}>
              <header className="ip-tile-head">
                <strong className="ip-plan-letter">{letter}</strong>
                <input
                  className="ip-plan-name"
                  aria-label={`Name of direction ${letter}`}
                  value={d.name}
                  onChange={(e) => update(i, (x) => ({ ...x, name: e.target.value }))}
                />
                <button
                  type="button"
                  className="ip-plan-x"
                  aria-label={`Remove direction ${letter}`}
                  disabled={dirs.length <= 1}
                  onClick={() => setDirs((all) => all.filter((_, k) => k !== i))}
                >
                  ×
                </button>
              </header>
              <ul className="ip-plan-changes">
                {d.changes.map((c, j) => (
                  <li key={j}>
                    <input
                      className="ip-plan-change"
                      aria-label={`Direction ${letter} change ${j + 1}`}
                      value={c}
                      onChange={(e) =>
                        update(i, (x) => ({ ...x, changes: x.changes.map((y, k) => (k === j ? e.target.value : y)) }))
                      }
                    />
                    <button
                      type="button"
                      className="ip-plan-x"
                      aria-label={`Remove change ${j + 1} of direction ${letter}`}
                      onClick={() => update(i, (x) => ({ ...x, changes: x.changes.filter((_, k) => k !== j) }))}
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>
              <button
                type="button"
                className="ip-plan-add"
                onClick={() => update(i, (x) => ({ ...x, changes: [...x.changes, ""] }))}
              >
                + Add a change
              </button>
            </article>
          );
        })}
      </div>
      <div className="ip-plan-actions">
        <button
          type="button"
          className="ip-plan-add"
          disabled={dirs.length >= max}
          onClick={() => setDirs((all) => [...all, { name: `Option ${String.fromCharCode(65 + all.length)}`, changes: [""] }])}
        >
          + Add a direction
        </button>
        <span className="ip-plan-spacer" />
        <button type="button" className="ip-plan-cancel" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="ip-pick" disabled={ready.length === 0} onClick={() => onCreate(ready)}>
          Create {ready.length} option{ready.length === 1 ? "" : "s"}
        </button>
      </div>
    </section>
  );
}
