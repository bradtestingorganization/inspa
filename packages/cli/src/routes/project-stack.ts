/**
 * What the app is built with, for the editor's Design tab › Project rows (#165; master doc › C03 Canvas,
 * right pane "Design" › Project): `framework` ("Vite + React") and `styling` ("Tailwind v4").
 *
 * Both answer from files alone and never throw. A value that can't be told is undefined, and
 * `GET /api/config` then leaves its field out (the editor leaves the row out).
 */
import path from "node:path";
import { detectTailwind, walkProjectFiles } from "@inspa/core";
import { detectProject, nodeDetectFs } from "../detect/index.js";
import { supportLabel } from "../doctor-support.js";

/**
 * The framework as a display label: `Vite + React`, `Next.js + React`, `Astro`, ... (`supportLabel`'s
 * names, with `+ React` when the project has React and the name doesn't already say it).
 */
export function projectFramework(root: string | undefined): string | undefined {
  if (!root) return undefined;
  const project = detectProject(root, nodeDetectFs);
  if (project.framework === "unknown") return undefined;
  const label = supportLabel(project.framework, null);
  return project.reactMajor !== null && !/\bReact\b/.test(label) ? `${label} + React` : label;
}

const CSS_MODULE = /\.module\.css$/;

/**
 * How the app is styled: `Tailwind v4` / `Tailwind v3` (core `detectTailwind`), else `CSS Modules` when
 * any `*.module.css` file is in the project, else `Plain CSS` when any `.css` file is. Undefined otherwise
 * (no stylesheets at all: CSS-in-JS, Sass only, ...).
 */
export function projectStyling(root: string | undefined): string | undefined {
  if (!root) return undefined;
  const tailwind = detectTailwind(root);
  if (tailwind) return `Tailwind v${tailwind.version}`;
  let files: string[];
  try {
    files = walkProjectFiles(root);
  } catch {
    return undefined;
  }
  const names = files.map((f) => path.basename(f));
  if (names.some((n) => CSS_MODULE.test(n))) return "CSS Modules";
  if (names.some((n) => n.endsWith(".css"))) return "Plain CSS";
  return undefined;
}
