/** Tokens "Where used" (#356): GET /api/tokens/usage lists the source lines that reference a token. */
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

  it("needs a name", async () => {
    server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://localhost:5999/", port: 0, projectRoot: dir });
    expect((await fetch(new URL("/api/tokens/usage", server.url))).status).toBe(400);
  });
});
