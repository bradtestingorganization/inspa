// Playwright project `motion-enter-exit` (MO-3, #1753; master doc › Product plan › PM-Specs-MO) on a copy of
// examples/ledgerly with an invoice <dialog> (Ledgerly has none yet: #1888), INSPA_AGENT=fake:
// - AC1: Enter = rise, 220 ms, ease-out through POST /api/motion writes `@starting-style` next to the dialog's rule;
//   reopening the dialog in the live frame plays it (a 220 ms ease-out opacity and transform transition); ⌘Z in the
//   editor gives the file back byte for byte.
// - AC2: Exit = fade, 140 ms, ease-in writes allow-discrete on the closed state; closing plays it (the dialog stays
//   shown while opacity runs 140 ms ease-in) and the enter keeps its own 220 ms. An element React unmounts reports
//   exit `supported:false` with why.
// - AC3: a Framer Motion element's initial/exit are read, read-only.
import type { ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type FrameLocator } from "@playwright/test";
import {
  killTree,
  makeDemoCopy,
  removeDir,
  seedWorkspace,
  startInspa,
} from "./helpers";

// The config defaults to reduced motion; this spec is about motion.
test.use({ contextOptions: { reducedMotion: "no-preference" } });

const TSX = "src/billing/InvoiceDialog.tsx";
const CSS = "src/billing/InvoiceDialog.css";
const FRAMER = "src/billing/FramerCard.tsx";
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
// Not imported by the app (Ledgerly has no framer-motion): the reader works from source.
const FRAMER_TSX = `import { motion } from "framer-motion";
export const FramerCard = () => (
  <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.22, ease: "easeOut" }}>
    Card
  </motion.div>
);
`;

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-motion-enter-exit-");
  writeFileSync(join(app, TSX), DIALOG_TSX);
  writeFileSync(join(app, CSS), DIALOG_CSS);
  writeFileSync(join(app, FRAMER), FRAMER_TSX);
  const appTsx = join(app, "src/App.tsx");
  const src = readFileSync(appTsx, "utf8");
  writeFileSync(
    appTsx,
    src
      .replace(
        `import "./App.css";`,
        `import { InvoiceDialog } from "./billing/InvoiceDialog.js";\nimport "./App.css";`,
      )
      .replace(
        `<Sidebar currentPath={path} onNavigate={navigate} />`,
        `<Sidebar currentPath={path} onNavigate={navigate} />\n      <InvoiceDialog />`,
      ),
  );
  execFileSync("git", ["add", "-A"], { cwd: app });
  execFileSync(
    "git",
    ["commit", "-q", "-m", "invoice dialog", "--no-gpg-sign"],
    { cwd: app },
  );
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
const read = (f: string) => readFileSync(join(app, f), "utf8");
const DIALOG_SEL = `${TSX}:5:7`;
const toastSel = () => {
  const line = DIALOG_TSX.split("\n")[7]!;
  return `${TSX}:8:${line.indexOf("<div") + 1}`;
};

type Anim = {
  property: string;
  duration: number;
  easing: string;
  from: string;
};

/**
 * Close or reopen the dialog in the frame and report the transitions that start (with the value each starts from)
 * and its display 60 ms in. Values, not sampled frames: a frame off screen may not paint on time.
 */
async function toggle(
  doc: FrameLocator,
  how: "close" | "show",
): Promise<{ anims: Anim[]; displayAt60: string }> {
  return doc.locator(".invoice-dialog").evaluate(async (el, how) => {
    const d = el as HTMLDialogElement;
    if (how === "close") d.close();
    else d.show();
    const anims = d.getAnimations().map((a) => ({
      property: (a as CSSTransition).transitionProperty,
      duration: Number(a.effect?.getTiming().duration),
      easing: String(a.effect?.getTiming().easing),
      from: String(
        (
          (a.effect as KeyframeEffect).getKeyframes()[0] as Record<
            string,
            unknown
          >
        )?.[(a as CSSTransition).transitionProperty] ?? "",
      ),
    }));
    await new Promise((r) => setTimeout(r, 60));
    return { anims, displayAt60: getComputedStyle(d).display };
  }, how);
}

