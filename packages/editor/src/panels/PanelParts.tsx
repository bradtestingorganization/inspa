/**
 * The parts the Library, Checks and Comments panels share (master doc › E08 Panels, PN-2: header, search, filters, a
 * list that scrolls, and a designed empty, loading and error state): `useLoad` asks the host for a panel's data and
 * says loading, error (with the reason, and Try again) or ready; `PanelSearch` is the 30 px search field.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { SearchGlyph } from "./icons.js";

export type Load<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; data: T } | { status: "none" };

/**
 * Runs `load` on mount and whenever `reload` is called. `none` when the host has no command for it. `set` replaces
 * the data (a write that answers with the new data).
 */
export function useLoad<T>(load: (() => Promise<T>) | undefined): { state: Load<T>; reload: () => void; set: (data: T) => void } {
  const [state, setState] = useState<Load<T>>(load ? { status: "loading" } : { status: "none" });
  const [n, setN] = useState(0);
  const fn = useRef(load);
  fn.current = load;
  useEffect(() => {
    const f = fn.current;
    if (!f) return setState({ status: "none" });
    let live = true;
    setState((s) => (s.status === "ready" ? s : { status: "loading" }));
    f().then(
      (data) => live && setState({ status: "ready", data }),
      (e: unknown) => live && setState({ status: "error", message: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      live = false;
    };
  }, [n, !!load]);
  const reload = useCallback(() => setN((x) => x + 1), []);
  const set = useCallback((data: T) => setState({ status: "ready", data }), []);
  return { state, reload, set };
}

const SKELETON = ["58%", "44%", "66%", "50%", "40%"];

/** The loading state: skeleton rows, shown only after 300 ms (the kit's). */
export function Skeleton({ label, thumb = true }: { label: string; thumb?: boolean }) {
  return (
    <div className="v-list" role="status" aria-busy="true" aria-label={label} data-testid="panel-loading">
      {SKELETON.map((w, i) => (
        <div key={i} className="v-li v-li--skel" aria-hidden="true">
          {thumb && <span className="v-thumb" />}
          <span className="v-skel" style={{ ["--v-w" as string]: w }} />
          <span className="v-skel" />
        </div>
      ))}
    </div>
  );
}

/** The error state: why, and Try again. */
export function PanelError({ title, message, onRetry }: { title: string; message: string; onRetry: () => void }) {
  return (
    <div className="v-list">
      <div className="v-pstate v-pstate--err" role="alert" data-testid="panel-error">
        <b>{title}</b>
        <code>{message}</code>
        <button type="button" className="v-tb v-tb--fill" onClick={onRetry}>
          Try again
        </button>
      </div>
    </div>
  );
}

/** A designed empty or unavailable state: what is true, a line, and optionally one action. */
export function PanelState({ title, body, testid, children }: { title: string; body?: string; testid?: string; children?: ReactNode }) {
  return (
    <div className="v-list">
      <div className="v-pstate" data-testid={testid}>
        <b>{title}</b>
        {body && <span>{body}</span>}
        {children}
      </div>
    </div>
  );
}

export function PanelSearch({
  value,
  onChange,
  label,
  testid,
  onDown,
}: {
  value: string;
  onChange: (v: string) => void;
  label: string;
  testid: string;
  onDown?: () => void;
}) {
  return (
    <label className="v-search">
      <SearchGlyph />
      <input
        type="text"
        value={value}
        placeholder={label}
        aria-label={label}
        autoComplete="off"
        spellCheck={false}
        data-testid={testid}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && value) {
            e.preventDefault();
            onChange("");
          } else if (e.key === "ArrowDown" && onDown) {
            e.preventDefault();
            onDown();
          }
        }}
      />
    </label>
  );
}

/** A frame's hit marked in a row: the query's matches in a <mark>. */
export function Marked({ text, query }: { text: string; query: string }) {
  const q = query.trim().toLowerCase();
  if (!q) return <>{text}</>;
  const lower = text.toLowerCase();
  const out: ReactNode[] = [];
  let at = 0;
  for (let i = lower.indexOf(q), k = 0; i !== -1; i = lower.indexOf(q, i + q.length), k++) {
    if (i > at) out.push(text.slice(at, i));
    out.push(<mark key={k}>{text.slice(i, i + q.length)}</mark>);
    at = i + q.length;
  }
  out.push(text.slice(at));
  return <>{out}</>;
}
