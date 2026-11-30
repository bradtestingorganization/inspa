/**
 * IN-5 + variant (master doc › E09 Inspector, #455): a new value for one of the component's variant props. The form asks
 * for the value's name, the existing value to start from and a few words on the look; the daemon writes the structured
 * instruction and the agent makes the edit on the component's own files, as one run in the runs queue (one History step).
 */
import { useState, type FormEvent } from "react";
import { useCommands } from "../stores.js";
import type { PropRow } from "./propsCommands.js";

/** The reason a new value's name can't be used, or null. */
export function newVariantProblem(name: string, values: readonly string[]): string | null {
  const n = name.trim();
  if (!n) return "Give the new variant a name";
  if (!/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(n)) return "Use letters, digits, - or _ (starting with a letter), up to 40 characters";
  if (values.includes(n)) return `There already is a “${n}” variant`;
  return null;
}

export function VariantForm({ component, rows, route, onDone }: { component: string; rows: readonly PropRow[]; route?: string; onDone: () => void }) {
  const { addVariant } = useCommands();
  const [prop, setProp] = useState(rows[0]!.name);
  const row = rows.find((r) => r.name === prop) ?? rows[0]!;
  const values = row.values ?? [];
  const [name, setName] = useState("");
  const [base, setBase] = useState(row.default && values.includes(row.default) ? row.default : (values[0] ?? ""));
  const [look, setLook] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!addVariant) return null;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const value = name.trim();
    const p = newVariantProblem(value, values) ?? (look.trim() ? null : "Describe how it should look");
    setProblem(p);
    if (p) return;
    setBusy(true);
    try {
      await addVariant({ component, prop: row.name, value, base, description: look.trim(), ...(route ? { route } : {}) });
      onDone();
    } catch (err) {
      setProblem(`Add variant failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="ed-insp-form" onSubmit={(e) => void submit(e)} data-testid="editor-variant-form">
      {rows.length > 1 && (
        <label className="v-f">
          <span className="k">Prop</span>
          <select aria-label="Variant prop" value={prop} onChange={(e) => setProp(e.target.value)}>
            {rows.map((r) => (
              <option key={r.name}>{r.name}</option>
            ))}
          </select>
        </label>
      )}
      <label className="v-f">
        <span className="k">Name</span>
        <input
          autoFocus
          aria-label="New variant name"
          placeholder="danger"
          spellCheck={false}
          value={name}
          disabled={busy}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label className="v-f">
        <span className="k">Start</span>
        <select aria-label="Start from" value={base} onChange={(e) => setBase(e.target.value)}>
          {values.map((v) => (
            <option key={v}>{v}</option>
          ))}
        </select>
      </label>
      <label className="v-f">
        <span className="k">Look</span>
        <input aria-label="How it looks" placeholder="Red fill, white text" value={look} disabled={busy} onChange={(e) => setLook(e.target.value)} />
      </label>
      {problem && (
        <p className="ed-insp-note" role="status" data-testid="editor-variant-problem">
          {problem}
        </p>
      )}
      <div className="v-acts ed-insp-actions">
        <button type="submit" className="ip-kit-btn ip-kit-btn--sm" disabled={busy}>
          Add variant
        </button>
        <button type="button" className="ip-kit-btn ip-kit-btn--ghost ip-kit-btn--sm" onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}
