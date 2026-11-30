/** "Pin this state" (FR-10): the dialog over the canvas while the host asks the app what is open, then for a name. */
import { useEffect, useRef, useState } from "react";
import { useDoc, useView } from "../stores.js";
import { useFrameCommands } from "./facts.js";

export function PinDialog() {
  const pin = useDoc((s) => s.pin);
  const commands = useFrameCommands();
  const [name, setName] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const ready = pin?.status === "ready";
  useEffect(() => {
    if (ready) {
      setName(pin!.name);
      input.current?.focus();
      input.current?.select();
    }
    // The offered name arrives once, when the capture is ready.
  }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!pin) return null;
  const submit = () => name.trim() && commands.pinConfirm?.(name.trim());
  return (
    <form
      className="ed-pop ed-pin-dialog"
      role="dialog"
      aria-label="Pin this state"
      data-testid="editor-pin-dialog"
      onSubmit={(e) => (e.preventDefault(), submit())}
      onKeyDown={(e) => e.key === "Escape" && commands.pinCancel?.()}
    >
      <span className="ed-empty-t">Pin this state</span>
      {pin.status === "capturing" && <span>Asking the app what is open…</span>}
      {pin.status === "failed" && <span role="alert">{pin.reason}</span>}
      {ready && <input ref={input} className="ip-kit-input" aria-label="Name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />}
      <div className="ed-empty-a">
        <button type="button" className="ip-kit-btn ip-kit-btn--ghost ip-kit-btn--sm" onClick={() => commands.pinCancel?.()}>
          Cancel
        </button>
        {pin.status !== "failed" && (
          <button type="submit" className="ip-kit-btn ip-kit-btn--primary ip-kit-btn--sm" disabled={!ready || !name.trim()}>
            Pin
          </button>
        )}
      </div>
    </form>
  );
}

/** ⌘⇧S pins the selected frame's current state (FR-10). */
export function usePinKey() {
  const selected = useView((s) => s.selected);
  const commands = useFrameCommands();
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || !e.shiftKey || e.key.toLowerCase() !== "s" || e.defaultPrevented) return;
      const id = selected;
      if (!id || !commands.pinState) return;
      e.preventDefault();
      commands.pinState(id);
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [selected, commands]);
}
