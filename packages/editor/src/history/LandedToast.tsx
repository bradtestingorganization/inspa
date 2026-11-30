/**
 * The landed toast (master doc › Canvas screens › C11 · A run lands, E12 SF-4): when a run lands, one toast says so,
 * with See changes, which opens History and changes on that turn. Once per landing, like the wash (RN-9).
 */
import { useEffect } from "react";
import { useViewApi } from "../stores.js";
import { newlyLanded } from "../runs/landed.js";
import type { RunsStore } from "../runs/store.js";
import { toast } from "../surfaces/toasts.js";

/** "Overdue rows louder landed": the prompt, cut to a line. */
export function landedText(prompt: string): string {
  const p = prompt.trim().replace(/\s+/g, " ");
  return `${p.length > 48 ? `${p.slice(0, 47)}…` : p || "The run"} landed`;
}

export function LandedToast({ store }: { store: RunsStore }) {
  const view = useViewApi();
  useEffect(
    () =>
      store.subscribe((s, prev) => {
        if (s.runs === prev.runs) return;
        // With History open the landing is already there, the next entry (a follow-up from the sheet, C11): no toast.
        if (view.getState().sheet === "history") return;
        for (const r of newlyLanded(s.runs, prev.runs)) {
          toast(landedText(r.prompt), {
            action: {
              label: "See changes",
              // The step it landed as may be read from the session after the landing: look it up on the click.
              run: () => view.getState().openHistory(store.getState().runs.find((x) => x.id === r.id)?.stepN ?? null),
            },
          });
        }
      }),
    [store, view],
  );
  return null;
}
