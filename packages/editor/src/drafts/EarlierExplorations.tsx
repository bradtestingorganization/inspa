/**
 * Earlier explorations (DX-12, #1598; master doc › PF-Explore "It remembers", FR-19 "unlimited, free to throw away"):
 * explore sets made in an earlier session are still on their own explore ref after a new session starts (Send to dev,
 * a new design). The host lists them across every session and hands them in with `setEarlierExplorations`; Screens ›
 * Explore shows them under "Earlier explorations", newest first, and Bring back puts a set onto the canvas, where Pick,
 * Throw away and Make it real work on it as on any explore draft (on that session's own ref). Nothing here touches the
 * working tree, the index or a branch.
 */
import { createStore, useStore } from "zustand";

/** One explore set from an earlier session, as the host groups it. */
export interface EarlierExploration {
  /** `<session>/<set name>`: what Bring back sends. */
  key: string;
  /** The set's name (`plans` for `plans-a`, `plans-b` ...), or the one draft's id. */
  name: string;
  /** How many explore drafts the set holds. */
  count: number;
  /** When its newest draft was made (ISO). */
  at: string;
  /** What was asked for, from its first draft's intent. */
  asked?: string;
}

/** The earlier sets not on the canvas, newest session first. The host writes them; Screens › Explore reads them. */
export const earlierExplorationsStore = createStore<{ sets: readonly EarlierExploration[] }>(() => ({ sets: [] }));

export function setEarlierExplorations(sets: readonly EarlierExploration[]): void {
  earlierExplorationsStore.setState({ sets });
}

const draftCount = (n: number) => `${n} draft${n === 1 ? "" : "s"}`;

/** "3 drafts · 11 Dec", in the designer's own words (no session or git words, Terms): the row's tooltip. */
export function earlierDetail(set: Pick<EarlierExploration, "count" | "at">): string {
  const n = draftCount(set.count);
  const d = new Date(set.at);
  if (Number.isNaN(d.getTime())) return n;
  return `${n} · ${d.toLocaleDateString(undefined, { day: "numeric", month: "short" })}`;
}

/**
 * The "Earlier explorations" group under Screens › Explore. Shown only when there are some; each row brings its set
 * back in one click. Without the host's `bringBack` the button is shown but disabled.
 */
export function EarlierExplorations({
  bringBack,
  query = "",
  sets: given,
}: {
  bringBack?: (key: string) => void;
  query?: string;
  /** The sets to list; the host's store when left out. */
  sets?: readonly EarlierExploration[];
}) {
  const stored = useStore(earlierExplorationsStore, (s) => s.sets);
  const all = given ?? stored;
  const q = query.trim().toLowerCase();
  const sets = q ? all.filter((s) => s.name.toLowerCase().includes(q) || (s.asked ?? "").toLowerCase().includes(q)) : all;
  if (!sets.length) return null;
  return (
    <div className="ed-pan-group" role="group" aria-label="Earlier explorations" data-testid="screens-earlier">
      <span className="v-gh">Earlier explorations</span>
      {sets.map((s) => (
        <div
          key={s.key}
          className="v-li ed-earlier"
          data-testid="screens-earlier-row"
          data-key={s.key}
          title={`${s.name} · ${earlierDetail(s)}${s.asked ? ` · ${s.asked}` : ""}`}
        >
          <span className="v-thumb v-thumb--draft" aria-hidden="true" />
          <span className="ed-pan-name">{s.name}</span>
          <span className="r">{draftCount(s.count)}</span>
          <button
            type="button"
            className="v-tb"
            data-testid="screens-earlier-bring-back"
            aria-label={`Bring back ${s.name}`}
            aria-disabled={bringBack ? undefined : "true"}
            onClick={(e) => {
              e.stopPropagation();
              bringBack?.(s.key);
            }}
          >
            Bring back
          </button>
        </div>
      ))}
    </div>
  );
}
