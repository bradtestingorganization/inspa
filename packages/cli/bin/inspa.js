#!/usr/bin/env node
// Committed (not built) so npm can link the `inspa` bin at install time,
// before `npm run build` has produced dist/.
let cli;
try {
  cli = await import("../dist/index.js");
} catch (error) {
  if (error && error.code === "ERR_MODULE_NOT_FOUND") {
    process.stderr.write("inspa: not built yet. Run `npm run build` in product/ first.\n");
    process.exit(1);
  }
  throw error;
}
// Pre-rename env vars and settings folder (#1641): read once, before anything else.
cli.applyLegacyUserState();
const code = await cli.run(process.argv.slice(2), {
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
  color: Boolean(process.stdout.isTTY) && !process.env.NO_COLOR,
});
process.exit(code);
