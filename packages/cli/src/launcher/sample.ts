/**
 * Try it on a sample app (ON-5, #1640; the row is the editor's #1393): find the Ledgerly template on this computer and
 * make a copy the person can edit in the projects folder (`projectsRoot`, where clones and new projects go).
 * The routes are routes/sample.ts.
 *
 * Where the template is:
 *   - the desktop app: `INSPA_DESKTOP_SAMPLE` (set by the shell, #1396) names resources/sample, whose sample.json
 *     says `{ name, template }`; the template is source only (founder's option b on #1396);
 *   - the repository (dev builds): examples/ledgerly, found from this file like static/project.ts finds its template.
 * When `INSPA_DESKTOP_SAMPLE` is set it is the only place looked in.
 *
 * The copy leaves out node_modules, .inspa and dist (at any depth), and what only works inside the monorepo:
 * the build-plugin hooks and script, and vitest.config.ts (it imports the plugin's source by a relative path).
 * Its package.json pins `@inspa/vite-plugin` to this launcher's version, as starter.ts does, so the launcher's
 * install step installs everything on first open. The copy is a git repo with one commit, and carries a marker in
 * `.git/` (never committed) so a second "Try it" reopens it instead of copying again.
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { commitNewRepo, freeFolder } from "./starter.js";

export const SAMPLE_NAME = "Ledgerly";
export const SAMPLE_SLUG = "ledgerly";
/** In `<copy>/.git/`: this folder is the sample copy inspa made, so it is reused. */
export const SAMPLE_MARKER = "inspa-sample";

export interface SampleTemplate {
  name: string;
  /** The folder to copy. */
  dir: string;
  from: "desktop" | "repo";
}

/** The repository's examples/ledgerly, from packages/cli/{src,dist}/launcher. */
export function repoSampleDir(): string | null {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, "..", "..", "..", "..", "examples", SAMPLE_SLUG),
    path.resolve(here, "..", "..", "..", "..", "..", "examples", SAMPLE_SLUG),
  ];
  return (
    candidates.find(
      (c) =>
        existsSync(path.join(c, "package.json")) &&
        existsSync(path.join(c, "vite.config.ts")),
    ) ?? null
  );
}

/** The sample template on this computer, or null. `desktopDir` and `repoDir` are for tests. */
export function findSample(
  opts: { desktopDir?: string | undefined; repoDir?: string | null } = {},
): SampleTemplate | null {
  const desktopDir =
    "desktopDir" in opts ? opts.desktopDir : process.env.INSPA_DESKTOP_SAMPLE;
  if (desktopDir) {
    try {
      const manifest = JSON.parse(
        readFileSync(path.join(desktopDir, "sample.json"), "utf8"),
      ) as { name?: unknown; template?: unknown };
      const template =
        typeof manifest.template === "string" && manifest.template
          ? manifest.template
          : SAMPLE_SLUG;
      const dir = path.resolve(desktopDir, template);
      if (
        !dir.startsWith(path.resolve(desktopDir) + path.sep) ||
        !existsSync(path.join(dir, "package.json"))
      )
        return null;
      const name =
        typeof manifest.name === "string" && manifest.name.trim()
          ? manifest.name.trim()
          : SAMPLE_NAME;
      return { name, dir, from: "desktop" };
    } catch {
      return null;
    }
  }
  const repo = "repoDir" in opts ? opts.repoDir : repoSampleDir();
  return repo && existsSync(path.join(repo, "package.json"))
    ? { name: SAMPLE_NAME, dir: repo, from: "repo" }
    : null;
}

const LEFT_OUT = new Set(["node_modules", ".inspa", "dist", ".git"]);
/** Monorepo-only files of examples/ledgerly, relative to it. */
const REPO_ONLY = [
  "vitest.config.ts",
  "scripts/build-plugin.mjs",
  "scripts/build-plugin.test.ts",
];

/** The copy's package.json: no hooks into the monorepo, the plugin pinned to this launcher's version. */
export function samplePackageJson(
  pkg: Record<string, unknown>,
  pluginVersion: string,
): Record<string, unknown> {
  const scripts = {
    ...((pkg.scripts as Record<string, string> | undefined) ?? {}),
  };
  for (const [key, cmd] of Object.entries(scripts))
    if (/build-plugin\.mjs/.test(cmd)) delete scripts[key];
  // `test` runs vitest.config.ts, which is not copied (it imports the plugin's source from the repo).
  if (/vitest/.test(scripts.test ?? "")) delete scripts.test;
  if (!scripts.dev) scripts.dev = "vite";
  const devDependencies = {
    ...((pkg.devDependencies as Record<string, string> | undefined) ?? {}),
    "@inspa/vite-plugin": pluginVersion,
  };
  const dependencies = {
    ...((pkg.dependencies as Record<string, string> | undefined) ?? {}),
  };
  delete dependencies["@inspa/vite-plugin"];
  return { ...pkg, scripts, dependencies, devDependencies };
}

/** The sample copy under `root` made earlier (its marker is there), or null. */
export function existingSample(root: string): string | null {
  for (let i = 1; i < 100; i++) {
    const dir = path.join(root, i === 1 ? SAMPLE_SLUG : `${SAMPLE_SLUG}-${i}`);
    if (!existsSync(dir)) continue;
    if (existsSync(path.join(dir, ".git", SAMPLE_MARKER))) return dir;
  }
  return null;
}

/**
 * The person's copy of the sample under `root`: the one made earlier, else a new one (`<root>/ledgerly`, or
 * `ledgerly-2`… when a folder of that name that is not the sample is already there). `made` says which.
 */
export function ensureSampleCopy(
  template: SampleTemplate,
  root: string,
  pluginVersion: string,
): { path: string; name: string; made: boolean } {
  const before = existingSample(root);
  if (before) return { path: before, name: template.name, made: false };
  mkdirSync(root, { recursive: true });
  const dir = freeFolder(root, SAMPLE_SLUG);
  try {
    cpSync(template.dir, dir, {
      recursive: true,
      filter: (src) =>
        !LEFT_OUT.has(path.basename(src)) ||
        path.resolve(src) === path.resolve(template.dir),
    });
    for (const rel of REPO_ONLY) rmSync(path.join(dir, rel), { force: true });
    const pkgFile = path.join(dir, "package.json");
    const pkg = JSON.parse(readFileSync(pkgFile, "utf8")) as Record<
      string,
      unknown
    >;
    writeFileSync(
      pkgFile,
      `${JSON.stringify(samplePackageJson(pkg, pluginVersion), null, 2)}\n`,
      "utf8",
    );
    if (!existsSync(path.join(dir, ".gitignore")))
      writeFileSync(
        path.join(dir, ".gitignore"),
        "node_modules\ndist\n",
        "utf8",
      );
    commitNewRepo(dir, `Start ${template.name}, the inspa sample app`);
    writeFileSync(
      path.join(dir, ".git", SAMPLE_MARKER),
      `${JSON.stringify({ name: template.name, from: template.from })}\n`,
      "utf8",
    );
  } catch (err) {
    // A half-made copy would be taken for a folder of the person's next time: remove it.
    rmSync(dir, { recursive: true, force: true });
    throw err;
  }
  return { path: dir, name: template.name, made: true };
}
