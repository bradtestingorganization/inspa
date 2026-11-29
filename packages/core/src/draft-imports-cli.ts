/**
 * The draft import boundary as a command (#392), for lint and CI:
 *
 *   node packages/core/dist/draft-imports-cli.js <root>
 *
 * Prints every {@link checkDraftImports} finding under `<root>`, one per line
 * (`file:line specifier (rule: why)`), and exits 1 when there are any, 0 when there are none (a
 * project with no `inspa/` folder has none). A missing argument or a root that isn't a folder exits 2.
 * It only reads.
 */
import { statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { checkDraftImports, formatDraftImportFinding } from "./draft-imports.js";

export const USAGE = `Usage: node packages/core/dist/draft-imports-cli.js <project root>

Checks the draft import boundary: a draft under inspa/drafts/ imports only what the app could,
and the app never imports a draft. Prints one line per finding; exits 1 when there are any.`;

export interface DraftImportsCliIo {
  log?: (line: string) => void;
  error?: (line: string) => void;
}

/** Runs the check and returns the exit code: 0 clean, 1 findings, 2 a usage error. */
export function main(argv: string[], io: DraftImportsCliIo = {}): number {
  const log = io.log ?? ((l: string) => console.log(l));
  const error = io.error ?? ((l: string) => console.error(l));
  if (argv.includes("-h") || argv.includes("--help")) {
    log(USAGE);
    return 0;
  }
  if (argv.length !== 1 || !argv[0]) {
    error(USAGE);
    return 2;
  }
  const root = path.resolve(argv[0]);
  let isDir: boolean;
  try {
    isDir = statSync(root).isDirectory();
  } catch {
    isDir = false;
  }
  if (!isDir) {
    error(`Not a folder: ${argv[0]}`);
    return 2;
  }
  const findings = checkDraftImports(root);
  for (const f of findings) log(formatDraftImportFinding(f));
  return findings.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
