/**
 * MCP tool `get_page_errors` (#1176): load a page of the local dev server in the screenshot
 * browser and report what only the browser console would show after an edit: console errors
 * and warnings, uncaught page errors, failed / HTTP >= 400 same-origin requests, and the
 * Vite or Next.js error overlay. Lets an agent check "did the page still render cleanly?"
 * before `check` and `handoff`. The browser is injectable so unit tests never launch Chromium.
 * No MCP SDK import.
 */
import { SCREENSHOT_BROWSER_FIX, sharedScreenshotBrowser, shortError } from "@inspa/core";
import { readServerInfo } from "../../selection-api.js";
import type { McpTool, McpToolResult } from "../types.js";
import { localUrl } from "./screenshot.js";
import { NOT_RUNNING } from "./session.js";

/** Most entries per list (errors, warnings, failedRequests). */
export const MAX_ENTRIES = 20;
/** Longest message kept, in characters (consistent with #1062). */
export const MAX_MESSAGE_CHARS = 500;
export const DEFAULT_WAIT_MS = 1_500;
export const MAX_WAIT_MS = 10_000;

/** The slices of Playwright's event payloads this tool uses. */
export interface ErrConsoleMessage {
  type(): string;
  text(): string;
  /** Where the message came from; for "Failed to load resource" it is the resource's URL. */
  location?(): { url?: string };
}
export interface ErrRequest {
  url(): string;
  method(): string;
  failure(): { errorText: string } | null;
}
export interface ErrResponse {
  url(): string;
  status(): number;
  request(): { method(): string };
}
/** The slice of a Playwright `Page` this tool uses. */
export interface ErrPage {
  on(event: "console", fn: (msg: ErrConsoleMessage) => void): unknown;
  on(event: "pageerror", fn: (err: Error) => void): unknown;
  on(event: "requestfailed", fn: (req: ErrRequest) => void): unknown;
  on(event: "response", fn: (res: ErrResponse) => void): unknown;
  goto(url: string, opts: { waitUntil: "load"; timeout: number }): Promise<unknown>;
  waitForTimeout(ms: number): Promise<void>;
  /** Evaluates `OVERLAY_SCRIPT` in the page: the overlay's text, or null. */
  evaluate(expression: string): Promise<unknown>;
}
/** The slice of a Playwright `Browser` this tool uses. */
export interface ErrBrowser {
  newContext(opts: { viewport: { width: number; height: number } }): Promise<{ newPage(): Promise<ErrPage> }>;
  close(): Promise<void>;
}
export interface PageErrorsToolDeps {
  /** Open a browser (the caller closes it). Rejects when none is available. */
  launch(): Promise<ErrBrowser>;
  /** Page load timeout (default 30 s). */
  navigationTimeoutMs?: number;
}

export interface FailedRequest {
  method: string;
  url: string;
  status?: number;
  error?: string;
}
export interface PageErrorsReport {
  ok: boolean;
  url: string;
  errors: string[];
  warnings: string[];
  failedRequests: FailedRequest[];
  overlay?: string;
}

/**
 * Browser-side expression returning the text of a Vite (`vite-error-overlay`) or Next.js
 * (`nextjs-portal` with an open error dialog) overlay, or null. A string, so nothing from
 * the build (helpers, renamed functions) leaks into the page.
 */
export const OVERLAY_SCRIPT = `(() => {
  const clean = (t) => (t || "").replace(/\\s+/g, " ").trim();
  const vite = document.querySelector("vite-error-overlay");
  if (vite) {
    const root = vite.shadowRoot;
    const msg = root && root.querySelector(".message, .message-body");
    const file = root && root.querySelector(".file");
    const text = clean([msg && msg.textContent, file && file.textContent].filter(Boolean).join(" ")) ||
      clean(root ? root.textContent : vite.textContent);
    return text || "Vite error overlay is showing";
  }
  for (const portal of document.querySelectorAll("nextjs-portal")) {
    const root = portal.shadowRoot;
    if (!root) continue;
    const dialog = root.querySelector("[data-nextjs-dialog], [data-nextjs-dialog-overlay]");
    if (!dialog) continue;
    return clean(dialog.innerText || dialog.textContent) || "Next.js error overlay is showing";
  }
  return null;
})()`;

const error = (text: string): McpToolResult => ({ isError: true, content: [{ type: "text", text }] });

export const trimMessage = (s: string): string => {
  const t = s.trim();
  return t.length > MAX_MESSAGE_CHARS ? `${t.slice(0, MAX_MESSAGE_CHARS - 3)}...` : t;
};

function waitOf(v: unknown): number | string {
  if (v === undefined || v === null) return DEFAULT_WAIT_MS;
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > MAX_WAIT_MS) {
    return `\`waitMs\` must be a number between 0 and ${MAX_WAIT_MS}.`;
  }
  return Math.round(v);
}

/** The page to load: `url` if given, else `path` on the running Inspa server. */
function targetUrl(args: Record<string, unknown>, root: string): URL | string {
  const rawPath = args?.path;
  if (rawPath !== undefined && (typeof rawPath !== "string" || rawPath.trim() === "")) {
    return '`path` must be a page path such as "/settings".';
  }
  let base: URL;
  if (args?.url !== undefined) {
    const u = localUrl(args.url);
    if (typeof u === "string") return u;
    base = u;
  } else {
    const info = readServerInfo(root);
    if (!info) return NOT_RUNNING;
    const u = localUrl(info.url);
    if (typeof u === "string") return u;
    base = u;
  }
  if (typeof rawPath !== "string") return base;
  let resolved: URL;
  try {
    resolved = new URL(rawPath.trim(), base);
  } catch {
    return `\`path\` is not a valid page path: ${rawPath}`;
  }
  if (resolved.origin !== base.origin) return `\`path\` must stay on ${base.origin}, got ${resolved.origin}.`;
  return resolved;
}

