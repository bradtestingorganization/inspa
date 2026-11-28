/**
 * Concise first, technical on demand (#334): a result shows a one-line headline, and
 * "View more" reveals the change list, files, diffs and design-system findings.
 * Collapsed by default; opening or closing one is remembered for the browser session.
 */
import { useState, type ReactNode } from "react";

/** Longest headline, in characters (core's `MAX_HEADLINE`). */
export const MAX_HEADLINE = 90;
const KEY = "inspa:view-more";

/**
 * The line to show first: the agent's `headline` when it gave one, else the first
 * sentence of `summary`, cut to `max` characters at a word boundary.
 */
export function headlineOf(summary: string | undefined, headline?: string, max = MAX_HEADLINE): string {
  const text = (headline?.trim() || summary?.trim() || "").split(/\r?\n/).find((l) => l.trim()) ?? "";
  const m = /^(.+?[.!?])(?=\s+[A-Z(]|$)/.exec(text.trim());
  let s = (m ? m[1]! : text).trim().replace(/[.]$/, "").replace(/\s+/g, " ");
  if (s.length > max) {
    const cut = s.slice(0, max - 1);
    const sp = cut.lastIndexOf(" ");
    s = `${(sp > max / 2 ? cut.slice(0, sp) : cut).replace(/[\s,;:–-]+$/, "")}…`;
  }
  return s;
}

/** Whether "View more" starts open in this browser session. */
export function viewMoreOpen(): boolean {
  try {
    return sessionStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

function remember(open: boolean): void {
  try {
    sessionStorage.setItem(KEY, open ? "1" : "0");
  } catch {
    // private mode / blocked storage: the toggle still works, it just isn't remembered
  }
}

/** A "View more" disclosure (a native `<details>`, so it works with the keyboard and screen readers). */
export function ViewMore({ children, testId, className }: { children: ReactNode; testId?: string; className?: string }) {
  const [open, setOpen] = useState(viewMoreOpen);
  return (
    <details
      className={`ip-viewmore${className ? ` ${className}` : ""}`}
      open={open}
      data-testid={testId}
      onToggle={(e) => {
        const next = (e.currentTarget as HTMLDetailsElement).open;
        if (next !== open) {
          setOpen(next);
          remember(next);
        }
      }}
    >
      <summary className="ip-viewmore-toggle">{open ? "View less" : "View more"}</summary>
      <div className="ip-viewmore-body">{children}</div>
    </details>
  );
}

/** The fullscreen's "View more" state (#334), shared with the tiles through the session. */
export function useViewMore(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(viewMoreOpen);
  return [
    open,
    (next) => {
      setOpen(next);
      remember(next);
    },
  ];
}
