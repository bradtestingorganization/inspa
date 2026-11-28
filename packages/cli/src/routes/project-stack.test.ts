/**
 * `GET /api/config` says the app's framework and styling (#165) for the Design tab's Project rows
 * (master doc › C03 Canvas › right pane "Design" › Project): `Vite + React`, `Tailwind v4`, ...
 */
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { startInspaServer, type InspaServer } from "../server.js";
import { projectFramework, projectStyling } from "./project-stack.js";

const invoices = fileURLToPath(new URL("../../../../examples/invoices/", import.meta.url));
const tailwindFixture = fileURLToPath(new URL("../../../../e2e/fixtures/tailwind/", import.meta.url));
const fakeUi = fileURLToPath(new URL("../../test/fixtures/fake-ui/", import.meta.url));

const dirs: string[] = [];
let server: InspaServer | undefined;

afterEach(async () => {
  await server?.close();
  server = undefined;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A temp project with these files (path → contents). */
function project(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "inspa-stack-"));
  dirs.push(dir);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  return dir;
}

/** examples/invoices copied out of the repo, without what it builds or installs. */
function invoicesCopy(): string {
  const dir = mkdtempSync(join(tmpdir(), "inspa-stack-invoices-"));
  dirs.push(dir);
  cpSync(invoices, dir, { recursive: true, filter: (src) => !["node_modules", "dist", ".inspa"].includes(basename(src)) });
  return dir;
}

const pkg = (deps: Record<string, string>) => JSON.stringify({ name: "app", dependencies: deps });

describe("projectFramework / projectStyling", () => {
  it("examples/invoices is Vite + React, Plain CSS", () => {
    expect(projectFramework(invoices)).toBe("Vite + React");
    expect(projectStyling(invoices)).toBe("Plain CSS");
  });

  it("the tailwind fixture is Tailwind v4; with no package.json its framework can't be told", () => {
    expect(projectStyling(tailwindFixture)).toBe("Tailwind v4");
    expect(projectFramework(tailwindFixture)).toBeUndefined();
  });

  it("a Next app with CSS modules is Next.js + React, CSS Modules", () => {
    const dir = project({
      "package.json": pkg({ next: "15.0.0", react: "^19.0.0" }),
      "app/page.tsx": "export default function Page() { return null; }\n",
      "app/globals.css": "body { margin: 0; }\n",
      "app/page.module.css": ".hero { color: red; }\n",
    });
    expect(projectFramework(dir)).toBe("Next.js + React");
    expect(projectStyling(dir)).toBe("CSS Modules");
  });

  it("a tailwind.config file is Tailwind v3", () => {
    const dir = project({ "package.json": pkg({ vite: "^6.0.0", react: "^18.3.0" }), "vite.config.ts": "export default {};\n", "tailwind.config.js": "module.exports = {};\n" });
    expect(projectFramework(dir)).toBe("Vite + React");
    expect(projectStyling(dir)).toBe("Tailwind v3");
  });

  it("leaves out what it can't tell: no framework, no stylesheets, no root", () => {
    const dir = project({ "package.json": pkg({ lodash: "^4.0.0" }), "src/index.js": "export {};\n" });
    expect(projectFramework(dir)).toBeUndefined();
    expect(projectStyling(dir)).toBeUndefined();
    expect(projectFramework(undefined)).toBeUndefined();
    expect(projectStyling(undefined)).toBeUndefined();
  });

  it("names a framework without React as itself", () => {
    const dir = project({ "package.json": pkg({ astro: "^5.0.0" }) });
    expect(projectFramework(dir)).toBe("Astro");
  });
});

describe("GET /api/config framework and styling", () => {
  const config = async () => (await fetch(new URL("/api/config", server!.url))).json();

  it("says them for examples/invoices", async () => {
    server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://localhost:5999/", port: 0, projectRoot: invoicesCopy() });
    expect(await config()).toMatchObject({ framework: "Vite + React", styling: "Plain CSS" });
  });

  it("says Tailwind v4 for the tailwind fixture and leaves the framework out", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inspa-stack-tw-"));
    dirs.push(dir);
    cpSync(tailwindFixture, dir, { recursive: true });
    server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://localhost:5999/", port: 0, projectRoot: dir });
    const body = await config();
    expect(body.styling).toBe("Tailwind v4");
    expect(body).not.toHaveProperty("framework");
  });

  it("leaves both out when the server has no project", async () => {
    server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://localhost:5999/", port: 0 });
    expect(await config()).toEqual({ appUrl: "http://localhost:5999/", edit: false });
  });
});
