/**
 * Upload a file on Home (C02 "Add context"): a drop zone you can also click, the kinds it takes in small type, and a list
 * with one row per file: uploading, added to context, or the error with a Retry. Several files go in one after another.
 * Dropping files anywhere over Home highlights the zone (`over`, set by AddContext) and lands them here too.
 */
import { useCallback, useRef, useState } from "react";

/** The most a file may be (the server's `MAX_CONTEXT_FILE_BYTES`). */
export const MAX_FILE_MB = 10;

export type FileState = "uploading" | "done" | "error";
export interface FileRow {
  id: number;
  file: File;
  state: FileState;
  error?: string;
}

/** `1.2 MB`, `340 KB`: file sizes as people read them. */
export function sizeLabel(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

const toBase64 = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const data = String(reader.result ?? "");
      resolve(data.slice(data.indexOf(",") + 1));
    };
    reader.onerror = () => reject(new Error("That file couldn't be read"));
    reader.readAsDataURL(file);
  });

let seq = 0;

/** Files in, rows out: `add(files)` starts each upload in turn; `retry(id)` sends a failed one again. */
export function useFileUploads(send: (name: string, contentBase64: string) => Promise<void>) {
  const [rows, setRows] = useState<FileRow[]>([]);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const patch = (id: number, p: Partial<FileRow>) => setRows((r) => r.map((x) => (x.id === id ? { ...x, ...p } : x)));
  const run = useCallback(
    (row: FileRow) => {
      queue.current = queue.current.then(async () => {
        patch(row.id, { state: "uploading" });
        if (row.file.size > MAX_FILE_MB * 1024 * 1024) return patch(row.id, { state: "error", error: `Too big: the most is ${MAX_FILE_MB} MB` });
        try {
          await send(row.file.name, await toBase64(row.file));
          patch(row.id, { state: "done" });
        } catch (e) {
          patch(row.id, { state: "error", error: e instanceof Error ? e.message : "That couldn't be saved" });
        }
      });
    },
    [send],
  );
  const add = useCallback(
    (files: readonly File[]) => {
      const made = files.map((file): FileRow => ({ id: ++seq, file, state: "uploading" }));
      setRows((r) => [...made, ...r].slice(0, 8));
      made.forEach(run);
    },
    [run],
  );
  const retry = (id: number) => {
    const row = rows.find((r) => r.id === id);
    if (row) run(row);
  };
  const clear = () => setRows((r) => r.filter((x) => x.state === "uploading"));
  return { rows, add, retry, clear };
}

export function FileDrop({
  over,
  disabled,
  rows,
  onFiles,
  onRetry,
  onClear,
}: {
  over: boolean;
  disabled: boolean;
  rows: readonly FileRow[];
  onFiles: (files: File[]) => void;
  onRetry: (id: number) => void;
  onClear: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const busy = rows.some((r) => r.state === "uploading");
  return (
    <div className="ed-fd" data-testid="editor-home-filedrop">
      <button
        type="button"
        className="ed-fd-zone ed-press"
        data-over={over ? "" : undefined}
        disabled={disabled}
        onClick={() => input.current?.click()}
        aria-describedby="ed-fd-types"
        data-testid="editor-home-file-zone"
      >
        <svg
          viewBox="0 0 16 16"
          width="16"
          height="16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M8 10.5v-8M4.8 5.4L8 2.2l3.2 3.2M2.5 10v2.5a1 1 0 001 1h9a1 1 0 001-1V10" />
        </svg>
        <span className="ed-fd-t">{over ? "Drop to add to context" : "Drop files here, or browse"}</span>
        <span className="ed-fd-d" id="ed-fd-types">
          Images, PDF, docs, zip, HAR, Figma exports · up to {MAX_FILE_MB} MB each
        </span>
      </button>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        aria-label="Files to add"
        data-testid="editor-home-file-input"
        onChange={(e) => {
          if (e.target.files?.length) onFiles([...e.target.files]);
          e.target.value = "";
        }}
      />
      {rows.length > 0 && (
        <ul className="ed-fd-rows" aria-live="polite">
          {rows.map((r) => (
            <li key={r.id} className="ed-fd-row" data-state={r.state} data-testid="editor-home-file-row">
              <span className="ed-fd-n">{r.file.name}</span>
              <span className="ed-fd-s ed-mono">{sizeLabel(r.file.size)}</span>
              {r.state === "uploading" && (
                <span className="ed-fd-st" role="status">
                  Adding…
                </span>
              )}
              {r.state === "done" && <span className="ed-fd-st ed-fd-ok">Added to context</span>}
              {r.state === "error" && (
                <>
                  <span className="ed-fd-st ed-fd-err" role="alert">
                    {r.error}
                  </span>
                  <button type="button" className="ed-home-chip ed-press" onClick={() => onRetry(r.id)} data-testid="editor-home-file-retry">
                    Retry
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {rows.length > 0 && !busy && (
        <button type="button" className="ed-home-chip ed-press ed-fd-clear" onClick={onClear}>
          Clear list
        </button>
      )}
    </div>
  );
}
