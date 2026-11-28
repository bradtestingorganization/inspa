import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { serverInfoPath } from "../../selection-api.js";
import type { McpToolResult } from "../types.js";
import {
  createStylesTool,
  DEFAULT_PROPERTIES,
  indexTokens,
  matchTokens,
  normalizeColor,
  NOT_RUNNING,
  tool,
  type StyleBrowser,
  type StylePage,
} from "./styles.js";

const TOKENS_CSS = `:root {
  --color-accent: #2b59ff;
  --color-text: rgb(17, 17, 17);
  --space-3: 12px;
  --radius-md: 0.75rem;
  --space-4: 1rem;
  --font-size-body: 16px;
  --brand: var(--color-accent);
}
`;

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-mcp-styles-"));
  writeFileSync(path.join(root, "tokens.css"), TOKENS_CSS);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const textOf = (r: McpToolResult) => r.content.map((c) => (c as { text?: string }).text ?? "").join("\n");
const json = (r: McpToolResult) => JSON.parse(textOf(r)) as { src: string; url: string; styles: Record<string, { value: string; token?: string; alsoTokens?: string[] }> };

/** A fake browser whose element reports `styles` from getComputedStyle. */
function fakeBrowser(styles: Record<string, string>, opts: { missing?: boolean; gotoFails?: boolean } = {}) {
  const calls: { goto?: string; selector?: string; asked?: string[]; closed: number } = { closed: 0 };
  const page: StylePage = {
    async goto(url) {
      calls.goto = url;
      if (opts.gotoFails) throw new Error("net::ERR_CONNECTION_REFUSED");
      return null;
    },
    async waitForLoadState() {},
    locator(selector) {
      calls.selector = selector;
      return {
        first: () => ({
          async waitFor() {
            if (opts.missing) throw new Error("Timeout");
          },
          async evaluate(_fn, arg) {
            calls.asked = arg as string[];
            const res: Record<string, string> = {};
            for (const n of arg as string[]) res[n] = styles[n] ?? "";
            return res as never;
          },
        }),
      };
    },
  };
  const browser: StyleBrowser = {
    async newContext() {
      return { newPage: async () => page };
    },
    async close() {
      calls.closed++;
    },
  };
  return { calls, launch: async () => browser };
}

const URL_ = "http://localhost:5173/";

describe("mcp tool: get_styles (fake browser)", () => {
  it("has the contract shape", () => {
    expect(tool.name).toBe("get_styles");
    expect(tool.inputSchema).toMatchObject({ type: "object", required: ["src"], additionalProperties: false });
  });

  it("maps a colour and a spacing value to tokens", async () => {
    const fake = fakeBrowser({
      "padding-top": "12px",
      color: "rgb(43, 89, 255)",
      "background-color": "rgba(0, 0, 0, 0)",
      "border-radius": "12px",
      "font-size": "16px",
      "margin-top": "0px",
      display: "flex",
    });
    const r = await createStylesTool({ launch: fake.launch }).run({ src: "src/Card.tsx:3:5", url: URL_ }, { root });
    expect(r.isError, textOf(r)).toBeFalsy();
    const { styles, src } = json(r);
    expect(src).toBe("src/Card.tsx:3:5");
    expect(fake.calls.selector).toContain("src/Card.tsx:3:5");
    expect(fake.calls.asked).toEqual([...DEFAULT_PROPERTIES]);
    expect(styles["padding-top"]).toEqual({ value: "12px", token: "--space-3", alsoTokens: ["--radius-md"] });
    // hex token vs rgb() computed value; the var() alias also matches
    expect(styles.color!.token).toBe("--color-accent");
    expect(styles.color!.alsoTokens).toEqual(["--brand"]);
    // name hint: radius prefers --radius-md over --space-3
    expect(styles["border-radius"]!.token).toBe("--radius-md");
    // rem token vs px computed value
    expect(styles["font-size"]!.token).toBe("--font-size-body");
    expect(styles["font-size"]!.alsoTokens).toEqual(["--space-4"]);
    expect(styles["background-color"]).toEqual({ value: "rgba(0, 0, 0, 0)" });
    expect(styles["margin-top"]).toEqual({ value: "0px" });
    expect(styles.display).toEqual({ value: "flex" });
    expect(fake.calls.closed).toBe(1);
  });

  it("reads only the requested properties", async () => {
    const fake = fakeBrowser({ "padding-top": "12px", color: "rgb(17, 17, 17)", gap: "8px" });
    const r = await createStylesTool({ launch: fake.launch }).run(
      { src: "src/A.tsx:1:1", url: URL_, properties: ["color", "paddingTop", "color"] },
      { root },
    );
    expect(r.isError, textOf(r)).toBeFalsy();
    expect(fake.calls.asked).toEqual(["color", "padding-top"]);
    expect(Object.keys(json(r).styles)).toEqual(["color", "padding-top"]);
    expect(json(r).styles.color!.token).toBe("--color-text");
  });

  it("rejects a bad `properties` list", async () => {
    const fake = fakeBrowser({});
    for (const properties of [[], "color", ["color; x"]]) {
      const r = await createStylesTool({ launch: fake.launch }).run({ src: "a:1:1", url: URL_, properties }, { root });
      expect(r.isError).toBe(true);
    }
  });

  it("element not found is an error, not a throw", async () => {
    const fake = fakeBrowser({}, { missing: true });
    const r = await createStylesTool({ launch: fake.launch }).run({ src: "src/Nope.tsx:1:1", url: URL_ }, { root });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("No element with data-inspa-src");
    expect(fake.calls.closed).toBe(1);
  });

  it("refuses a non-local URL without launching a browser", async () => {
    let launched = 0;
    const t = createStylesTool({
      launch: async () => {
        launched++;
        throw new Error("no");
      },
    });
    const r = await t.run({ src: "a:1:1", url: "https://example.com/" }, { root });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('Refusing "example.com"');
    expect(launched).toBe(0);
  });

  it("without a url and with no running Inspa server, says so", async () => {
    const r = await createStylesTool({ launch: fakeBrowser({}).launch }).run({ src: "a:1:1" }, { root });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toBe(NOT_RUNNING);
  });

  it("defaults the url to .inspa/server.json", async () => {
    const file = serverInfoPath(root);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ url: "http://127.0.0.1:4321/", pid: 1 }));
    const fake = fakeBrowser({ color: "#111" });
    const r = await createStylesTool({ launch: fake.launch }).run({ src: "a:1:1" }, { root });
    expect(r.isError, textOf(r)).toBeFalsy();
    expect(fake.calls.goto).toBe("http://127.0.0.1:4321/");
  });

  it("an unreachable dev server and a missing browser are errors", async () => {
    const down = await createStylesTool({ launch: fakeBrowser({}, { gotoFails: true }).launch }).run({ src: "a:1:1", url: URL_ }, { root });
    expect(down.isError).toBe(true);
    expect(textOf(down)).toContain("Is the dev server running?");
    const nob = await createStylesTool({ launch: () => Promise.reject(new Error("not installed")) }).run({ src: "a:1:1", url: URL_ }, { root });
    expect(nob.isError).toBe(true);
    expect(textOf(nob)).toContain("No browser available");
  });

  it("missing src is an error", async () => {
    const r = await tool.run({}, { root });
    expect(r.isError).toBe(true);
  });
});

