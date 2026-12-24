import { expect, type Page } from "@playwright/test";

/**
 * Watches the page's main thread from now on (SY-6); `longTasks` reads the tasks that worked over 50 ms, in ms.
 * From Chrome's trace, the smaller of a task's elapsed and CPU time. A `longtask` entry is elapsed time only, so it also
 * counts the wait for a CPU on a shard two workers share (52 and 55 ms in CI for tasks that take 10 to 17); and some
 * virtual machines count CPU time in lumps, so a 1 ms task can read 52.
 */
export async function watchLongTasks(page: Page) {
  await page
    .context()
    .browser()!
    .startTracing(page, { categories: ["disabled-by-default-devtools.timeline"] });
}
export async function longTasks(page: Page): Promise<number[]> {
  const trace = JSON.parse((await page.context().browser()!.stopTracing()).toString()) as {
    traceEvents: { name: string; pid: number; tid: number; dur?: number; tdur?: number; args?: { name?: string } }[];
  };
  const mains = new Set(trace.traceEvents.filter((e) => e.name === "thread_name" && e.args?.name === "CrRendererMain").map((e) => `${e.pid}:${e.tid}`));
  const tasks = trace.traceEvents.filter((e) => e.name === "RunTask" && e.tdur !== undefined && mains.has(`${e.pid}:${e.tid}`));
  expect(tasks.length, "the trace has the main thread's tasks").toBeGreaterThan(0);
  return tasks.map((e) => Math.min(e.dur ?? 0, e.tdur!) / 1000).filter((ms) => ms > 50);
}
