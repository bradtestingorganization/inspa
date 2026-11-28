// Write a source file in one step (#298): write a temp file next to it, then rename it over
// the original. A plain writeFile truncates first, and the app's Vite dev server can read the
// file in that moment: it then hot-reloads an empty module ("export removed"), and its watcher
// can drop the follow-up change event, so the app stays blank until the file changes again.
// A rename is atomic, so every read sees either the old file or the whole new one.
import { chmod, rename, rm, stat, writeFile } from "node:fs/promises";

let counter = 0;

/**
 * `mode` sets the file's permission bits (e.g. 0o755 from a git tree); without it an existing
 * file keeps its own mode and a new one gets the default.
 */
export async function writeFileAtomic(
  file: string,
  data: string | Uint8Array,
  encoding?: BufferEncoding,
  modeOverride?: number,
): Promise<void> {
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
    await rename(tmp, file);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}
