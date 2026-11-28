/**
 * The Sessions view (#1378): every design session of the repo as a card, opened from the session
 * name in the breadcrumb.
 *
 * A card shows the session's name, how many changes it has, the screens they touched, the design
 * check of those changes, and its **status**. The status is read by the server and never typed or
 * picked here: Draft (no handoff), In review (the handoff's PR is open), Approved (the PR is
 * approved), Shipped (the PR is merged); without `gh` the last three read "Handed off". A handed-off
 * session shows its pull request in a {@link PrStatusCard} (#1510): number, title, checks and, when
 * the session has moved on since, "Changed since handoff". Starred changes are listed with their reason.
 *
 * Each card has **Open** (put the session on the canvas: the files follow), **Rename**, **Fork**
 * (a new session from its current step, opened) and **Discard**, which asks once and then removes
 * the session's local data. This file has no status control on purpose.
 */
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ApiError, type SessionAction, type SessionActionResult, type SessionCard } from "./api.js";
import { Icon } from "./Icon.js";
import { PrStatusCard, prStatusLabel } from "./PrStatusCard.js";

/** What changed for the app around the sheet, after an action went through. */
export interface SessionsChange {
  what: "open" | "fork" | "rename" | "discard";
  /** The session the action was on. */
  id: string;
  /** The server's answer: the session on the canvas afterwards, and the files that changed on disk. */
  result: SessionActionResult;
}

