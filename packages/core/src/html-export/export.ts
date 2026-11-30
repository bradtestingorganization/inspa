/**
 * Export an HTML/CSS project (#301, P2-5): `exportSiteZip(dir)` is the zip of {@link collectSite}, the artifact
 * Export → Zip downloads and Inspa Cloud hosts as a version.
 *
 * {@link staticExportResponse} is the whole of `POST /api/static/export` (`{ target: "zip" }`) as a plain value, so
 * the local server's route is one line: `send(res, staticExportResponse(root, body))`. The route itself is
 * registered by the engine lane (packages/cli is theirs); nothing here touches HTTP.
 */
import path from "node:path";
import { exportShopifyZip } from "./shopify.js";
import { collectSite, type SiteFile } from "./site.js";
import { readPartials, webComponents } from "./web-components.js";
import { exportWebflowZip } from "./webflow.js";
import { writeZip } from "./zip.js";

/**
 * The targets `POST /api/static/export` serves; the Export menu offers only these. `zip`: the site; `web-components`:
 * the site plus its shared sections as web components (`components/`); `shopify`: theme sections (`sections/`,
 * `snippets/`, `assets/`); `webflow`: one stylesheet of class selectors, `variables.json` and `WEBFLOW.md`.
 */
export const EXPORT_TARGETS = ["zip", "web-components", "shopify", "webflow"] as const;
export type ExportTarget = (typeof EXPORT_TARGETS)[number];

export interface SiteExport {
  zip: Buffer;
  files: SiteFile[];
  /** Problems the browser would show too (a missing partial, an include loop). */
  warnings: string[];
}

export interface ExportOptions {
  /** Add the shared sections as web components: `components/<tag>.js`, `index.js`, `README.md` (#566). */
  webComponents?: boolean;
}

/** The site in project folder `dir`, zipped (byte-identical for the same tree). */
export function exportSiteZip(dir: string, opts: ExportOptions = {}): SiteExport {
  const warnings: string[] = [];
  let files = collectSite(dir, { warnings });
  if (opts.webComponents) {
    const sheets = files.filter((f) => /\.css$/i.test(f.path));
    files = [...files, ...webComponents(readPartials(dir), sheets).files].sort((a, b) => (a.path < b.path ? -1 : 1));
  }
  return { zip: writeZip(files), files, warnings };
}

/** A download name for the project's zip: its folder name as a slug, `site.zip` when that is empty. */
export function exportFileName(dir: string, target: ExportTarget = "zip"): string {
  const slug = path
    .basename(path.resolve(dir))
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "");
  return `${slug || "site"}${target === "shopify" || target === "webflow" ? `-${target}` : ""}.zip`;
}

export interface ExportResponse {
  status: number;
  headers: Record<string, string>;
  body: Buffer | string;
}

const json = (status: number, value: unknown): ExportResponse => ({
  status,
  headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  body: JSON.stringify(value),
});

/**
 * The response to `POST /api/static/export` with `body` (the parsed JSON request) for the project at `root`:
 * 200 with the zip as an attachment, 400 for an unknown target, 500 when the folder can't be read. Warnings ride in
 * an `X-Inspa-Export-Warnings` header (a URI-encoded JSON array) so the download stays the plain file.
 */
export function staticExportResponse(root: string, body: unknown): ExportResponse {
  const target = (body as { target?: unknown } | null | undefined)?.target ?? "zip";
  if (!(EXPORT_TARGETS as readonly unknown[]).includes(target)) {
    return json(400, { error: `Unknown export target ${JSON.stringify(target)}; expected one of: ${EXPORT_TARGETS.join(", ")}.` });
  }
  let out: SiteExport;
  try {
    out =
      target === "shopify"
        ? exportShopifyZip(root)
        : target === "webflow"
          ? exportWebflowZip(root)
          : exportSiteZip(root, { webComponents: target === "web-components" });
  } catch (e) {
    return json(500, { error: `Could not export the site: ${(e as Error).message}` });
  }
  return {
    status: 200,
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${exportFileName(root, target as ExportTarget)}"`,
      "Content-Length": String(out.zip.length),
      "Cache-Control": "no-store",
      "X-Inspa-Export-Warnings": encodeURIComponent(JSON.stringify(out.warnings)),
    },
    body: out.zip,
  };
}
