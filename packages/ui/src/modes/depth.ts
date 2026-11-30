/**
 * Simple and Pro (#31; `docs/architecture.md`, "Simple and Pro, and drafts"): two depths of one app, switched per
 * person in the top bar. Same canvas, same files; the switch only changes what is visible. Built as visibility flags
 * on one set of panels: a panel asks `depthFlags(depth)` (or `useDepthFlags()`) whether to show itself, it never
 * forks into a Simple screen and a Pro screen.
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
  /**
   * The way out of a session (master doc, "What each depth shows": Leaving): Simple's top bar says "Make it real"
   * (`MakeItReal`), Pro's keeps Hand off. Both open the same hand-off flow.
   */
  leaving: "make-it-real" | "hand-off";
}

const FLAGS: Readonly<Record<Depth, Readonly<DepthFlags>>> = {
  simple: { layers: true, terminal: false, diff: false, filePaths: false, tokenNames: false, defaultOptions: 1, leaving: "make-it-real" },
  pro: { layers: true, terminal: true, diff: true, filePaths: true, tokenNames: true, defaultOptions: 1, leaving: "hand-off" },
};

export function depthFlags(depth: Depth): Readonly<DepthFlags> {
  return FLAGS[depth];
}

export function isDepth(v: unknown): v is Depth {
  return v === "simple" || v === "pro";
}

/**
 * The depth a project opens in when the person has not picked one: Pro for a repo with a component library, Simple
 * for HTML/CSS and new projects.
 */
export function projectDepth(project: { componentLibrary: boolean }): Depth {
  return project.componentLibrary ? "pro" : "simple";
}

/** Where the person's choice is kept. Per browser profile until people have accounts in the editor. */
export const DEPTH_KEY = "inspa:depth";

type Storage = Pick<globalThis.Storage, "getItem" | "setItem" | "removeItem">;

export interface DepthStore {
  /** The depth to show: the person's choice, else the project's default. */
  get(): Depth;
  /** The person's own choice, if they ever made one. */
  chosen(): Depth | undefined;
  /** The person switches: shown at once and remembered. */
  set(depth: Depth): void;
  /** The open project's default (`projectDepth`), used only while the person has no choice of their own. */
  setProjectDefault(depth: Depth): void;
  subscribe(listener: () => void): () => void;
}

function defaultStorage(): Storage | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * A depth store over `storage` (localStorage by default). Storage can be missing or blocked; then the choice lasts
 * until the page reloads. Before the editor tells it the project's default it answers Pro, which is what the editor
 * shows today, so nothing disappears until a project says it should.
 */
export function createDepthStore(storage: Storage | undefined = defaultStorage()): DepthStore {
  const read = (): Depth | undefined => {
    try {
      const v = storage?.getItem(DEPTH_KEY);
      return isDepth(v) ? v : undefined;
    } catch {
      return undefined;
    }
  };
  let choice = read();
  let fallback: Depth = "pro";
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const l of [...listeners]) l();
  };
  return {
    get: () => choice ?? fallback,
    chosen: () => choice,
    set(depth) {
      if (!isDepth(depth)) return;
      const before = choice ?? fallback;
      choice = depth;
      try {
        storage?.setItem(DEPTH_KEY, depth);
      } catch {
        /* storage blocked: the choice holds for this page */
      }
      if (before !== depth) emit();
    },
    setProjectDefault(depth) {
      if (!isDepth(depth)) return;
      const before = choice ?? fallback;
      fallback = depth;
      if (before !== (choice ?? fallback)) emit();
    },
    subscribe(listener) {
      listeners.add(listener);
      // Another window of the editor switched: follow it.
      const onStorage = (e: StorageEvent) => {
        if (e.key !== DEPTH_KEY) return;
        const next = read();
        if (next === choice) return;
        const before = choice ?? fallback;
        choice = next;
        if (before !== (choice ?? fallback)) emit();
      };
      const win = typeof window === "undefined" ? undefined : window;
      win?.addEventListener("storage", onStorage);
      return () => {
        listeners.delete(listener);
        win?.removeEventListener("storage", onStorage);
      };
    },
  };
}

/** The editor's one depth store. */
export const depthStore: DepthStore = createDepthStore();
