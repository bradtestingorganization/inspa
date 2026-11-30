/**
 * What a file shows (#31, #722; master doc › Decisions › "Files, not modes"): depth follows the file, and there is no
 * Simple/Pro switch. A draft shows the design set (the `simple` flags), a file linked to a repo adds the code features
 * (the `pro` flags). Same canvas, same files; only what is visible changes. Built as visibility flags on one set of
 * panels: a panel asks `depthFlags(depth)` (or `useDepthFlags()`) whether to show itself, it never forks into two
 * screens. The words of the way out follow the file depth (`leavingCopy`, `fileDepth`), not these flags.
 */
export type Depth = "simple" | "pro";
export const DEPTHS: readonly Depth[] = ["simple", "pro"];

/** What each depth shows. `true` = shown. */
export interface DepthFlags {
  /**
   * The layers tree: shown at both depths (#722; master doc › MODE-Drafts, "What each depth shows": Layers "Shown:
   * designers expect layers in every file", 29 Nov; Decisions › "Files, not modes": a draft shows frames, layers and
   * the Library). Kept as a flag so a panel still asks, as the new shell's `shellDepth().layers` does.
   */
  layers: boolean;
  /** The agent's terminal (the activity pane and its button). */
  terminal: boolean;
  /** Code diffs (the diff viewer, a step's file changes). */
  diff: boolean;
  /** File paths and lines (`src/Card.tsx:14`) on selections, steps and the omnibar. */
  filePaths: boolean;
  /** Token names (`space-4`, `--ip-radius-md`): Simple shows swatches and steps instead. */
  tokenNames: boolean;
  /** How many takes the omnibar asks for by default: one result everywhere (Decisions › Defaults, P1-9); ×3 is a tap away. */
  defaultOptions: 1 | 3;
}

const FLAGS: Readonly<Record<Depth, Readonly<DepthFlags>>> = {
  simple: { layers: true, terminal: false, diff: false, filePaths: false, tokenNames: false, defaultOptions: 1 },
  pro: { layers: true, terminal: true, diff: true, filePaths: true, tokenNames: true, defaultOptions: 1 },
};

export function depthFlags(depth: Depth): Readonly<DepthFlags> {
  return FLAGS[depth];
}

export function isDepth(v: unknown): v is Depth {
  return v === "simple" || v === "pro";
}

/**
 * The depth a file shows, from a fact of the file (#722; Decisions › "Files, not modes"): a file linked to a repo shows
 * the code features (`pro`'s flags), a draft (any canvas not linked to a repo) the design set (`simple`'s flags). No
 * person chooses it: there is no Simple/Pro switch. The flag sets keep their old keys; "Simple" and "Pro" are never
 * shown.
 */
export function projectDepth(facts: { repoLinked: boolean }): Depth {
  return facts.repoLinked ? "pro" : "simple";
}

/**
 * The open file's depth: only facts. The host says whether the canvas is linked to a repo (`setRepoLinked`); nothing
 * here is remembered or chosen by a person ("I ship code", the one per-person part, is `shipsCodeStore`).
 */
export interface DepthStore {
  /** The depth the open file shows (`projectDepth` of its facts). */
  get(): Depth;
  /** Whether the open canvas is linked to a repo. */
  repoLinked(): boolean;
  /** The host learned whether the canvas is linked to a repo (a file opened from a repo, or Make it real). */
  setRepoLinked(linked: boolean): void;
  subscribe(listener: () => void): () => void;
}

/**
 * A depth store for one open file. Before the host says otherwise the canvas counts as linked to a repo, which is what
 * the editor opens today (a project), so nothing disappears until the file says it should.
 */
export function createDepthStore(initial: { repoLinked: boolean } = { repoLinked: true }): DepthStore {
  let linked = initial.repoLinked === true;
  const listeners = new Set<() => void>();
  return {
    get: () => projectDepth({ repoLinked: linked }),
    repoLinked: () => linked,
    setRepoLinked(next) {
      const v = next === true;
      if (v === linked) return;
      linked = v;
      for (const l of [...listeners]) l();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

/** The editor's one depth store. */
export const depthStore: DepthStore = createDepthStore();
