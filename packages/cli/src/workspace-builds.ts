/**
 * The packages of its own workspace an app uses, made ready for it: one whose files are built (`"main": "dist/index.js"`)
 * is not there in a fresh copy of the project, and every page fails on it. Each is built once, with its own `build`
 * script, before the app that needs it starts.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { detectPackageManager, ensurePackageManager, spawnLines } from "./launcher/package-manager.js";
import { appFolders } from "./stand-in/index.js";

interface Pack {
  name?: string;
  main?: string;
  module?: string;
  exports?: unknown;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

/** The files a package says others get, but for its types and patterns. */
function entries(p: Pack): string[] {
  const out: string[] = [];
  const add = (v: unknown): void => {
    if (typeof v === "string") out.push(v);
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) if (k !== "types") add(x);
  };
  if (p.exports === undefined) [p.module, p.main].forEach(add);
  else add(p.exports);
  return out.filter((f) => !f.includes("*") && /\.[cm]?js$/.test(f));
}

/** The packages that must be built before the app in `root` can run, each after those it uses itself. */
export function packagesToBuild(root: string): string[] {
  const packs = new Map<string, { dir: string; pack: Pack }>();
  for (const dir of appFolders(root).slice(1, -1))
    try {
      const pack = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as Pack;
      if (pack.name) packs.set(pack.name, { dir, pack });
    } catch {
      // Nothing to read, nothing to build.
    }
  const out: string[] = [];
  const seen = new Set<string>();
  const visit = (name: string): void => {
    const at = packs.get(name);
    if (!at || seen.has(name)) return;
    seen.add(name);
    for (const d of Object.keys({ ...at.pack.dependencies, ...at.pack.devDependencies })) visit(d);
    const files = entries(at.pack);
    if (at.pack.scripts?.build && files.length && !files.some((f) => existsSync(path.join(at.dir, f)))) out.push(at.dir);
  };
  for (const name of packs.keys()) visit(name);
  return out;
}

export async function buildPackages(root: string, env: NodeJS.ProcessEnv, say: (text: string) => void = () => {}): Promise<void> {
  const dirs = packagesToBuild(root);
  if (!dirs.length) return;
  const uses = detectPackageManager(root);
  const pm = await ensurePackageManager(uses.name, { version: uses.version, cwd: uses.root });
  if (!pm.ok) return;
  for (const dir of dirs) {
    say(`Building ${path.basename(dir)}, which the app uses`);
    // One that fails says so itself, on the page that needs it.
    await spawnLines(pm.bin, ["run", "build"], { cwd: dir, env: { ...env, ...pm.env }, timeoutMs: 180_000 }).done;
  }
}
