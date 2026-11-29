// The launcher helper's `stop()` (#491): once it resolves, nothing the launcher started still runs, so a `start()`
// right after it can open the same project again. Project sessions lead process groups of their own, out of reach of
// the helper's SIGKILL of the launcher's group: before #491 a session the launcher had not finished stopping outlived
// `stop()` and still held its project's `.inspa/lock`, and launcher-recents' reopen hit "Inspa is already running".
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { isWindows, makeDemoCopy, removeDir, runningOf } from "./helpers.js";
import { startLauncher, type E2eLauncher } from "./launcher-helpers.js";

let launcher: E2eLauncher | undefined;
let project = "";

test.beforeAll(() => {
  project = makeDemoCopy(".e2e-launcher-stop-"); // a dot name: not matched by the `examples/*` npm workspace glob
});

test.afterAll(async () => {
  await launcher?.close();
  if (project) await removeDir(project);
});

async function open(l: E2eLauncher, path: string): Promise<{ status: number; body: { editorUrl?: string; error?: string } }> {
  const res = await fetch(new URL("/api/launcher/open", l.url), {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Inspa-Token": l.token },
    body: JSON.stringify({ path }),
  });
  return { status: res.status, body: (await res.json()) as { editorUrl?: string; error?: string } };
}

const lockPid = (root: string): number => (JSON.parse(readFileSync(join(root, ".inspa", "lock"), "utf8")) as { pid: number }).pid;

test("stop() resolves only when the launcher's project sessions are gone, so the project opens again at once", async () => {
  test.skip(isWindows, "taskkill /T /F stops the whole tree at once on Windows");
  test.setTimeout(300_000);
  launcher = await startLauncher();

  const opened = await open(launcher, project);
  expect(opened.body.error).toBeUndefined();
  expect(opened.status).toBe(200);
  const session = lockPid(project);
  expect(runningOf([session])).toEqual([session]);

  await launcher.stop();
  expect(runningOf([session])).toEqual([]);

  await launcher.start();
  const again = await open(launcher, project);
  expect(again.body.error).toBeUndefined();
  expect(again.status).toBe(200);
  expect(lockPid(project)).not.toBe(session);
});
