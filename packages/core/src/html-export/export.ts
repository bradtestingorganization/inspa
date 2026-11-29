/**
 * Export an HTML/CSS project (#301, P2-5): `exportSiteZip(dir)` is the zip of {@link collectSite}, the artifact
 * Export → Zip downloads and Inspa Cloud hosts as a version.
 *
 * {@link staticExportResponse} is the whole of `POST /api/static/export` (`{ target: "zip" }`) as a plain value, so
 * the local server's route is one line: `send(res, staticExportResponse(root, body))`. The route itself is
 * registered by the engine lane (packages/cli is theirs); nothing here touches HTTP.
 */
import path from "node:path";
import { collectSite, type SiteFile } from "./site.js";
import { writeZip } from "./zip.js";

export const EXPORT_TARGETS = ["zip"] as const;
export type ExportTarget = (typeof EXPORT_TARGETS)[number];

export interface SiteExport {
  zip: Buffer;
  files: SiteFile[];
  /** Problems the browser would show too (a missing partial, an include loop). */
  warnings: string[];
}

/** The site in project folder `dir`, zipped (byte-identical for the same tree). */
export function exportSiteZip(dir: string): SiteExport {
  const warnings: string[] = [];
  const files = collectSite(dir, { warnings });
  return { zip: writeZip(files), files, warnings };
}

/** A download name for the project's zip: its folder name as a slug, `site.zip` when that is empty. */
export function exportFileName(dir: string): string {
  const slug = path
    .basename(path.resolve(dir))
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "");
  return `${slug || "site"}.zip`;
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
    out = exportSiteZip(root);
  } catch (e) {
    return json(500, { error: `Could not export the site: ${(e as Error).message}` });
  }
  return {
    status: 200,
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${exportFileName(root)}"`,
      "Content-Length": String(out.zip.length),
      "Cache-Control": "no-store",
      "X-Inspa-Export-Warnings": encodeURIComponent(JSON.stringify(out.warnings)),
    },
    body: out.zip,
  };
}
