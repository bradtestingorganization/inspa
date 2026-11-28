// The step shooter (#1369): one warm page for a change's before / after shots. A before shot of a
// page that is already showing the app needs no navigation; the after shot loads it again.
import { describe, expect, it } from "vitest";
import { createStepShooter, DEFAULT_SHOT_VIEWPORT, elementClipScript, type PageRect, type StepShotPage } from "./step-shooter.js";

function fakeBrowser(opts: { clip?: PageRect | null; failGoto?: boolean } = {}) {
  const calls: string[] = [];
  let opens = 0;
  let closes = 0;
  const page: StepShotPage = {
    async setViewportSize(size) {
      calls.push(`viewport ${size.width}x${size.height}`);
    },
    async goto(url) {
      if (opts.failGoto) throw new Error("net::ERR_CONNECTION_REFUSED");
      calls.push(`goto ${url}`);
    },
    async waitForLoadState() {
      calls.push("idle");
    },
    async evaluate(script) {
      if (script.includes("inspa:force-theme")) calls.push(`theme ${/"theme":"([^"]+)"/.exec(script)?.[1]}`);
      else if (script.includes("querySelector")) {
        calls.push("clip");
        return opts.clip === undefined ? { x: 84, y: 184, width: 232, height: 72 } : opts.clip;
      }
      return undefined;
    },
    async screenshot(o) {
      calls.push(`shot ${o.path}${o.clip ? ` clip ${o.clip.x},${o.clip.y} ${o.clip.width}x${o.clip.height}` : ""}${o.fullPage ? " full" : ""}`);
    },
  };
  const deps = {
    async open() {
      opens++;
      return { page, close: async () => void closes++ };
    },
  };
  return { deps, calls, opens: () => opens, closes: () => closes };
}

const VIEW = { width: 834, height: 1112 };

describe("step shooter (#1369)", () => {
  it("loads the page once: a second shot of the same screen in the same conditions needs no navigation", async () => {
    const b = fakeBrowser();
    const shooter = createStepShooter(b.deps);
    const req = { url: "http://app/invoices", viewport: VIEW, theme: "dark" };
    expect(await shooter.shoot([{ ...req, pageFile: "/s/1-after-page.png", fresh: true }])).toEqual(["/s/1-after-page.png"]);
    expect(b.calls).toEqual(["viewport 834x1112", "goto http://app/invoices", "idle", "theme dark", "shot /s/1-after-page.png full"]);
    b.calls.length = 0;
    // The next edit's before shot: the page is warm (it hot-reloads like the designer's frame).
    await shooter.shoot([{ ...req, pageFile: "/s/2-before-page.png" }]);
    expect(b.calls).toEqual(["shot /s/2-before-page.png full"]);
    expect(b.opens()).toBe(1);
    await shooter.close();
    expect(b.closes()).toBe(1);
  });

  it("loads the page again for the after side, and when the screen, viewport or theme differ", async () => {
    const b = fakeBrowser();
    const shooter = createStepShooter(b.deps);
    await shooter.shoot([{ url: "http://app/", pageFile: "/s/a.png" }]);
    expect(b.calls[0]).toBe(`viewport ${DEFAULT_SHOT_VIEWPORT.width}x${DEFAULT_SHOT_VIEWPORT.height}`);
    for (const next of [
      { url: "http://app/", fresh: true },
      { url: "http://app/settings" },
      { url: "http://app/settings", viewport: VIEW },
      { url: "http://app/settings", viewport: VIEW, theme: "dark" },
    ]) {
      b.calls.length = 0;
      await shooter.shoot([{ ...next, pageFile: "/s/b.png" }]);
      expect(b.calls.filter((c) => c.startsWith("goto"))).toEqual([`goto ${next.url}`]);
    }
    await shooter.close();
  });

  it("warms the page so the first before shot is a plain screenshot", async () => {
    const b = fakeBrowser();
    const shooter = createStepShooter(b.deps);
    await shooter.warm({ url: "http://app/invoices", viewport: VIEW });
    expect(b.calls).toEqual(["viewport 834x1112", "goto http://app/invoices", "idle"]);
    b.calls.length = 0;
    await shooter.shoot([{ url: "http://app/invoices", viewport: VIEW, pageFile: "/s/1-before-page.png" }]);
    expect(b.calls).toEqual(["shot /s/1-before-page.png full"]);
    await shooter.close();
  });

  it("clips the element close-up to the padded box the page reports, and skips an element that isn't there", async () => {
    const b = fakeBrowser();
    const shooter = createStepShooter(b.deps);
    const req = { url: "http://app/", pageFile: "/s/p.png", selector: '[data-inspa-src^="A.tsx:3:"]', elementFile: "/s/e.png", pad: 16 };
    expect(await shooter.shoot([req])).toEqual(["/s/p.png", "/s/e.png"]);
    expect(b.calls.slice(-3)).toEqual(["shot /s/p.png full", "clip", "shot /s/e.png clip 84,184 232x72 full"]);
    await shooter.close();

    const none = fakeBrowser({ clip: null });
    const s2 = createStepShooter(none.deps);
    expect(await s2.shoot([req])).toEqual(["/s/p.png"]);
    await s2.close();
  });

  it("asks the page for the element's box with the padding, clamped to the page", () => {
    const script = elementClipScript('[data-inspa-src^="A.tsx:3:"]', 16);
    expect(script).toContain('document.querySelector("[data-inspa-src^=\\"A.tsx:3:\\"]")');
    expect(script).toContain("const pad = 16;");
    // Run it against a stub page: a 200x40 box at (100, 200), scrolled 50px, on a 1280x2000 page.
    const run = (box: { left: number; top: number; width: number; height: number }, style = { visibility: "visible", display: "block" }) =>
      new Function(
        "document",
        "window",
        "getComputedStyle",
        `return ${script};`,
      )(
        {
          querySelector: () => ({ getBoundingClientRect: () => ({ ...box, right: box.left + box.width, bottom: box.top + box.height }) }),
          documentElement: { scrollWidth: 1280, clientWidth: 1280, scrollHeight: 2000, clientHeight: 800 },
        },
        { scrollX: 0, scrollY: 50 },
        () => style,
      ) as PageRect | null;
    expect(run({ left: 100, top: 200, width: 200, height: 40 })).toEqual({ x: 84, y: 234, width: 232, height: 72 });
    // At the page's edge the context stops at the edge.
    expect(run({ left: 4, top: -50, width: 1276, height: 40 })).toEqual({ x: 0, y: 0, width: 1280, height: 56 });
    expect(run({ left: 100, top: 200, width: 0, height: 40 })).toBeNull();
    expect(run({ left: 100, top: 200, width: 200, height: 40 }, { visibility: "hidden", display: "block" })).toBeNull();
  });

  it("starts over with a new browser after a failed shot", async () => {
    const bad = fakeBrowser({ failGoto: true });
    const shooter = createStepShooter(bad.deps);
    await expect(shooter.shoot([{ url: "http://app/", pageFile: "/s/p.png" }])).rejects.toThrow("ERR_CONNECTION_REFUSED");
    expect(bad.closes()).toBe(1);
    await expect(shooter.shoot([{ url: "http://app/", pageFile: "/s/p.png" }])).rejects.toThrow();
    expect(bad.opens()).toBe(2);
    // Warming never throws.
    await expect(shooter.warm({ url: "http://app/" })).resolves.toBeUndefined();
    await shooter.close();
  });
});
