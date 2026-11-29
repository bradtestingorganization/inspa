/**
 * `inspa export --zip [out.zip] [--web-components]`: Export → Zip from a terminal, in an HTML/CSS project (#381;
 * the export itself is `@inspa/core`'s `exportSiteZip`, #301 and #566). The same zip `POST /api/static/export` sends.
 *
 * Without `out`, the zip goes next to the project folder (`../<folder>.zip`), not into it: the export ships every
 * other file in the folder, so a zip written inside it would be inside the next one.
 */
import { writeFileSync } from "node:fs";
import path from "node:path";
import { exportFileName, exportSiteZip } from "@inspa/core";
import { isStaticProject } from "./project.js";

export const EXPORT_HELP = `Usage: inspa export --zip [<out.zip>] [--web-components]

Export this HTML/CSS project as a zip: every page with its shared sections filled in, the styles and
assets, and links made relative, so it opens from the file, from a sub-folder or from any static host.
Partials, the include script, README, handoffs/, inspa/ and dotted files are left out.

Without <out.zip>, it is written next to this folder as <folder>.zip (not inside it, where the
next export would pick it up).

Options:
  --zip              Write the site as a zip (the only format for now)
  --web-components   Also add the shared sections as web components (components/*.js, index.js)
  -h, --help         Show this help
`;

export interface ExportArgs {
  zip: boolean;
  webComponents: boolean;
  out?: string;
  help: boolean;
}

export class ExportUsageError extends Error {}

export function parseExportArgs(argv: readonly string[]): ExportArgs {
  const args: ExportArgs = { zip: false, webComponents: false, help: false };
  for (const a of argv) {
    if (a === "--zip") args.zip = true;
    else if (a === "--web-components") args.webComponents = true;
    else if (a === "-h" || a === "--help") args.help = true;
    else if (a.startsWith("-")) throw new ExportUsageError(`Unknown option ${a}.`);
    else if (args.out !== undefined) throw new ExportUsageError(`Give one output file (got "${args.out}" and "${a}").`);
    else args.out = a;
  }
  if (!args.help && !args.zip) throw new ExportUsageError("Say what to export: --zip.");
  return args;
}

/** True when `file` sits in the project's shipped files (inside `root`, under no dotted folder). */
function wouldShip(root: string, file: string): boolean {
  const rel = path.relative(root, file);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return false;
  return !rel.split(path.sep).some((part) => part.startsWith("."));
}

export function runExport(argv: readonly string[], io: { out: (t: string) => void; err: (t: string) => void }, cwd: string): number {
  let args: ExportArgs;
  try {
    args = parseExportArgs(argv);
  } catch (e) {
    io.err(`inspa export: ${(e as Error).message}\n\n${EXPORT_HELP}`);
    return 1;
  }
  if (args.help) {
    io.out(EXPORT_HELP);
    return 0;
  }
  const root = path.resolve(cwd);
  if (!isStaticProject(root)) {
    io.err("inspa export: this folder is not an HTML/CSS project (it needs an index.html and no dev server of its own).\n");
    return 1;
  }
  const out = args.out ? path.resolve(root, args.out) : path.join(path.dirname(root), exportFileName(root));
  try {
    const { zip, files, warnings } = exportSiteZip(root, { webComponents: args.webComponents });
    writeFileSync(out, zip);
    for (const w of warnings) io.out(`warning: ${w}\n`);
    io.out(`Wrote ${out} (${files.length} files, ${zip.length} bytes).\n`);
    if (wouldShip(root, out)) io.out("That file is inside the project, so the next export will include it. Write it outside the folder to keep it out.\n");
    return 0;
  } catch (e) {
    io.err(`inspa export: could not export the site: ${(e as Error).message}\n`);
    return 1;
  }
}
