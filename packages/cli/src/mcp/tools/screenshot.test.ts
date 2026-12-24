import { existsSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { SCREENSHOT_BROWSER_FIX } from "@inspa/core";
import { afterEach, describe, expect, it } from "vitest";
import type { McpImageContent, McpToolResult } from "../types.js";
import { createScreenshotTool, notFoundMessage, tool, type ShotBrowser, type ShotPage } from "./screenshot.js";

const ctx = { root: process.cwd() };

/** A 2x3 PNG header (signature + IHDR): enough for pngSize(). */
function fakePng(width: number, height: number): Uint8Array {
  const buf = new Uint8Array(33);
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const view = new DataView(buf.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return buf;
}

interface Calls {
  viewport?: { width: number; height: number };
  contexts: { width: number; height: number; colorScheme?: string }[];
  goto?: string;
  selector?: string;
  pageShot: number;
  elementShot: number;
  closed: number;
}

function stubBrowser(opts: { elementMissing?: boolean; gotoFails?: boolean } = {}) {
  const calls: Calls = { contexts: [], pageShot: 0, elementShot: 0, closed: 0 };
  const page: ShotPage = {
    async goto(url) {
      calls.goto = url;
      if (opts.gotoFails) throw new Error("net::ERR_CONNECTION_REFUSED at http://localhost:1/");
      return null;
    },
    async waitForLoadState() {},
    locator(selector) {
      calls.selector = selector;
      return {
        first: () => ({
          async waitFor() {
            if (opts.elementMissing) throw new Error("Timeout 10ms exceeded");
          },
          async screenshot() {
            calls.elementShot++;
            return fakePng(150, 70);
          },
        }),
      };
    },
    async screenshot() {
      calls.pageShot++;
      return fakePng(calls.viewport!.width, calls.viewport!.height);
    },
  };
  const browser: ShotBrowser = {
    async newContext(o) {
      calls.viewport = o.viewport;
      calls.contexts.push({ ...o.viewport, colorScheme: o.colorScheme });
      return { newPage: async () => page };
    },
    async close() {
      calls.closed++;
    },
  };
  return { calls, launch: async () => browser };
}

const textOf = (r: McpToolResult) =>
  r.content
    .filter((c) => c.type === "text")
    .map((c) => (c as { text: string }).text)
    .join("\n");
const imageOf = (r: McpToolResult) => r.content.find((c) => c.type === "image") as McpImageContent | undefined;

describe("mcp tool: screenshot (stubbed browser)", () => {
  it("has the contract shape", () => {
    expect(tool.name).toBe("screenshot");
    expect(tool.inputSchema).toMatchObject({
      type: "object",
      properties: { url: { type: "string" }, src: { type: "string" }, widths: { type: "array" }, colorScheme: { enum: ["light", "dark", "both"] } },
    });
    expect(tool.description).toContain("375");
    expect(tool.description).toContain("dark");
  });

  it("shoots the viewport at 1280x800 by default and returns a PNG image plus a text item", async () => {
    const stub = stubBrowser();
    const res = await createScreenshotTool({ launch: stub.launch }).run({ url: "http://localhost:5173/settings" }, ctx);
    expect(res.isError).toBeFalsy();
    expect(stub.calls.viewport).toEqual({ width: 1280, height: 800 });
    expect(stub.calls.goto).toBe("http://localhost:5173/settings");
    expect(stub.calls.pageShot).toBe(1);
    expect(stub.calls.selector).toBeUndefined();
    expect(stub.calls.closed).toBe(1);
    const img = imageOf(res)!;
    expect(img.mimeType).toBe("image/png");
    expect(Buffer.from(img.data, "base64").subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    expect(textOf(res)).toContain("http://localhost:5173/settings");
    expect(textOf(res)).toContain("1280x800");
  });

  it("honours width and height", async () => {
    const stub = stubBrowser();
    const res = await createScreenshotTool({ launch: stub.launch }).run({ url: "http://127.0.0.1:3000/", width: 390, height: 844 }, ctx);
    expect(res.isError).toBeFalsy();
    expect(stub.calls.viewport).toEqual({ width: 390, height: 844 });
    expect(textOf(res)).toContain("390x844");
  });

  it("old single-width calls are unchanged: one image then one text item, light scheme", async () => {
    const stub = stubBrowser();
    const res = await createScreenshotTool({ launch: stub.launch }).run({ url: "http://localhost:5173/", width: 600 }, ctx);
    expect(res.isError).toBeFalsy();
    expect(res.content.map((c) => c.type)).toEqual(["image", "text"]);
    expect(textOf(res)).toBe("Screenshot of http://localhost:5173/ (viewport 600x800), PNG 600x800.");
    expect(stub.calls.contexts).toEqual([{ width: 600, height: 800, colorScheme: "light" }]);
  });

  it("never echoes a 10 MB url path or src back in a successful result (#1062)", async () => {
    const big = "a".repeat(10 * 1024 * 1024);
    for (const args of [{ url: `http://localhost:5173/${big}` }, { url: `http://localhost:5173/${big}`, widths: [375, 1280], src: big }]) {
      const res = await createScreenshotTool({ launch: stubBrowser().launch }).run(args, ctx);
      expect(res.isError, textOf(res).slice(0, 200)).toBeFalsy();
      expect(textOf(res).length).toBeLessThan(2_000);
      expect(textOf(res)).toContain("characters");
    }
  }, 20_000);

  it("widths[] returns one labelled image per width, each preceded by its text line", async () => {
    const stub = stubBrowser();
    const res = await createScreenshotTool({ launch: stub.launch }).run({ url: "http://localhost:5173/", widths: [375, 1280], height: 812 }, ctx);
    expect(res.isError, textOf(res)).toBeFalsy();
    expect(stub.calls.contexts).toEqual([
      { width: 375, height: 812, colorScheme: "light" },
      { width: 1280, height: 812, colorScheme: "light" },
    ]);
    expect(stub.calls.pageShot).toBe(2);
    expect(stub.calls.closed).toBe(1);
    const types = res.content.map((c) => c.type);
    expect(types.filter((t) => t === "image")).toHaveLength(2);
    res.content.forEach((c, i) => {
      if (c.type === "image") expect(res.content[i - 1].type).toBe("text");
    });
    const lines = res.content.filter((c) => c.type === "text").map((c) => (c as { text: string }).text);
    expect(lines).toContain("width 375, light: 375x812");
    expect(lines).toContain("width 1280, light: 1280x812");
  });

  it("colorScheme dark passes dark to the browser context", async () => {
    const stub = stubBrowser();
    const res = await createScreenshotTool({ launch: stub.launch }).run({ url: "http://localhost:5173/", width: 375, colorScheme: "dark" }, ctx);
    expect(res.isError, textOf(res)).toBeFalsy();
    expect(stub.calls.contexts).toEqual([{ width: 375, height: 800, colorScheme: "dark" }]);
    expect(textOf(res)).toContain("width 375, dark: 375x800");
    expect(res.content.filter((c) => c.type === "image")).toHaveLength(1);
  });

  it("colorScheme both shoots light and dark per width", async () => {
    const stub = stubBrowser();
    const res = await createScreenshotTool({ launch: stub.launch }).run({ url: "http://localhost:5173/", widths: [375, 768, 1280], colorScheme: "both" }, ctx);
    expect(res.isError, textOf(res)).toBeFalsy();
    expect(stub.calls.contexts.map((c) => `${c.width}/${c.colorScheme}`)).toEqual([
      "375/light",
      "375/dark",
      "768/light",
      "768/dark",
      "1280/light",
      "1280/dark",
    ]);
    expect(res.content.filter((c) => c.type === "image")).toHaveLength(6);
    expect(textOf(res)).toContain("width 768, dark: 768x800");
  });

  it("refuses more than 6 images with a clear error and launches nothing", async () => {
    let launched = false;
    const t = createScreenshotTool({ launch: async () => ((launched = true), stubBrowser().launch()) });
    const res = await t.run({ url: "http://localhost/", widths: [320, 375, 768, 1280], colorScheme: "both" }, ctx);
    expect(res.isError).toBe(true);
    expect(textOf(res)).toContain("8 images");
    expect(textOf(res)).toContain("limit is 6");
    expect(launched).toBe(false);
  });

  it("refuses width + widths together, and bad widths / colorScheme", async () => {
    const stub = stubBrowser();
    const t = createScreenshotTool({ launch: stub.launch });
    const both = await t.run({ url: "http://localhost/", width: 375, widths: [1280] }, ctx);
    expect(both.isError).toBe(true);
    expect(textOf(both)).toContain("either `width` or `widths`");
    for (const widths of [[], [375, 768, 1024, 1280, 1440], [10], ["375"], [null], 375]) {
      expect((await t.run({ url: "http://localhost/", widths }, ctx)).isError, JSON.stringify(widths)).toBe(true);
    }
    expect((await t.run({ url: "http://localhost/", colorScheme: "sepia" }, ctx)).isError).toBe(true);
    expect(stub.calls.closed).toBe(0);
  });

  it("shoots one element by its data-inspa-src selector", async () => {
    const stub = stubBrowser();
    const res = await createScreenshotTool({ launch: stub.launch }).run({ url: "http://[::1]:5173/", src: "src/Card.tsx:3:5" }, ctx);
    expect(res.isError).toBeFalsy();
    expect(stub.calls.selector).toBe('[data-inspa-src="src/Card.tsx:3:5"]');
    expect(stub.calls.elementShot).toBe(1);
    expect(stub.calls.pageShot).toBe(0);
    expect(textOf(res)).toContain("150x70");
    expect(textOf(res)).toContain("src/Card.tsx:3:5");
  });

  it.each(["https://example.com/", "http://192.168.1.10:5173/", "http://localhost.evil.com/", "file:///etc/passwd", "ftp://localhost/", "not a url", "", 42])(
    "refuses non-local or invalid url %s without launching a browser",
    async (url) => {
      let launched = false;
      const res = await createScreenshotTool({
        launch: async () => {
          launched = true;
          throw new Error("should not launch");
        },
      }).run({ url }, ctx);
      expect(res.isError).toBe(true);
      expect(launched).toBe(false);
      expect(textOf(res).length).toBeGreaterThan(0);
    },
  );

  it("refuses bad width/height and src", async () => {
    const stub = stubBrowser();
    const t = createScreenshotTool({ launch: stub.launch });
    expect((await t.run({ url: "http://localhost/", width: 10 }, ctx)).isError).toBe(true);
    expect((await t.run({ url: "http://localhost/", height: "800" }, ctx)).isError).toBe(true);
    expect((await t.run({ url: "http://localhost/", src: "" }, ctx)).isError).toBe(true);
    expect(stub.calls.closed).toBe(0);
  });

  it("reports a missing element", async () => {
    const stub = stubBrowser({ elementMissing: true });
    const res = await createScreenshotTool({ launch: stub.launch, elementTimeoutMs: 10 }).run({ url: "http://localhost:5173/", src: "src/Gone.tsx:1:1" }, ctx);
    expect(res.isError).toBe(true);
    expect(textOf(res)).toBe(notFoundMessage("src/Gone.tsx:1:1"));
    expect(textOf(res)).toContain("is the Inspa plugin enabled?");
    expect(stub.calls.closed).toBe(1);
  });

  it("returns SCREENSHOT_BROWSER_FIX when no browser is available", async () => {
    const res = await createScreenshotTool({
      launch: async () => {
        throw new Error("no Edge or Chrome was found");
      },
    }).run({ url: "http://localhost:5173/" }, ctx);
    expect(res.isError).toBe(true);
    expect(textOf(res)).toContain(SCREENSHOT_BROWSER_FIX);
  });

  it("reports a page that won't load and still closes the browser", async () => {
    const stub = stubBrowser({ gotoFails: true });
    const res = await createScreenshotTool({ launch: stub.launch }).run({ url: "http://localhost:1/" }, ctx);
    expect(res.isError).toBe(true);
    expect(textOf(res)).toContain("Is the dev server running?");
    expect(stub.calls.closed).toBe(1);
  });
});

// Real headless browser against a temp server (skipped when Playwright's Chromium isn't installed).
const chromiumAvailable = await (async () => {
  try {
    const { chromium } = await import("playwright");
    return existsSync(chromium.executablePath());
  } catch {
    return false;
  }
})();

describe.skipIf(!chromiumAvailable)("mcp tool: screenshot (real browser; skipped when Playwright's Chromium isn't installed)", () => {
  let server: Server | undefined;
  afterEach(async () => {
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    server = undefined;
  });

  it("screenshots a static page and one element as PNGs", async () => {
    server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(
        `<!doctype html><html><body style="margin:0">` +
          `<section data-inspa-src="src/Card.tsx:3:5" style="width:150px;height:70px;background:#3355ff"></section>` +
          `</body></html>`,
      );
    });
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    const { chromium } = await import("playwright");
    const real = createScreenshotTool({ launch: () => chromium.launch({ headless: true }) as unknown as Promise<ShotBrowser> });

    const page = await real.run({ url, width: 400, height: 300 }, ctx);
    expect(page.isError, textOf(page)).toBeFalsy();
    const png = Buffer.from(imageOf(page)!.data, "base64");
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    expect(textOf(page)).toContain("400x300");

    const el = await real.run({ url, src: "src/Card.tsx:3:5" }, ctx);
    expect(el.isError, textOf(el)).toBeFalsy();
    expect(textOf(el)).toContain("150x70");

    const missing = await createScreenshotTool({
      launch: () => chromium.launch({ headless: true }) as unknown as Promise<ShotBrowser>,
      elementTimeoutMs: 500,
    }).run({ url, src: "src/Nope.tsx:1:1" }, ctx);
    expect(missing.isError).toBe(true);
    expect(textOf(missing)).toContain("is the Inspa plugin enabled?");
  }, 60_000);
});
