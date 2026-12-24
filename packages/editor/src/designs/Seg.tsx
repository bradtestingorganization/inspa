import { Seg as Choice } from "../inspector/Seg.js";

/** One choice of a few, in a row, as wide as what it is in. */
export function Seg<T extends string>({
  label,
  value,
  options,
  onPick,
  testId,
}: {
  label: string;
  /** Null: nothing is picked yet. */
  value: T | null;
  options: readonly (readonly [T, string])[];
  onPick: (v: T) => void;
  testId?: string;
}) {
  return (
    <Choice label={label} value={value} options={options.map(([id, text]) => ({ id, label: text }))} onChange={onPick} className="ds-seg" testId={testId} />
  );
}
