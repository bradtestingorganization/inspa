/**
 * `GET /api/config` says `editor: 2` when `INSPA_EDITOR=2` (#339), so the new editor (master doc › E00 Editor
 * overhaul, Settings › New editor) can open with no browser setting. Without the env var the reply is unchanged.
 */
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { startInspaServer, type InspaServer } from "../server.js";

const fakeUi = fileURLToPath(new URL("../../test/fixtures/fake-ui/", import.meta.url));
const before = process.env.INSPA_EDITOR;

let server: InspaServer | undefined;

afterEach(async () => {
  await server?.close();
  server = undefined;
  if (before === undefined) delete process.env.INSPA_EDITOR;
  else process.env.INSPA_EDITOR = before;
});

async function config(): Promise<Record<string, unknown>> {
  server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://localhost:5999/", port: 0 });
  return (await fetch(new URL("/api/config", server.url))).json() as Promise<Record<string, unknown>>;
}

describe("GET /api/config editor", () => {
  it("says editor: 2 when INSPA_EDITOR=2", async () => {
    process.env.INSPA_EDITOR = "2";
    expect(await config()).toEqual({ appUrl: "http://localhost:5999/", edit: false, editor: 2 });
  });

  it("leaves the field out without INSPA_EDITOR", async () => {
    delete process.env.INSPA_EDITOR;
    expect(await config()).toEqual({ appUrl: "http://localhost:5999/", edit: false });
  });

  it.each(["1", "", "true", " 2"])("leaves the field out when INSPA_EDITOR=%j", async (value) => {
    process.env.INSPA_EDITOR = value;
    expect(await config()).not.toHaveProperty("editor");
  });
});