test("enter and exit on the invoice dialog: written to source, played live with their own timing, ⌘Z restores", async ({
  page,
  request,
}, info) => {
  test.setTimeout(180_000);
  const before = read(CSS);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(baseUrl);
  const frame = page.locator('[data-frame="s1"]');
  await expect(frame.locator("iframe")).toHaveAttribute("data-loaded", "", {
    timeout: 60_000,
  });
  const doc = frame.locator("iframe").contentFrame();
  const dialog = doc.locator(".invoice-dialog");
  await expect(dialog).toBeVisible({ timeout: 30_000 });
  const duration = () =>
    dialog.evaluate((el) => getComputedStyle(el).transitionDuration);

  const got = await request.get(
    url(`/api/motion?sel=${encodeURIComponent(DIALOG_SEL)}`),
    { headers: headers() },
  );
  expect(got.status(), await got.text()).toBe(200);
  expect(await got.json()).toMatchObject({
    system: "css",
    enter: { preset: "none", writable: true },
    exit: { preset: "none", supported: true },
  });

  // AC1: the enter lands as @starting-style next to the rule.
  const enter = { preset: "rise", duration: 220, easing: "ease-out" };
  const res = await request.post(url("/api/motion"), {
    headers: headers(),
    data: { sel: DIALOG_SEL, route: "/", patch: { enter } },
  });
  expect(res.status(), await res.text()).toBe(200);
  expect(await res.json()).toMatchObject({
    ok: true,
    files: [CSS],
    step: expect.any(Number),
  });
  expect(read(CSS)).toContain(
    `.invoice-dialog {\n  padding: 24px;\n  transition: opacity 220ms ease-out, transform 220ms ease-out;\n}\n\n@starting-style {\n  .invoice-dialog {\n    opacity: 0;\n    transform: translateY(8px);\n  }\n}`,
  );
  await expect.poll(duration, { timeout: 30_000 }).toBe("0.22s, 0.22s");

  // Reopening plays it from the starting style.
  await toggle(doc, "close");
  const opened = await toggle(doc, "show");
  expect(opened.anims).toEqual(
    expect.arrayContaining([
      { property: "opacity", duration: 220, easing: "ease-out", from: "0" },
      {
        property: "transform",
        duration: 220,
        easing: "ease-out",
        from: "translateY(8px)",
      },
    ]),
  );
  await expect
    .poll(() => dialog.evaluate((el) => getComputedStyle(el).opacity))
    .toBe("1");

  // ⌘Z in the editor: the file back byte for byte, and the frame without the transition.
  // Reopening the dialog moved focus into the frame: hand it back to the editor first.
  await page.evaluate(() =>
    (document.activeElement as HTMLElement | null)?.blur(),
  );
  await page.mouse.move(5, 5);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => read(CSS), { timeout: 15_000 }).toBe(before);
  await expect.poll(duration, { timeout: 30_000 }).toBe("0s");

  // AC2: enter again, then an exit with its own timing; one patch each.
  for (const patch of [
    { enter },
    { exit: { preset: "fade", duration: 140, easing: "ease-in" } },
  ]) {
    const r = await request.post(url("/api/motion"), {
      headers: headers(),
      data: { sel: DIALOG_SEL, route: "/", patch },
    });
    expect(r.status(), await r.text()).toBe(200);
  }
  expect(read(CSS)).toContain(
    `.invoice-dialog:not([open]) {\n  opacity: 0;\n  transition: opacity 140ms ease-in, transform 220ms ease-out, display 140ms ease-in allow-discrete, overlay 140ms ease-in allow-discrete;\n}`,
  );
  const back = await request.get(
    url(`/api/motion?sel=${encodeURIComponent(DIALOG_SEL)}`),
    { headers: headers() },
  );
  expect(await back.json()).toMatchObject({
    enter: { preset: "rise", duration: 220, easing: "ease-out" },
    exit: {
      preset: "fade",
      duration: 140,
      easing: "ease-in",
      supported: true,
      writable: true,
    },
  });
  await expect
    .poll(
      () =>
        doc
          .locator("body")
          .evaluate(() =>
            Array.from(document.styleSheets).some((s) =>
              Array.from(s.cssRules).some((r) =>
                r.cssText.includes("allow-discrete"),
              ),
            ),
          ),
      {
        timeout: 30_000,
      },
    )
    .toBe(true);

  // Closing plays the exit: 140 ms ease-in, and the dialog stays shown (allow-discrete) while it runs.
  const closed = await toggle(doc, "close");
  expect(closed.anims).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        property: "opacity",
        duration: 140,
        easing: "ease-in",
      }),
    ]),
  );
  expect(closed.anims).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ property: "display", duration: 140 }),
    ]),
  );
  expect(closed.displayAt60).toBe("block");
  await expect
    .poll(() => dialog.evaluate((el) => getComputedStyle(el).display))
    .toBe("none");
  // The enter keeps its own 220 ms.
  const reopened = await toggle(doc, "show");
  expect(reopened.anims).toEqual(
    expect.arrayContaining([
      { property: "opacity", duration: 220, easing: "ease-out", from: "0" },
    ]),
  );
  await page.screenshot({ path: info.outputPath("motion-enter-exit.png") });

  // Replay without a write: the editor posts `inspa:motion-replay` and the overlay closes and reopens the dialog.
  const written = read(CSS);
  const src = await dialog.getAttribute("data-inspa-src");
  expect(src, "the dialog carries a source stamp").toBeTruthy();
  await dialog.evaluate((el) => {
    const runs: string[] = [];
    (window as unknown as { __runs: string[] }).__runs = runs;
    el.addEventListener("transitionrun", (e) =>
      runs.push(
        `${(el as HTMLDialogElement).open ? "open" : "closed"}:${(e as TransitionEvent).propertyName}`,
      ),
    );
  });
  const runs = () =>
    dialog.evaluate(() =>
      (window as unknown as { __runs: string[] }).__runs.slice(),
    );
  const replay = (which: "enter" | "exit") =>
    page.evaluate(
      ({ which, src }) =>
        document
          .querySelector<HTMLIFrameElement>('[data-frame="s1"] iframe')
          ?.contentWindow?.postMessage(
            { type: "inspa:motion-replay", version: 1, which, src, ms: 140 },
            "*",
          ),
      { which, src: src! },
    );
  await replay("exit");
  await expect
    .poll(runs, { timeout: 5_000 })
    .toEqual(expect.arrayContaining(["closed:opacity", "closed:display"]));
  await expect
    .poll(() => dialog.evaluate((el) => (el as HTMLDialogElement).open), {
      timeout: 5_000,
    })
    .toBe(true);
  await dialog.evaluate(
    () => ((window as unknown as { __runs: string[] }).__runs.length = 0),
  );
  await replay("enter");
  await expect
    .poll(runs, { timeout: 5_000 })
    .toEqual(expect.arrayContaining(["open:opacity", "open:transform"]));
  expect(read(CSS)).toBe(written);

  // An element React unmounts can't play an exit.
  const toast = await request.get(
    url(`/api/motion?sel=${encodeURIComponent(toastSel())}`),
    { headers: headers() },
  );
  expect(toast.status(), await toast.text()).toBe(200);
  expect((await toast.json()).exit).toMatchObject({
    supported: false,
    reason: expect.stringMatching(/removed by React/),
  });
});

test("a Framer Motion element shows its enter and exit read-only (AC3)", async ({
  request,
}) => {
  const res = await request.get(
    url(`/api/motion?sel=${encodeURIComponent(`${FRAMER}:3:3`)}`),
    { headers: headers() },
  );
  expect(res.status(), await res.text()).toBe(200);
  const body = await res.json();
  expect(body.writable).toBe(false);
  expect(body.enter).toMatchObject({
    preset: "rise",
    from: { opacity: 0, transform: "translateY(8px)" },
    writable: false,
    reason: expect.any(String),
  });
  expect(body.exit).toMatchObject({
    preset: "fade",
    from: { opacity: 0 },
    writable: false,
  });
});
