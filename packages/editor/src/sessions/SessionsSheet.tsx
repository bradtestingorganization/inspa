/**
 * Sessions (E12 SF-10, #1378): every design session of the repo as a card, opened from the session chip's menu.
 * A card shows the name, its changes, the screens they touched, the design check and the status the daemon read
 * (never typed here). Open puts the session on the canvas, Rename, Fork (a new session from its step) and Discard,
 * which asks once.
 */
import { useCallback, useEffect, useState } from "react";
import { toast } from "../surfaces/toasts.js";
import { useCommands, useViewApi } from "../stores.js";
import type { SessionCardView } from "../stores.js";
import { Sheet } from "../sheets/Sheet.js";
import "./sessions.css";

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

function checkText(c: SessionCardView["check"]): { text: string; warn: boolean } | null {
  if (!c) return null;
  if ("error" in c) return { text: "Design check couldn't run", warn: true };
  const n = c.findings + c.contrast;
  return n === 0 ? { text: "Design check passed", warn: false } : { text: plural(n, "design check finding"), warn: true };
}

type Load = { s: "loading" } | { s: "failed"; why: string } | { s: "ready"; cards: SessionCardView[] };

export function SessionsSheet({ onClose, closing }: { onClose: () => void; closing: boolean }) {
  const c = useCommands();
  const view = useViewApi();
  const [load, setLoad] = useState<Load>({ s: "loading" });
  const [busy, setBusy] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [discarding, setDiscarding] = useState<string | null>(null);

  const reload = useCallback(
    () =>
      c.sessionCards?.().then(
        (cards) => setLoad({ s: "ready", cards }),
        (e) => setLoad({ s: "failed", why: e instanceof Error ? e.message : "Couldn't read the sessions" }),
      ),
    [c],
  );
  useEffect(() => void reload(), []);

  const act = async (action: "switch" | "rename" | "fork" | "discard", card: SessionCardView, name?: string) => {
    setBusy(card.id);
    try {
      await c.sessionAct?.(action, card.id, name);
      if (action === "switch" || action === "fork") {
        view.getState().open(null);
        toast(action === "fork" ? "Forked the session" : "Switched session");
        onClose();
        return;
      }
      setRenaming(null);
      setDiscarding(null);
      await reload();
    } catch (e) {
      toast(e instanceof Error && e.message ? e.message : "That didn't work");
    } finally {
      setBusy(null);
    }
  };

  const cards = load.s === "ready" ? load.cards : [];
  return (
    <Sheet size="md" title="Sessions" subtitle="Every design session of this project" onClose={onClose} closing={closing} testId="sessions-sheet">
      {load.s !== "ready" ? (
        <p className="ed-empty" role={load.s === "failed" ? "alert" : undefined}>
          {load.s === "loading" ? "Reading the sessions…" : load.why}
        </p>
      ) : cards.length === 0 ? (
        <p className="ed-empty">No sessions yet.</p>
      ) : (
        <ul className="ed-ss" data-testid="sessions-list">
          {cards.map((card) => {
            const check = checkText(card.check);
            return (
              <li key={card.id} className="ed-ss-card" data-current={card.current ? "" : undefined} data-testid="session-card">
                <div className="ed-row">
                  {renaming?.id === card.id ? (
                    <form
                      className="ed-row ed-grow"
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (renaming.name.trim()) void act("rename", card, renaming.name.trim());
                      }}
                    >
                      <input
                        className="ed-ss-in"
                        value={renaming.name}
                        autoFocus
                        data-keeps-esc
                        aria-label="Session name"
                        onChange={(e) => setRenaming({ id: card.id, name: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") {
                            e.stopPropagation();
                            setRenaming(null);
                          }
                        }}
                      />
                      <button type="submit" className="ip-kit-btn ip-kit-btn--sm">
                        Save
                      </button>
                    </form>
                  ) : (
                    <span className="ed-t ed-mono ed-grow">{card.name}</span>
                  )}
                  <span className="ed-small" data-testid="session-status">
                    {card.current ? "On the canvas · " : ""}
                    {card.label}
                    {card.pr ? ` · #${card.pr.number}` : ""}
                  </span>
                </div>
                <div className="ed-small">
                  {card.changes > 0 ? plural(card.changes, "change") : "No changes yet"}
                  {card.screens.length ? ` · ${card.screens.slice(0, 3).join(", ")}${card.screens.length > 3 ? ` +${card.screens.length - 3}` : ""}` : ""}
                  {card.changedSinceHandoff ? " · Changed since handoff" : ""}
                </div>
                {check ? (
                  <div className="ed-small" data-warn={check.warn ? "" : undefined}>
                    {check.text}
                  </div>
                ) : null}
                {discarding === card.id ? (
                  <div className="ed-confirm" role="group" aria-label="Discard?">
                    <span>
                      Discard “{card.name}”?{" "}
                      {card.changes > 0 ? `Its ${plural(card.changes, "change")} are deleted and can't be brought back.` : "It has no changes."}
                    </span>
                    <div className="ed-row">
                      <button type="button" className="ip-kit-btn ip-kit-btn--sm" disabled={busy === card.id} onClick={() => void act("discard", card)}>
                        Discard
                      </button>
                      <button type="button" className="ip-kit-btn ip-kit-btn--ghost ip-kit-btn--sm" onClick={() => setDiscarding(null)}>
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="ed-row">
                    <button
                      type="button"
                      className="ip-kit-btn ip-kit-btn--sm"
                      disabled={card.current || !card.openable || busy === card.id}
                      title={card.openable ? undefined : "It started from a commit that isn't checked out"}
                      onClick={() => void act("switch", card)}
                    >
                      Open
                    </button>
                    <button type="button" className="ip-kit-btn ip-kit-btn--ghost ip-kit-btn--sm" onClick={() => setRenaming({ id: card.id, name: card.name })}>
                      Rename
                    </button>
                    <button
                      type="button"
                      className="ip-kit-btn ip-kit-btn--ghost ip-kit-btn--sm"
                      disabled={busy === card.id}
                      onClick={() => void act("fork", card)}
                    >
                      Fork
                    </button>
                    <button type="button" className="ip-kit-btn ip-kit-btn--ghost ip-kit-btn--sm" onClick={() => setDiscarding(card.id)}>
                      Discard
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Sheet>
  );
}
