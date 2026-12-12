// Preloaded into every Node process of a `core-map.mjs run` (NODE_OPTIONS --import, #1135): when the process is the
// `inspa` CLI, it leaves `daemon-<pid>.started` in the coverage folder, so `reduce` can tell a daemon that wrote its
// coverage from one that was SIGKILLed before it could (V8 names its file coverage-<pid>-<time>-<n>.json). This
// catches every way a spec starts `inspa` (startInspa, a spec's own spawn, `inspa desktop`), with no edit to them.
// It must never break the process it runs in: any error is ignored.
import { realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const bin = fileURLToPath(new URL("../packages/cli/bin/inspa.js", import.meta.url));

/** Whether `script` (argv[1]) is the inspa CLI's bin, through any symlink (node_modules/.bin/inspa). */
export function isInspaBin(script, real = realpathSync) {
  if (!script) return false;
  try {
    return real(script) === real(bin);
  } catch {
    return false;
  }
}

const dir = process.env.NODE_V8_COVERAGE;
if (dir && isInspaBin(process.argv[1])) {
  try {
    writeFileSync(join(dir, `daemon-${process.pid}.started`), `${JSON.stringify(process.argv.slice(2))}\n`);
  } catch {
    /* the map then reads this daemon as not started, as before this preload */
  }
}
