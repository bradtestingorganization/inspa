// Playwright project `runtime-source` (derived from this file, see e2e/projects.mjs): the spec starts its own
// tiny dev server for e2e/fixtures/react18-app and the local proxy (packages/cli/src/proxy) in front of it.
//
// E2E for #1420: a React 18 app with no Inspa plugin, opened through the proxy, is selectable.
// - The app (e2e/fixtures/react18-app) imports nothing from Inspa. Its .tsx files are compiled on request by
//   Vite's own JSX development transform (`transformWithOxc`, as on a Vite dev server), and it
//   runs the pinned React 18.3.1 development builds the runtime-source unit tests use.
// - The proxy injects its client module, which sets `window.__INSPA__ = { root, runtimeSource: true }` and
//   installs the overlay. The overlay stamps the page from React's fibers.
// - Framed in a parent page on another origin (as the Inspa UI frames it), with select mode on: pointing at an
//   element shows its file and line, a click selects it, and an element React adds later is selectable too.
// The expected lines are read from the fixture's real source, so the test follows edits to it.
import { readFileSync } from "node:fs";
import http, { type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join, normalize, sep } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { transformWithOxc } from "vite";
import { startProxy, type ProxyHandle } from "../packages/cli/src/proxy/index";
import { product } from "./helpers";

const appRoot = join(product, "e2e", "fixtures", "react18-app");
const react18 = join(product, "packages", "overlay", "src", "runtime-source", "test", "fixtures", "react-18.3.1");

/** ES-module faces of the UMD globals, for the app's import map. */
const VENDOR_MODULES: Record<string, () => string> = {
  "react.mjs": () => `const React = window.React;\nexport default React;\nexport const useState = React.useState;\nexport const Fragment = React.Fragment;\n`,
  "react-dom-client.mjs": () => `export const createRoot = window.ReactDOM.createRoot;\n`,
  // The CommonJS development build of react/jsx-dev-runtime, given the three names it expects.
  "jsx-dev-runtime.mjs": () =>
    [
      `const process = { env: { NODE_ENV: "development" } };`,
      `const exports = {};`,
      `const module = { exports };`,
      `const require = () => window.React;`,
      `(function () {`,
      readFileSync(join(react18, "react-jsx-dev-runtime.development.js"), "utf8"),
      `}).call(window);`,
      `export const jsxDEV = module.exports.jsxDEV;`,
      `export const Fragment = module.exports.Fragment;`,
      ``,
    ].join("\n"),
};

/** Where `needle` first is in a fixture file: 1-based line and column, as the stamps count them. */
function place(file: string, needle: string): { line: number; column: number } {
  const lines = readFileSync(join(appRoot, file), "utf8").split(/\r?\n/);
  const line = lines.findIndex((l) => l.includes(needle));
  expect(line, `${needle} in ${file}`).toBeGreaterThanOrEqual(0);
  return { line: line + 1, column: lines[line]!.indexOf(needle) + 1 };
}

let devServer: Server | undefined;
let devUrl = "";
let proxy: ProxyHandle | undefined;

