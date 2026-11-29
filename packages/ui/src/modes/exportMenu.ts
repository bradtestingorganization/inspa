/**
 * Export ▾ on an HTML/CSS project, for the new shell (#566 part 4, was #394; master doc › C07-HtmlCss, Decisions ›
 * "HTML/CSS projects": clean exports to a zip, Shopify sections and Webflow; shared sections as web components; no
 * CMS).
 *
 * Plain data, like `shellDepth`: the new shell (`@inspa/editor`) can't import `@inspa/ui`, so the host calls
 * `exportMenu(...)` and hands the result to the project island, which renders the items and calls `runExport` on a
 * click.
 *
 * - **Only what the server serves**: `targets` is the list the local server reports (`EXPORT_TARGETS` of
 *   `@inspa/core`'s `html-export/export.ts`); an item shows only for a served target inspa knows, so there is never a
 *   dead item. No served target, no menu.
 * - **HTML/CSS only**: a repo project gets no Export item (null).
 * - **Depth follows the file** (Decisions › "Files, not modes"): labels are the same everywhere ("Zip", "Shopify
 *   sections", "Webflow"); a draft's detail line says what you get in plain words, a file with code behind it adds
 *   the file names. No file paths in a draft.
 * - **The last line**: with Cloud connected, "Or keep private versions in Cloud." plus the no-CMS note; without it,
 *   only the note. Decisions (29 Nov: "a prototyping format, not a hosting product … private versions in Cloud")
 *   replaced C07's "host it on Cloud with versions", so the line offers versions, not hosting.
 *
 * `runExport(target, fetchImpl)` posts `{ target }` to `POST /api/static/export`, saves the zip as
 * `<project>-site.zip` (`-web-components`, `-shopify`, `-webflow` for the others) through `save` (the desktop app
 * passes its save dialog; a browser download otherwise), and returns a plain sentence on failure. One export runs at a
 * time: a second click while one is pending does nothing.
 */
import type { FileDepth } from "./fileDepth.js";
import { hasCode } from "./fileDepth.js";

/** The export targets the menu knows, in C07's order (web components last: C07 shows them as shared sections). */
export const EXPORT_MENU_TARGETS = ["zip", "shopify", "webflow", "web-components"] as const;
export type ExportMenuTarget = (typeof EXPORT_MENU_TARGETS)[number];

export const EXPORT_API_PATH = "/api/static/export";
export const EXPORT_NOTE = "No CMS: inspa isn't a site builder.";
export const EXPORT_CLOUD_LINE = "Or keep private versions in Cloud.";

interface TargetCopy {
  label: string;
  /** What you get, in plain words (a draft). */
  plain: string;
  /** What you get, with file names (a file with code behind it). */
  files: string;
  suffix: string;
}

const COPY: Readonly<Record<ExportMenuTarget, TargetCopy>> = {
  zip: {
    label: "Zip",
    plain: "The whole site, ready for any host",
    files: "Pages, styles and assets, partials filled in",
    suffix: "site",
  },
  shopify: {
    label: "Shopify sections",
    plain: "Sections for a Shopify theme, text editable in the theme editor",
    files: "sections/*.liquid, snippets/inspa-tokens.liquid, assets/",
    suffix: "shopify",
  },
  webflow: {
    label: "Webflow",
    plain: "Ready for Webflow's import",
    files: "One stylesheet, class selectors only, variables.json",
    suffix: "webflow",
  },
  "web-components": {
    label: "Web components",
    plain: "The site, with its shared sections as tags for any site",
    files: "components/index.js and one <site-*> element per partial",
    suffix: "web-components",
  },
};

export interface ExportMenuItem {
  target: ExportMenuTarget;
  label: string;
  detail: string;
}

export interface ExportMenu {
  label: "Export";
  items: ExportMenuItem[];
  /** The Cloud line, only when Cloud is connected. */
  cloud: string | null;
  note: string;
}

export interface ExportMenuInput {
  /** `html-css` for an HTML/CSS project; anything else is a repo and gets no menu. */
  projectKind: "html-css" | "repo";
  /** The targets the server reports as served. */
  targets: readonly string[];
  depth: FileDepth;
  /** Whether Inspa Cloud is connected. */
  cloud: boolean;
}

/** The Export menu for a project, or null when it has none (a repo, or nothing served). */
export function exportMenu({ projectKind, targets, depth, cloud }: ExportMenuInput): ExportMenu | null {
  if (projectKind !== "html-css") return null;
  const served = new Set(targets);
  const items = EXPORT_MENU_TARGETS.filter((t) => served.has(t)).map((target) => ({
    target,
    label: COPY[target].label,
    detail: hasCode(depth) ? COPY[target].files : COPY[target].plain,
  }));
  if (items.length === 0) return null;
  return { label: "Export", items, cloud: cloud ? EXPORT_CLOUD_LINE : null, note: EXPORT_NOTE };
}

/** `Spring campaign` → `spring-campaign-site.zip` (the target's suffix in place of `site`). */
export function exportFilename(project: string, target: ExportMenuTarget): string {
  const slug = project
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${slug || "project"}-${COPY[target].suffix}.zip`;
}

/** Save a file the browser way: an `<a download>` click. */
export function downloadFile(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export type ExportOutcome =
  | { ok: true; filename: string; bytes: number }
  | { ok: false; error: string }
  /** Another export was still running; nothing was sent. */
  | { ok: false; busy: true };

export interface RunExportOptions {
  /** The project's name, for the file name. */
  project?: string;
  /** Saves the file: the desktop app's save dialog, or a browser download (the default). */
  save?: (blob: Blob, filename: string) => void | Promise<void>;
  /** The server's origin, e.g. `http://127.0.0.1:4321`; same origin when empty. */
  base?: string;
}

export const EXPORT_FAILED = "Couldn't export the site. Try again in a moment.";
export const EXPORT_UNREACHABLE = "Couldn't reach inspa to export the site. Check that it's still running, then try again.";
export const EXPORT_UNAVAILABLE = "This export isn't available for this project.";

let pending = false;

/** Whether an export is running (the menu shows its items as busy). */
export function exportPending(): boolean {
  return pending;
}

/** Export `target` and save it (see the file header). */
export async function runExport(
  target: ExportMenuTarget,
  fetchImpl: typeof fetch = fetch,
  { project = "project", save = downloadFile, base = "" }: RunExportOptions = {},
): Promise<ExportOutcome> {
  if (pending) return { ok: false, busy: true };
  pending = true;
  try {
    let res: Response;
    try {
      res = await fetchImpl(`${base}${EXPORT_API_PATH}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target }),
      });
    } catch {
      return { ok: false, error: EXPORT_UNREACHABLE };
    }
    if (res.status === 400 || res.status === 404) return { ok: false, error: EXPORT_UNAVAILABLE };
    if (!res.ok || !/application\/zip/i.test(res.headers.get("Content-Type") ?? "")) return { ok: false, error: EXPORT_FAILED };
    const blob = await res.blob();
    const filename = exportFilename(project, target);
    try {
      await save(blob, filename);
    } catch {
      return { ok: false, error: `Couldn't save ${filename}. Try again, or pick another folder.` };
    }
    return { ok: true, filename, bytes: blob.size };
  } catch {
    return { ok: false, error: EXPORT_FAILED };
  } finally {
    pending = false;
  }
}
