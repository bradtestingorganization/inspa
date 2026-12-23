// Playwright project `kit-dir-dev-server` (derived from this file, see e2e/projects.mjs): a dev server inspa starts is
// told where inspa's wireframe kit is (INSPA_KIT_DIR), so a draft importing the kit renders in a user's app whose
// published @inspa/vite-plugin cannot find the kit by itself; a dev server the user started gets the plugin's plain
// sentence instead of Vite's "Failed to resolve import" (#713).
//
// Master doc › Decisions › Wireframe kit; Terms › Wireframe kit ("a component library bundled with inspa"). The
// fixture app is a temp folder outside this repo, laid out the way a user's app is:
//   - `node_modules/@inspa/vite-plugin` is a copy of the built plugin (not a link into this repo), so its own
//     resolution of @inspa/kit finds nothing, like the published plugin in a user's node_modules;
//   - its own React, and no @inspa/kit;
//   - `dev.mjs` starts Vite with `inspa()` and no kitDir: the kit can only come from the env.
// The desktop launcher (`inspa desktop`, the dev server manager the app uses) starts it with `npm run dev`, and the
// draft renders with the kit. (The zero-config proxy serves no drafts at all: packages/cli/src/kit-dir.test.ts.)
import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { getFreePort, waitForHttp } from "@inspa/core";
import { startLauncher, type E2eLauncher } from "./launcher-helpers";

const repo = fileURLToPath(new URL("..", import.meta.url));
let app = "";

test.beforeAll(() => {
  app = realpathSync.native(mkdtempSync(join(tmpdir(), "inspa-e2e-kit-dir-app-")));
  const modules = join(app, "node_modules");
  for (const dep of ["react", "react-dom", "scheduler"]) cpSync(join(repo, "node_modules", dep), join(modules, dep), { recursive: true, dereference: true });
  // The plugin as published: a real copy. Its dependencies are links (Node follows them into this repo, which is
  // fine: none of them looks for @inspa/kit).
  const plugin = join(modules, "@inspa", "vite-plugin");
  mkdirSync(plugin, { recursive: true });
  cpSync(join(repo, "packages", "vite-plugin", "package.json"), join(plugin, "package.json"));
  cpSync(join(repo, "packages", "vite-plugin", "dist"), join(plugin, "dist"), { recursive: true });
  for (const dep of ["vite", "@babel/parser", "magic-string", "@inspa/overlay", "@inspa/protocol"]) {
    mkdirSync(join(modules, dep, ".."), { recursive: true });
    symlinkSync(realpathSync.native(join(repo, "node_modules", dep)), join(modules, dep), "junction");
  }
  writeFileSync(join(app, "package.json"), `{ "name": "kit-dir-fixture", "private": true, "type": "module", "scripts": { "dev": "node dev.mjs" } }\n`);
  writeFileSync(join(app, "vite.config.js"), "export default {};\n"); // what the launcher detects a Vite app by
  writeFileSync(
    join(app, "dev.mjs"),
    [
      `import { createServer } from "vite";`,
      `import inspa from "@inspa/vite-plugin";`,
      `const port = Number(process.argv[process.argv.indexOf("--port") + 1]);`,
      `const server = await createServer({ root: process.cwd(), configFile: false, plugins: [inspa()], server: { host: "127.0.0.1", port, strictPort: true, hmr: false } });`,
      `await server.listen();`,
      `server.printUrls();`,
      ``,
    ].join("\n"),
  );
  writeFileSync(join(app, "index.html"), `<!doctype html><html><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>`);
  mkdirSync(join(app, "src"));
  writeFileSync(
    join(app, "src", "main.tsx"),
    `import { createRoot } from "react-dom/client";\ncreateRoot(document.getElementById("root")!).render(<p>app</p>);\n`,
  );
  mkdirSync(join(app, "inspa", "drafts", "signup"), { recursive: true });
  writeFileSync(
    join(app, "inspa", "drafts", "signup", "A.tsx"),
    [
      `import { WFButton, WFInput, WFText, WireframeRoot } from "@inspa/kit/wireframe";`,
      `import "@inspa/kit/wireframe.css";`,
      ``,
      `export default function Signup() {`,
      `  return (`,
      `    <WireframeRoot>`,
      `      <WFText lines={2} />`,
      `      <WFInput label="Email" />`,
      `      <WFButton label="Save" />`,
      `    </WireframeRoot>`,
      `  );`,
      `}`,
      ``,
    ].join("\n"),
  );
});

test.afterAll(() => {
  if (app) rmSync(app, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

test("the launcher's dev server gets INSPA_KIT_DIR, and a draft importing the kit renders", async ({ page }) => {
  test.setTimeout(120_000);
  let launcher: E2eLauncher | undefined;
  try {
    launcher = await startLauncher({ env: { INSPA_KIT_DIR: undefined } });
    const l = launcher;
    const call = (method: "GET" | "POST", route: string) =>
      fetch(new URL(method === "GET" ? `${route}?path=${encodeURIComponent(app)}` : route, l.url), {
        method,
        headers: { "content-type": "application/json", "x-inspa-token": l.token },
        ...(method === "POST" ? { body: JSON.stringify({ path: app }) } : {}),
      }).then((r) => r.json() as Promise<{ state: string; url: string | null; reason: string | null }>);
    await call("POST", "/api/launcher/devserver/start");
    await expect.poll(async () => (await call("GET", "/api/launcher/devserver")).state, { timeout: 60_000 }).toBe("running");
    const base = (await call("GET", "/api/launcher/devserver")).url!.replace(/\/$/, "");

    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    await page.goto(`${base}/__inspa/proto/signup`);
    const button = page.locator(".wf-root .wf-button");
    await expect(button).toBeVisible();
    await expect(button).toHaveText("Save");
    await expect(page.locator(".wf-root .wf-input")).toBeVisible();
    // wireframe.css is applied: the kit's 32 px button.
    expect(await button.evaluate((el) => getComputedStyle(el).height)).toBe("32px");
    // The kit came from inspa's copy, not from anything in the app.
    const kitUrl = await page.evaluate(() =>
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((u) => /\/wireframe\.js/.test(u)),
    );
    expect(kitUrl).toBeTruthy();
    expect(kitUrl).not.toContain("inspa-e2e-kit-dir-app-");
    expect(errors).toEqual([]);
    await call("POST", "/api/launcher/devserver/stop");
  } finally {
    await launcher?.close();
  }
});

test("a dev server the user started themselves gets the plugin's sentence naming INSPA_KIT_DIR", async ({ request }) => {
  const port = await getFreePort();
  const env: NodeJS.ProcessEnv = { ...process.env, FORCE_COLOR: "0" };
  delete env.INSPA_KIT_DIR;
  const child: ChildProcess = spawn(process.execPath, ["dev.mjs", "--port", String(port)], {
    cwd: app,
    env,
    stdio: "ignore",
    detached: process.platform !== "win32",
  });
  try {
    const base = `http://127.0.0.1:${port}`;
    await waitForHttp(`${base}/`, 30_000);
    const res = await request.get(`${base}/inspa/drafts/signup/A.tsx`);
    const body = await res.text();
    expect(res.ok()).toBe(false);
    expect(body).toContain("INSPA_KIT_DIR");
    expect(body).toContain("inspa's wireframe kit, but this inspa has no copy of it");
    expect(body).not.toMatch(/failed to resolve import/i);
  } finally {
    if (child.pid !== undefined) {
      try {
        process.kill(process.platform === "win32" ? child.pid : -child.pid, "SIGTERM");
      } catch {
        /* already gone */
      }
    }
  }
});
