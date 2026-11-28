// Loaded into the launcher with `node --import data:...` by the desktop shell (src/launcher.rs).
// When the shell goes away for any reason, including a crash, the kernel closes the stdin pipe it held;
// the launcher then gets SIGTERM, its normal "close and stop every project session" path, and exits by force
// if that takes longer than 15 s. The ppid check covers a stdin that was somehow redirected.
// Each project session watches the launcher the same way (packages/cli/src/launcher/owned.ts).
// Main thread only: `--import` runs in every worker thread too, where stdin is the worker's own (ended at once)
// and process.pid is still the launcher's, so a watcher there would stop the launcher a moment after it started one.
import { isMainThread } from "node:worker_threads";

if (isMainThread) {
  const parent = process.ppid;
  let stopping = false;
  const stop = (why) => {
    if (stopping) return;
    stopping = true;
    // The shell logs the launcher's stderr: say why, since on Windows the SIGTERM below ends the process at once.
    try {
      process.stderr.write(`[watch-parent] stopping the launcher: ${why}\n`);
    } catch {
      // stderr is gone with the shell: nothing to tell, stop all the same
    }
    setTimeout(() => process.exit(1), 15000).unref();
    process.kill(process.pid, "SIGTERM");
  };
  process.stdin.on("end", () => stop("the shell closed the lifeline (stdin ended)"));
  process.stdin.on("error", (e) => stop(`the lifeline failed (${e && e.code})`));
  process.stdin.resume();
  // On Windows `process.ppid` is looked up in a process snapshot on every read and is -1 when that fails: only a
  // real, different parent counts, and only when seen twice in a row.
  let changed = 0;
  setInterval(() => {
    const now = process.ppid;
    changed = now > 0 && now !== parent ? changed + 1 : 0;
    if (changed >= 2) stop(`the parent changed from ${parent} to ${now}`);
  }, 1000).unref();
}
