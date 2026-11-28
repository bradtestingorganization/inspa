// The spike's recordings (#1421), for the React 19 tests (#1422): raw `_debugStack` strings, the
// modules they point into, and the locations the build plugin stamps for the same elements.
// A .mjs file on purpose: the package's build compiles every .ts under src/ into the overlay.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * @typedef {object} Recording
 * @property {string} name       the file's name without `.json`, e.g. `vite7-esbuild`
 * @property {string} toolchain
 * @property {Record<string, { kind: "host" | "usage", where: string }>} expected  mark → `src/Marked.jsx:24:7`
 * @property {Record<string, string | null>} stacks   mark → `_debugStack.stack`, null where React recorded none (19.0)
 * @property {Record<string, { text: string }>} scripts  module URL → its text as the dev server sent it (the map is inline at the end)
 */

const DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "..", "cli", "test", "fixtures", "compat", "spike-react19", "recorded");

/** Every `vite*.json` recording. @returns {Recording[]} */
export function viteRecordings() {
  return readdirSync(DIR)
    .filter((file) => /^vite.*\.json$/.test(file))
    .sort()
    .map((file) => ({ name: file.replace(/\.json$/, ""), ...JSON.parse(readFileSync(join(DIR, file), "utf8")) }));
}

const ENGINES = join(DIR, "..", "recorded-engines");

/**
 * The stacks other JavaScript engines give for the same kind of element (#1688): `recorded-engines/*.json`,
 * whose README says how each was made. Same shape as a {@link Recording}, plus `engine` and, for
 * JavaScriptCore, `noCallSiteFrame`: the marks whose JSX call was in tail position, so that no frame
 * of the function that wrote it is in the stack.
 * @returns {(Recording & { engine: string, noCallSiteFrame?: string[], expected: Record<string, { kind: "host" | "usage", where: string, element: string }> })[]}
 */
export function engineRecordings() {
  return readdirSync(ENGINES)
    .filter((file) => file.endsWith(".json"))
    .sort()
    .map((file) => ({ name: file.replace(/\.json$/, ""), ...JSON.parse(readFileSync(join(ENGINES, file), "utf8")) }));
}
