import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startInspaServer, type InspaServer } from "../src/index.js";

const fakeUi = fileURLToPath(new URL("./fixtures/fake-ui/", import.meta.url));
const invoices = fileURLToPath(new URL("../../../examples/invoices/", import.meta.url));

let dir: string;
let server: InspaServer | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "inspa-tokens-"));
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  rmSync(dir, { recursive: true, force: true });
});

async function getTokens(projectRoot?: string) {
  server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://localhost:5999/", port: 0, ...(projectRoot ? { projectRoot } : {}) });
  return fetch(new URL("/api/tokens", server.url));
}

describe("GET /api/tokens", () => {
  it("returns name, value and file for each discovered token", async () => {
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src/tokens.css"), ":root {\n  --color-accent: #2b59ff;\n  --space-2: 8px;\n}\n");
    const res = await getTokens(dir);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      files: ["src/tokens.css"],
      tokens: [
        { name: "--color-accent", value: "#2b59ff", file: "src/tokens.css" },
        { name: "--space-2", value: "8px", file: "src/tokens.css" },
      ],
    });
  });

  it("honours inspa.config.json token files", async () => {
    writeFileSync(join(dir, "design.json"), JSON.stringify({ color: { brand: { $value: "#f00" } } }));
    writeFileSync(join(dir, "tokens.css"), ":root { --ignored: 1px; }");
    writeFileSync(join(dir, "inspa.config.json"), JSON.stringify({ tokens: ["design.json"] }));
    expect(await (await getTokens(dir)).json()).toEqual({
      files: ["design.json"],
      tokens: [{ name: "--color-brand", value: "#f00", file: "design.json" }],
    });
  });

  it("returns an empty list when the project has no tokens", async () => {
    expect(await (await getTokens(dir)).json()).toEqual({ files: [], tokens: [] });
  });

  it("is a 500 with the reason when the config is broken", async () => {
    writeFileSync(join(dir, "inspa.config.json"), "{nope");
    const res = await getTokens(dir);
    expect(res.status).toBe(500);
    expect((await res.json()).error).toContain("inspa.config.json");
  });

  it("is a 404 when the server has no project root", async () => {
    expect((await getTokens()).status).toBe(404);
  });

  it("uses the edit root as the project root, and finds the demo's --color-accent", async () => {
    server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://localhost:5999/", port: 0, edit: { root: invoices } });
    const body = await (await fetch(new URL("/api/tokens", server.url))).json();
    // #747: the demo's `[data-theme="dark"]` block shows up as the token's dark value.
    expect(body.tokens).toContainEqual({ name: "--color-accent", value: "#2b59ff", file: "src/tokens.css", themes: { dark: "#5b7cff" } });
  });
});
