// Holding the fake agent (INSPA_FAKE_HOLD_FILE, packages/core/src/agent/index.ts): the spec, not a
// clock, decides when an edit goes on. For specs that must look at an edit while it is still running:
//
//   hold = fakeHold(app);                                // in beforeAll, after makeDemoCopy
//   const started = await startInspa(app, hold.env);
//   ... Apply, then everything that must be true while the edit runs (progress, Stop, a reload) ...
//   hold.release();                                      // now it edits; wait for "done" as usual
//   hold.hold();                                         // only if a later edit must be held again
//   hold.remove();                                       // in afterAll
//
// Every fake-agent run of that `inspa` waits while the file is missing: an edit, a Retry, each of
// 3 options. A hold that is never released fails the edit after 120 s with a message naming the file.
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

export interface FakeHold {
  /** For `startInspa(app, hold.env)`. */
  env: { INSPA_FAKE_HOLD_FILE: string };
  /** Let the held runs, and every later one, go on (creates the file). */
  release(): void;
  /** Hold the runs that start from now on (deletes the file). A new hold starts out held. */
  hold(): void;
  /** Delete the file for good; call it in afterAll. */
  remove(): void;
}

/**
 * A hold for the `inspa` a spec starts on its demo copy `app`. The file is named after the copy
 * (unique per run) but lives in the OS temp dir, not in the copy: nothing of the project changes
 * when it appears, so no file watcher, git status or History step can see it.
 */
export function fakeHold(app: string): FakeHold {
  const file = join(tmpdir(), `${basename(app)}.fake-hold`);
  const remove = () => rmSync(file, { force: true });
  remove();
  return {
    env: { INSPA_FAKE_HOLD_FILE: file },
    release: () => writeFileSync(file, ""),
    hold: remove,
    remove,
  };
}
