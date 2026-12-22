import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { startInspaServer, type InspaServer } from "../server.js";

const fakeUi = fileURLToPath(new URL("../../test/fixtures/fake-ui/", import.meta.url));
let dir: string;
let server: InspaServer;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "inspa-file-source-"));
  for (const d of ["src", ".hidden", "node_modules"]) {
    mkdirSync(join(dir, d));
    writeFileSync(join(dir, d, "A.tsx"), "export const A = 1;\n");
  }
  writeFileSync(join(dir, "package.json"), "{}");
  server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://localhost:5999/", port: 0, projectRoot: dir });
});
afterEach(async () => {
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

const get = (file: string) => fetch(`http://127.0.0.1:${server.port}/api/file-source?file=${encodeURIComponent(file)}`);

it("GET /api/file-source serves the project's source and nothing else", async () => {
  expect(await (await get("src/A.tsx")).json()).toEqual({ file: "src/A.tsx", code: "export const A = 1;\n" });
  for (const file of ["package.json", ".hidden/A.tsx", "node_modules/A.tsx", "src\\..\\.hidden\\A.tsx", "../outside.tsx", "src/None.tsx"]) {
    expect((await get(file)).status, file).toBeGreaterThanOrEqual(400);
  }
});
