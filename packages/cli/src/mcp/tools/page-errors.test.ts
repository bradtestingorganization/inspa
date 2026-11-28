import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { writeServerInfo } from "../../selection-api.js";
import type { McpToolResult } from "../types.js";
import {
  createPageErrorsTool,
  MAX_ENTRIES,
  MAX_MESSAGE_CHARS,
  tool,
  type ErrBrowser,
  type ErrPage,
  type PageErrorsReport,
} from "./page-errors.js";
import { NOT_RUNNING } from "./session.js";

const textOf = (r: McpToolResult) => r.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
const reportOf = (r: McpToolResult) => JSON.parse(textOf(r)) as PageErrorsReport;

type Handlers = Record<string, ((x: unknown) => void)[]>;
interface FakeEvents {
  console?: { type: string; text: string; url?: string }[];
  pageErrors?: Error[];
  failed?: { url: string; method?: string; errorText: string }[];
  responses?: { url: string; status: number; method?: string }[];
  overlay?: string | null;
  gotoFails?: boolean;
}

function fakeBrowser(ev: FakeEvents = {}) {
  const calls = { goto: [] as string[], waited: [] as number[], closed: 0, evaluated: 0 };
  const handlers: Handlers = {};
  const emit = (name: string, x: unknown) => (handlers[name] ?? []).forEach((fn) => fn(x));
  const page = {
    on(name: string, fn: (x: unknown) => void) {
      (handlers[name] ??= []).push(fn);
    },
    async goto(url: string) {
      calls.goto.push(url);
      if (ev.gotoFails) throw new Error("net::ERR_CONNECTION_REFUSED at " + url);
      for (const m of ev.console ?? []) emit("console", { type: () => m.type, text: () => m.text, location: () => ({ url: m.url ?? "" }) });
      for (const e of ev.pageErrors ?? []) emit("pageerror", e);
      for (const f of ev.failed ?? []) {
        emit("requestfailed", { url: () => f.url, method: () => f.method ?? "GET", failure: () => ({ errorText: f.errorText }) });
      }
      for (const r of ev.responses ?? []) {
        emit("response", { url: () => r.url, status: () => r.status, request: () => ({ method: () => r.method ?? "GET" }) });
      }
      return null;
    },
    async waitForTimeout(ms: number) {
      calls.waited.push(ms);
    },
    async evaluate() {
      calls.evaluated++;
      return ev.overlay ?? null;
    },
  } as unknown as ErrPage;
  const browser: ErrBrowser = {
    async newContext() {
      return { newPage: async () => page };
    },
    async close() {
      calls.closed++;
    },
  };
  return { calls, launch: async () => browser };
}

const ctx = { root: process.cwd() };
const URL0 = "http://localhost:5173/";

