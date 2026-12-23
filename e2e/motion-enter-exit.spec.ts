// How a real <dialog> on ledgerly appears and leaves (POST /api/motion, fake agent): the entrance is there at page load
// and every time it opens, the exit plays on the closed state while the dialog stays shown, each at its own speed; undo
// gives the file back byte for byte; Replay writes nothing; someone who asked for less motion gets none.
import type { ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { designDir, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

// The config defaults to reduced motion; this spec is about motion.
test.use({ contextOptions: { reducedMotion: "no-preference" } });

const TSX = "src/billing/InvoiceDialog.tsx";
const CSS = "src/billing/InvoiceDialog.css";
const DIALOG_TSX = `import "./InvoiceDialog.css";
export function InvoiceDialog({ saved = false }: { saved?: boolean }) {
  return (
    <>
      <dialog className="invoice-dialog" open>
        Invoice INV-1042
      </dialog>
      {saved && <div className="invoice-toast">Saved</div>}
    </>
  );
}
`;
const DIALOG_CSS = `.invoice-dialog {\n  padding: 24px;\n}\n\n.invoice-toast {\n  position: fixed;\n}\n`;
let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-motion-enter-exit-");
  writeFileSync(join(designDir(app), TSX), DIALOG_TSX);
  writeFileSync(join(designDir(app), CSS), DIALOG_CSS);
  const appTsx = join(app, "src/App.tsx");
  const src = readFileSync(appTsx, "utf8");
  writeFileSync(
    appTsx,
    src
      .replace(`import "./App.css";`, `import { InvoiceDialog } from "./billing/InvoiceDialog.js";\nimport "./App.css";`)
      .replace(`<Sidebar currentPath={path} onNavigate={navigate} />`, `<Sidebar currentPath={path} onNavigate={navigate} />\n      <InvoiceDialog />`),
  );
  execFileSync("git", ["add", "-A"], { cwd: app });
  execFileSync("git", ["commit", "-q", "-m", "invoice dialog", "--no-gpg-sign"], { cwd: app });
  seedWorkspace(app, {
    schemaVersion: 1,
    screens: [
      {
        id: "s1",
        route: "/",
        viewport: "desktop",
        x: 0,
        y: 0,
        w: 1280,
        h: 800,
      },
    ],
  });
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
});

const url = (p: string) => new URL(p, baseUrl).toString();
const headers = () => ({ origin: new URL(baseUrl).origin });
const read = (f: string) => readFileSync(join(designDir(app), f), "utf8");
const DIALOG_SEL = `${TSX}:5:7`;
const toastSel = () => {
  const line = DIALOG_TSX.split("\n")[7]!;
  return `${TSX}:8:${line.indexOf("<div") + 1}`;
};

