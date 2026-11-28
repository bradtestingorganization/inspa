/**
 * Create component from selection (#408): the name dialog. Ink's Scratch rule: by default it makes a
 * **proposal** (`POST /api/proposals`, `.inspa/proposals/<Name>.tsx`; nothing in the repo changes until
 * Promote). "Write components straight to the repo" (remembered in this browser) is the old path,
 * `POST /api/create-component` (core's `extractComponent`), one undoable step.
 */
import { useEffect, useRef, useState } from "react";
import { Dialog } from "./kit/index.js";

const PASCAL = /^[A-Z][A-Za-z0-9]*$/;

const STRAIGHT_KEY = "inspa.components.writeStraight";
/** The setting "Write components straight to the repo": off unless this browser turned it on. */
export function readWriteStraight(): boolean {
  try {
    return localStorage.getItem(STRAIGHT_KEY) === "1";
  } catch {
    return false;
  }
}
export function saveWriteStraight(on: boolean): void {
  try {
    if (on) localStorage.setItem(STRAIGHT_KEY, "1");
    else localStorage.removeItem(STRAIGHT_KEY);
  } catch {
    /* storage blocked: it lasts this dialog */
  }
}

/** Why `name` can't be used, or null. Mirrors core's checks so the dialog answers before the server does. */
export function componentNameError(name: string, taken: Iterable<string>): string | null {
  const n = name.trim();
  if (!n) return "Enter a name.";
  if (!PASCAL.test(n)) return "Use PascalCase letters and digits, starting with a capital (e.g. StatusCell).";
  for (const t of taken) if (t === n) return `A component named ${n} already exists.`;
  return null;
}

/** A PascalCase suggestion from the selection's tag or label, e.g. `td` → `TdBlock`, `Invoice row` → `InvoiceRow`. */
export function suggestComponentName(label: string, taken: Iterable<string>): string {
  const words = label.replace(/<|>/g, " ").split(/[^A-Za-z0-9]+/).filter(Boolean);
  let base = words.map((w) => w[0]!.toUpperCase() + w.slice(1)).join("").replace(/^[0-9]+/, "") || "New";
  if (base.length <= 3) base += "Block";
  const used = new Set(taken);
  let name = base;
  for (let i = 2; used.has(name); i++) name = `${base}${i}`;
  return name;
}

export interface CreateComponentProps {
  /** What is selected, e.g. `<td>`. */
  label: string;
  /** Existing component names. */
  taken: string[];
  busy?: boolean;
  /** The server's refusal, shown under the field. */
  error?: string | null;
  /** Proposals are available: the dialog proposes unless "Write components straight to the repo" is on. */
  canPropose?: boolean;
  /** `straight`: write it into the repo now (the old Create component) instead of proposing it. */
  onCreate: (name: string, straight: boolean) => void;
  onClose: () => void;
}

export function CreateComponentDialog({ label, taken, busy, error, canPropose = false, onCreate, onClose }: CreateComponentProps) {
  const [name, setName] = useState(() => suggestComponentName(label, taken));
  const [straight, setStraight] = useState(() => !canPropose || readWriteStraight());
  const propose = canPropose && !straight;
  const [touched, setTouched] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const problem = componentNameError(name, taken);
  const shown = (touched && problem) || error || null;
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (!problem && !busy) onCreate(name.trim(), !propose);
  };
  // Kit Dialog (#899): Base UI traps focus, closes on Escape / outside click and returns focus.
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={propose ? <>Propose a component from {label}</> : <>Create component from {label}</>}
      description={
        propose
          ? "Puts it in Scratch as a proposal: a sheet of its variants to name and iterate. Nothing in your repo changes until you Promote it."
          : "Moves the selection into a new file in your components folder and uses it in its place. One step: Undo puts it back."
      }
      className="ip-create-component"
      initialFocus={input}
      onSubmit={submit}
      data-testid="create-component"
    >
      <label className="ip-create-component-field">
        Name
        <input
          ref={input}
          className="ip-palette-input"
          aria-label="Component name"
          aria-invalid={shown ? true : undefined}
          value={name}
          onChange={(e) => {
            setTouched(true);
            setName(e.target.value);
          }}
          disabled={busy}
        />
      </label>
      {canPropose && (
        <label className="ip-create-component-straight">
          <input
            type="checkbox"
            checked={straight}
            disabled={busy}
            data-testid="create-component-straight"
            onChange={(e) => {
              setStraight(e.target.checked);
              saveWriteStraight(e.target.checked);
            }}
          />
          Write components straight to the repo
        </label>
      )}
      {shown && (
        <p className="ip-create-component-error" role="alert" data-testid="create-component-error">
          {shown}
        </p>
      )}
      <div className="ip-create-component-actions">
        <button type="button" className="ip-cancel" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="ip-submit" disabled={busy || !!problem}>
          {busy ? (propose ? "Proposing…" : "Creating…") : propose ? "Propose component" : "Create component"}
        </button>
      </div>
    </Dialog>
  );
}
