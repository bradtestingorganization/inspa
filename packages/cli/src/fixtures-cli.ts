/**
 * `inspa fixtures import <file.har> [--name <name>] [--origin <url>]` (#242): a HAR exported from Chrome DevTools
 * (against staging, say) becomes `inspa/fixtures/<name>.json`, by the same rules the proxy records with
 * (`harToFixtures` in `@inspa/core`): same-origin API responses only, `content-type` the only header, credentials
 * redacted. The proxy answers from that file in replay or fallback mode, with no backend running.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { deriveStates, toMswHandlers } from "@inspa/core";
import { migrateFixtures } from "@inspa/data/node";
import { createFixtureStore, fixturesFilePath, importHarFile } from "./proxy/fixtures.js";

export const FIXTURES_HELP = `Usage: inspa fixtures import <file.har> [--name <name>] [--origin <url>]
       inspa fixtures export-msw [--name <name>] [--out <file>]
       inspa fixtures migrate [--write]

Turns the API responses in a HAR file (Chrome DevTools › Network › Export HAR) into
inspa/fixtures/<name>.json, so the canvas can show real data with no backend running.
Only the app's own JSON and fetch responses are kept: no pages, scripts, styles or images,
no cookies or authorization headers, and values that look like tokens are redacted,
in bodies and in URLs alike.

  --name <name>    The fixtures file (default: "default"). Lower case, digits, - and _.
  --origin <url>   The app's origin in the HAR (default: the origin of its first page).

export-msw writes inspa/fixtures/<name>.json as MSW handlers (handlers.ts by default) for
your own repo and Storybook: "handlers" as recorded, and "states" with its empty,
loading and error versions. Nothing is written into your app unless you run it.

  --out <file>     Where to write it (default: handlers.ts). An existing file is replaced.

migrate moves the old flat files (inspa/fixtures/<name>.json) into the new layout:
inspa/fixtures/_manifest.json and one folder per state (data/, empty/, error/), one file per
endpoint ("GET api.invoices.json"). Without --write it only lists what it would do. With
--write it writes the new files and moves the old ones to .inspa/recovered/fixtures/;
nothing is deleted.
`;

interface FixturesIO {
  out: (text: string) => void;
  err: (text: string) => void;
}

export function runFixtures(argv: readonly string[], io: FixturesIO, cwd: string): number {
  if (argv.length === 0 || argv.includes("-h") || argv.includes("--help")) {
    io.out(FIXTURES_HELP);
    return argv.length === 0 ? 1 : 0;
  }
  if (argv[0] === "export-msw") return exportMsw(argv.slice(1), io, cwd);
  if (argv[0] === "migrate") return migrate(argv.slice(1), io, cwd);
  if (argv[0] !== "import") {
    io.err(`inspa fixtures: unknown command "${argv[0]}"\n\n${FIXTURES_HELP}`);
    return 1;
  }
  let file: string | undefined;
  let name: string | undefined;
  let origin: string | undefined;
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i]!;
    const value = (): string | undefined => {
      const eq = arg.indexOf("=");
      if (eq > 0) return arg.slice(eq + 1);
      i++;
      return argv[i];
    };
    if (arg === "--name" || arg.startsWith("--name=")) name = value();
    else if (arg === "--origin" || arg.startsWith("--origin=")) origin = value();
    else if (!arg.startsWith("-") && file === undefined) file = arg;
    else {
      io.err(`inspa fixtures import: unexpected "${arg}"\n\n${FIXTURES_HELP}`);
      return 1;
    }
  }
  if (!file) {
    io.err(`inspa fixtures import: name the .har file\n\n${FIXTURES_HELP}`);
    return 1;
  }
  const harFile = path.resolve(cwd, file);
  if (!existsSync(harFile)) {
    io.err(`inspa fixtures import: ${file} does not exist\n`);
    return 1;
  }
  try {
    const result = importHarFile(harFile, cwd, { ...(name === undefined ? {} : { name }), ...(origin === undefined ? {} : { origin }) });
    io.out(
      `${result.added} fixture${result.added === 1 ? "" : "s"} from ${path.basename(harFile)} in ${path.relative(cwd, result.file)} (${result.total} in all).\n`,
    );
    return 0;
  } catch (err) {
    io.err(`inspa fixtures import: ${(err as Error).message}\n`);
    return 1;
  }
}

/** `inspa fixtures export-msw [--name <name>] [--out <file>]` (#243): a fixtures file's states as MSW v2 handlers. */
function exportMsw(argv: readonly string[], io: FixturesIO, cwd: string): number {
  let name = "default";
  let out = "handlers.ts";
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const eq = arg.indexOf("=");
    const value = eq > 0 ? arg.slice(eq + 1) : argv[++i];
    if ((arg === "--name" || arg.startsWith("--name=")) && value) name = value;
    else if ((arg === "--out" || arg.startsWith("--out=")) && value) out = value;
    else {
      io.err(`inspa fixtures export-msw: unexpected "${arg}"\n\n${FIXTURES_HELP}`);
      return 1;
    }
  }
  let file: string;
  try {
    file = fixturesFilePath(cwd, name);
  } catch (err) {
    io.err(`inspa fixtures export-msw: ${(err as Error).message}\n`);
    return 1;
  }
  if (!existsSync(file)) {
    io.err(`inspa fixtures export-msw: ${path.relative(cwd, file)} does not exist (record or import fixtures first)\n`);
    return 1;
  }
  const fixtures = createFixtureStore({ file }).list();
  if (fixtures.length === 0) {
    io.err(`inspa fixtures export-msw: ${path.relative(cwd, file)} has no fixtures\n`);
    return 1;
  }
  const target = path.resolve(cwd, out);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, toMswHandlers(deriveStates(fixtures, { name })));
  io.out(
    `MSW handlers for ${fixtures.length} fixture${fixtures.length === 1 ? "" : "s"} in ${path.relative(cwd, target)} (as recorded, empty, loading, error).\n`,
  );
  return 0;
}

/** `inspa fixtures migrate [--write]`: the old flat fixtures into the `@inspa/data` layout. */
function migrate(argv: readonly string[], io: FixturesIO, cwd: string): number {
  const bad = argv.find((a) => a !== "--write");
  if (bad) {
    io.err(`inspa fixtures migrate: unexpected "${bad}"\n\n${FIXTURES_HELP}`);
    return 1;
  }
  const write = argv.includes("--write");
  const { plan, written, moved } = migrateFixtures(cwd, { write });
  if (plan.sources.length === 0) {
    io.out("Nothing to migrate: no old flat fixtures files in inspa/fixtures.\n");
    return 0;
  }
  for (const f of plan.files) io.out(`  ${written ? "wrote" : "would write"} inspa/fixtures/${f.state}/${f.name}\n`);
  for (const c of plan.clashes) io.out(`  skipped ${c}: an earlier file already answers it\n`);
  io.out(
    written
      ? `${plan.files.length} files in the new layout from ${plan.sources.join(", ")}; ${moved.length} old files moved to .inspa/recovered/fixtures.\n`
      : `Dry run: ${plan.files.length} files from ${plan.sources.join(", ")}. Run with --write to apply; the old files are then moved to .inspa/recovered/fixtures.\n`,
  );
  return 0;
}
