/**
 * `GET /api/app/viewports` (`app.viewports`, #441): the app's breakpoints, presets and dark mode, answered in the
 * `@inspa/protocol` schema and read again when the project's source changes.
 */
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { appViewportsCommand, AppViewportsSchema, findCommand } from "@inspa/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startInspaServer, type InspaServer } from "../server.js";

const fakeUi = fileURLToPath(new URL("../../test/fixtures/fake-ui/", import.meta.url));

let dir: string;
let server: InspaServer;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "inspa-app-viewports-"));
  writeFileSync(join(dir, "tailwind.config.js"), `module.exports = { content: [], theme: { screens: { tablet: "640px", laptop: "1024px" } } };\n`);
  server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://localhost:5999/", port: 0, projectRoot: dir });
});

afterEach(async () => {
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

const get = async () => {
  const res = await fetch(new URL("/api/app/viewports", server.url));
  return { status: res.status, body: (await res.json()) as unknown };
};

describe("GET /api/app/viewports (#441)", () => {
  it("is the app.viewports command", () => {
    expect(findCommand("GET", "/api/app/viewports")).toBe(appViewportsCommand);
    expect(appViewportsCommand.name).toBe("app.viewports");
  });

  it("answers the schema for a temp project", async () => {
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(AppViewportsSchema.safeParse(body).success).toBe(true);
    expect(body).toEqual({
      breakpoints: [
        { name: "tablet", width: 640, source: "tailwind-config", file: "tailwind.config.js" },
        { name: "laptop", width: 1024, source: "tailwind-config", file: "tailwind.config.js" },
      ],
      presets: [
        { name: "Phone", width: 390 },
        { name: "Tablet", width: 834 },
        { name: "Desktop", width: 1440 },
      ],
      darkMode: { has: false },
    });
  });

  it("editing the config changes the next answer", async () => {
    expect(((await get()).body as { darkMode: unknown }).darkMode).toEqual({ has: false });
    const config = join(dir, "tailwind.config.js");
    writeFileSync(config, `module.exports = { darkMode: "class", content: [], theme: { screens: { phone: "480px", tablet: "640px", laptop: "1024px" } } };\n`);
    // A later mtime too, so the fingerprint moves even on a coarse clock.
    const later = new Date(Date.now() + 5000);
    utimesSync(config, later, later);
    const { status, body } = await get();
    expect(status).toBe(200);
    const answer = AppViewportsSchema.parse(body);
    expect(answer.breakpoints.map((b) => [b.name, b.width])).toEqual([
      ["phone", 480],
      ["tablet", 640],
      ["laptop", 1024],
    ]);
    expect(answer.darkMode).toEqual({ has: true, mechanism: "class", selector: ".dark", file: "tailwind.config.js" });
  });
});