/**
 * The browser's own favicon probe. Chrome requests `/favicon.ico` on every page load, so an
 * app without one (common for Vite apps) would otherwise report every page as broken.
 */
export function isFaviconUrl(raw: string | undefined): boolean {
  if (!raw) return false;
  try {
    return new URL(raw).pathname === "/favicon.ico";
  } catch {
    return false;
  }
}

/** Console text, naming the resource for Chrome's bare "Failed to load resource" errors. */
function consoleText(text: string, resourceUrl: string | undefined): string {
  if (resourceUrl && /^Failed to load resource\b/.test(text) && !text.includes(resourceUrl)) {
    return `${text} (${resourceUrl})`;
  }
  return text;
}

function sameOrigin(raw: string, origin: string): boolean {
  try {
    return new URL(raw).origin === origin;
  } catch {
    return false;
  }
}

export function createPageErrorsTool(deps: PageErrorsToolDeps): McpTool {
  const navigationTimeoutMs = deps.navigationTimeoutMs ?? 30_000;
  return {
    name: "get_page_errors",
    description:
      "After an edit, load a page of the local dev server in a headless browser and report what broke: console errors " +
      "and warnings, uncaught exceptions, failed or 4xx/5xx same-origin requests, and the Vite / Next.js error overlay. " +
      "Returns JSON { ok, url, errors, warnings, failedRequests, overlay? }; `ok` is true when there are no errors, " +
      "failed requests or overlay. Call it before `check` and `handoff` to make sure the page still renders cleanly.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: 'Page path on the running Inspa server, e.g. "/settings" (default "/").' },
        url: {
          type: "string",
          description: "Full local URL instead (http(s) on localhost / 127.0.0.1 / [::1] only), e.g. http://localhost:5173/.",
        },
        waitMs: {
          type: "number",
          description: `How long to keep listening after the page loads, in ms (default ${DEFAULT_WAIT_MS}, max ${MAX_WAIT_MS}).`,
        },
      },
      additionalProperties: false,
    },
    async run(args, ctx) {
      try {
        const url = targetUrl(args ?? {}, ctx.root);
        if (typeof url === "string") return error(url);
        const waitMs = waitOf(args?.waitMs);
        if (typeof waitMs === "string") return error(waitMs);

        let browser: ErrBrowser;
        try {
          browser = await deps.launch();
        } catch (e) {
          return error(`No screenshot browser available (${shortError(e)}). ${SCREENSHOT_BROWSER_FIX}`);
        }
        const errors: string[] = [];
        const warnings: string[] = [];
        const failedRequests: FailedRequest[] = [];
        const push = <T>(list: T[], item: T) => {
          if (list.length < MAX_ENTRIES) list.push(item);
        };
        let overlay: string | undefined;
        try {
          const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
          const page = await context.newPage();
          page.on("console", (msg) => {
            const type = msg.type();
            if (type !== "error" && type !== "warning") return;
            let resourceUrl: string | undefined;
            try {
              resourceUrl = msg.location?.()?.url || undefined;
            } catch {
              resourceUrl = undefined;
            }
            if (isFaviconUrl(resourceUrl)) return;
            const text = trimMessage(consoleText(msg.text(), resourceUrl));
            push(type === "error" ? errors : warnings, text);
          });
          page.on("pageerror", (err) => {
            const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
            push(errors, trimMessage(`Uncaught ${msg}`));
          });
          page.on("requestfailed", (req) => {
            if (!sameOrigin(req.url(), url.origin) || isFaviconUrl(req.url())) return;
            push(failedRequests, {
              method: req.method(),
              url: trimMessage(req.url()),
              error: trimMessage(req.failure()?.errorText ?? "failed"),
            });
          });
          page.on("response", (res) => {
            const status = res.status();
            if (status < 400 || !sameOrigin(res.url(), url.origin) || isFaviconUrl(res.url())) return;
            push(failedRequests, { method: res.request().method(), url: trimMessage(res.url()), status });
          });
          try {
            await page.goto(url.href, { waitUntil: "load", timeout: navigationTimeoutMs });
          } catch (e) {
            return error(`Couldn't load ${url.href}: ${shortError(e)}. Is the dev server running?`);
          }
          if (waitMs > 0) await page.waitForTimeout(waitMs);
          const found = await page.evaluate(OVERLAY_SCRIPT).catch(() => null);
          if (typeof found === "string" && found.trim()) overlay = trimMessage(found);
        } finally {
          // Not awaited (#1647): the report is complete, and shutting Chrome down takes 2-9 s on a
          // busy machine, which the agent would otherwise wait for.
          void browser.close().catch(() => undefined);
        }
        const report: PageErrorsReport = {
          ok: errors.length === 0 && failedRequests.length === 0 && overlay === undefined,
          url: url.href,
          errors,
          warnings,
          failedRequests,
          ...(overlay !== undefined ? { overlay } : {}),
        };
        return { content: [{ type: "text", text: JSON.stringify(report, null, 2) }] };
      } catch (e) {
        return error(`get_page_errors failed: ${shortError(e)}`);
      }
    },
  };
}

export const tool: McpTool = createPageErrorsTool({
  launch: () => sharedScreenshotBrowser().launch() as unknown as Promise<ErrBrowser>,
});