test("the dialog appears at load and on opening, leaves on closing, and undoes", async ({ page, request, browser }, info) => {
  test.setTimeout(300_000);
  const before = read(CSS);
  await page.setViewportSize({ width: 1440, height: 900 });
  // The canvas opens the original first; a change sent before that would not start a design.
  const opened = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/designs/open");
  await page.goto(baseUrl);
  await opened;
  const frame = page.locator('[data-frame="s1"] iframe.ed-app');
  await expect(frame).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  const dialog = frame.contentFrame().locator(".invoice-dialog");
  await expect(dialog).toBeVisible({ timeout: 60_000 });
  const send = async (patch: object) => {
    const r = await request.post(url("/api/motion"), { headers: headers(), data: { sel: DIALOG_SEL, route: "/", patch } });
    expect(r.status(), await r.text()).toBe(200);
  };

  await send({ enter: { preset: "slide-up", duration: 220, easing: "ease-out" } });
  await expect.poll(() => dialog.evaluate((el) => getComputedStyle(el).animation), { timeout: 60_000 }).toContain("appear-slide-up");
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.mouse.move(5, 5);
  await page.keyboard.press("e");
  await expect(page.getByTestId("editor-your-edits-count")).toHaveText("1 change", { timeout: 60_000 });
  await page.mouse.move(5, 5);
  // The file is back before the undo is over, and until then the next change is refused as busy.
  const undone = page.waitForResponse((r) => /\/api\/(session\/)?undo$/.test(new URL(r.url()).pathname));
  await page.keyboard.press("ControlOrMeta+z");
  expect((await undone).status()).toBe(200);
  await expect.poll(() => read(CSS), { timeout: 60_000 }).toBe(before);

  await send({ enter: { preset: "slide-up", duration: 220, easing: "ease-out" } });
  await send({ exit: { preset: "fade", duration: 140, easing: "ease-in" } });
  const written = read(CSS);
  await expect
    .poll(() => dialog.evaluate(() => Array.from(document.styleSheets).some((s) => Array.from(s.cssRules).some((r) => r.cssText.includes("allow-discrete")))), {
      timeout: 60_000,
    })
    .toBe(true);
  // Closing: the dialog stays shown while it fades. Values, not sampled frames: a frame off screen may not paint on time.
  const closed = await dialog.evaluate(async (el: HTMLDialogElement) => {
    // The rule that just arrived plays the entrance again: close once it is over.
    await Promise.allSettled(el.getAnimations().map((a) => a.finished));
    el.close();
    const runs = el.getAnimations().map((a) => `${(a as CSSTransition).transitionProperty} ${Number(a.effect?.getTiming().duration)}`);
    await new Promise((r) => setTimeout(r, 60));
    return { runs, display: getComputedStyle(el).display };
  });
  expect(closed.runs).toEqual(expect.arrayContaining(["opacity 140", "display 140"]));
  expect(closed.display).toBe("block");
  await expect.poll(() => dialog.evaluate((el) => getComputedStyle(el).display)).toBe("none");
  const shown = await dialog.evaluate((el: HTMLDialogElement) => {
    el.show();
    return el.getAnimations().map((a) => (a as CSSAnimation).animationName);
  });
  expect(shown).toContain("appear-slide-up");
  await page.screenshot({ path: info.outputPath("motion-enter-exit.png") });

  // Replay, as the editor asks the page for it.
  const src = (await dialog.getAttribute("data-inspa-src"))!;
  await dialog.evaluate((el) => {
    el.addEventListener("transitionrun", (e) => (el.dataset[`left`] = (e as TransitionEvent).propertyName));
    el.addEventListener("animationstart", (e) => (el.dataset.appeared = (e as AnimationEvent).animationName));
  });
  await page.evaluate((src) => {
    document
      .querySelector<HTMLIFrameElement>('[data-frame="s1"] iframe.ed-app')
      ?.contentWindow?.postMessage({ type: "inspa:motion-replay", version: 1, which: "exit", src, ms: 140 }, "*");
  }, src);
  await expect(dialog).toHaveAttribute("data-left", /opacity|display|overlay/);
  await expect(dialog).toHaveAttribute("data-appeared", "appear-slide-up");
  expect(read(CSS)).toBe(written);

  // The page by itself: it plays at load, and not for someone who asked for less motion.
  const appUrl = (await frame.getAttribute("src"))!;
  for (const reducedMotion of ["no-preference", "reduce"] as const) {
    const ctx = await browser.newContext({ reducedMotion });
    const alone = await ctx.newPage();
    await alone.addInitScript(() =>
      addEventListener(
        "animationstart",
        (e) => {
          if ((e.target as Element).matches(".invoice-dialog")) (window as unknown as { __played: string }).__played = e.animationName;
        },
        true,
      ),
    );
    await alone.goto(new URL(appUrl, baseUrl).toString());
    await expect(alone.locator(".invoice-dialog")).toBeVisible({ timeout: 60_000 });
    await alone.waitForTimeout(400);
    expect(await alone.evaluate(() => (window as unknown as { __played?: string }).__played ?? null)).toBe(
      reducedMotion === "reduce" ? null : "appear-slide-up",
    );
    await ctx.close();
  }

  // What React takes away has no exit, and says so.
  const toast = await request.get(url(`/api/motion?sel=${encodeURIComponent(toastSel())}`), { headers: headers() });
  expect((await toast.json()).exit).toMatchObject({ supported: false, reason: expect.stringMatching(/takes this away/) });
});