export interface SessionsSheetProps {
  /** `GET /api/session/overview`. */
  load: () => Promise<SessionCard[]>;
  /** `POST /api/session/<action>`: switch (Open), rename, fork or discard, by session id. */
  act: (action: SessionAction, body: { id: string; name?: string }) => Promise<SessionActionResult>;
  onClose: () => void;
  /** An action went through (the canvas's session may be another one now). */
  onChanged?: (change: SessionsChange) => void;
  /** Drawn on a card after its changes, screens and check (#1359: the session's ticket chips). */
  cardExtra?: (card: SessionCard) => ReactNode;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "3 changes", or "No changes yet". */
export function changesLabel(n: number): string {
  return n > 0 ? plural(n, "change") : "No changes yet";
}

/** The card's design check line and whether it needs a look; null when there is nothing to check. */
export function checkLabel(check: SessionCard["check"]): { text: string; tone: "ok" | "warn"; title?: string } | null {
  if (!check) return null;
  if ("error" in check) return { text: "Design check couldn't run", tone: "warn", title: check.error };
  const total = check.findings + check.contrast;
  return total === 0 ? { text: "Design check passed", tone: "ok" } : { text: `${plural(total, "design check finding")}`, tone: "warn" };
}

/**
 * What Discard asks, once. `another`: there is another session the canvas can move to (the server
 * moves it there when the discarded session is the one on the canvas).
 */
export function discardQuestion(card: Pick<SessionCard, "name" | "changes" | "current" | "status">, another = false): string {
  const one = card.changes === 1;
  const gone = card.changes === 0 ? "It has no changes." : `Its ${plural(card.changes, "change")} ${one ? "is" : "are"} deleted and can't be brought back.`;
  const files = !card.current
    ? "Your files stay as they are."
    : another
      ? "The canvas moves to another session, and your files follow it."
      : card.changes === 0
        ? "Your files stay as they are."
        : "Your files go back to how they were when it started.";
  return `Discard “${card.name}”? ${gone} ${files}${card.status === "draft" ? "" : " The branch and pull request stay."}`;
}

type Load = { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready"; cards: SessionCard[] };

export function SessionsSheet({ load, act, onClose, onChanged, cardExtra }: SessionsSheetProps) {
  const [state, setState] = useState<Load>({ kind: "loading" });
  /** The card an action is running on. */
  const [busy, setBusy] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ id: string; message: string; files?: string[] } | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  const reload = useCallback(async () => {
    try {
      setState({ kind: "ready", cards: await load() });
    } catch (e) {
      setState({ kind: "error", message: e instanceof Error ? e.message : String(e) });
    }
  }, [load]);
  useEffect(() => {
    void reload();
  }, [reload]);
  /** A PR card's Refresh (#1510) is reading the sessions again. */
  const [refreshing, setRefreshing] = useState(false);
  const refresh = async () => {
    setRefreshing(true);
    try {
      await reload();
    } finally {
      setRefreshing(false);
    }
  };

  // Focus moves into the sheet, and back to what opened it when it closes.
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    return () => {
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  const editing = renaming !== null || confirming !== null;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || busy) return;
      // Esc first leaves a rename or a discard question, then the sheet.
      if (editing) {
        setRenaming(null);
        setConfirming(null);
      } else onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, busy, editing]);

  const run = async (what: SessionsChange["what"], card: SessionCard, name?: string) => {
    const action: SessionAction = what === "open" ? "switch" : what;
    setBusy(card.id);
    setFailed(null);
    try {
      const result = await act(action, { id: card.id, ...(name === undefined ? {} : { name }) });
      setRenaming(null);
      setConfirming(null);
      onChanged?.({ what, id: card.id, result });
      // The canvas shows another session now: back to it.
      if (what === "open" || what === "fork") onClose();
      else await reload();
    } catch (e) {
      const err = e instanceof ApiError ? e : undefined;
      setFailed({ id: card.id, message: e instanceof Error ? e.message : String(e), ...(err?.files?.length ? { files: err.files } : {}) });
    } finally {
      setBusy(null);
    }
  };

  const submitRename = (e: FormEvent, card: SessionCard) => {
    e.preventDefault();
    const name = renaming?.name.trim() ?? "";
    if (!name || name === card.name) return setRenaming(null);
    void run("rename", card, name);
  };

  const cards = state.kind === "ready" ? state.cards : [];
  return (
    <div className="ip-compare-backdrop" onClick={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <section className="ip-compare ip-sheet ip-sessions" role="dialog" aria-modal="true" aria-label="Sessions" data-testid="sessions-view">
        <div className="ip-compare-bar">
          <strong className="ip-compare-title">
            Sessions
            {state.kind === "ready" && cards.length > 0 && <span className="ip-sheet-session"> · {cards.length}</span>}
          </strong>
          <button ref={closeRef} type="button" className="ip-compare-close" onClick={onClose} disabled={!!busy} aria-label="Close">
            Close
          </button>
        </div>
        <p className="ip-note">
          Each session is a draft of its own. Its status is read from its handoff and pull request, so it is never out of date.
        </p>
        {state.kind === "loading" && (
          <p className="ip-note" role="status" data-testid="sessions-loading">
            Reading the sessions…
          </p>
        )}
        {state.kind === "error" && (
          <div className="ip-warning" role="alert" data-testid="sessions-error">
            <p>Couldn't read the sessions: {state.message}</p>
            <button type="button" className="ip-toggle" onClick={() => void reload()}>
              Try again
            </button>
          </div>
        )}
        {state.kind === "ready" && cards.length === 0 && (
          <p className="ip-note" data-testid="sessions-empty">
            No sessions yet. Your first edit starts one.
          </p>
        )}
        {cards.length > 0 && (
          <ul className="ip-session-cards" aria-label="Design sessions">
            {cards.map((card) => {
              const check = checkLabel(card.check);
              const isBusy = busy === card.id;
              const off = !!busy;
              const handedOff = card.status !== "draft";
              return (
                <li key={card.id} className="ip-session-card" data-testid={`session-card-${card.id}`} data-current={card.current || undefined} aria-label={card.name}>
                  <div className="ip-session-head">
                    {renaming?.id === card.id ? (
                      <form className="ip-session-rename" onSubmit={(e) => submitRename(e, card)}>
                        <input
                          type="text"
                          className="ip-input"
                          aria-label="Session name"
                          value={renaming.name}
                          maxLength={120}
                          autoFocus
                          disabled={off}
                          onChange={(e) => setRenaming({ id: card.id, name: e.target.value })}
                        />
                        <button type="submit" className="ip-toggle" disabled={off || !renaming.name.trim()}>
                          {isBusy ? "Saving…" : "Save name"}
                        </button>
                        <button type="button" className="ip-link-btn" disabled={off} onClick={() => setRenaming(null)}>
                          Cancel
                        </button>
                      </form>
                    ) : (
                      <strong className="ip-session-name" data-testid="session-card-name">
                        {card.name}
                      </strong>
                    )}
                    {card.current && (
                      <span className="ip-session-tag" data-testid="session-on-canvas">
                        On the canvas
                      </span>
                    )}
                    {/* Read-only: the server derives it from the handoff and the PR. There is no control to set it. */}
                    <span className="ip-session-status" data-status={card.status} data-testid="session-status">
                      {card.status === "shipped" && <Icon name="tick" />}
                      {prStatusLabel(card)}
                    </span>
                  </div>
                  <p className="ip-session-meta">
                    <span data-testid="session-changes">{changesLabel(card.changes)}</span>
                    {card.screens.length > 0 && (
                      <span data-testid="session-screens" title={card.screens.join(", ")}>
                        {plural(card.screens.length, "screen")}:{" "}
                        {card.screens.slice(0, 3).map((r) => (
                          <code key={r} className="ip-history-chip">
                            {r}
                          </code>
                        ))}
                        {card.screens.length > 3 && ` +${card.screens.length - 3} more`}
                      </span>
                    )}
                    {check && (
                      <span className="ip-session-check" data-tone={check.tone} data-testid="session-check" title={check.title}>
                        <Icon name={check.tone === "ok" ? "ok" : "warn"} />
                        {check.text}
                      </span>
                    )}
                    {cardExtra?.(card)}
                  </p>
                  {/* #1510: the same card as the Hand off sheet. Refresh reads every session again. */}
                  {handedOff && <PrStatusCard info={card} hideState onRefresh={() => void refresh()} refreshing={refreshing} />}
                  {card.starred.length > 0 && (
                    <ul className="ip-session-stars" aria-label="Starred changes" data-testid="session-stars">
                      {card.starred.map((s) => (
                        <li key={s.n}>
                          <Icon name="star" />
                          <span>
                            <span className="ip-session-star-title">{s.title}</span>
                            <span className="ip-session-star-reason">{s.reason}</span>
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {!card.openable && (
                    <p className="ip-note" data-testid="session-not-openable">
                      Started from an earlier commit, so it can't be opened on these files.
                    </p>
                  )}
                  {confirming === card.id ? (
                    <div className="ip-session-confirm" role="alertdialog" aria-label="Discard this session" data-testid="session-discard-confirm">
                      <p>{discardQuestion(card, cards.some((x) => x.id !== card.id && x.openable))}</p>
                      <div className="ip-session-actions">
                        <button type="button" className="ip-toggle" data-testid="session-discard-yes" disabled={off} autoFocus onClick={() => void run("discard", card)}>
                          {isBusy ? "Discarding…" : "Discard session"}
                        </button>
                        <button type="button" className="ip-link-btn" disabled={off} onClick={() => setConfirming(null)}>
                          Keep session
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="ip-session-actions">
                      <button
                        type="button"
                        className="ip-toggle"
                        data-testid="session-open"
                        disabled={off || card.current || !card.openable}
                        title={card.current ? "This session is on the canvas" : "Put this session on the canvas: your files follow it"}
                        onClick={() => void run("open", card)}
                      >
                        {isBusy && !renaming ? "Working…" : "Open"}
                      </button>
                      <button
                        type="button"
                        className="ip-link-btn"
                        data-testid="session-rename"
                        disabled={off}
                        onClick={() => {
                          setConfirming(null);
                          setRenaming({ id: card.id, name: card.name });
                        }}
                      >
                        Rename
                      </button>
                      <button
                        type="button"
                        className="ip-link-btn"
                        data-testid="session-fork"
                        disabled={off || !card.openable}
                        title="Start a new session from this one's current step and open it; this one is kept"
                        onClick={() => void run("fork", card)}
                      >
                        Fork
                      </button>
                      <button
                        type="button"
                        className="ip-link-btn"
                        data-testid="session-discard"
                        disabled={off}
                        onClick={() => {
                          setRenaming(null);
                          setConfirming(card.id);
                        }}
                      >
                        Discard
                      </button>
                    </div>
                  )}
                  {failed?.id === card.id && (
                    <div className="ip-warning" role="alert" data-testid="session-card-error">
                      <p>{failed.message}</p>
                      {failed.files && (
                        <ul>
                          {failed.files.map((f) => (
                            <li key={f}>
                              <code>{f}</code>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