describe("get_styles value matching", () => {
  it("normalises colours", () => {
    expect(normalizeColor("#2b59ff")).toBe("43,89,255,1");
    expect(normalizeColor("#fff")).toBe("255,255,255,1");
    expect(normalizeColor("rgb(43 89 255 / 50%)")).toBe("43,89,255,0.5");
    expect(normalizeColor("hsl(0, 100%, 50%)")).toBe("255,0,0,1");
    expect(normalizeColor("12px")).toBeNull();
  });
  it("matches font families ignoring quotes and spacing", () => {
    const idx = indexTokens([{ name: "--font-sans", value: "'Inter', system-ui, sans-serif" }]);
    expect(matchTokens({ "font-family": 'Inter, "system-ui", sans-serif' }, idx)["font-family"]!.token).toBe("--font-sans");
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

describe.skipIf(!chromiumAvailable)("mcp tool: get_styles (real browser; skipped when Playwright's Chromium isn't installed)", () => {
  let server: Server | undefined;
  afterEach(async () => {
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    server = undefined;
  });

  it("reads computed styles of a real element and maps them to tokens", async () => {
    server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(
        `<!doctype html><html><head><style>${TOKENS_CSS} .card{padding:var(--space-3);color:var(--color-accent)}</style></head>` +
          `<body><section class="card" data-inspa-src="src/Card.tsx:3:5">Hi</section></body></html>`,
      );
    });
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    const { chromium } = await import("playwright");
    const real = createStylesTool({ launch: () => chromium.launch({ headless: true }) as unknown as Promise<StyleBrowser>, elementTimeoutMs: 1000 });

    const r = await real.run({ src: "src/Card.tsx:3:5", url }, { root });
    expect(r.isError, textOf(r)).toBeFalsy();
    const { styles } = json(r);
    expect(styles["padding-left"]).toMatchObject({ value: "12px", token: "--space-3" });
    expect(styles.color).toMatchObject({ value: "rgb(43, 89, 255)", token: "--color-accent" });
    expect(styles.display!.value).toBe("block");

    const missing = await real.run({ src: "src/Nope.tsx:1:1", url }, { root });
    expect(missing.isError).toBe(true);
  }, 60_000);
});

describe("get_styles never echoes a 10 MB argument back (#1062)", () => {
  const BIG = "a".repeat(10 * 1024 * 1024);
  const SMALL = 10_000;
  const expectSmall = (r: McpToolResult) => expect(textOf(r).length).toBeLessThan(SMALL);

  it("a 10 MB src the page doesn't have", async () => {
    const r = await createStylesTool({ launch: fakeBrowser({}, { missing: true }).launch }).run({ src: BIG, url: URL_ }, { root });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("No element with data-inspa-src");
    expectSmall(r);
  });

  it("a 10 MB src that matches (success result)", async () => {
    const r = await createStylesTool({ launch: fakeBrowser({ display: "block" }).launch }).run({ src: BIG, url: URL_ }, { root });
    expect(r.isError, textOf(r).slice(0, 500)).toBeFalsy();
    expectSmall(r);
  });

  it("a 10 MB invalid property name", async () => {
    const r = await createStylesTool({ launch: fakeBrowser({}).launch }).run({ src: "a:1:1", url: URL_, properties: [`!${BIG}`] }, { root });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("Not a CSS property name");
    expectSmall(r);
  });

  it("a 10 MB url, invalid or unreachable", async () => {
    const bad = await createStylesTool({ launch: fakeBrowser({}).launch }).run({ src: "a:1:1", url: BIG }, { root });
    expect(bad.isError).toBe(true);
    expectSmall(bad);
    const down = await createStylesTool({ launch: fakeBrowser({}, { gotoFails: true }).launch }).run(
      { src: "a:1:1", url: `${URL_}?q=${BIG}` },
      { root },
    );
    expect(down.isError).toBe(true);
    expect(textOf(down)).toContain("Couldn't load");
    expectSmall(down);
  });
});
