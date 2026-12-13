#!/usr/bin/env node
// Committed (not built) so npm can link the `inspa` bin at install time,
// before `npm run build` has produced dist/.
import { realpathSync } from "node:fs";
import module from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

// Daemon start < 1 s (#531, master doc › E14-System › SY-6): most of a start is Node compiling the modules it
// loads (TypeScript's compiler alone is about 9 MB of JavaScript). The compile cache keeps V8's compiled code on
// disk (Node's own folder in the OS temp dir), so every start after the first skips that work. Node 22.1 and up;
// older Nodes start as before. NODE_DISABLE_COMPILE_CACHE=1 turns it off. A default import, not a named one: a
// missing named export would stop the bin from starting at all on Node 20.
module.enableCompileCache?.();

// The desktop app's "Install the inspa command" shim (ON-7b, #1671) is a symlink (macOS, Linux) or a .cmd
// (Windows) that runs this file from any folder. Resolve this file's real path before loading anything
// beside it, so a symlink works even when Node is told to keep symlinked paths (--preserve-symlinks-main).
const here = realpathSync(fileURLToPath(import.meta.url));

let cli;
try {
  cli = await import(new URL("../dist/index.js", pathToFileURL(here)).href);
} catch (error) {
  if (error && error.code === "ERR_MODULE_NOT_FOUND") {
    process.stderr.write("inspa: not built yet. Run `npm run build` at the root of the inspa checkout first.\n");
    process.exit(1);
  }
  throw error;
}
const code = await cli.run(
  process.argv.slice(2),
  {
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
    color: Boolean(process.stdout.isTTY) && !process.env.NO_COLOR,
  },
  undefined,
  { captureCrashes: true },
);
process.exit(code);
