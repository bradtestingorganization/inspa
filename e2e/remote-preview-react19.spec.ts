// Playwright project `remote-preview-react19` (derived from this file, see e2e/projects.mjs).
//
// E2E for #851 (P0-1 part 2, C01): `inspa --url https://…` in a repo clone, when the deployed preview is a React 19
// development build. React 19 has no `fiber._debugSource`, so where an element was written is read from its
// `_debugStack` through the module's source map (packages/overlay/src/runtime-source/react19/reader.ts); this
// spec proves that path works through the proxy's TLS upstream, against the clone.
// - "The deployed preview" is a real Vite dev server (Vite 8, @vitejs/plugin-react, the repo's React 19
//   development build) over https with a self-signed certificate made at test time (e2e/self-signed.ts), trusted
//   by the CLI through `--ca <file>`. It serves e2e/fixtures/react19-app, which mentions nothing of Inspa.
// - "The clone" is a git copy of the same app in a temp folder, with no package.json and no node_modules. The CLI
//   runs there with `--url`: no dev server is started, its proxy fronts the https URL, the clone is the overlay's root.
// - A page of the Inspa UI's origin frames the app and selects an element: the selection names a file:line in the
//   clone, and that line holds the element. When the clone moves ahead of what the preview runs, the location goes.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import react from "@vitejs/plugin-react";
import { createServer, type ViteDevServer } from "vite";
import { selfSigned, type SelfSigned } from "./self-signed";
import { cliBin, isWindows, killTree, product, removeDir, seedWorkspace } from "./helpers";

const appRoot = join(product, "e2e", "fixtures", "react19-app");

let tls: SelfSigned | undefined;
let preview: ViteDevServer | undefined;
let previewUrl = "";
let cacheDir = "";
let clone = "";
let inspa: ChildProcess | undefined;
let log = "";
let baseUrl = "";

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createNetServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => resolve(port));
    });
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
  // The deployed preview: a Vite dev server of the fixture over https. Its pre-bundled dependencies go to a temp
  // folder, so nothing is written into the repo.
  cacheDir = mkdtempSync(join(tmpdir(), "inspa-e2e-vite-cache-"));
  const port = await freePort();
  preview = await createServer({
    root: appRoot,
    configFile: false,
    envFile: false,
    logLevel: "silent",
    cacheDir,
    plugins: [react()],
    optimizeDeps: { include: ["react", "react-dom/client", "react/jsx-dev-runtime"] },
    server: { host: "127.0.0.1", port, strictPort: true, https: { key: tls.key, cert: tls.cert }, hmr: false, watch: null },
  });
  await preview.listen();
  previewUrl = `https://127.0.0.1:${port}`;

  // The repo clone: the same sources, its own git repo, no node_modules and no package.json.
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
  await preview?.close();
  if (clone) await removeDir(clone);
  if (cacheDir) await removeDir(cacheDir);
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

test("inspa --url https://… of a React 19 dev build, in a clone: a selection resolves to file:line in the clone", async ({ page }) => {
  test.setTimeout(90_000);
  // No dev server was started: the https URL is used as given, through the proxy.
  expect(log).toContain(`Attaching to dev server at ${previewUrl}`);
  expect(log).not.toMatch(/Dev server running at|Starting your dev server/i);
  expect(log).toContain(`Trusting the CA CN=127.0.0.1 (--ca) for ${previewUrl}`);

  const appUrl = await frameApp(page);
  expect(appUrl, "the app is opened through the local proxy, not the https URL").toMatch(/^http:\/\/127\.0\.0\.1:\d+/);

  const app = page.frameLocator("#app");
  const heading = app.getByRole("heading", { name: "Invoices" });
  await expect(heading).toBeVisible();
  // The overlay's root is the clone, and the page runs React 19 (no `_debugSource` to read).
  expect(await app.locator("body").evaluate(() => (window as unknown as { __INSPA__: { root: string } }).__INSPA__.root.replaceAll("\\", "/"))).toBe(
    clone.replaceAll("\\", "/"),
  );
  expect(await app.locator("body").evaluate(() => typeof (window as unknown as { __INSPA_R19__?: unknown }).__INSPA_R19__)).toBe("object");
  const versions = await app
    .locator("body")
    .evaluate(() =>
      [
        ...((
          window as unknown as { __REACT_DEVTOOLS_GLOBAL_HOOK__?: { renderers?: Map<number, { version?: string }> } }
        ).__REACT_DEVTOOLS_GLOBAL_HOOK__?.renderers?.values() ?? []),
      ].map((r) => r.version),
    );
  expect(versions, "the preview runs React 19").toEqual([expect.stringMatching(/^19\./)]);

  const h1 = place("src/App.tsx", "<h1>");
  const button = place("src/ui/Button.tsx", "<button");
  await expect(heading).toHaveAttribute("data-inspa-src", `src/App.tsx:${h1.line}:${h1.column}`, { timeout: 20_000 });

  await sendToApp(page, { type: "inspa:mode", on: true });
  const add = app.getByRole("button", { name: "Add a client" });
  await expect(add).toHaveAttribute("data-inspa-src", `src/ui/Button.tsx:${button.line}:${button.column}`);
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
  // An element React adds later is placed too: with select mode off the click reaches the app, which adds a row.
  await sendToApp(page, { type: "inspa:mode", on: false });
  await add.click();
  const row = place("src/App.tsx", "<li key");
  await expect(app.getByRole("listitem").filter({ hasText: "Client 2" })).toHaveAttribute("data-inspa-src", `src/App.tsx:${row.line}:${row.column}`);
  await sendToApp(page, { type: "inspa:mode", on: true });

  // The clone moves ahead of what the preview runs: the numbers the preview's source maps give are no longer true
  // of the file in the clone, so the element loses its location, and a click selects nothing (no edit can land
  // on the wrong lines).
  const buttonFile = join(clone, "src/ui/Button.tsx");
  writeFileSync(buttonFile, `// a line the preview was not built with\n// and another\n${readFileSync(buttonFile, "utf8")}`);
  await expect(add).not.toHaveAttribute("data-inspa-src", /./, { timeout: 20_000 });
  const selects = (await received(page, "inspa:select")).filter((m) => (m as { source?: unknown }).source).length;
  await add.click();
  await fence(page);
  expect((await received(page, "inspa:select")).filter((m) => (m as { source?: unknown }).source)).toHaveLength(selects);
});
