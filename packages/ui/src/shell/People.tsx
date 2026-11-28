/**
 * The other people in this project's editor (Ink v8, ui-revamp §12.14): a stack of avatars in the top bar, each in
 * the colour their pointer has on the page. Hover says where they are (the screen and what they have selected);
 * clicking one goes to their screen. `ScreenPeople` is the small stack on a canvas frame's header.
 */
import type { Peer, PresenceState } from "../app/usePresence.js";
import { initials } from "./Share.js";

const MAX = 4;

const where = (p: Peer) => {
  const on = p.view?.url ? `on ${p.view.url}` : "on the canvas";
  return p.focus ? `${on} · ${p.focus.label}` : on;
};

export function People({ people, route, onFollow }: { people: PresenceState; route?: string | null; onFollow?: (route: string, peer: Peer) => void }) {
  const { peers } = people;
  if (!people.you || !peers.length) return null;
  const shown = peers.slice(0, MAX);
  const more = peers.length - shown.length;
  return (
    <div className="ip-people" role="group" aria-label={`${peers.length} ${peers.length === 1 ? "other person" : "other people"} in this project`} data-testid="people">
      {shown.map((p) => {
        const label = `${p.name}, ${where(p)}`;
        const target = p.view?.url;
        return (
          <button
            key={p.id}
            type="button"
            className="ip-person"
            data-testid="person"
            data-here={!!route && target === route ? "" : undefined}
            style={{ background: p.color }}
            title={target && onFollow && target !== route ? `${label}. Click to go to their screen` : label}
            aria-label={target && onFollow && target !== route ? `${label}. Go to their screen` : label}
            disabled={!target || !onFollow || target === route}
            onClick={() => target && onFollow?.(target, p)}
          >
            {initials(p.name) || "?"}
          </button>
        );
      })}
      {more > 0 && (
        <span className="ip-person ip-person--more" title={peers.slice(MAX).map((p) => `${p.name}, ${where(p)}`).join("\n")}>
          +{more}
        </span>
      )}
    </div>
  );
}

/** The people on one screen's route, for its frame header on the canvas. */
export function ScreenPeople({ peers }: { peers: readonly Peer[] | undefined }) {
  if (!peers?.length) return null;
  return (
    <span className="ip-screen-people" data-testid="screen-people" title={peers.map((p) => `${p.name}${p.focus ? ` · ${p.focus.label}` : ""}`).join("\n")} aria-label={`Here now: ${peers.map((p) => p.name).join(", ")}`}>
      {peers.slice(0, 3).map((p) => (
        <span key={p.id} className="ip-person ip-person--sm" style={{ background: p.color }} aria-hidden="true">
          {initials(p.name) || "?"}
        </span>
      ))}
    </span>
  );
}
