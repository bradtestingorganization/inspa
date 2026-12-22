// Write a source file in one step (#298): write a temp file next to it, then rename it over
// the original. A plain writeFile truncates first, and the app's Vite dev server can read the
// file in that moment: it then hot-reloads an empty module ("export removed"), and its watcher
// can drop the follow-up change event, so the app stays blank until the file changes again.
// A rename is atomic, so every read sees either the old file or the whole new one.
import { chmodSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { chmod, rename, rm, stat, writeFile } from "node:fs/promises";
import { markInspaWrite } from "./write-marks.js";

let counter = 0;

/** Windows refuses to rename over a file that is open: the dev server reading it, say. It is for a moment, so try again for up to a second. */
const RETRIES = process.platform === "win32" ? 50 : 0;
const RETRY_MS = 20;
const isHeld = (e: unknown) => ["EPERM", "EACCES", "EBUSY"].includes((e as NodeJS.ErrnoException).code ?? "");

/**
 * `mode` sets the file's permission bits (e.g. 0o755 from a git tree); without it an existing
 * file keeps its own mode and a new one gets the default.
 */
export async function writeFileAtomic(file: string, data: string | Uint8Array, encoding?: BufferEncoding, modeOverride?: number): Promise<void> {
  const tmp = `${file}.inspa-${process.pid}-${++counter}.tmp`;
  const mode =
    modeOverride ??
    (await stat(file).then(
      (s) => s.mode & 0o7777,
      () => undefined,
    ));
  try {
    await writeFile(tmp, data, encoding);
    if (mode !== undefined) await chmod(tmp, mode);
    markInspaWrite(file);
    for (let left = RETRIES; ; left--) {
      try {
        await rename(tmp, file);
        break;
      } catch (e) {
        if (left <= 0 || !isHeld(e)) throw e;
        await new Promise((done) => setTimeout(done, RETRY_MS));
      }
    }
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

/**
 * The same write for synchronous callers (#239): `.inspa/controls.json` and the house rules are written
 * by request handlers that reply with the result, while the edit runner and the e2e specs read them.
 * A plain writeFileSync creates or truncates the file first, so a reader can see an empty file and
 * fall back to the defaults (`visualOnly` back on, say). Nothing else in this process runs between
 * the temp write and the rename.
 */
export function writeFileAtomicSync(file: string, data: string | Uint8Array, encoding?: BufferEncoding, modeOverride?: number): void {
  const tmp = `${file}.inspa-${process.pid}-${++counter}.tmp`;
  let mode = modeOverride;
  if (mode === undefined) {
    try {
      mode = statSync(file).mode & 0o7777;
    } catch {
      mode = undefined;
    }
  }
  try {
    writeFileSync(tmp, data, encoding);
    if (mode !== undefined) chmodSync(tmp, mode);
    markInspaWrite(file);
    for (let left = RETRIES; ; left--) {
      try {
        renameSync(tmp, file);
        break;
      } catch (e) {
        if (left <= 0 || !isHeld(e)) throw e;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RETRY_MS);
      }
    }
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}
