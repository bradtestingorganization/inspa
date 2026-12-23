/**
 * HTML/CSS projects (the HTML/CSS workflow docs page): a folder of `.html` pages, `styles/tokens.css` and
 * `components/` partials, with no build step and no framework. Inspa serves it itself (./server.ts).
 *
 * - `isStaticProject(dir)`: the folder has an `index.html` and nothing that runs a dev server of its own
 *   (no Vite or Next config, no `dev` script). Such a folder opens in Inspa like any app.
 * - `createStaticProject(root, name)`: the launcher's "New HTML/CSS project": copies the template
 *   (product/templates/html-css) into a new folder under `root`, puts the name in, and commits it, so the
 *   first hand-off has a base to diff against.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findNextConfig, findViteConfig } from "../devserver.js";
import { projectSlug, type NewProject } from "../launcher/starter.js";

/** A folder under `root` for `slug` that does not exist yet: `slug`, then `slug-2`, `slug-3`… */
function freeFolder(root: string, slug: string): string {
  for (let i = 1; i < 1000; i++) {
    const dir = path.join(root, i === 1 ? slug : `${slug}-${i}`);
    if (!existsSync(dir)) return dir;
  }
  throw new Error(`Too many projects named ${slug} in ${root}`);
}

/** A `start` script that serves the app itself: its index.html is only the bundler's input. */
const BUNDLER = /\b(webpack|parcel|vite|rsbuild|astro|next|react-scripts)\b/;

/** True for a folder Inspa serves as plain HTML/CSS (see the file header). */
export function isStaticProject(dir: string): boolean {
  if (!existsSync(path.join(dir, "index.html"))) return false;
  if (findViteConfig(dir) || findNextConfig(dir)) return false;
  try {
    const pkg = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as { scripts?: Record<string, unknown> };
    if (typeof pkg.scripts?.dev === "string" && pkg.scripts.dev.trim()) return false;
    if (BUNDLER.test(String(pkg.scripts?.start ?? ""))) return false;
  } catch {
    /* no package.json (or not one Inspa can read): nothing else would serve it */
  }
  return true;
}

/**
 * The template folder. In the repository (and the desktop app, which runs the CLI from it) it is
 * product/templates/html-css, four levels up from packages/cli/{src,dist}/static. `INSPA_HTML_TEMPLATE` overrides.
 */
export function templateDir(): string {
  if (process.env.INSPA_HTML_TEMPLATE) return process.env.INSPA_HTML_TEMPLATE;
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [path.resolve(here, "..", "..", "templates", "html-css"), path.resolve(here, "..", "..", "..", "..", "templates", "html-css")];
  const found = candidates.find((c) => existsSync(path.join(c, "index.html")));
  if (!found) throw new Error(`The HTML/CSS template is missing (looked in ${candidates.join(" and ")}).`);
  return found;
}

/** The placeholder the template's files carry for the project's name. */
export const NAME_PLACEHOLDER = "__PROJECT_NAME__";

/** The template's files, by POSIX path relative to the project, with the name put in. */
export function staticTemplateFiles(name: string, from: string = templateDir()): Record<string, string> {
  const title = (name.trim() || "New project").replace(/[<>&"`$\\{}]/g, "");
  const files: Record<string, string> = {};
  const walk = (dir: string, rel: string) => {
    for (const entry of readdirSync(dir).sort()) {
      const abs = path.join(dir, entry);
      const relPath = rel ? `${rel}/${entry}` : entry;
      if (statSync(abs).isDirectory()) walk(abs, relPath);
      else files[relPath] = readFileSync(abs, "utf8").split(NAME_PLACEHOLDER).join(title);
    }
  };
  walk(from, "");
  return files;
}

const git = (cwd: string, args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();

/** Write a new HTML/CSS project under `root` and commit it (as the launcher's starter does). */
export function createStaticProject(root: string, name: string, from?: string): NewProject {
  const slug = projectSlug(name);
  mkdirSync(root, { recursive: true });
  const dir = freeFolder(root, slug);
  mkdirSync(dir, { recursive: true });
  for (const [file, text] of Object.entries(staticTemplateFiles(name, from))) {
    const at = path.join(dir, ...file.split("/"));
    mkdirSync(path.dirname(at), { recursive: true });
    writeFileSync(at, text, "utf8");
  }
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["add", "-A"]);
  let named: boolean;
  try {
    named = !!git(dir, ["config", "user.email"]);
  } catch {
    named = false;
  }
  const who = named ? [] : ["-c", "user.name=inspa", "-c", "user.email=inspa@localhost"];
  git(dir, [...who, "commit", "-q", "--no-gpg-sign", "-m", `Start ${name.trim() || slug} with inspa (HTML/CSS)`]);
  return { path: dir, name: name.trim() || slug, slug };
}
