/**
 * Context in the composer (Decisions > Context, C02): what is saved in the project's inspa/context/ shows as one chip
 * ("Context · 3") that names the files every run can read, and the + menu adds a file to it. The chip says nothing
 * until there is context.
 */
import { useCallback, useEffect, useState, type ReactElement } from "react";
import { useCommands, useSession, type ContextItem } from "../stores.js";

const CHANGED = "inspa:context-changed";

/** Read a picked file and save it as project context; the chips refresh. Resolves to what `add` gave back. */
export function addContextFile<R>(add: (input: { kind: "file"; name: string; contentBase64: string }) => Promise<R>, file: File): Promise<R> {
  return new Promise<R>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Couldn't read that file"));
    reader.onload = () => {
      const data = String(reader.result ?? "");
      add({ kind: "file", name: file.name, contentBase64: data.slice(data.indexOf(",") + 1) }).then((r) => {
        window.dispatchEvent(new Event(CHANGED));
        resolve(r);
      }, reject);
    };
    reader.readAsDataURL(file);
  });
}

/** `onCount`: how many items the chip stands for (0 when it is not shown), so the composer can shorten its placeholder (#1793). */
export function ContextChips({ onCount }: { onCount?: (n: number) => void } = {}) {
  const { listContext } = useCommands();
  const [items, setItems] = useState<ContextItem[]>([]);
  useEffect(() => onCount?.(items.length), [items.length, onCount]);
  const load = useCallback(() => void listContext?.().then(setItems, () => setItems([])), [listContext]);
  useEffect(() => {
    load();
    window.addEventListener(CHANGED, load);
    return () => window.removeEventListener(CHANGED, load);
  }, [load]);
  if (!items.length) return null;
  return (
    <span className="v-chip2" data-testid="composer-context" title={`Every run can read: ${items.map((i) => i.title).join(", ")}`}>
      Context · {items.length}
    </span>
  );
}

/** The + menu's row: pick a file, save it as context. Returns the hidden input to mount and the action to run. */
export function useContextPicker(): { input: ReactElement | null; pick: (() => void) | null } {
  const { addContext } = useCommands();
  const project = useSession((s) => s.project);
  const [el, setEl] = useState<HTMLInputElement | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!addContext) return { input: null, pick: null };
  return {
    pick: () => el?.click(),
    input: (
      <>
        <input
          ref={setEl}
          type="file"
          hidden
          aria-label="Add a file as project context"
          data-testid="composer-context-file"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f)
              addContextFile((i) => addContext(project ?? "", i), f).then(
                () => setError(null),
                (err) => setError(err instanceof Error ? err.message : "Couldn't add it"),
              );
          }}
        />
        {error ? (
          <span className="v-chip2" role="alert">
            {error}
          </span>
        ) : null}
      </>
    ),
  };
}
