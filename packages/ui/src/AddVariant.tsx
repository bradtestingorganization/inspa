/**
 * Add variant (#455), in the Library: a small form (the new value's name, the existing
 * variant to start from, a short description of the look) that runs one structured agent
 * edit on the component's own files, and a strip of live renders of every value of that
 * prop once the new one is in, so it is seen next to the others.
 */
import { type FormEvent, useState } from "react";
import type { CatalogDetail } from "./components.js";
import { type LibraryProps, libraryUrl, newVariantProblem, type VariantControl } from "./library.js";

/** What the Library hands the app (the edit runs through the app's usual edit path). */
export interface AddVariantInput {
  prop: string;
  value: string;
  base: string;
  description: string;
}

/** The app's answer: the component as the catalog reads it after the edit, or why it failed. */
export type AddVariantOutcome = { ok: true; detail: CatalogDetail } | { ok: false; message: string };

export function AddVariantForm({
  component,
  control,
  onAdd,
  onDone,
  onCancel,
}: {
  component: string;
  control: VariantControl;
  onAdd: (req: AddVariantInput) => Promise<AddVariantOutcome>;
  onDone: (detail: CatalogDetail, value: string) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState("");
  const [base, setBase] = useState(control.default !== undefined && control.values.includes(control.default) ? control.default : control.values[0] ?? "");
  const [look, setLook] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const value = name.trim();
    const p = newVariantProblem(value, control.values) ?? (look.trim() ? null : "Describe how it should look");
    setProblem(p);
    if (p) return;
    setBusy(true);
    try {
      const r = await onAdd({ prop: control.name, value, base, description: look.trim() });
      if (r.ok) onDone(r.detail, value);
      else setProblem(`Add variant failed: ${r.message}`);
    } catch (err) {
      setProblem(`Add variant failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="ip-lib-addvar" aria-label={`Add ${control.name} variant`} onSubmit={(e) => void submit(e)}>
      <label className="ip-lib-addvar-field">
        <span>Name</span>
        <input type="text" value={name} placeholder="ghost" autoFocus disabled={busy} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="ip-lib-addvar-field">
        <span>Start from</span>
        <select value={base} disabled={busy} onChange={(e) => setBase(e.target.value)}>
          {control.values.map((v) => (
            <option key={v} value={v}>
              {v}
            </option>
          ))}
        </select>
      </label>
      <label className="ip-lib-addvar-field">
        <span>Look</span>
        <textarea
          rows={2}
          value={look}
          placeholder="Transparent background, accent text, no border"
          disabled={busy}
          onChange={(e) => setLook(e.target.value)}
        />
      </label>
      {problem && (
        <p className="ip-tokens-note ip-tokens-note--error" role="alert">
          {problem}
        </p>
      )}
      {busy && (
        <p className="ip-tokens-note" role="status">
          The agent is adding {`${control.name}="${name.trim()}"`} to {`<${component}>`}…
        </p>
      )}
      <div className="ip-lib-addvar-actions">
        <button type="submit" className="ip-submit" disabled={busy}>
          {busy ? "Adding…" : "Add variant"}
        </button>
        <button type="button" className="ip-toggle" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** Every value of `control` rendered live side by side; `added` is marked as new. */
export function VariantStrip({
  appUrl,
  detail,
  control,
  props,
  added,
}: {
  appUrl: string | null;
  detail: CatalogDetail;
  control: VariantControl;
  props: LibraryProps;
  added: string;
}) {
  return (
    <ul className="ip-lib-strip" data-testid="library-variant-strip" aria-label={`${control.name} variants`}>
      {control.values.map((v) => {
        const url = libraryUrl(appUrl, detail, { ...props, [control.name]: v }, null);
        return (
          <li key={v} className="ip-lib-strip-item" data-new={v === added ? "" : undefined}>
            {url ? (
              <iframe className="ip-lib-thumb" src={url} title={`${detail.name} ${control.name}=${v}`} tabIndex={-1} sandbox="allow-scripts allow-same-origin" />
            ) : (
              <span className="ip-lib-thumb ip-lib-thumb--empty" aria-hidden="true" />
            )}
            <span className="ip-lib-card-name">
              {v}
              {v === added && <span className="ip-lib-strip-new"> new</span>}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
