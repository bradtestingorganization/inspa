// The session store is a read-only mirror to the editor's components (docs/architecture.md › "The editor's three
// stores": "changed only by commands", #16). Only the host writes it, through `mirror`; inside @inspa/editor nothing
// but session.ts (which defines it) may call it. A component that wants the mirror changed sends a command.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// @inspa/editor's sources, read as text (that package's tsconfig has no Node types, so the scan lives here).
const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../../../editor/src");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("the session mirror is read-only to the editor (#16)", () => {
  it("no component writes it: only session.ts calls mirror", () => {
    const files = sources(SRC);
    // The scan reads the real package: session.ts and the components that read the mirror are in it.
    expect(files.map((f) => relative(SRC, f))).toEqual(expect.arrayContaining(["session.ts", "stores.tsx", "PeerCursors.tsx"]));
    const writers = files
      .filter((file) => relative(SRC, file) !== "session.ts")
      // A call of the session's writer (`session.getState().mirror(...)`); the doc and frames stores' own `mirror` are
      // defined, never called, inside the package.
      .filter((file) => /\.mirror\s*\(/.test(readFileSync(file, "utf8")))
      .map((file) => relative(SRC, file));
    expect(writers).toEqual([]);
  });
});
