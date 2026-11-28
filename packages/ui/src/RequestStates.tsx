/**
 * Forced request states (#307), UI side: the Requests part of the Inspector's States
 * row (Loading, Request error + 500 / network, a URL filter with the page's requests
 * as suggestions) and the "Forced: …" bar on the canvas. The overlay does the
 * holding (packages/vite-plugin/src/overlay/requests.ts); this only switches it.
 */
import { InkSelect } from "./InkSelect.js";
import { useEffect, useId, useState } from "react";
import { parseRequestHold, requestHoldLabel, type RequestHold, type RequestsMessage } from "./protocol.js";

/** What the canvas frame last reported. */
export interface RequestStatus {
  hold: RequestHold | null;
  held: number;
  seen: string[];
}

export const NO_REQUESTS: RequestStatus = { hold: null, held: 0, seen: [] };

/** A validated `inspa:requests` report. */
export function requestStatusOf(msg: Pick<RequestsMessage, "hold" | "held" | "seen">): RequestStatus {
  return {
    hold: parseRequestHold(msg.hold),
    held: typeof msg.held === "number" && msg.held >= 0 ? Math.floor(msg.held) : 0,
    seen: Array.isArray(msg.seen) ? msg.seen.filter((s): s is string => typeof s === "string").slice(-20) : [],
  };
}

/** `Forced: Loading (3 requests held)`, `Forced: Request error (500)`. */
export function requestBadge(s: RequestStatus): string | null {
  if (!s.hold) return null;
  const n = s.held;
  const count = s.hold.mode === "loading" ? ` (${n} request${n === 1 ? "" : "s"} held)` : "";
  const label = s.hold.mode === "loading" ? "Loading" : requestHoldLabel(s.hold);
  return `Forced: ${label}${count}${s.hold.match ? ` · ${s.hold.match}` : ""}`;
}

export interface RequestStateRowProps {
  status: RequestStatus;
  /** The filter the next toggle uses (kept by the app so it survives the Inspector re-rendering). */
  match: string;
  onMatch: (match: string) => void;
  /** Which error Request error forces. */
  errorMode: "error" | "network";
  onErrorMode: (mode: "error" | "network") => void;
  onChange: (hold: RequestHold | null) => void;
}

/** Loading / Request error toggles for the page's requests. Needs no selection. */
export function RequestStateRow({ status, match, onMatch, errorMode, onErrorMode, onChange }: RequestStateRowProps) {
  const listId = useId();
  const [draft, setDraft] = useState(match);
  useEffect(() => setDraft(match), [match]);
  const hold = status.hold;
  const isError = hold?.mode === "error" || hold?.mode === "network";
  const withMatch = (mode: RequestHold["mode"], m: string): RequestHold => ({ mode, ...(m.trim() ? { match: m.trim() } : {}) });
  /** The filter field is applied on Enter / leaving it, so typing doesn't reload the page per key. */
  const applyMatch = () => {
    if (draft === match) return;
    onMatch(draft);
    if (hold) onChange(withMatch(hold.mode, draft));
  };
  return (
    <div className="ip-insp-states ip-insp-requests" role="group" aria-label="Requests">
      <span className="ip-insp-label">Requests</span>
      <button
        type="button"
        className="ip-insp-state"
        aria-pressed={hold?.mode === "loading"}
        title="Hold the page's requests so it stays in its loading state (reloads the page)"
        onClick={() => onChange(hold?.mode === "loading" ? null : withMatch("loading", draft))}
      >
        Loading
      </button>
      <button
        type="button"
        className="ip-insp-state"
        aria-pressed={isError}
        title="Answer the page's requests with an error (reloads the page)"
        onClick={() => onChange(isError ? null : withMatch(errorMode, draft))}
      >
        Request error
      </button>
      <InkSelect
        label="Error kind"
        items={[
          { value: "error", label: "500" },
          { value: "network", label: "Network error" },
        ]}
        value={errorMode}
        onSelect={(v) => {
          const m = v === "network" ? "network" : "error";
          onErrorMode(m);
          if (isError) onChange(withMatch(m, draft));
        }}
        testId="request-error-kind"
      />
      <input
        className="ip-insp-req-match"
        aria-label="Requests to match"
        placeholder="All same-origin requests"
        title="Only requests whose URL contains this (or matches it with *, e.g. /api/*)"
        list={listId}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={applyMatch}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            applyMatch();
          }
        }}
      />
      <datalist id={listId}>
        {status.seen.map((s) => (
          <option key={s} value={s} />
        ))}
      </datalist>
    </div>
  );
}

/** The bar on the canvas while a request state is forced. */
export function RequestStateBar({ status, onStop }: { status: RequestStatus; onStop: () => void }) {
  const text = requestBadge(status);
  if (!text) return null;
  return (
    <div className="ip-compview-bar ip-requests-bar" data-testid="request-state-bar" role="status">
      <span>{text}</span>
      <button type="button" className="ip-link-btn" onClick={onStop}>
        {status.hold?.mode === "loading" ? "Release" : "Stop"}
      </button>
    </div>
  );
}
