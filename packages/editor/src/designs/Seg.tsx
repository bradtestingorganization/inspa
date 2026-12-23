/** One choice of a few, in a row. */
export function Seg<T extends string>({
  label,
  value,
  options,
  onPick,
  testId,
}: {
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onPick: (v: T) => void;
  testId?: string;
}) {
  return (
    <div className="ed-seg ds-seg" role="radiogroup" aria-label={label} data-testid={testId}>
      {options.map(([v, text]) => (
        // biome-ignore lint/a11y/useSemanticElements: the editor's segments are buttons
        <button key={v} type="button" role="radio" aria-checked={v === value} onClick={() => onPick(v)}>
          {text}
        </button>
      ))}
    </div>
  );
}
