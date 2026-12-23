import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TOKEN_HEADER } from "../guard.js";
import { startInspaServer, type InspaServer } from "../server.js";

const fakeUi = fileURLToPath(new URL("../../test/fixtures/fake-ui/", import.meta.url));
let dir: string;
let server: InspaServer;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "inspa-export-"));
  vi.stubEnv("HOME", join(dir, "home")).stubEnv("USERPROFILE", join(dir, "home"));
  mkdirSync(join(dir, "shop"));
  writeFileSync(join(dir, "shop", "index.html"), "<p>");
  writeFileSync(join(dir, "shop", ".env"), "A=1");
  server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://localhost:5999/", port: 0, projectRoot: join(dir, "shop") });
});
afterEach(async () => {
  await server.close();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const post = (path: string, body: object) =>
  fetch(`http://127.0.0.1:${server.port}/api/export/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", [TOKEN_HEADER]: server.token },
    body: JSON.stringify(body),
  });

it("sends the zip, or saves it in Downloads beside what is there", async () => {
  const res = await post("zip", {});
  expect(res.headers.get("content-disposition")).toBe("attachment; filename*=UTF-8''shop.zip");
  expect(Buffer.from(await res.arrayBuffer()).toString("latin1", 0, 2)).toBe("PK");
  const downloads = join(dir, "home", "Downloads");
  expect(await (await post("zip", { save: true })).json()).toEqual({ path: join(downloads, "shop.zip") });
  expect(await (await post("zip", { save: true })).json()).toEqual({ path: join(downloads, "shop-2.zip") });
});

it("copies the code into a folder, and says in words what it can't do", async () => {
  const { path } = (await (await post("folder", { folder: "~/work" })).json()) as { path: string };
  expect(path).toBe(join(dir, "home", "work", "shop"));
  expect(readFileSync(join(path, "index.html"), "utf8")).toBe("<p>");
  expect(existsSync(join(path, ".env"))).toBe(false);
  expect(((await (await post("folder", { folder: "work" })).json()) as { error: string }).error).toContain("whole path");
  const none = await post("patch", {});
  expect([none.status, await none.json()]).toEqual([409, { error: "There are no changes to save yet." }]);
  expect((await post("folder", {})).status).toBe(400);
});

it("shows only what it saved", async () => {
  expect((await post("show", { path: dir })).status).toBe(404);
});
