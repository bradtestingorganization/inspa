/** One choice from a list, as a field: its name, the choice, and an arrow. */
import { OWN, type Choice } from "./motionModel.js";

export function Pick<T extends string>({
  label,
  name = label,
  value,
  choices,
  testId,
  other = "Its own",
  disabled,
  onPick,
}: {
  label: string;
  name?: string;
  value: string;
  choices: ReadonlyArray<Choice<T>>;
  testId: string;
  /** What it says when the value is none of the choices (`OWN`). */
  other?: string;
  disabled?: boolean;
  onPick: (next: T) => void;
}) {
  return (
    <label className="v-f ed-motion-pick">
      <span className="k">{label}</span>
      <select
        className="val"
        aria-label={name}
        data-testid={testId}
        value={value}
        disabled={disabled}
        onChange={(e) => {
          // A list that keeps the focus keeps Undo's keys too.
          e.currentTarget.blur();
          onPick(e.currentTarget.value as T);
        }}
      >
        {value === OWN && <option value={OWN}>{other}</option>}
        {choices.map((c) => (
          <option key={c.id} value={c.id}>
            {c.label}
          </option>
        ))}
      </select>
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M4 6l4 4 4-4" />
      </svg>
    </label>
  );
}
