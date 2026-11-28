import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { build, createLogger, createServer, type InlineConfig } from "vite";
import { importsOf } from "./generated.js";
import inspa, { CLIENT_URL, OVERLAY_VIRTUAL_ID, clientModuleSource, isPreviewEnv, overlayEntry, overlayModule, toRelativePath } from "../src/index.js";
import { FORCED_BY } from "@inspa/overlay/requests";

let root: string;

beforeAll(() => {
  // realpath: on Windows tmpdir() can be an 8.3 short path (C:\Users\RUNNER~1\…), which Vite
  // resolves to a different id than the long path and then fails to load the module.
  root = realpathSync.native(mkdtempSync(path.join(tmpdir(), "inspa-plugin-")));
  mkdirSync(path.join(root, "src", "billing"), { recursive: true });
  writeFileSync(path.join(root, "index.html"), `<!doctype html><html><head></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>`);
  // No React plugin: esbuild/oxc's default JSX transform is enough to check output; React isn't imported at runtime here.
  writeFileSync(
    path.join(root, "src", "main.tsx"),
    `import { InvoiceTable } from "./billing/InvoiceTable";\nexport const h = (t: unknown, p: unknown) => ({ t, p });\nconsole.log(InvoiceTable);\n`,
  );
  writeFileSync(
    path.join(root, "src", "billing", "InvoiceTable.tsx"),
    `// fixture\nimport { h } from "../main";\nexport function InvoiceTable() {\n  return <table className="t"><td>1</td></table>;\n}\n`,
  );
});

afterAll(() => rmSync(root, { recursive: true, force: true }));
const HOST_VARS = ["VERCEL", "VERCEL_ENV", "NETLIFY", "CONTEXT", "RENDER", "IS_PULL_REQUEST", "CF_PAGES", "CF_PAGES_BRANCH"];
afterEach(() => {
  delete process.env.INSPA_PREVIEW;
  for (const k of HOST_VARS) delete process.env[k];
});

const base = (extra: InlineConfig = {}): InlineConfig => ({
  root,
  configFile: false,
  logLevel: "silent",
  // Classic runtime with a local `h`, so the fixture needs no React install.
  oxc: { jsx: { runtime: "classic", pragma: "h" } },
  ...extra,
});

async function buildOutput(pluginOpts: Parameters<typeof inspa>[0] = {}) {
  const outDir = path.join(root, `dist-${Math.random().toString(36).slice(2)}`);
  await build(base({ plugins: [inspa(pluginOpts)], build: { outDir, minify: false } }));
  const assets = path.join(outDir, "assets");
  const js = readdirSync(assets)
    .filter((f) => f.endsWith(".js"))
    .map((f) => readFileSync(path.join(assets, f), "utf8"))
    .join("\n");
  const html = readFileSync(path.join(outDir, "index.html"), "utf8");
  return { js, html };
}

