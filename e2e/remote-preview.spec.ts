// Playwright project `remote-preview` (derived from this file, see e2e/projects.mjs).
//
// E2E for #851 (P0-1 part 2, C01): `inspa --url https://…` in a repo clone, with no local dev server.
// - "The deployed preview" is a local https server with a self-signed certificate made at test time
//   (e2e/self-signed.ts), trusted by the CLI through `--ca <file>` as a company CA would be (no NODE_EXTRA_CA_CERTS:
//   the flag alone is enough for everything the CLI fetches from the preview).
//   It serves e2e/fixtures/react18-app the way the runtime-source spec's dev server does (React 18.3.1 development
//   builds, .tsx through the JSX development transform), and nothing in it mentions Inspa.
// - "The clone" is a git copy of the same app in a temp folder. The CLI runs there with `--url`: it starts no dev
//   server, puts its proxy (TLS to the upstream) in front of the https URL, and the clone is the overlay's root.
// - A page of the Inspa UI's origin (the only origin the proxy lets frame the app once the UI is up) frames the app
//   and selects an element: the selection names a file:line in the clone, and that line holds the element.
// - Then an edit (the fake agent, through POST /api/edit): it is written to a design; /api/config says the frame shows
//   edits after the preview is deployed again (`frameUpdates.via: "redeploy"`: the clone is not an app that could run here), the frame
//   keeps the deployed page when the change is in the clone, and once "the preview is deployed again" (it now serves the clone) a reload
//   shows the edit with its locations back.
import { type ChildProcess, spawn } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, normalize, sep } from "node:path";
import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
import { transformWithOxc } from "vite";
import { selfSigned, type SelfSigned } from "./self-signed";
import { cliBin, designDir, isWindows, killTree, product, removeDir, seedWorkspace } from "./helpers";

const appRoot = join(product, "e2e", "fixtures", "react18-app");
const react18 = join(product, "packages", "overlay", "src", "runtime-source", "test", "fixtures", "react-18.3.1");

