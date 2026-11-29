// The wireframe kit in drafts (#653; master doc › Decisions › Wireframe kit): a draft imports `@inspa/kit/wireframe`
// and `@inspa/kit/wireframe.css` though the app does not depend on @inspa/kit, and the kit's React is the app's own.
//
// Set up the way a packaged inspa is: the kit sits in inspa's own bundle (a `node_modules/@inspa/kit` in one temp
// folder, with no React next to it), the app in another temp folder outside this repo with its own copy of React. So
// the kit's files are only served if the plugin lets the dev server read them, and the kit's `react` only resolves if
// the plugin resolves it from the app.
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type InlineConfig, type ViteDevServer } from "vite";
import inspa from "../src/index.js";
import { KIT_DIR_ENV, findKitDir, isDraftModule, isKitModule } from "../src/kit.js";

const repo = fileURLToPath(new URL("../../..", import.meta.url));
let bundle: string;
let kit: string;
let app: string;

beforeAll(() => {
  bundle = realpathSync.native(mkdtempSync(path.join(tmpdir(), "inspa-kit-bundle-")));
  kit = path.join(bundle, "node_modules", "@inspa", "kit");
  mkdirSync(kit, { recursive: true });
  for (const f of ["package.json", "wireframe.js", "wireframe.css", "wireframe.d.ts"]) cpSync(path.join(repo, "packages", "kit", f), path.join(kit, f));

  app = realpathSync.native(mkdtempSync(path.join(tmpdir(), "inspa-kit-app-")));
  for (const dep of ["react", "react-dom", "scheduler"]) {
    cpSync(path.join(repo, "node_modules", dep), path.join(app, "node_modules", dep), { recursive: true, dereference: true });
  }
  writeFileSync(path.join(app, "package.json"), `{ "name": "kit-fixture", "private": true, "type": "module" }\n`);
  writeFileSync(
    path.join(app, "index.html"),
    `<!doctype html><html><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>`,
  );
  mkdirSync(path.join(app, "src"));
  writeFileSync(
    path.join(app, "src", "main.tsx"),
    `import { createRoot } from "react-dom/client";\ncreateRoot(document.getElementById("root")!).render(<p>app</p>);\n`,
  );
  mkdirSync(path.join(app, "inspa", "drafts", "signup"), { recursive: true });
  writeFileSync(
    path.join(app, "inspa", "drafts", "signup", "A.tsx"),
    `import { WFButton, WFInput, WireframeRoot } from "@inspa/kit/wireframe";\nimport "@inspa/kit/wireframe.css";\n\n` +
      `export default function Signup() {\n  return (\n    <WireframeRoot>\n      <WFInput label="Email" />\n      <WFButton label="Save" />\n    </WireframeRoot>\n  );\n}\n`,
  );
});

afterAll(() => {
  rmSync(bundle, { recursive: true, force: true });
  rmSync(app, { recursive: true, force: true });
});

const config = (extra: InlineConfig = {}): InlineConfig => ({
  root: app,
  configFile: false,
  logLevel: "silent",
  server: { middlewareMode: true, hmr: false },
  ...extra,
});

async function listen(server: ViteDevServer): Promise<{ http: Server; url: string }> {
  const http = createHttpServer(server.middlewares);
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  return { http, url: `http://127.0.0.1:${(http.address() as AddressInfo).port}` };
}

/** The URL `code` imports `specifier`-like modules from (the first `import ... from "<url>"` whose URL matches). */
function importUrl(code: string, match: RegExp): string | undefined {
  for (const m of code.matchAll(/(?:import|from)\s*["']([^"']+)["']/g)) if (match.test(m[1]!)) return m[1];
  return undefined;
}

describe("finding the bundled kit", () => {
  it("takes kitDir, else INSPA_KIT_DIR, else @inspa/kit as the plugin resolves it", () => {
    expect(findKitDir(kit, {})).toBe(kit);
    expect(findKitDir(undefined, { [KIT_DIR_ENV]: kit })).toBe(kit);
    // In this workspace, @inspa/kit is packages/kit.
    expect(findKitDir(undefined, {})).toBe(realpathSync.native(path.join(repo, "packages", "kit")));
    // A folder that is not the kit is no kit (and is not silently swapped for another).
    expect(findKitDir(app, {})).toBeUndefined();
    expect(findKitDir(undefined, { [KIT_DIR_ENV]: app })).toBeUndefined();
  });

  it("knows a draft module and a kit module", () => {
    expect(isDraftModule(path.join(app, "inspa/drafts/signup/A.tsx"), app)).toBe(true);
    expect(isDraftModule(`${path.join(app, "inspa/drafts/signup/A.tsx")}?t=1`, app)).toBe(true);
    expect(isDraftModule("/inspa/drafts/signup/A.tsx", app)).toBe(true);
    expect(isDraftModule(path.join(app, "src/main.tsx"), app)).toBe(false);
    expect(isDraftModule(path.join(app, "inspa/canvas.json"), app)).toBe(false);
    expect(isDraftModule("\0inspa:proto?slug=signup", app)).toBe(false);
    expect(isDraftModule(undefined, app)).toBe(false);
    expect(isKitModule(path.join(kit, "wireframe.js"), kit)).toBe(true);
    expect(isKitModule(`${kit}-other/wireframe.js`, kit)).toBe(false);
  });
});

