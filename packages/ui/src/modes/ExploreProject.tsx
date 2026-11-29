import { depthStore, type DepthStore } from "./depth.js";
import { useDepth } from "./DepthSwitch.js";

/**
 * The design system an explore project starts from, as the daemon reads it (`exploreDesignSystem` in
 * `@inspa/core`'s prototypes module, #448). Only the parts this card shows.
 */
export interface ExploreDesignSystemSummary {
  source: "repo" | "starter";
  components: ReadonlyArray<{ name: string }>;
  tokens: ReadonlyArray<{ name: string }>;
}

export interface ExploreProjectProps {
  designSystem: ExploreDesignSystemSummary;
  /** How many explore drafts the project has so far. 0 shows the empty line. */
  draftCount?: number | undefined;
  /** Starts the first explore draft. Omitted = no button. */
  onStart?: (() => void) | undefined;
  /** How many component names to list before "and N more". */
  listLimit?: number | undefined;
  store?: DepthStore;
}

/** What the card says at each depth. Simple never says route or any git word (master doc › E14, SY-3). */
export const EXPLORE_PROJECT_COPY = {
  title: "Explore project",
  start: "Start exploring",
  simple: {
    fromRepo: (n: number) => `${n} ${n === 1 ? "component" : "components"} from your design system`,
    fromStarter: "The inspa starter kit: a Button, a Card, and its colours and spacing",
    body: "Sketch new screens with your own pieces. Nothing in your project changes until you choose Make it real.",
    empty: "No pages found yet",
  },
  pro: {
    fromRepo: (components: number, tokens: number) =>
      `The repo's design system: ${components} ${components === 1 ? "component" : "components"}, ${tokens} ${tokens === 1 ? "token" : "tokens"}`,
    fromStarter: "The inspa starter kit (tokens, Button, Card): this repo has no shared components yet",
    body: "No route needed. Explore drafts render through the drafts harness and stay out of the working tree and every hand-off until Make it real.",
    empty: "No routes yet",
  },
} as const;

/**
 * The start of an explore project (#448, master doc › PF-Explore, P0-12): a canvas that starts from the repo's
 * design system before any route exists, or from the inspa starter kit when the repo has none. Depth-aware through
 * visibility of words only: same card, same data in Simple and Pro.
 */
export function ExploreProject({ designSystem, draftCount = 0, onStart, listLimit = 6, store = depthStore }: ExploreProjectProps) {
  const depth = useDepth(store);
  const words = depth === "simple" ? EXPLORE_PROJECT_COPY.simple : EXPLORE_PROJECT_COPY.pro;
  const { source, components, tokens } = designSystem;
  const from =
    source === "starter"
      ? words.fromStarter
      : depth === "simple"
        ? EXPLORE_PROJECT_COPY.simple.fromRepo(components.length)
        : EXPLORE_PROJECT_COPY.pro.fromRepo(components.length, tokens.length);
  const shown = source === "repo" ? components.slice(0, listLimit) : [];
  const more = source === "repo" ? components.length - shown.length : 0;
  return (
    <section
      className="ip-explore-project"
      data-testid="explore-project"
      data-source={source}
      aria-label={EXPLORE_PROJECT_COPY.title}
      style={{ display: "flex", flexDirection: "column", gap: "var(--ip-space-6)" }}
    >
      <h2 className="ip-explore-project-title" style={{ margin: 0 }}>
        {EXPLORE_PROJECT_COPY.title}
      </h2>
      <p className="ip-explore-project-from" data-testid="explore-project-from" style={{ margin: 0 }}>
        {from}
      </p>
      {shown.length > 0 && (
        <ul className="ip-explore-project-components" data-testid="explore-project-components" style={{ margin: 0 }}>
          {shown.map((c) => (
            <li key={c.name}>{c.name}</li>
          ))}
          {more > 0 && <li>and {more} more</li>}
        </ul>
      )}
      <p className="ip-explore-project-body" style={{ margin: 0 }}>
        {words.body}
      </p>
      {draftCount === 0 && (
        <p className="ip-explore-project-empty" data-testid="explore-project-empty" style={{ margin: 0 }}>
          {words.empty}
        </p>
      )}
      {onStart && (
        <button type="button" className="ip-submit" data-testid="explore-project-start" onClick={onStart}>
          {EXPLORE_PROJECT_COPY.start}
        </button>
      )}
    </section>
  );
}