describe("mcp tool: get_page_errors", () => {
  it("is a well-formed tool", () => {
    expect(tool.name).toBe("get_page_errors");
    expect(tool.inputSchema).toMatchObject({ type: "object" });
  });

  it("reports a clean page as ok", async () => {
    const fake = fakeBrowser({ console: [{ type: "log", text: "hello" }], responses: [{ url: URL0, status: 200 }] });
    const r = await createPageErrorsTool({ launch: fake.launch }).run({ url: URL0 }, ctx);
    expect(r.isError).toBeFalsy();
    expect(reportOf(r)).toEqual({ ok: true, url: URL0, errors: [], warnings: [], failedRequests: [] });
    expect(fake.calls.waited).toEqual([1500]);
    expect(fake.calls.closed).toBe(1);
  });

  it("reports console errors and warnings, page errors, failed and 404 requests, and the overlay", async () => {
    const fake = fakeBrowser({
      console: [
        { type: "error", text: "Warning: Each child in a list should have a unique key" },
        { type: "warning", text: "deprecated thing" },
      ],
      pageErrors: [new TypeError("x is undefined")],
      failed: [
        { url: "http://localhost:5173/src/Missing.tsx", errorText: "net::ERR_ABORTED" },
        { url: "https://cdn.example.com/font.woff2", errorText: "net::ERR_FAILED" },
      ],
      responses: [
        { url: "http://localhost:5173/logo.png", status: 404 },
        { url: "http://localhost:5173/api/x", status: 500, method: "POST" },
        { url: "https://other.example.com/a.js", status: 404 },
      ],
      overlay: "  [plugin:vite:import-analysis] Failed to resolve import \"./Nope\"  ",
    });
    const r = await createPageErrorsTool({ launch: fake.launch }).run({ url: "http://localhost:5173/settings", waitMs: 0 }, ctx);
    const rep = reportOf(r);
    expect(rep.ok).toBe(false);
    expect(rep.url).toBe("http://localhost:5173/settings");
    expect(rep.errors).toEqual(["Warning: Each child in a list should have a unique key", "Uncaught TypeError: x is undefined"]);
    expect(rep.warnings).toEqual(["deprecated thing"]);
    expect(rep.failedRequests).toEqual([
      { method: "GET", url: "http://localhost:5173/src/Missing.tsx", error: "net::ERR_ABORTED" },
      { method: "GET", url: "http://localhost:5173/logo.png", status: 404 },
      { method: "POST", url: "http://localhost:5173/api/x", status: 500 },
    ]);
    expect(rep.overlay).toBe('[plugin:vite:import-analysis] Failed to resolve import "./Nope"');
    expect(fake.calls.waited).toEqual([]);
  });

  it("each kind alone makes ok false", async () => {
    const cases: FakeEvents[] = [
      { console: [{ type: "error", text: "boom" }] },
      { pageErrors: [new Error("boom")] },
      { responses: [{ url: "http://localhost:5173/a.css", status: 404 }] },
      { overlay: "Unhandled Runtime Error" },
    ];
    for (const ev of cases) {
      const r = await createPageErrorsTool({ launch: fakeBrowser(ev).launch }).run({ url: URL0, waitMs: 0 }, ctx);
      expect(reportOf(r).ok, JSON.stringify(ev)).toBe(false);
    }
    // Warnings alone don't fail the page.
    const w = await createPageErrorsTool({ launch: fakeBrowser({ console: [{ type: "warning", text: "meh" }] }).launch }).run(
      { url: URL0, waitMs: 0 },
      ctx,
    );
    expect(reportOf(w)).toMatchObject({ ok: true, warnings: ["meh"] });
  });

  it("ignores the browser's automatic /favicon.ico probe and names the URL of other failed resources", async () => {
    const notFound = "Failed to load resource: the server responded with a status of 404 (Not Found)";
    const fake = fakeBrowser({
      console: [{ type: "error", text: notFound, url: "http://localhost:5173/favicon.ico" }],
      failed: [{ url: "http://localhost:5173/favicon.ico", errorText: "net::ERR_ABORTED" }],
      responses: [{ url: "http://localhost:5173/favicon.ico", status: 404 }],
    });
    const clean = reportOf(await createPageErrorsTool({ launch: fake.launch }).run({ url: URL0, waitMs: 0 }, ctx));
    expect(clean).toEqual({ ok: true, url: URL0, errors: [], warnings: [], failedRequests: [] });

    const other = fakeBrowser({ console: [{ type: "error", text: notFound, url: "http://localhost:5173/logo.png" }] });
    const rep = reportOf(await createPageErrorsTool({ launch: other.launch }).run({ url: URL0, waitMs: 0 }, ctx));
    expect(rep.ok).toBe(false);
    expect(rep.errors).toEqual([`${notFound} (http://localhost:5173/logo.png)`]);
  });

  it("caps each list and trims long messages", async () => {
    const long = "e".repeat(2000);
    const fake = fakeBrowser({
      console: Array.from({ length: 50 }, (_, i) => ({ type: i % 2 ? "warning" : "error", text: `${i} ${long}` })),
      responses: Array.from({ length: 30 }, (_, i) => ({ url: `http://localhost:5173/a${i}.png`, status: 404 })),
      overlay: long,
    });
    const rep = reportOf(await createPageErrorsTool({ launch: fake.launch }).run({ url: URL0, waitMs: 0 }, ctx));
    expect(rep.errors).toHaveLength(MAX_ENTRIES);
    expect(rep.warnings).toHaveLength(MAX_ENTRIES);
    expect(rep.failedRequests).toHaveLength(MAX_ENTRIES);
    expect(rep.errors[0]!.length).toBe(MAX_MESSAGE_CHARS);
    expect(rep.errors[0]!.endsWith("...")).toBe(true);
    expect(rep.overlay!.length).toBe(MAX_MESSAGE_CHARS);
  });

  it("rejects non-local URLs, bad waitMs and off-origin paths without launching", async () => {
    let launched = 0;
    const t = createPageErrorsTool({
      launch: async () => {
        launched++;
        throw new Error("should not launch");
      },
    });
    for (const args of [
      { url: "https://example.com/" },
      { url: "file:///etc/passwd" },
      { url: URL0, waitMs: 20_000 },
      { url: URL0, waitMs: -1 },
      { url: URL0, path: "//evil.example.com/x" },
      { url: URL0, path: "" },
    ]) {
      const r = await t.run(args, ctx);
      expect(r.isError, JSON.stringify(args)).toBe(true);
    }
    expect(launched).toBe(0);
  });

  describe("base URL from .inspa/server.json", () => {
    let root: string | undefined;
    afterEach(() => {
      if (root) rmSync(root, { recursive: true, force: true });
      root = undefined;
    });

    it("says Inspa isn't running when there is no server.json", async () => {
      root = mkdtempSync(path.join(tmpdir(), "inspa-page-errors-"));
      const r = await createPageErrorsTool({ launch: fakeBrowser().launch }).run({ path: "/" }, { root });
      expect(r.isError).toBe(true);
      expect(textOf(r)).toBe(NOT_RUNNING);
    });

    it("resolves `path` against the running server", async () => {
      root = mkdtempSync(path.join(tmpdir(), "inspa-page-errors-"));
      await writeServerInfo(root, { url: "http://127.0.0.1:4321", pid: process.pid });
      const fake = fakeBrowser();
      const r = await createPageErrorsTool({ launch: fake.launch }).run({ path: "/settings?tab=2", waitMs: 0 }, { root });
      expect(reportOf(r).url).toBe("http://127.0.0.1:4321/settings?tab=2");
      expect(fake.calls.goto).toEqual(["http://127.0.0.1:4321/settings?tab=2"]);
    });
  });

  it("returns isError (never throws) when the browser is missing or navigation fails", async () => {
    const none = await createPageErrorsTool({
      launch: async () => {
        throw new Error("no chromium");
      },
    }).run({ url: URL0 }, ctx);
    expect(none.isError).toBe(true);
    expect(textOf(none)).toContain("No screenshot browser available");

    const fake = fakeBrowser({ gotoFails: true });
    const r = await createPageErrorsTool({ launch: fake.launch }).run({ url: "http://localhost:1/" }, ctx);
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("Is the dev server running?");
    expect(fake.calls.closed).toBe(1);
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

describe.skipIf(!chromiumAvailable)("mcp tool: get_page_errors (real browser; skipped when Playwright's Chromium isn't installed)", () => {
  let server: Server | undefined;
  afterEach(async () => {
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    server = undefined;
  });

  it("reports a console error, an uncaught error, a 404 and a Vite overlay; a clean page is ok", async () => {
    const requested: string[] = [];
    server = createServer((req, res) => {
      requested.push(req.url ?? "");
      if (req.url === "/clean") {
        res.writeHead(200, { "content-type": "text/html" });
        res.end("<!doctype html><html><body><h1>fine</h1></body></html>");
        return;
      }
      if (req.url === "/") {
        res.writeHead(200, { "content-type": "text/html" });
        res.end(
          `<!doctype html><html><body><h1>broken</h1>` +
            `<img src="/missing.png">` +
            `<script>console.error("render failed: boom"); console.warn("careful");` +
            `setTimeout(() => { throw new Error("late crash"); }, 10);` +
            `class O extends HTMLElement { constructor() { super(); this.attachShadow({ mode: "open" }).innerHTML = ` +
            `'<div class="message">Failed to resolve import "./Nope"</div>'; } }` +
            `customElements.define("vite-error-overlay", O); document.body.appendChild(document.createElement("vite-error-overlay"));` +
            `</script></body></html>`,
        );
        return;
      }
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
    });
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    // The exported tool, i.e. the shared screenshot browser the MCP server ships with (it requests /favicon.ico).
    const real = tool;

    const broken = await real.run({ url: base + "/", waitMs: 300 }, ctx);
    expect(broken.isError, textOf(broken)).toBeFalsy();
    const rep = reportOf(broken);
    expect(rep.ok).toBe(false);
    expect(rep.errors).toContain("render failed: boom");
    expect(rep.errors.some((e) => e.includes("late crash"))).toBe(true);
    expect(rep.warnings).toContain("careful");
    expect(rep.failedRequests).toContainEqual({ method: "GET", url: base + "/missing.png", status: 404 });
    expect(rep.overlay).toBe('Failed to resolve import "./Nope"');

    const clean = reportOf(await real.run({ url: base + "/clean", waitMs: 0 }, ctx));
    // No favicon on this server (404), like many Vite apps: still a clean page.
    expect(clean, JSON.stringify(requested)).toEqual({ ok: true, url: base + "/clean", errors: [], warnings: [], failedRequests: [] });
  }, 60_000);
});