describe("drafts resolve the wireframe kit (dev server)", () => {
  it("resolves both specifiers from a draft to the bundled kit, and from app code not at all", async () => {
    const server = await createServer(config({ plugins: [inspa({ kitDir: kit })] }));
    try {
      const draft = path.join(app, "inspa/drafts/signup/A.tsx");
      expect((await server.pluginContainer.resolveId("@inspa/kit/wireframe", draft))?.id).toBe(path.join(kit, "wireframe.js"));
      expect((await server.pluginContainer.resolveId("@inspa/kit/wireframe.css", draft))?.id).toBe(path.join(kit, "wireframe.css"));
      // The app never imports a draft's kit: from app code the specifier is the app's own business (here: not installed).
      expect(await server.pluginContainer.resolveId("@inspa/kit/wireframe", path.join(app, "src/main.tsx"))).toBeNull();
    } finally {
      await server.close();
    }
  });

  it("gives the kit the app's React, the same module the app and the draft get", async () => {
    const server = await createServer(config({ plugins: [inspa({ kitDir: kit })] }));
    try {
      const fromKit = await server.pluginContainer.resolveId("react", path.join(kit, "wireframe.js"));
      const fromApp = await server.pluginContainer.resolveId("react", path.join(app, "src/main.tsx"));
      expect(fromKit?.id).toBeTruthy();
      expect(fromKit?.id).toBe(fromApp?.id);
      // The bundle has no React of its own; the app's is the one found.
      expect(fromKit?.id).not.toContain(bundle);
    } finally {
      await server.close();
    }
  });

  it("serves the draft, the kit's module and its CSS over HTTP from outside the project, with one React", async () => {
    const server = await createServer(config({ plugins: [inspa({ kitDir: kit })] }));
    const { http, url } = await listen(server);
    try {
      expect((await fetch(`${url}/__inspa/proto/signup`)).status).toBe(200);
      const protoModule = await (await fetch(`${url}/@inspa/proto?slug=signup`)).text();
      const draftUrl = importUrl(protoModule, /inspa\/drafts\/signup\/A\.tsx/)!;
      const draftRes = await fetch(new URL(draftUrl, url));
      expect(draftRes.status).toBe(200);
      const draft = await draftRes.text();
      const kitUrl = importUrl(draft, /wireframe\.js/);
      const cssUrl = importUrl(draft, /wireframe\.css/);
      expect(kitUrl).toMatch(/^\/@fs\/.*\/node_modules\/@inspa\/kit\/wireframe\.js/);
      expect(cssUrl).toMatch(/^\/@fs\/.*\/node_modules\/@inspa\/kit\/wireframe\.css/);

      const kitRes = await fetch(new URL(kitUrl!, url));
      expect(kitRes.status, "the dev server may read the bundled kit (server.fs.allow)").toBe(200);
      const kitCode = await kitRes.text();
      expect(kitCode).toContain("export function WFButton");
      const css = await fetch(new URL(cssUrl!, url));
      expect(css.status).toBe(200);
      expect(await css.text()).toContain(".wf-button");

      // One React: the kit's `react` import is rewritten to the very URL the harness's own `react` import is.
      const reactOf = (code: string) => importUrl(code, /\/react(?:\.js|\/index\.js)?(?:\?|$)/);
      expect(reactOf(kitCode)).toBeTruthy();
      expect(reactOf(kitCode)).toBe(reactOf(protoModule));
      expect((await fetch(new URL(reactOf(kitCode)!, url))).status).toBe(200);
    } finally {
      http.close();
      await server.close();
    }
  });

  it("keeps the project's own server.fs.allow and still allows the kit", async () => {
    const server = await createServer(config({ plugins: [inspa({ kitDir: kit })], server: { middlewareMode: true, hmr: false, fs: { allow: [app] } } }));
    try {
      expect(server.config.server.fs.allow).toEqual(expect.arrayContaining([app, kit]));
    } finally {
      await server.close();
    }
  });

  it("says in a sentence what is missing when there is no kit to serve", async () => {
    const server = await createServer(config({ plugins: [inspa({ kitDir: app })] }));
    try {
      await expect(server.pluginContainer.resolveId("@inspa/kit/wireframe", path.join(app, "inspa/drafts/signup/A.tsx"))).rejects.toThrow(
        /inspa's wireframe kit, but this inspa has no copy of it/,
      );
    } finally {
      await server.close();
    }
  });
});
