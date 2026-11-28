import { useMemo, useState } from "react";
import { combinedLabel, findConflicts, optionHunks, type UiHunk } from "./combine.js";
import type { CombinePickInfo, VariantInfo } from "./variantsApi.js";
import { headlineOf } from "./ViewMore.js";

export interface CombineSheetProps {
  /** The selected options with their board letters, in board order. */
  options: { v: VariantInfo; letter: string }[];
  /** Runs the combine; resolves when the new tile is on the board. */
  onCombine: (picks: CombinePickInfo[], note: string) => void;
  onClose: () => void;
  pending?: boolean;
  error?: string | null;
}

/**
 * **Combine** sheet (#472): each selected option's changes, grouped per file, with a checkbox per
 * change. The designer ticks what to keep from each and may add a note; changes from different
 * options that touch the same lines are flagged before running (the agent is told to merge them).
 */
export function CombineSheet({ options, onCombine, onClose, pending = false, error }: CombineSheetProps) {
  const groups = useMemo(
    () => options.map(({ v, letter }) => ({ id: v.id, letter, v, hunks: optionHunks(v) })),
    [options],
  );
  const [ticked, setTicked] = useState<Record<string, string[]>>({});
  const [note, setNote] = useState("");
  const conflicts = findConflicts(groups, ticked);
  const clashing = new Set(conflicts.flatMap((c) => c.keys));
  const used = groups.filter((g) => ticked[g.id]?.length);
  const toggle = (id: string, key: string) =>
    setTicked((t) => {
      const cur = t[id] ?? [];
      return { ...t, [id]: cur.includes(key) ? cur.filter((k) => k !== key) : [...cur, key] };
    });
  const ready = used.length >= 2 && !pending;
  const byFile = (hunks: UiHunk[]) => {
    const m = new Map<string, UiHunk[]>();
    for (const h of hunks) m.set(h.file, [...(m.get(h.file) ?? []), h]);
    return [...m];
  };

  return (
    <div className="ip-compare-backdrop" onClick={(e) => e.target === e.currentTarget && !pending && onClose()}>
      <section className="ip-compare ip-sheet ip-combine" role="dialog" aria-modal="true" aria-label="Combine options" data-testid="combine-sheet">
        <div className="ip-compare-bar">
          <strong className="ip-compare-title">Combine {options.map((o) => o.letter).join(" + ")}</strong>
          <button type="button" className="ip-compare-close" onClick={onClose} disabled={pending} aria-label="Close">
            Close
          </button>
        </div>
        <p className="ip-note">Tick what to keep from each option. One new option is built from just those changes; the others stay as they are.</p>
        {groups.map((g) => (
          <fieldset key={g.id} className="ip-sheet-steps" disabled={pending} data-testid={`combine-option-${g.id}`}>
            <legend>
              Option {g.letter}
              {g.v.summary || g.v.headline ? `: ${headlineOf(g.v.summary, g.v.headline)}` : ""}
            </legend>
            {g.hunks.length === 0 && <p className="ip-note">No changes listed for this option.</p>}
            {byFile(g.hunks).map(([file, hunks]) => (
              <div key={file} className="ip-combine-file">
                <code className="ip-combine-filename">{file}</code>
                {hunks.map((h) => {
                  const k = `${g.id}|${h.key}`;
                  return (
                    <label key={h.key} className="ip-sheet-step" data-conflict={clashing.has(k) ? "true" : undefined}>
                      <input
                        type="checkbox"
                        checked={!!ticked[g.id]?.includes(h.key)}
                        onChange={() => toggle(g.id, h.key)}
                        aria-label={`Keep ${g.letter}: ${h.label}`}
                        data-testid={`combine-hunk-${g.id}-${h.key}`}
                      />
                      <span>
                        {h.oldStart !== undefined && <span className="ip-sheet-step-n">line {h.oldStart}</span>} {h.label}
                      </span>
                    </label>
                  );
                })}
              </div>
            ))}
          </fieldset>
        ))}
        {conflicts.length > 0 && (
          <ul className="ip-combine-conflicts" role="alert" data-testid="combine-conflicts">
            {conflicts.map((c) => (
              <li key={c.keys.join(" ")}>Conflict: {c.message}.</li>
            ))}
            <li>The agent will merge them. Say in the note which one should win, or untick one.</li>
          </ul>
        )}
        <label className="ip-tile-noteslabel" htmlFor="ip-combine-note">
          Note for the combined option (optional)
        </label>
        <textarea
          id="ip-combine-note"
          className="ip-tile-notes"
          rows={2}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          disabled={pending}
          placeholder="e.g. keep B's spacing with C's colours"
        />
        {error && (
          <p className="ip-tile-error" role="alert" data-testid="combine-error">
            {error}
          </p>
        )}
        <div className="ip-tile-actions">
          <button
            type="button"
            className="ip-pick"
            disabled={!ready}
            onClick={() => onCombine(used.map((g) => ({ id: g.id, hunks: ticked[g.id]! })), note)}
            title={used.length < 2 ? "Tick changes from at least two options" : undefined}
            data-testid="combine-run"
          >
            {pending ? "Combining…" : used.length >= 2 ? `Make “${combinedLabel(used.map((g) => g.letter))}”` : "Combine"}
          </button>
        </div>
      </section>
    </div>
  );
}
