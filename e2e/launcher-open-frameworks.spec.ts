// #1388 (ON-1): the launcher opens every app the CLI can open. Its gate used to know only a vite.config or Next, so a
// Create React App, a webpack app and a Vite app with no vite.config were refused (422) though `inspa` opens them.
//   - a CRA folder, a webpack folder and a Vite folder with no vite.config each open from the launcher to the canvas;
//   - a folder Inspa can't place is refused with the CLI's what/why/fix and `askUrl`, and opens on the address its
//     app runs on (the CLI's --url).
// The apps are the folders the gate reads (package.json, no config file) with a few lines of node as their dev
// script, printing a dev server's "Local:" banner: the real framework fixtures are platform's (#1389). Nothing is
// installed and nothing reaches the network.
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectInApp, removeDir } from "./helpers.js";
import { startLauncher, type E2eLauncher } from "./launcher-helpers.js";

const DEV = (title: string) => `import { createServer } from "node:http";
const server = createServer((req, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end("<!doctype html><title>${title}</title><h1>${title}</h1>"); });
server.listen(0, "localhost", () => console.log("  Local:   http://localhost:" + server.address().port + "/"));
`;

const APPS = {
  "cra-app": { title: "CRA app", pkg: { dependencies: { react: "^18.3.1", "react-dom": "^18.3.1", "react-scripts": "5.0.1" } } },
  "webpack-app": { title: "Webpack app", pkg: { devDependencies: { webpack: "^5.97.0", "webpack-dev-server": "^5.2.0" } } },
  "vite-noconfig-app": { title: "Vite app", pkg: { devDependencies: { vite: "^6.0.0" } } },
} as const;

/** The first screen on the canvas: a project with no saved canvas is laid out from its routes on the first run. */
const SCREEN = "[data-frame] iframe";

let launcher: E2eLauncher;
let tmp = "";
let running: Server | undefined;

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "inspa-open-frameworks-")));
  for (const [name, app] of Object.entries(APPS)) {
    const dir = join(tmp, name);
    mkdirSync(dir);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name, private: true, type: "module", scripts: { dev: "node dev.mjs" }, ...app.pkg }));
    writeFileSync(join(dir, "dev.mjs"), DEV(app.title));
    // Vite's entry page sits at the root; CRA's and webpack's live in public/ and src/.
    if (name === "vite-noconfig-app") writeFileSync(join(dir, "index.html"), `<!doctype html><title>${app.title}</title><div id="root"></div>`);
  }
  launcher = await startLauncher();
});

test.afterAll(async () => {
  await launcher?.close();
  await new Promise<void>((resolve) => (running ? running.close(() => resolve()) : resolve()));
  if (tmp) await removeDir(tmp);
});

async function open(body: { path: string; url?: string }): Promise<{ status: number; body: { editorUrl?: string; error?: string; askUrl?: boolean } }> {
  const res = await fetch(new URL("/api/launcher/open", launcher.url), {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Inspa-Token": launcher.token },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as { editorUrl?: string; error?: string; askUrl?: boolean } };
}

for (const [name, app] of Object.entries(APPS)) {
  test(`${name}: opens from the launcher to the canvas`, async ({ page }) => {
    test.setTimeout(180_000);
    const opened = await open({ path: join(tmp, name) });
    expect(opened.body.error, launcher.output().slice(-2000)).toBeUndefined();
    expect(opened.status).toBe(200);
    await page.goto(opened.body.editorUrl!);
    await expectInApp(
      page,
      () => expect(page.frameLocator(SCREEN).first().getByRole("heading", { name: app.title })).toBeVisible({ timeout: 10_000 }),
      120_000,
      SCREEN,
    );
  });
}

test("a folder Inspa can't place says what, why and the fix, and opens on the address its app runs on", async ({ page }) => {
  test.setTimeout(180_000);
  const dir = join(tmp, "notes");
  mkdirSync(dir);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "notes", private: true }));

  const refused = await open({ path: dir });
  expect(refused.status).toBe(422);
  expect(refused.body.askUrl).toBe(true);
  expect(refused.body.error).toContain(
    `${dir} doesn't look like an app Inspa can open: Inspa can't tell what kind of app is in it (package.json names no known framework`,
  );
  expect(refused.body.error).toContain(
    "It looked for a package.json that depends on Vite, Next.js, React Router, Remix, Astro, Create React App (react-scripts) or webpack",
  );
  expect(refused.body.error).toContain("start your dev server yourself and enter the address it runs on.");

  running = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<!doctype html><title>Notes</title><h1>Running notes app</h1>");
  });
  await new Promise<void>((resolve) => running!.listen(0, "localhost", () => resolve()));
  const url = `http://localhost:${(running.address() as AddressInfo).port}/`;
  const opened = await open({ path: dir, url });
  expect(opened.body.error, launcher.output().slice(-2000)).toBeUndefined();
  expect(opened.status).toBe(200);
  await page.goto(opened.body.editorUrl!);
  await expectInApp(
    page,
    () => expect(page.frameLocator(SCREEN).first().getByRole("heading", { name: "Running notes app" })).toBeVisible({ timeout: 10_000 }),
    120_000,
    SCREEN,
  );
});
