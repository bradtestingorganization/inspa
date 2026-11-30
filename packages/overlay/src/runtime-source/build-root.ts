/**
 * A deployed preview opened with its repo clone on disk (#851): the build recorded each source's absolute path on
 * the build machine (`/vercel/path0/src/App.tsx`), so none is inside the project root the proxy gave (the clone).
 * `window.__INSPA__.buildRoot`, once known, is the folder the build ran in: locations are read relative to it,
 * which makes them paths in the clone. The proxy tells it (`GET <__INSPA__.buildRootPath>?f=<one recorded name>`,
 * packages/cli/src/proxy/build-root.ts) from which tail of that name is a file in the clone.
 * Whether the clone's text is what the page was built from stays the version check's job (./versions.ts).
 */

interface Meta {
  root?: unknown;
  buildRoot?: unknown;
  /** The proxy's route that answers where a page was built; only the proxy sets it. */
  buildRootPath?: unknown;
}

const FIBER_KEY_PREFIX = "__reactFiber$";
const isAbsolute = (p: string) => p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p) || p.startsWith("file://");

/** The root locations are read against: the build's folder when the proxy found one, else the project root. */
export function sourceRoot(meta: Meta | undefined): string | undefined {
  const built = meta?.buildRoot;
  if (typeof built === "string" && built) return built;
  const root = meta?.root;
  return typeof root === "string" && root ? root : undefined;
}

/**
 * React 19 records no `_debugSource`: its names are what the reader worked out from a stack and a source map, or
 * from the JSX transform's source argument (Next: `/vercel/path0/src/app/page.tsx`). The reader notes here the first
 * absolute one it read outside the project root, per root, so `recordedOutside` can name it to the proxy.
 */
const notedByRoot = new Map<string, string>();

/** An absolute name outside `root` and not under node_modules, as a POSIX path; else null. */
function outsideName(fileName: string, root: string): string | null {
  let name = fileName.split("?")[0]!;
  if (name.startsWith("file://")) {
    try {
      name = decodeURIComponent(new URL(name).pathname);
      if (/^\/[A-Za-z]:\//.test(name)) name = name.slice(1);
    } catch {
      return null;
    }
  }
  const posix = name.replace(/\\/g, "/");
  if (!/^(\/|[A-Za-z]:\/)/.test(posix) || posix.startsWith("//")) return null;
  const base = root.replace(/\\/g, "/").replace(/\/+$/, "");
  if (posix.startsWith(`${base}/`) || posix.includes("/node_modules/")) return null;
  return posix;
}

/** The React 19 reader read `fileName` and found it outside `root`: keep the first such absolute name per root. */
export function noteOutside(fileName: string, root: string): void {
  if (!root || notedByRoot.has(root)) return;
  const name = outsideName(fileName, root);
  if (name) notedByRoot.set(root, name);
}

/** Tests: forget what the reader noted. */
export function forgetNotedOutside(): void {
  notedByRoot.clear();
}

/**
 * One absolute file name React recorded on this page that is not inside `root` nor under node_modules: a React 18
 * development build's `_debugSource`, else one the React 19 reader noted (`noteOutside`); null when there is none.
 */
export function recordedOutside(doc: Document, root: string, limit = 500): string | null {
  return recorded18(doc, root, limit) ?? notedByRoot.get(root) ?? null;
}

function recorded18(doc: Document, root: string, limit: number): string | null {
  const base = root.replace(/\\/g, "/").replace(/\/+$/, "");
  const all = doc.body?.getElementsByTagName("*");
  if (!all) return null;
  for (let i = 0; i < all.length && i < limit; i++) {
    const bag = all[i] as unknown as Record<string, unknown>;
    for (const key of Object.keys(bag)) {
      if (!key.startsWith(FIBER_KEY_PREFIX)) continue;
      let fiber = bag[key] as { _debugSource?: { fileName?: unknown } | null; return?: unknown } | null;
      for (let up = 0; fiber && up < 20; up++, fiber = fiber.return as typeof fiber) {
        const name = fiber._debugSource?.fileName;
        if (typeof name !== "string" || !isAbsolute(name)) continue;
        const posix = name.replace(/\\/g, "/");
        if (posix.startsWith(`${base}/`) || posix.includes("/node_modules/")) continue;
        return name;
      }
    }
  }
  return null;
}

/**
 * Ask the proxy once where the page was built, from a name React recorded outside the project root (React 18's
 * `_debugSource`, or a name the React 19 reader noted). Resolves true
 * when it set `window.__INSPA__.buildRoot` (the caller then stamps again), false otherwise. Only on a page the proxy
 * serves (it set `buildRootPath`): a page of the build plugin records paths in the project already.
 */
export async function findBuildRoot(win: Window, doc: Document): Promise<boolean> {
  const meta = (win as unknown as { __INSPA__?: Meta }).__INSPA__;
  if (!meta || typeof meta.root !== "string" || !meta.root || typeof meta.buildRootPath !== "string" || !meta.buildRootPath.startsWith("/") || meta.buildRoot)
    return false;
  const outside = recordedOutside(doc, meta.root);
  if (!outside) return false;
  try {
    const res = await win.fetch(`${meta.buildRootPath}?f=${encodeURIComponent(outside)}`, { cache: "no-store" });
    if (!res.ok) return false;
    const body = (await res.json()) as { buildRoot?: unknown };
    if (typeof body.buildRoot !== "string" || !body.buildRoot) return false;
    meta.buildRoot = body.buildRoot;
    return true;
  } catch {
    return false;
  }
}