/** The dev server: the app's files, .tsx compiled with the JSX development transform; `/__host` is the framing page. */
function startDevServer(): Promise<Server> {
  const send = (res: http.ServerResponse, status: number, type: string, body: string | Buffer) => {
    res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
    res.end(body);
  };
  const js = "text/javascript; charset=utf-8";
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const pathname = decodeURIComponent(url.pathname);
    try {
      if (pathname === "/__host") {
        const frame = url.searchParams.get("frame") ?? "";
        return send(
          res,
          200,
          "text/html; charset=utf-8",
          `<!doctype html><title>Host</title><body style="margin:0"><iframe id="app" title="Your app" src=${JSON.stringify(frame)} style="width:900px;height:600px;border:0"></iframe>
<script>
  window.received = [];
  const frame = document.getElementById("app");
  window.sendToApp = (message) => frame.contentWindow.postMessage({ version: 1, ...message }, "*");
  window.addEventListener("message", (e) => {
    if (e.source !== frame.contentWindow || !e.data || typeof e.data.type !== "string") return;
    window.received.push(e.data);
    if (e.data.type === "inspa:ready") window.sendToApp({ type: "inspa:hello" });
  });
</script></body>`,
        );
      }
      if (pathname === "/" || pathname === "/index.html") return send(res, 200, "text/html; charset=utf-8", readFileSync(join(appRoot, "index.html")));
      if (pathname.startsWith("/vendor/")) {
        const name = pathname.slice("/vendor/".length);
        if (VENDOR_MODULES[name]) return send(res, 200, js, VENDOR_MODULES[name]!());
        if (/^[\w.-]+\.development\.js$/.test(name)) return send(res, 200, js, readFileSync(join(react18, name)));
      }
      if (pathname.startsWith("/src/")) {
        const file = normalize(join(appRoot, pathname)) + (pathname.endsWith(".tsx") ? "" : ".tsx");
        if (!file.startsWith(appRoot + sep)) return send(res, 403, "text/plain", "outside the app");
        // What Vite 8 does to a .tsx file on its dev server: types off, JSX through the development transform.
        transformWithOxc(readFileSync(file, "utf8"), file, { jsx: { runtime: "automatic", development: true } }).then(
          (out) => send(res, 200, js, out.code),
          (err) => send(res, 500, "text/plain", String(err)),
        );
        return;
      }
    } catch (err) {
      return send(res, 500, "text/plain", String(err));
    }
    send(res, 404, "text/plain", "not found");
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

test.beforeAll(async () => {
  devServer = await startDevServer();
  devUrl = `http://127.0.0.1:${(devServer.address() as AddressInfo).port}`;
  proxy = await startProxy({ target: devUrl, root: appRoot });
});

test.afterAll(async () => {
  await proxy?.close();
  if (devServer) {
    devServer.closeAllConnections();
    await new Promise((resolve) => devServer!.close(resolve));
  }
});

interface Received {
  type: string;
  [key: string]: unknown;
}
const received = (page: Page, type: string) => page.evaluate((t) => (window as unknown as { received: Received[] }).received.filter((m) => m.type === t), type);
const sendToApp = (page: Page, message: Record<string, unknown>) =>
  page.evaluate((m) => (window as unknown as { sendToApp(m: unknown): void }).sendToApp(m), message);

test("a React 18 app with no Inspa plugin, through the proxy: hover shows the file and line, a click selects", async ({ page }) => {
  // The app's own code never mentions Inspa: no plugin, no stamp, no import.
  const served = await (await page.request.get(`${devUrl}/src/App.tsx`)).text();
  expect(served).toContain("jsxDEV");
  const inspaCode = /data-inspa|@inspa\/|__inspa/i;
  expect(served).not.toMatch(inspaCode);
  expect(await (await page.request.get(`${devUrl}/`)).text()).not.toMatch(inspaCode);

  await page.goto(`${devUrl}/__host?frame=${encodeURIComponent(`${proxy!.url}/`)}`);
  const app = page.frameLocator("#app");
  const heading = app.getByRole("heading", { name: "Invoices" });
  await expect(heading).toBeVisible();
  expect(await app.locator("body").evaluate(() => (window as unknown as { React: { version: string } }).React.version)).toBe("18.3.1");

  // The overlay says which path is active: the runtime lookup, on React 18. In `inspa:ready` when the app had
  // rendered before the overlay's modules arrived, in one `inspa:source` after the first render otherwise.
  const said = async () => {
    const ready = await received(page, "inspa:ready");
    const later = await received(page, "inspa:source");
    return [...ready.filter((m) => "source" in m), ...later].map((m) => ({ source: m.source, react: m.react }));
  };
  await expect.poll(said).toEqual([{ source: "runtime", react: 18 }]);
  expect(await received(page, "inspa:ready")).toHaveLength(1);

  // Every element is stamped with where it is written, relative to the project root the proxy was given.
  const h1 = place("src/App.tsx", "<h1>");
  const button = place("src/ui/Button.tsx", "<button");
  const usage = place("src/App.tsx", "<Button");
  await expect(heading).toHaveAttribute("data-inspa-src", `src/App.tsx:${h1.line}:${h1.column}`);
  await expect(heading).toHaveAttribute("data-inspa-component", "App");
  const add = app.getByRole("button", { name: "Add a client" });
  await expect(add).toHaveAttribute("data-inspa-src", `src/ui/Button.tsx:${button.line}:${button.column}`);
  await expect(add).toHaveAttribute("data-inspa-usage", `src/App.tsx:${usage.line}:${usage.column}`);

  await sendToApp(page, { type: "inspa:mode", on: true });
  const labels = app.locator('[data-inspa-overlay="label"]');

  await test.step("hover: the outline and a label with the file and line", async () => {
    await heading.hover();
    await expect(app.locator('[data-inspa-overlay="hover"]')).toBeVisible();
    await expect(labels.filter({ hasText: `<App> src/App.tsx:${h1.line}` })).toBeVisible();
    await expect
      .poll(async () => (await received(page, "inspa:hover")).at(-1))
      .toMatchObject({ element: { src: `src/App.tsx:${h1.line}:${h1.column}`, component: "App", tag: "h1" } });
  });

  await test.step("click: the element is selected, and the app does not see the click", async () => {
    await add.click();
    await expect
      .poll(async () => (await received(page, "inspa:select")).at(-1))
      .toMatchObject({
        src: `src/ui/Button.tsx:${button.line}:${button.column}`,
        source: { file: "src/ui/Button.tsx", line: button.line, column: button.column },
        component: "Button",
        usage: `src/App.tsx:${usage.line}:${usage.column}`,
        tag: "button",
      });
    await expect(app.locator('[data-inspa-overlay="select"]').first()).toBeVisible();
    // The selection carries no tag of its own (its name is on the element bar), and the pointer is on it, so no hover tag either.
    await expect(labels.filter({ visible: true })).toHaveCount(0);
    // Select mode blocked the app's own click handler: still one client.
    await expect(app.getByRole("listitem")).toHaveCount(1);
  });

  await test.step("an element React renders later is stamped and selectable too", async () => {
    await sendToApp(page, { type: "inspa:mode", on: false });
    await expect
      .poll(async () => {
        await add.click();
        return app.getByRole("listitem").count();
      })
      .toBeGreaterThan(1);
    const li = place("src/App.tsx", "<li");
    const added = app.getByRole("listitem").last();
    await expect(added).toHaveAttribute("data-inspa-src", `src/App.tsx:${li.line}:${li.column}`);
    await sendToApp(page, { type: "inspa:mode", on: true });
    await added.click();
    await expect.poll(async () => (await received(page, "inspa:select")).at(-1)).toMatchObject({ src: `src/App.tsx:${li.line}:${li.column}`, tag: "li" });
  });

  // No notice about a missing source on this page, and the answer was given once.
  await expect(app.getByText(/nothing can be selected/i)).toHaveCount(0);
  expect(await said()).toHaveLength(1);
});
