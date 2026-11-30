/**
 * Where a deployed preview was built (#851): `GET /__inspa/build-root?f=<file name the build recorded>`.
 *
 * A preview or staging build records the absolute path of each source as it was on the build machine
 * (`/vercel/path0/src/App.tsx`), not as it is in the clone on this machine. The overlay asks with one such name;
 * the answer is the part before the longest tail of it that is a file in the clone (`/vercel/path0`), or null.
 * The overlay then reads the build's locations relative to that folder, which makes them paths in the clone.
 * Whether a file's text in the clone is what the page was built from stays the version check's job
 * (`/__inspa/rev`, ../source-rev.ts): a guess that names the wrong text gets no location, and no edit.
 */
import { statSync } from "node:fs";
import path from "node:path";

export const BUILD_ROOT_PATH = "/__inspa/build-root";

/** The folder `fileName` was built in, when a tail of it (not under node_modules) is a file in `root`; else null. */
export function buildRootOf(root: string, fileName: string): string | null {
  const posix = fileName.split("?")[0]!.replace(/\\/g, "/");
  if (!/^(\/|[A-Za-z]:\/)/.test(posix)) return null;
  const parts = posix.split("/");
  // From the longest tail to the shortest: `path0/src/App.tsx` before `src/App.tsx` before `App.tsx`.
  for (let i = 1; i < parts.length; i++) {
    const tail = parts.slice(i);
    if (tail.some((p) => p === "" || p === "." || p === ".." || p === "node_modules")) continue;
    const file = path.join(root, ...tail);
    if (!file.startsWith(path.resolve(root) + path.sep)) continue;
    if (statSync(file, { throwIfNoEntry: false })?.isFile()) {
      const built = parts.slice(0, i).join("/");
      return built === "" ? "/" : built;
    }
  }
  return null;
}
