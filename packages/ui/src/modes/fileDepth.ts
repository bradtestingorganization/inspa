/**
 * Files, not modes (#565; master doc › Decisions › "Files, not modes", 29 Nov; E14 › SY-3 "Draft files and repo
 * files, part by part"). Depth follows the file; there is no Simple/Pro switch.
 *
 * - **draft**: any canvas not linked to a repo. The design set: frames, Pages, Layers, the Library (the wireframe kit),
 *   Comments, Decisions. No code or git words.
 * - **repo**: a file opened from a repo, or a draft linked to one. Adds the code features: Send to dev, Changes
 *   (diffs), component drift, states from fixtures, Screens, Checks, routes and breakpoints, component/file/line.
 * - **repo+code**: a repo file for a person with "I ship code" on. Adds git words, Open pull request and Push in place
 *   of Send to dev, and the terminal on request.
 *
 * Whether the canvas is linked to a repo is a fact of the file, never a person's choice. "I ship code" is the only
 * per-person part of depth (`shipsCodeStore`). Everything here is plain data, so the host can hand it to
 * `@inspa/editor`, which cannot import `@inspa/ui`.
 */
export type FileDepth = "draft" | "repo" | "repo+code";
export const FILE_DEPTHS: readonly FileDepth[] = ["draft", "repo", "repo+code"];

/** What decides a file's depth. */
export interface FileDepthFacts {
  /** The canvas is a file opened from a repo, or a draft linked to one (Make it real). */
  repoLinked: boolean;
  /** The person's "I ship code" setting (Settings › General). Only counts on a repo file: a draft has no code. */
  shipsCode: boolean;
}

/** The depth a file shows: a draft shows the design set; a repo file adds code; "I ship code" adds git. */
export function fileDepth({ repoLinked, shipsCode }: FileDepthFacts): FileDepth {
  if (!repoLinked) return "draft";
  return shipsCode ? "repo+code" : "repo";
}

export function isFileDepth(v: unknown): v is FileDepth {
  return v === "draft" || v === "repo" || v === "repo+code";
}

/** The file has code behind it (a repo file, with or without "I ship code"). */
export const hasCode = (d: FileDepth): boolean => d !== "draft";
/** Git words, Open pull request, Push and the terminal: "I ship code" on a repo file only. */
export const showsGit = (d: FileDepth): boolean => d === "repo+code";

/** Where the person's "I ship code" setting is kept, per browser profile until people have accounts in the editor. */
export const SHIPS_CODE_KEY = "inspa:ships-code";

type Storage = Pick<globalThis.Storage, "getItem" | "setItem" | "removeItem">;

/** The one per-person part of depth: "I ship code", off unless the person turned it on. Remembered. */
export interface ShipsCodeStore {
  get(): boolean;
  set(on: boolean): void;
  subscribe(listener: () => void): () => void;
}

function defaultStorage(): Storage | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

/** An "I ship code" store over `storage` (localStorage by default). Missing or blocked storage: lasts until reload. */
export function createShipsCodeStore(storage: Storage | undefined = defaultStorage()): ShipsCodeStore {
  const read = (): boolean => {
    try {
      return storage?.getItem(SHIPS_CODE_KEY) === "on";
    } catch {
      return false;
    }
  };
  let on = read();
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const l of [...listeners]) l();
  };
  return {
    get: () => on,
    set(next) {
      const v = next === true;
      if (v === on) return;
      on = v;
      try {
        if (v) storage?.setItem(SHIPS_CODE_KEY, "on");
        else storage?.removeItem(SHIPS_CODE_KEY);
      } catch {
        /* storage blocked: the setting holds for this page */
      }
      emit();
    },
    subscribe(listener) {
      listeners.add(listener);
      // Another window of the editor changed the setting: follow it.
      const onStorage = (e: StorageEvent) => {
        if (e.key !== SHIPS_CODE_KEY) return;
        const next = read();
        if (next === on) return;
        on = next;
        emit();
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

/** The editor's one "I ship code" store. */
export const shipsCodeStore: ShipsCodeStore = createShipsCodeStore();

/** How many results a prompt asks for by default: one, in every file (Decisions › Defaults, P1-9). ×3 is a tap away. */
export const DEFAULT_OPTIONS = 1 as const;
