import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startInspaServer, type InspaServer } from "../src/index.js";

const fakeUi = fileURLToPath(new URL("./fixtures/fake-ui/", import.meta.url));
const invoices = fileURLToPath(new URL("../../../examples/ledgerly/", import.meta.url));

let dir: string;
let server: InspaServer | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "inspa-components-"));
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  rmSync(dir, { recursive: true, force: true });
});

async function get(path: string, projectRoot?: string) {
  server ??= await startInspaServer({ uiDir: fakeUi, appUrl: "http://localhost:5999/", port: 0, ...(projectRoot ? { projectRoot } : {}) });
  return fetch(new URL(path, server.url));
}

describe("GET /api/components (#210)", () => {
  it("lists the demo's components with props and usage counts", async () => {
    const res = await get("/api/components", invoices);
    expect(res.status).toBe(200);
    const { components } = (await res.json()) as { components: Array<{ name: string; uses: number; shared: boolean }> };
    const button = components.find((c) => c.name === "Button");
    expect(button).toMatchObject({ file: "src/components/Button.tsx", shared: true, uses: 4 });
    expect(components.slice(0, 4).every((c) => c.shared)).toBe(true);
  });

  it("says the app serves the harness only with the Vite plugin, opened directly (#1887)", async () => {
    // Ledgerly loads @inspa/vite-plugin: the Library draws previews from its harness page, and the catalogue has stills.
    const res = await get("/api/components", invoices);
    const body = (await res.json()) as { harness: boolean; components: Array<{ stillUrl?: string }> };
    expect(body.harness).toBe(true);
    expect(body.components.some((c) => c.stillUrl)).toBe(true);
  });

  it("serves no harness for a Vite app with no plugin, or one behind the proxy (#1887)", async () => {
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "vite.config.ts"), 'import react from "@vitejs/plugin-react";\nexport default { plugins: [react()] };\n');
    writeFileSync(join(dir, "src/Card.tsx"), 'export function Card({ title = "Hi" }: { title?: string }) { return <div>{title}</div>; }\n');
    const res = await get("/api/components", dir);
    const body = (await res.json()) as { harness: boolean; components: Array<{ name: string; stillUrl?: string }> };
    expect(body.harness).toBe(false);
    expect(body.components.map((c) => c.name)).toContain("Card");
    expect(body.components.every((c) => !c.stillUrl)).toBe(true);
    // A component's still is a 501 too, not a picture of a 404 page.
    expect((await get("/api/components/Card/still")).status).toBe(501);

    // The plugin's app opened through the proxy (--proxy): the proxy answers /__inspa/component itself, with a 404.
    await server?.close();
    server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://localhost:5999/", port: 0, projectRoot: invoices, appProxied: true });
    const proxied = (await (await fetch(new URL("/api/components", server.url))).json()) as { harness: boolean; components: Array<{ stillUrl?: string }> };
    expect(proxied.harness).toBe(false);
    expect(proxied.components.every((c) => !c.stillUrl)).toBe(true);
  });

  it("returns one component's detail with call sites", async () => {
    const res = await get("/api/components/Button", invoices);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { name: string; callSites: Array<{ src: string; text: string }>; tokens: string[] };
    expect(body.tokens).toContain("--color-accent"); // the library's "tokens it uses" (#338)
    expect(body.name).toBe("Button");
    expect(body.callSites).toHaveLength(4);
    expect(body.callSites[0]).toMatchObject({ src: "src/billing/InvoicesPage.tsx:32:13", text: '<Button variant="secondary">' });
  });

  it("picks one of several same-named components with file#Name", async () => {
    mkdirSync(join(dir, "src/a"), { recursive: true });
    mkdirSync(join(dir, "src/b"), { recursive: true });
    writeFileSync(join(dir, "src/a/Box.tsx"), "export function Box() { return <div />; }\n");
    writeFileSync(join(dir, "src/b/Box.tsx"), "export function Box({ big }: { big?: boolean }) { return <div />; }\n");
    const res = await get(`/api/components/${encodeURIComponent("src/b/Box.tsx#Box")}`, dir);
    expect(await res.json()).toMatchObject({ file: "src/b/Box.tsx", props: [{ name: "big", type: "boolean" }] });
  });

  it("is a 404 for an unknown component", async () => {
    const res = await get("/api/components/Nope", invoices);
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: string }).error).toContain("Nope");
  });

  it("is a 404 without a project root", async () => {
    expect((await get("/api/components")).status).toBe(404);
  });
});

describe("call sites match the Vite plugin's usage stamps (#210)", () => {
  it("every Button call site src is a data-inspa-usage the plugin writes", async () => {
    const { readFileSync } = await import("node:fs");
    const { stampJsx } = await import("../../vite-plugin/src/transform.js");
    const { componentDetail } = await import("@inspa/core");
    const file = "src/billing/InvoicesPage.tsx";
    const stamped = stampJsx(readFileSync(join(invoices, file), "utf8"), file, "InvoicesPage")!.code;
    const usages = [...stamped.matchAll(/data-inspa-usage="([^"]+)"/g)].map((m) => m[1]);
    const sites = componentDetail(invoices, "Button")!.callSites.map((s) => s.src);
    expect(sites.length).toBeGreaterThan(0);
    for (const s of sites) expect(usages).toContain(s);
  });
});

describe("GET /api/routes (#264)", () => {
  it("lists the demo's pages from its nav links", async () => {
    const res = await get("/api/routes", invoices);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { router: string; routes: Array<{ path: string; label: string }> };
    expect(body.router).toBe("links");
    expect(body.routes.map((r) => r.path)).toEqual(["/customers", "/dashboard", "/invoices", "/settings"]);
    expect(body.routes.find((r) => r.path === "/settings")?.label).toBe("Settings");
  });

  it("answers an empty list for an app with no routes", async () => {
    writeFileSync(join(dir, "App.tsx"), "export const App = () => <h1>Hi</h1>;");
    const res = await get("/api/routes", dir);
    expect(await res.json()).toEqual({ router: "none", routes: [] });
  });
});