describe("inspa() plugin", () => {
  it("is a pre-enforced plugin named inspa", () => {
    const plugin = inspa();
    expect(plugin.name).toBe("inspa");
    expect(plugin.enforce).toBe("pre");
  });

  it("stamps JSX in dev (vite serve) with a root-relative path, and serves the client", async () => {
    const server = await createServer(base({ plugins: [inspa()], server: { middlewareMode: true, hmr: false } }));
    try {
      const mod = await server.transformRequest("/src/billing/InvoiceTable.tsx");
      expect(mod?.code).toContain(`"data-inspa-src": "src/billing/InvoiceTable.tsx:4:10"`);
      expect(mod?.code).toContain(`"data-inspa-component": "InvoiceTable"`);
      expect(mod?.code).toContain(`"src/billing/InvoiceTable.tsx:4:31"`);
      expect(mod?.map?.mappings).toBeTruthy();

      const html = await server.transformIndexHtml("/index.html", readFileSync(path.join(root, "index.html"), "utf8"));
      expect(html).toContain(`src="${CLIENT_URL}"`);
      const client = await server.transformRequest(CLIENT_URL);
      expect(client?.code).toContain("window.__INSPA__");
      expect(client?.code).toContain("installOverlay()");
      // The module the client imports: @inspa/overlay's one-module bundle once it is built (#140), else its client.
      const overlay = await server.transformRequest(overlayModule());
      expect(overlay?.code).toContain("inspa:select");
    } finally {
      await server.close();
    }
  });

  it("does nothing in production builds", async () => {
    const { js, html } = await buildOutput();
    expect(js).toContain("InvoiceTable");
    expect(js).not.toContain("data-inspa");
    expect(html).not.toContain("inspa");
    expect(js).not.toContain("inspa:select");
    // Forced request states (#307): the fetch interceptor isn't in production output.
    expect(js).not.toContain(FORCED_BY);
    expect(js).not.toContain("__inspa_requests");
  });

  it("stamps production builds with { preview: true }", async () => {
    const { js, html } = await buildOutput({ preview: true });
    expect(js).toContain("src/billing/InvoiceTable.tsx:4:10");
    expect(js).toContain("__INSPA__");
    expect(js).toMatch(/meta = \{\s*"?version"?: 1\s*\}/); // no local root path in deployable output
    expect(html).not.toContain(CLIENT_URL); // bundled, not left as a dev URL
    expect(js).toContain("inspa:select"); // overlay bundled for preview deploys
    expect(js).toContain("data-inspa-overlay");
    expect(js).toContain(FORCED_BY); // the request interceptor (#307) comes with the overlay
  });

  it("stamps production builds with INSPA_PREVIEW=1", async () => {
    process.env.INSPA_PREVIEW = "1";
    const { js } = await buildOutput();
    expect(js).toContain("data-inspa-src");
  });

  // Inspa does not host whole apps (https://inspa.app/docs/no-project-hosting.html): a host's preview build is a plain production build.
  const hosts: [string, Record<string, string>][] = [
    ["Vercel preview", { VERCEL: "1", VERCEL_ENV: "preview" }],
    ["Netlify deploy-preview", { NETLIFY: "true", CONTEXT: "deploy-preview" }],
    ["Render pull request", { RENDER: "true", IS_PULL_REQUEST: "true" }],
  ];
  for (const [name, env] of hosts) {
    it(`${name}: production build is untouched`, async () => {
      Object.assign(process.env, env);
      const { js, html } = await buildOutput();
      expect(js).not.toContain("data-inspa-src");
      expect(js).not.toContain("inspa:select");
      expect(html).not.toContain("inspa");
    });
  }

  it("prints one build-log line when preview mode is on", async () => {
    process.env.INSPA_PREVIEW = "1";
    const lines: string[] = [];
    const logger = createLogger("info");
    logger.info = (msg) => void lines.push(msg);
    const outDir = path.join(root, `dist-${Math.random().toString(36).slice(2)}`);
    await build(base({ plugins: [inspa()], logLevel: "info", customLogger: logger, build: { outDir, minify: false } }));
    const ours = lines.filter((l) => l.includes("[inspa]"));
    expect(ours).toHaveLength(1);
    expect(ours[0]).toContain("Preview mode on: INSPA_PREVIEW=1");
    expect(ours[0]).toContain("INSPA_PREVIEW=0");
    for (const part of ["line and column", "component names", "anyone who can open it", "no source text"]) expect(ours[0]).toContain(part);
  });

  it("overlay: false keeps stamping but leaves the overlay out", async () => {
    const { js } = await buildOutput({ preview: true, overlay: false });
    expect(js).toContain("data-inspa-src");
    expect(js).toContain("__INSPA__");
    expect(js).not.toContain("inspa:select");
  });

  it("enabled: false wins over preview", async () => {
    const { js } = await buildOutput({ preview: true, enabled: false });
    expect(js).not.toContain("data-inspa");
  });
});

describe("helpers", () => {
  it("normalizes Windows paths to POSIX, relative to the root", () => {
    expect(toRelativePath("C:\\work\\app\\src\\billing\\InvoiceTable.tsx", "C:\\work\\app", path.win32)).toBe(
      "src/billing/InvoiceTable.tsx",
    );
    expect(toRelativePath("/work/app/src/App.tsx?v=123", "/work/app", path.posix)).toBe("src/App.tsx");
  });

  it("reads INSPA_PREVIEW, not the host's preview environment", () => {
    expect(isPreviewEnv({ VERCEL: "1", VERCEL_ENV: "preview" })).toBe(false);
    expect(isPreviewEnv({ INSPA_PREVIEW: "1" })).toBe(true);
    expect(isPreviewEnv({ INSPA_PREVIEW: "true" })).toBe(true);
    expect(isPreviewEnv({ INSPA_PREVIEW: "0" })).toBe(false);
    expect(isPreviewEnv({})).toBe(false);
  });

  it("client module imports the configured overlay client", () => {
    expect(importsOf(clientModuleSource({ root: "/app", client: "@inspa/ui/overlay" }))).toEqual([{ from: "@inspa/ui/overlay", names: [] }]);
    expect(clientModuleSource({ root: "/app" })).not.toContain("import ");
    expect(clientModuleSource({ overlay: true })).toContain(`from "${OVERLAY_VIRTUAL_ID}"`);
  });

  it("with the overlay, the client tells the Inspa UI when Vite applied a hot update (#1372)", () => {
    const src = clientModuleSource({ root: "/app", overlay: true });
    expect(src).toContain(`import.meta.hot.on("vite:afterUpdate"`);
    expect(src).toContain(`window.parent.postMessage({ type: "inspa:hot-update", version: 1 }, "*")`);
    // Only inside a frame (the Inspa canvas), and only on a dev server that has HMR.
    expect(src).toContain(`window.parent !== window && import.meta.hot`);
    expect(clientModuleSource({ root: "/app" })).not.toContain("hot-update");
  });

  it("resolves the overlay entry to a real file", () => {
    // @inspa/overlay's built client, or its source in a workspace without a build (#140).
    expect(overlayEntry()).toMatch(/overlay[\\/](dist[\\/]client\.js|src[\\/]client\.ts)$/);
  });
});
