// Playwright project `clock-helper`: the page clock helper e2e/clock.ts (#1495), on static pages (no inspa, no demo).
//   1. A 10 s at-rest check (a toast with a 12 s auto-dismiss is still there after 10 s) runs in under 1 s of wall time.
//   2. It is a real check: a toast that leaves at 5 s fails it, and so does one that leaves through a chain of 1 s
//      timeouts or a 1 s interval (runFor fires every due timer, not each once), or through an in-page hop after the
//      timer (a MessageChannel message, the way React schedules renders).
//   3. The fake clock reaches the timers of an iframe (the app frame is one).
//   4. Without installClock first it refuses, rather than passing on timers that never fire.
import { expect, test } from "@playwright/test";
import { installClock, stillAfter } from "./clock.ts";

/** A page whose #toast leaves by `leave` (a script body that removes it). */
const page_ = (leave: string) => `<!doctype html><p id="toast">Saved</p><script>
  const remove = () => document.getElementById("toast")?.remove();
  ${leave}
</script>`;

test("a 10 s at-rest check runs in under 1 s of wall time", async ({ page }) => {
  await installClock(page);
  await page.setContent(page_("setTimeout(remove, 12_000);"));
  const toast = page.locator("#toast");
  const started = Date.now();
  await stillAfter(page, 10_000, () => expect(toast).toBeVisible({ timeout: 1_000 }));
  const wall = Date.now() - started;
  expect(wall, `wall time ${wall} ms`).toBeLessThan(1_000);
  // The clock really moved: 2 s more and the 12 s timer fires.
  await page.clock.runFor(2_500);
  await expect(toast).toHaveCount(0, { timeout: 1_000 });
});

for (const [name, leave] of [
  ["a 5 s timeout", "setTimeout(remove, 5_000);"],
  ["a chain of 1 s timeouts", "let n = 0; const tick = () => (++n === 6 ? remove() : setTimeout(tick, 1_000)); setTimeout(tick, 1_000);"],
  ["a 1 s interval", "let n = 0; setInterval(() => ++n === 6 && remove(), 1_000);"],
  // An in-page async hop after the timer, the way React schedules a render.
  ["a 5 s timeout and a MessageChannel hop", "const c = new MessageChannel(); c.port1.onmessage = remove; setTimeout(() => c.port2.postMessage(0), 5_000);"],
  ["a 5 s timeout and a microtask", "setTimeout(() => queueMicrotask(remove), 5_000);"],
] as const) {
  test(`a toast that leaves through ${name} fails the 10 s check`, async ({ page }) => {
    await installClock(page);
    await page.setContent(page_(leave));
    const toast = page.locator("#toast");
    const started = Date.now();
    const failed = await stillAfter(page, 10_000, () => expect(toast).toBeVisible({ timeout: 300 })).then(
      () => false,
      () => true,
    );
    expect(failed, "stillAfter must fail when the toast left within the window").toBe(true);
    expect(Date.now() - started).toBeLessThan(2_000);
  });
}

test("the fake clock reaches an iframe's timers", async ({ page }) => {
  await installClock(page);
  const inner = page_("setTimeout(remove, 5_000);").replaceAll('"', "&quot;");
  await page.setContent(`<!doctype html><iframe id="app" srcdoc="${inner}"></iframe>`);
  const toast = page.frameLocator("#app").locator("#toast");
  await expect(toast).toBeVisible();
  await stillAfter(page, 4_000, () => expect(toast).toBeVisible({ timeout: 1_000 }));
  await page.clock.runFor(1_500);
  await expect(toast).toHaveCount(0, { timeout: 1_000 });
});

test("stillAfter refuses without installClock", async ({ page }) => {
  await page.setContent(page_("setTimeout(remove, 5_000);"));
  await expect(stillAfter(page, 10_000, () => expect(page.locator("#toast")).toBeVisible())).rejects.toThrow(/installClock/);
});
