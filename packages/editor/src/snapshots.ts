/**
 * Where the canvas gets each frame's snapshot tile (master doc › E03 Canvas, SH-3: "a snapshot tile from its last
 * load, refreshed after each hot reload"). The engine takes the pictures (#314); the editor only asks for them through
 * this interface, so the host wires the engine's source when it exists and the editor never knows how a tile is made.
 *
 * `get` answers at once (a URL the browser can show in an <img>: http(s), blob: or data:), or null while the frame has
 * no tile yet; `subscribe` hears about every new tile (the first one, and each refresh after a hot reload), by frame
 * id. A source must hand out a new URL for a new picture, so the <img> reloads.
 */
export interface SnapshotSource {
  /** The frame's latest snapshot tile, or null when it has none yet. */
  get(frameId: string): string | null;
  /** Calls `listener` with a frame's id whenever its tile changes. Returns the unsubscribe. */
  subscribe(listener: (frameId: string) => void): () => void;
  /** Whether the frame's tile could not be made (listeners hear of it too): the frame says so rather than wait on. */
  failed?(frameId: string): boolean;
  /** Whether the app answered that this page does not exist (its picture is the app's own "not found"). */
  missing?(frameId: string): boolean;
  /** Whether the page ran into an error when its picture was taken, and no picture from before that is there to show. */
  crashed?(frameId: string): boolean;
  /** Whether the frame's newest picture shows its page as it should be: drawn, found, not crashed. */
  sound?(frameId: string): boolean;
  /** The frame's last picture that showed its page as it should be, kept while its page is broken. Null when it has none. */
  good?(frameId: string): string | null;
  /** The app changed: every tile is out of date. */
  refresh?(): void;
}

/** No snapshots at all: frames show blocks instead. */
export const NO_SNAPSHOTS: SnapshotSource = Object.freeze({
  get: () => null,
  subscribe: () => () => undefined,
});

/** A source the caller fills by hand (tests, demos): `set` a tile, `refresh` one as a hot reload would. */
export interface FakeSnapshotSource extends SnapshotSource {
  /** Sets (or with null, clears) a frame's tile, and tells the listeners. */
  set(frameId: string, url: string | null): void;
  /** A hot reload: every painted frame (or only `frameId`) gets a new picture, and the listeners hear of it. */
  refresh(frameId?: string): void;
  /** How many times `frameId`'s tile was painted (1 for the first). */
  version(frameId: string): number;
}

export interface FakeSnapshotOptions {
  /** Paint a tile for every frame asked about (the default), or only hold what `set` gave it. */
  paint?: boolean;
}

/**
 * The fake source. By default it paints a tile for any frame it is asked about: a page drawn in flat, clearly not
 * white colours (so an e2e can tell a tile from a white flash), with the tile's version in it so a refresh shows.
 */
export function createFakeSnapshotSource(opts: FakeSnapshotOptions = {}): FakeSnapshotSource {
  const paint = opts.paint ?? true;
  const tiles = new Map<string, string | null>();
  const versions = new Map<string, number>();
  const listeners = new Set<(frameId: string) => void>();
  const tell = (id: string) => {
    for (const l of [...listeners]) l(id);
  };
  const painted = (id: string) => {
    const v = (versions.get(id) ?? 0) + 1;
    versions.set(id, v);
    return fakeTile(id, v);
  };
  return {
    get(id) {
      if (tiles.has(id)) return tiles.get(id)!;
      if (!paint) return null;
      const url = painted(id);
      tiles.set(id, url);
      return url;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(id, url) {
      if (tiles.get(id) === url) return;
      tiles.set(id, url);
      if (url !== null) versions.set(id, (versions.get(id) ?? 0) + 1);
      tell(id);
    },
    refresh(id) {
      const ids = id === undefined ? [...tiles.keys()] : [id];
      for (const one of ids) {
        if (!paint && !tiles.get(one)) continue;
        tiles.set(one, painted(one));
        tell(one);
      }
    },
    version: (id) => versions.get(id) ?? 0,
  };
}

/**
 * A fake picture of a page, as an SVG data URL: a dark sidebar, a tinted header and three cards on a grey-blue page.
 * The colours are the picture's, standing for the user's app, not inspa's style; none of them is white.
 */
export function fakeTile(frameId: string, version = 1): string {
  const label = `${frameId} · snapshot ${version}`.replace(/[<>&"']/g, "");
  // allow-raw-hex: the fake tile's pixels stand for the user's app, never an inspa style (no tokens inside a picture)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 800" preserveAspectRatio="none"><rect width="1280" height="800" fill="#dfe5ee"/><rect width="240" height="800" fill="#2b3446"/><rect x="280" y="40" width="960" height="72" rx="10" fill="#c3cede"/><rect x="280" y="152" width="300" height="160" rx="12" fill="#f1d9b5"/><rect x="610" y="152" width="300" height="160" rx="12" fill="#cfe3d4"/><rect x="940" y="152" width="300" height="160" rx="12" fill="#e7cbd6"/><rect x="280" y="352" width="960" height="400" rx="12" fill="#c9d3e2"/><text x="310" y="88" font-family="sans-serif" font-size="32" fill="#2b3446">${label}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
