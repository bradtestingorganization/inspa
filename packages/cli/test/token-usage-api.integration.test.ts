/**
 * Tokens "Where used" (#356): GET /api/tokens/usage?name= lists the source lines that reference a token.
 * TK-3 (#1608): ?token= lists its uses with component and routes; no query gives counts per token, unused ones at 0.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startInspaServer, type InspaServer } from "../src/index.js";

const fakeUi = fileURLToPath(new URL("./fixtures/fake-ui/", import.meta.url));

let dir: string;
let server: InspaServer | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "inspa-token-usage-api-"));
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src/tokens.css"), ":root {\n  --color-accent: #2b59ff;\n}\n");
  writeFileSync(join(dir, "src/Button.css"), ".btn {\n  color: red;\n  background: var(--color-accent);\n}\n");
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  rmSync(dir, { recursive: true, force: true });
});

describe("GET /api/tokens/usage", () => {
  it("lists every reference with file and line, uses first", async () => {
    server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://localhost:5999/", port: 0, projectRoot: dir });
    const res = await fetch(new URL("/api/tokens/usage?name=--color-accent", server.url));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      name: "--color-accent",
      truncated: false,
      refs: [
        { file: "src/Button.css", line: 3, text: "background: var(--color-accent);" },
        { file: "src/tokens.css", line: 2, text: "--color-accent: #2b59ff;", definition: true },
      ],
    });
  });

  it("?token= gives every use with its component (TK-3)", async () => {
    writeFileSync(join(dir, "src/tokens.css"), ":root {\n  --color-accent: #2b59ff;\n  --color-unused: #000;\n}\n");
    writeFileSync(join(dir, "src/Button.tsx"), 'import "./Button.css";\nexport function Button() {\n  return <button />;\n}\n');
    server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://localhost:5999/", port: 0, projectRoot: dir });
    const res = await fetch(new URL("/api/tokens/usage?token=--color-accent", server.url));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ token: "--color-accent", total: 1, uses: [{ file: "src/Button.css", line: 3, component: "Button" }] });
    const counts = await fetch(new URL("/api/tokens/usage", server.url));
    expect(counts.status).toBe(200);
    const body = (await counts.json()) as { tokens: Array<{ token: string; count: number }> };
    expect(body.tokens).toEqual([
      { token: "--color-accent", count: 1 },
      { token: "--color-unused", count: 0 },
    ]);
  });

  it("refuses a token that is not a custom property", async () => {
    server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://localhost:5999/", port: 0, projectRoot: dir });
    expect((await fetch(new URL("/api/tokens/usage?token=color-accent", server.url))).status).toBe(400);
  });
});
