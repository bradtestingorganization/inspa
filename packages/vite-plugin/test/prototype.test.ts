import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync, realpathSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build, createServer, type InlineConfig, type Plugin, type ResolvedConfig } from "vite";
import { importsOf } from "./generated.js";
import inspa from "../src/index.js";
import {
  PROTO_MODULE,
  PROTO_PATH,
  isPrototypeSlug,
  listPrototypes,
  prototypeFile,
  prototypeModuleSource,
  prototypeSlug,
  prototypeSlugFromPath,
} from "../src/prototype.js";

let root: string;

beforeAll(() => {
  root = realpathSync.native(mkdtempSync(path.join(tmpdir(), "inspa-proto-")));
  mkdirSync(path.join(root, "src", "components"), { recursive: true });
  mkdirSync(path.join(root, "inspa", "drafts", "invoice-onboarding"), { recursive: true });
  writeFileSync(
    path.join(root, "index.html"),
    `<!doctype html><html><head></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>`,
  );
  writeFileSync(path.join(root, "src", "tokens.css"), `:root { --color-accent: #2b59ff; }\n`);
  writeFileSync(path.join(root, "src", "main.tsx"), `import "./tokens.css";\nexport const h = (t: unknown, p: unknown) => ({ t, p });\n`);
  writeFileSync(path.join(root, "src", "Providers.tsx"), `export default function Providers({ children }: { children: unknown }) { return children; }\n`);
  writeFileSync(
    path.join(root, "src", "components", "Button.tsx"),
    `import { h } from "../main";\nexport function Button() {\n  return <button>x</button>;\n}\n`,
  );
  writeFileSync(
    path.join(root, "inspa", "drafts", "invoice-onboarding", "A.tsx"),
    `import { h } from "../../../src/main";\nimport { Button } from "../../../src/components/Button";\nexport default function InvoiceOnboarding() {\n  return <main><h1>No invoices yet</h1><Button /></main>;\n}\n`,
  );
  // Not screens: a folder that isn't a draft name, a draft with no A.tsx, a component proposal (its sidecar says so),
  // and the pre-#28 flat folder.
  for (const [dir, file] of [
    ["Not A Slug", "A.tsx"],
    ["notes-only", "intent.md"],
    ["status-cell", "StatusCell.json"],
  ]) {
    mkdirSync(path.join(root, "inspa", "drafts", dir!), { recursive: true });
    writeFileSync(path.join(root, "inspa", "drafts", dir!, file!), file!.endsWith(".json") ? "{}\n" : `export default () => null;\n`);
  }
  writeFileSync(path.join(root, "inspa", "drafts", "status-cell", "A.tsx"), `export default () => null;\n`);
  mkdirSync(path.join(root, ".inspa", "prototypes"), { recursive: true });
  writeFileSync(path.join(root, ".inspa", "prototypes", "old-flat.tsx"), `export default () => null;\n`);
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

const base = (extra: InlineConfig = {}): InlineConfig => ({
  root,
  configFile: false,
  logLevel: "silent",
  oxc: { jsx: { runtime: "classic", pragma: "h" } },
  ...extra,
});

async function listen(handler: Parameters<typeof createHttpServer>[1]): Promise<{ http: Server; url: string }> {
  const http = createHttpServer(handler);
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  return { http, url: `http://127.0.0.1:${(http.address() as AddressInfo).port}` };
}

describe("prototype helpers", () => {
  it("makes and checks slugs", () => {
    expect(prototypeSlug("Empty-state onboarding: Invoices!")).toBe("empty-state-onboarding-invoices");
    expect(isPrototypeSlug("invoice-onboarding")).toBe(true);
    for (const bad of ["", "-x", "x-", "../etc", "A", "a/b", "a".repeat(65), null]) expect(isPrototypeSlug(bad)).toBe(false);
    expect(prototypeSlugFromPath(`${PROTO_PATH}/abc/`)).toBe("abc");
    expect(prototypeSlugFromPath("/__inspa/component")).toBeNull();
  });

  it("puts a prototype at inspa/drafts/<slug>/A.tsx", () => {
    expect(prototypeFile("invoice-onboarding")).toBe("inspa/drafts/invoice-onboarding/A.tsx");
  });

  it("lists only well-named screen drafts", () => {
    expect(listPrototypes(root)).toEqual(["invoice-onboarding"]);
    expect(listPrototypes(path.join(root, "src"))).toEqual([]);
  });

  it("generates a module that mounts the default export inside the wrapper", () => {
    const code = prototypeModuleSource({
      slug: "x",
      file: "inspa/drafts/x/A.tsx",
      styles: ["src/tokens.css"],
      wrapper: "src/Providers.tsx",
    });
    expect(importsOf(code)).toEqual([
      { from: "react", names: ["* as React"] },
      { from: "react-dom/client", names: ["createRoot"] },
      { from: "/src/tokens.css", names: [] },
      { from: "/inspa/drafts/x/A.tsx", names: ["* as Mod"] },
      { from: "/src/Providers.tsx", names: ["default as Wrapper"] },
    ]);
    expect(prototypeModuleSource({ slug: "gone", styles: [] })).toContain(`No prototype named \\"gone\\"`);
  });
});

describe("prototype route (dev server)", () => {
  it("serves /__inspa/proto/<slug> with the overlay, the app's CSS and providers, and stamps the prototype", async () => {
    const server = await createServer(
      base({
        plugins: [inspa({ componentHarness: { wrapper: "src/Providers.tsx" } })],
        server: { middlewareMode: true, hmr: false },
      }),
    );
    const { http, url } = await listen(server.middlewares);
    try {
      const res = await fetch(`${url}${PROTO_PATH}/invoice-onboarding`);
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain("/@inspa/client"); // the overlay works on prototypes
      const script = /src="(\/@inspa\/proto\?[^"]+)"/.exec(html)![1]!.replace(/&amp;/g, "&");
      const id = (await server.pluginContainer.resolveId(script))!.id;
      const out = await server.pluginContainer.load(id);
      const code = typeof out === "string" ? out : (out?.code ?? "");
      expect(code).toContain(`/inspa/drafts/invoice-onboarding/A.tsx`);
      expect(code).toContain(`/src/tokens.css`);
      expect(code).toContain(`/src/Providers.tsx`);
      // The prototype goes through the same stamping as app code, so it can be selected and edited.
      const mod = await server.transformRequest("/inspa/drafts/invoice-onboarding/A.tsx");
      expect(mod?.code).toContain("inspa/drafts/invoice-onboarding/A.tsx:4");
      expect((await fetch(`${url}${PROTO_PATH}/missing`)).status).toBe(404);
      // The pre-#28 flat file is not served.
      expect((await fetch(`${url}${PROTO_PATH}/old-flat`)).status).toBe(404);
      expect((await fetch(`${url}${PROTO_PATH}/..%2F..%2Fetc`)).status).toBe(404);
      // A bad slug in the module query loads nothing.
      expect(await server.pluginContainer.load(id.replace("invoice-onboarding", "..%2Fx"))).toBeNull();
    } finally {
      http.close();
      await server.close();
    }
  });

  it("serves take B of a screen draft at ?take=B from its B.tsx (#138), and 404s a missing or bad take", async () => {
    const takeB = path.join(root, "inspa", "drafts", "invoice-onboarding", "B.tsx");
    writeFileSync(takeB, `import { h } from "../../../src/main";\nexport default function TakeB() {\n  return <main><h1>Take B</h1></main>;\n}\n`);
    const server = await createServer(base({ plugins: [inspa()], server: { middlewareMode: true, hmr: false } }));
    const { http, url } = await listen(server.middlewares);
    try {
      const res = await fetch(`${url}${PROTO_PATH}/invoice-onboarding?take=B`);
      expect(res.status).toBe(200);
      const script = /src="(\/@inspa\/proto\?[^"]+)"/.exec(await res.text())![1]!.replace(/&amp;/g, "&");
      expect(script).toBe(`${PROTO_MODULE}?slug=invoice-onboarding&take=B`);
      const id = (await server.pluginContainer.resolveId(script))!.id;
      const out = await server.pluginContainer.load(id);
      const code = typeof out === "string" ? out : (out?.code ?? "");
      expect(code).toContain(`/inspa/drafts/invoice-onboarding/B.tsx`);
      expect(code).not.toContain(`/inspa/drafts/invoice-onboarding/A.tsx`);
      // Take A keeps the plain route and its module query.
      const a = await (await fetch(`${url}${PROTO_PATH}/invoice-onboarding`)).text();
      expect(a).toContain(`${PROTO_MODULE}?slug=invoice-onboarding"`);
      expect((await fetch(`${url}${PROTO_PATH}/invoice-onboarding?take=C`)).status).toBe(404);
      expect((await fetch(`${url}${PROTO_PATH}/invoice-onboarding?take=b`)).status).toBe(404);
      expect((await fetch(`${url}${PROTO_PATH}/invoice-onboarding?take=..%2FA`)).status).toBe(404);
      expect(await server.pluginContainer.load(id.replace("take=B", "take=..%2FA"))).toBeNull();
      expect(prototypeFile("invoice-onboarding", "B")).toBe("inspa/drafts/invoice-onboarding/B.tsx");
    } finally {
      http.close();
      await server.close();
      rmSync(takeB, { force: true });
    }
  });

  it("componentHarness: false turns prototypes off too", async () => {
    const server = await createServer(base({ plugins: [inspa({ componentHarness: false })], server: { middlewareMode: true, hmr: false } }));
    const { http, url } = await listen(server.middlewares);
    try {
      const html = await (await fetch(`${url}${PROTO_PATH}/invoice-onboarding`)).text();
      expect(html).not.toContain("@inspa/proto");
    } finally {
      http.close();
      await server.close();
    }
  });
});

describe("prototypes in production builds", () => {
  it("are never resolved by a build, even a preview build", () => {
    for (const opts of [{}, { preview: true }]) {
      const plugin = inspa(opts) as Plugin & {
        configResolved: (c: Partial<ResolvedConfig>) => void;
        resolveId: (id: string) => unknown;
      };
      plugin.configResolved({ root, command: "build" });
      expect(plugin.resolveId(`${PROTO_MODULE}?slug=invoice-onboarding`)).toBeNull();
    }
  });

  it("leave no prototype code in a preview build's output", async () => {
    const outDir = path.join(root, "dist-preview");
    await build(base({ plugins: [inspa({ preview: true })], build: { outDir, minify: false } }));
    const assets = path.join(outDir, "assets");
    const js = readdirSync(assets)
      .filter((f) => f.endsWith(".js"))
      .map((f) => readFileSync(path.join(assets, f), "utf8"))
      .join("\n");
    expect(js).toContain("data-inspa-overlay");
    expect(js).not.toContain(PROTO_PATH);
    expect(js).not.toContain("No invoices yet");
    expect(js).not.toContain("inspa/drafts");
  });
});
