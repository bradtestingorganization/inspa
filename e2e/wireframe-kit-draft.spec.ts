// Playwright project `wireframe-kit-draft` (derived from this file, see e2e/projects.mjs): a draft that imports the wireframe kit renders in a fixture Vite app with a single React instance (#653)
//
// Master doc › Decisions › Wireframe kit; Terms › Wireframe kit ("a component library bundled with inspa"). The fixture
// is laid out the way a packaged inspa meets a user's app:
//   - the kit is in inspa's own bundle: a `node_modules/@inspa/kit` in one temp folder, with no React next to it;
//   - the app is another temp folder, outside this repo, with its own copy of React and no @inspa/kit;
//   - its draft, `inspa/drafts/signup/A.tsx`, imports `@inspa/kit/wireframe` and `@inspa/kit/wireframe.css`.
// A real Vite dev server with @inspa/vite-plugin (pointed at the bundled kit) serves `/__inspa/proto/signup`; the page
// shows the kit's components with the kit's CSS applied, loads React once, and the kit's React is the app's.
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import inspa from "@inspa/vite-plugin";
import { createServer, type ViteDevServer } from "vite";

const repo = fileURLToPath(new URL("..", import.meta.url));
let bundle = "";
let app = "";
let server: ViteDevServer | undefined;
let base = "";

test.beforeAll(async () => {
  bundle = realpathSync.native(mkdtempSync(join(tmpdir(), "inspa-e2e-kit-bundle-")));
  const kit = join(bundle, "node_modules", "@inspa", "kit");
  mkdirSync(kit, { recursive: true });
  for (const f of ["package.json", "wireframe.js", "wireframe.css"]) cpSync(join(repo, "packages", "kit", f), join(kit, f));

  app = realpathSync.native(mkdtempSync(join(tmpdir(), "inspa-e2e-kit-app-")));
  for (const dep of ["react", "react-dom", "scheduler"])
    cpSync(join(repo, "node_modules", dep), join(app, "node_modules", dep), { recursive: true, dereference: true });
  writeFileSync(join(app, "package.json"), `{ "name": "kit-fixture", "private": true, "type": "module" }\n`);
  writeFileSync(join(app, "index.html"), `<!doctype html><html><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>`);
  mkdirSync(join(app, "src"));
  writeFileSync(
    join(app, "src", "main.tsx"),
    `import { createRoot } from "react-dom/client";\ncreateRoot(document.getElementById("root")!).render(<p>app</p>);\n`,
  );
  mkdirSync(join(app, "inspa", "drafts", "signup"), { recursive: true });
  // The draft also uses a hook of its own around the kit's components: a second React would break it or the kit.
  writeFileSync(
    join(app, "inspa", "drafts", "signup", "A.tsx"),
    [
      `import * as React from "react";`,
      `import { WFButton, WFInput, WFText, WireframeRoot } from "@inspa/kit/wireframe";`,
      `import "@inspa/kit/wireframe.css";`,
      ``,
      `(window as unknown as { __draftReact: unknown }).__draftReact = React;`,
      ``,
      `export default function Signup() {`,
      `  const [n, setN] = React.useState(0);`,
      `  return (`,
      `    <WireframeRoot>`,
      `      <WFText lines={2} />`,
      `      <WFInput label="Email" />`,
      `      <WFButton label={n ? "Saved " + n : "Save"} onClick={() => setN(n + 1)} />`,
      `    </WireframeRoot>`,
      `  );`,
      `}`,
      ``,
    ].join("\n"),
  );

  server = await createServer({
    root: app,
    configFile: false,
    logLevel: "silent",
    plugins: [inspa({ kitDir: kit })],
    server: { host: "127.0.0.1", port: 0, strictPort: false, hmr: false },
  });
  await server.listen();
  base = server.resolvedUrls!.local[0]!.replace(/\/$/, "");
});

test.afterAll(async () => {
  await server?.close();
  if (bundle) rmSync(bundle, { recursive: true, force: true });
  if (app) rmSync(app, { recursive: true, force: true });
});

test("a draft importing the wireframe kit renders with its CSS and one React", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));

  await page.goto(`${base}/__inspa/proto/signup`);
  const button = page.locator(".wf-root .wf-button");
  await expect(button).toBeVisible();
  await expect(button).toHaveText("Save");
  await expect(page.locator(".wf-root .wf-input")).toBeVisible();
  // wireframe.css is applied: the kit's 32 px button on the kit's own ground.
  expect(await button.evaluate((el) => getComputedStyle(el).height)).toBe("32px");
  expect(await page.locator(".wf-root").evaluate((el) => getComputedStyle(el).getPropertyValue("--wf-space-2").trim())).not.toBe("");

  // The draft's own state works around the kit's components (one React renders them all).
  await button.click();
  await expect(button).toHaveText("Saved 1");

  // One React module on the page, and it is the app's: the kit's `react` import is the URL the draft's resolves to.
  const reactUrls = await page.evaluate(() =>
    [...new Set(performance.getEntriesByType("resource").map((e) => e.name.split("?")[0]!))].filter((u) => /\/react(?:\.js|\/index\.js)$/.test(u)),
  );
  expect(reactUrls).toHaveLength(1);
  expect(reactUrls[0]).not.toContain("inspa-e2e-kit-bundle-");
  const kitUrl = await page.evaluate(() =>
    performance
      .getEntriesByType("resource")
      .map((e) => e.name)
      .find((u) => /\/@inspa\/kit\/wireframe\.js/.test(u)),
  );
  expect(kitUrl, "the kit was served from inspa's bundle").toContain("inspa-e2e-kit-bundle-");
  const kitCode = await (await page.request.get(kitUrl!)).text();
  const kitReact = /from\s*["']([^"']*\/react(?:\.js|\/index\.js)[^"']*)["']/.exec(kitCode)?.[1];
  expect(kitReact).toBeTruthy();
  const same = await page.evaluate(async (url) => {
    const mod = (await import(/* @vite-ignore */ url)) as { default?: unknown };
    const draftReact = (window as unknown as { __draftReact: { useState: unknown } }).__draftReact;
    const kitReact = (mod.default ?? mod) as { useState: unknown };
    return kitReact.useState === draftReact.useState;
  }, kitReact!);
  expect(same, "the kit and the draft share one React").toBe(true);
  expect(errors).toEqual([]);
});
