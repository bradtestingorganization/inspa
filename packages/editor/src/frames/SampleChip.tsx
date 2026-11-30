/**
 * Sample data on a frame (Decisions > Sample data): a frame whose app returns no data shows its real empty state, and its
 * header offers "Fill with sample data"; once the app answers from made-up fixtures the header says "Sample", so
 * invented data never passes as real. The host feeds `setSampleData` from `/api/fixtures/sample`.
 */
import { useSyncExternalStore } from "react";
import type { Frame } from "../doc.js";
import { useFrameCommands } from "./facts.js";
import { registerFrameChip } from "./FrameHeader.js";

export interface SampleData {
  /** The app returned no data. */
  empty: boolean;
  /** The app is answering from `inspa/fixtures/sample.json`. */
  active: boolean;
}

let state: SampleData = { empty: false, active: false };
const listeners = new Set<() => void>();

export function setSampleData(next: Partial<SampleData>): void {
  const merged = { ...state, ...next };
  if (merged.empty === state.empty && merged.active === state.active) return;
  state = merged;
  listeners.forEach((l) => l());
}

function useSample(): SampleData {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );
}

export function SampleChip({ frame }: { frame: Frame }) {
  const s = useSample();
  const fill = useFrameCommands().fillSampleData;
  if (!frame.src) return null;
  if (s.active)
    return (
      <span className="v-chip" data-testid="frame-sample" title="This frame shows made-up data, never your real data">
        Sample
      </span>
    );
  if (s.empty && fill)
    return (
      <button type="button" className="v-chip ed-chipbtn" data-testid="frame-fill-sample" onClick={() => fill(frame.id)}>
        No data · Fill with sample data
      </button>
    );
  return null;
}

registerFrameChip({ id: "sample", order: 45, kind: "other", Chip: SampleChip });