/** ES-module faces of the UMD globals, for the app's import map (as in runtime-source.spec.ts). */
const VENDOR_MODULES: Record<string, () => string> = {
  "react.mjs": () => `const React = window.React;\nexport default React;\nexport const useState = React.useState;\nexport const Fragment = React.Fragment;\n`,
  "react-dom-client.mjs": () => `export const createRoot = window.ReactDOM.createRoot;\n`,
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

/** The folder the preview was built from: the fixture, until the second test "deploys it again" from the clone. */
let builtFrom = appRoot;
let tls: SelfSigned | undefined;
let preview: https.Server | undefined;
let previewUrl = "";
let clone = "";
let inspa: ChildProcess | undefined;
let log = "";
let baseUrl = "";

/** The deployed preview: the app's files over https, .tsx compiled with the JSX development transform. */
function startPreview(cert: SelfSigned): Promise<https.Server> {
  const js = "text/javascript; charset=utf-8";
  const server = https.createServer({ key: cert.key, cert: cert.cert }, (req, res) => {
    const send = (status: number, type: string, body: string | Buffer) => {
      res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
      res.end(body);
    };
    const pathname = decodeURIComponent(new URL(req.url ?? "/", "https://localhost").pathname);
    try {
      if (pathname === "/" || pathname === "/index.html") return send(200, "text/html; charset=utf-8", readFileSync(join(builtFrom, "index.html")));
      if (pathname.startsWith("/vendor/")) {
        const name = pathname.slice("/vendor/".length);
        if (VENDOR_MODULES[name]) return send(200, js, VENDOR_MODULES[name]!());
        if (/^[\w.-]+\.development\.js$/.test(name)) return send(200, js, readFileSync(join(react18, name)));
      }
      if (pathname.startsWith("/src/")) {
        const file = normalize(join(builtFrom, pathname)) + (pathname.endsWith(".tsx") ? "" : ".tsx");
        if (!file.startsWith(builtFrom + sep)) return send(403, "text/plain", "outside the app");
        transformWithOxc(readFileSync(file, "utf8"), file, { jsx: { runtime: "automatic", development: true } }).then(
          (out) => send(200, js, out.code),
          (err) => send(500, "text/plain", String(err)),
        );
        return;
      }
    } catch (err) {
      return send(500, "text/plain", String(err));
    }
    send(404, "text/plain", "not found");
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

/** Where `needle` first is in a file of the clone: 1-based line and column, as the stamps count them. */
function place(file: string, needle: string): { line: number; column: number } {
  const lines = readFileSync(join(clone, file), "utf8").split(/\r?\n/);
  const line = lines.findIndex((l) => l.includes(needle));
  expect(line, `${needle} in ${file}`).toBeGreaterThanOrEqual(0);
  return { line: line + 1, column: lines[line]!.indexOf(needle) + 1 };
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tls = selfSigned();
  preview = await startPreview(tls);
  previewUrl = `https://127.0.0.1:${(preview.address() as AddressInfo).port}`;

  // The repo clone: the same sources, its own git repo, no node_modules and no dev script.
  clone = mkdtempSync(join(tmpdir(), "inspa-e2e-clone-"));
  cpSync(appRoot, clone, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: clone, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("-c", "user.name=e2e", "-c", "user.email=e2e@example.invalid", "commit", "-q", "-m", "baseline", "--no-gpg-sign");
  seedWorkspace(clone);

  // The CA goes in as `--ca`; NODE_EXTRA_CA_CERTS is cleared so nothing else could be what trusts it.
  const { NODE_EXTRA_CA_CERTS: _unused, ...env } = process.env;
  inspa = spawn(process.execPath, [cliBin, "canvas", "--no-open", "--port", "0", "--url", previewUrl, "--ca", tls.certFile], {
    cwd: clone,
    env: { ...env, INSPA_AGENT: "fake", NO_COLOR: "1", FORCE_COLOR: "0", INSPA_SKIP_BROWSER_CHECK: "1" },
    stdio: ["ignore", "pipe", "pipe"],
    detached: !isWindows,
    windowsHide: true,
  });
  inspa.stdout!.on("data", (b: Buffer) => (log += b.toString()));
  inspa.stderr!.on("data", (b: Buffer) => (log += b.toString()));
  await expect.poll(() => /Inspa is running at (http:\/\/\S+)/.exec(log)?.[1] ?? "", { timeout: 90_000, message: log }).not.toBe("");
  baseUrl = /Inspa is running at (http:\/\/\S+)/.exec(log)![1]!.replace(/\/$/, "");
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (preview) {
    preview.closeAllConnections();
    await new Promise((r) => preview!.close(r));
  }
  if (clone) await removeDir(clone);
  tls?.dispose();
});

interface Received {
  type: string;
  [key: string]: unknown;
}
/** A page of the Inspa UI's origin frames the app at `appUrl`, as the canvas does, and answers the overlay's hello. */
async function frameApp(page: Page): Promise<string> {
  await page.goto(`${baseUrl}/api/health`);
  const health = (await page.evaluate(async () => (await fetch("/api/health")).json())) as { appUrl: string };
  await page.evaluate(
    (src) => {
      document.documentElement.innerHTML = "<head><title>Host</title></head><body style='margin:0'></body>";
      const frame = document.createElement("iframe");
      frame.id = "app";
      frame.title = "Your app";
      frame.style.cssText = "width:900px;height:600px;border:0";
      const w = window as unknown as { received: unknown[]; sendToApp(m: unknown): void };
      w.received = [];
      w.sendToApp = (message) => frame.contentWindow!.postMessage({ version: 1, ...(message as object) }, "*");
      window.addEventListener("message", (e) => {
        if (e.source !== frame.contentWindow || !e.data || typeof e.data.type !== "string") return;
        w.received.push(e.data);
        if (e.data.type === "inspa:ready") w.sendToApp({ type: "inspa:hello" });
      });
      frame.src = src;
      document.body.appendChild(frame);
    },
    `${health.appUrl.replace(/\/$/, "")}/`,
  );
  return health.appUrl;
}

const received = (page: Page, type: string) => page.evaluate((t) => (window as unknown as { received: Received[] }).received.filter((m) => m.type === t), type);
const sendToApp = (page: Page, message: Record<string, unknown>) =>
  page.evaluate((m) => (window as unknown as { sendToApp(m: unknown): void }).sendToApp(m), message);

/**
 * A fence on the overlay's messages: it answers `inspa:announce` with `inspa:ready` at once, and a frame's messages reach
 * this page in the order it sent them, so once that ready is here, every message the frame sent before it (a select a
 * click made, say) is here too. "Nothing came" is then a fact, not a wait.
 */
async function fence(page: Page) {
  const readies = (await received(page, "inspa:ready")).length;
  await sendToApp(page, { type: "inspa:announce" });
  await expect.poll(async () => (await received(page, "inspa:ready")).length).toBeGreaterThan(readies);
}

test("inspa --url https://… in a clone: no dev server, the proxy fronts the preview, a selection resolves to file:line in the clone", async ({ page }) => {
  test.setTimeout(90_000);
  // No dev server was started: the https URL is used as given, through the proxy.
  expect(log).toContain(`Attaching to dev server at ${previewUrl}`);
  expect(log).not.toMatch(/Dev server running at|Starting your dev server/i);
  expect(log).toMatch(/Opening it through the Inspa proxy at http:\/\/127\.0\.0\.1:\d+/);
  expect(log).toContain(`Trusting the CA CN=127.0.0.1 (--ca) for ${previewUrl}`);

  await page.goto(`${baseUrl}/api/health`);
  const health = (await page.evaluate(async () => (await fetch("/api/health")).json())) as { appUrl: string };
  const appUrl = health.appUrl;
  expect(appUrl, "the app is opened through the local proxy, not the https URL").toMatch(/^http:\/\/127\.0\.0\.1:\d+/);

  // A page of the Inspa UI's origin frames the app, as the canvas does, and answers the overlay's hello.
  await page.evaluate(
    (src) => {
      document.documentElement.innerHTML = "<head><title>Host</title></head><body style='margin:0'></body>";
      const frame = document.createElement("iframe");
      frame.id = "app";
      frame.title = "Your app";
      frame.style.cssText = "width:900px;height:600px;border:0";
      const w = window as unknown as { received: unknown[]; sendToApp(m: unknown): void };
      w.received = [];
      w.sendToApp = (message) => frame.contentWindow!.postMessage({ version: 1, ...(message as object) }, "*");
      window.addEventListener("message", (e) => {
        if (e.source !== frame.contentWindow || !e.data || typeof e.data.type !== "string") return;
        w.received.push(e.data);
        if (e.data.type === "inspa:ready") w.sendToApp({ type: "inspa:hello" });
      });
      frame.src = src;
      document.body.appendChild(frame);
    },
    `${appUrl.replace(/\/$/, "")}/`,
  );

  const app = page.frameLocator("#app");
  const heading = app.getByRole("heading", { name: "Invoices" });
  await expect(heading).toBeVisible();
  // The overlay's root is the clone.
  expect(await app.locator("body").evaluate(() => (window as unknown as { __INSPA__: { root: string } }).__INSPA__.root.replaceAll("\\", "/"))).toBe(
    clone.replaceAll("\\", "/"),
  );

  const h1 = place("src/App.tsx", "<h1>");
  const button = place("src/ui/Button.tsx", "<button");
  await expect(heading).toHaveAttribute("data-inspa-src", `src/App.tsx:${h1.line}:${h1.column}`);
  // The preview's build recorded paths on its build machine (here the fixture folder, not the clone): the proxy found
  // that folder from them, and the locations are read against it, which makes them paths in the clone.
  expect(await app.locator("body").evaluate(() => (window as unknown as { __INSPA__: { buildRoot?: string } }).__INSPA__.buildRoot)).toBe(
    appRoot.replace(/\\/g, "/"),
  );

  await sendToApp(page, { type: "inspa:mode", on: true });
  const add = app.getByRole("button", { name: "Add a client" });
  await add.click();
  await expect
    .poll(async () => (await received(page, "inspa:select")).at(-1))
    .toMatchObject({
      source: { file: "src/ui/Button.tsx", line: button.line, column: button.column },
      component: "Button",
      tag: "button",
    });
  // That file:line is in the clone, and it is where the element is written.
  expect(readFileSync(join(clone, "src/ui/Button.tsx"), "utf8").split(/\r?\n/)[button.line - 1]).toContain("<button");

  // The clone moves ahead of what the preview was built from: the build's line numbers are no longer true of the
  // file in the clone, so the element loses its location and its selection, and a click selects nothing (no edit
  // can land on the wrong lines). The version check (/__inspa/rev) is what tells.
  const buttonFile = join(clone, "src/ui/Button.tsx");
  writeFileSync(buttonFile, `// a line the preview was not built with\n// and another\n${readFileSync(buttonFile, "utf8")}`);
  await expect(add).not.toHaveAttribute("data-inspa-src");
  await expect.poll(async () => (await received(page, "inspa:selection-lost")).length).toBeGreaterThan(0);
  const selects = (await received(page, "inspa:select")).length;
  await add.click();
  await fence(page);
  expect(await received(page, "inspa:select")).toHaveLength(selects);
});

test("an edit through the preview is written to a design; once it is in the clone, the frame shows it after the preview is deployed again", async ({
  page,
}) => {
  test.setTimeout(120_000);
  // Which way the frame updates is said once at start and in /api/config: this clone has no node_modules, so no
  // local dev server can start, and the frame waits for the preview to be deployed again.
  expect(log).toContain(`Edits are saved to this folder. The frame shows ${previewUrl}, which updates after the preview is deployed again`);
  await page.goto(`${baseUrl}/api/health`);
  const config = (await page.evaluate(async () => (await fetch("/api/config")).json())) as { frameUpdates?: { via: string; preview: string; message: string } };
  expect(config.frameUpdates).toMatchObject({ via: "redeploy", preview: previewUrl });
  // The clone is the bare fixture: no package.json, so nothing could start a dev server in it.
  expect(config.frameUpdates!.message).toContain("(no local dev server: its app type isn't recognised)");

  await frameApp(page);
  const app = page.frameLocator("#app");
  const heading = app.getByRole("heading", { name: "Invoices" });
  const h1 = place("src/App.tsx", "<h1>");
  await expect(heading).toHaveAttribute("data-inspa-src", `src/App.tsx:${h1.line}:${h1.column}`);
  await expect(heading).not.toHaveAttribute("data-inspa-edit");

  // The fake agent edits the heading through the daemon, as a prompt on the selected element does.
  const before = readFileSync(join(clone, "src/App.tsx"), "utf8");
  const res = await page.request.post(new URL("/api/edit", baseUrl).toString(), {
    headers: { origin: new URL(baseUrl).origin },
    data: { prompt: "make the title stand out", selection: { src: `src/App.tsx:${h1.line}:${h1.column}`, component: "App", tag: "h1" } },
    timeout: 90_000,
  });
  expect(res.status(), await res.text()).toBe(200);
  expect(((await res.json()) as { files: string[] }).files).toContain("src/App.tsx");

  // Written to a design, made for it.
  const after = readFileSync(join(designDir(clone), "src/App.tsx"), "utf8");
  expect(after).not.toBe(before);
  expect(after).toMatch(/<h1 data-inspa-edit="a"/);

  // Only there: the clone, and so the deployed build's locations, are as they were.
  expect(readFileSync(join(clone, "src/App.tsx"), "utf8")).toBe(before);
  await expect(heading).toHaveAttribute("data-inspa-src", `src/App.tsx:${h1.line}:${h1.column}`);

  // The design's change reaches the clone (its pull request merged and pulled), and the original app is open again. Its
  // frame still shows the deployed build: no edit in it, and the heading has lost its location (the clone is
  // ahead of what the preview was built from), so nothing else can be edited on lines that moved.
  writeFileSync(join(clone, "src/App.tsx"), after);
  const opened = await page.request.post(new URL("/api/designs/open", baseUrl).toString(), {
    headers: { origin: new URL(baseUrl).origin },
    data: { slug: "original" },
  });
  expect(opened.status(), await opened.text()).toBe(200);
  await page.goto(`${baseUrl}/api/health`);
  await frameApp(page);
  await expect(heading).toBeVisible();
  await expect(heading).not.toHaveAttribute("data-inspa-src");
  await expect(heading).not.toHaveAttribute("data-inspa-edit");

  // The preview is deployed again, from the clone: a reload of the frame shows the edit, and its locations are back.
  builtFrom = clone;
  await frameApp(page);
  const deployed = page.frameLocator("#app").getByRole("heading", { name: "Invoices" });
  await expect(deployed).toHaveAttribute("data-inspa-edit", "a");
  const edited = place("src/App.tsx", "<h1");
  await expect(deployed).toHaveAttribute("data-inspa-src", `src/App.tsx:${edited.line}:${edited.column}`);
});
