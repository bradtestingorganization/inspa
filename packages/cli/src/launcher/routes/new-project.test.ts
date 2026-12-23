/** `POST /api/launcher/new` makes a committed project in the folder it is given. */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { LauncherCall, LauncherContext } from "../server.js";
import { routes } from "./new-project.js";

let root = "";
const saved = process.env.INSPA_PROJECTS_DIR;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-new-project-"));
  process.env.INSPA_PROJECTS_DIR = root;
});
afterEach(() => {
  if (saved === undefined) delete process.env.INSPA_PROJECTS_DIR;
  else process.env.INSPA_PROJECTS_DIR = saved;
  rmSync(root, { recursive: true, force: true });
});

const post = routes.find((r) => r.method === "POST")!;
const call = (body: unknown) => post.handle({ json: async () => body, launcher: {} as LauncherContext } as unknown as LauncherCall);

describe("POST /api/launcher/new", () => {
  it("makes the project in the folder that was asked for, and never over something else", async () => {
    const folder = path.join(root, "client-portal");
    expect(await call({ name: "Client portal", folder })).toEqual({ body: { path: folder } });
    expect(existsSync(path.join(folder, ".git"))).toBe(true);
    await expect(call({ name: "Client portal", folder })).rejects.toMatchObject({ status: 409 });
    // A copy goes outside what it copies.
    await expect(call({ name: "Copy", folder: path.join(folder, "copy"), copyOf: folder })).rejects.toMatchObject({ status: 400 });
    expect(await call({ name: "Copy", folder: path.join(root, "copy"), copyOf: folder })).toEqual({ body: { path: path.join(root, "copy") } });
  });

  it("refuses no name, a relative folder and an unknown library", async () => {
    const folder = path.join(root, "x");
    for (const body of [{ folder }, { name: "X", folder: "x" }, { name: "X", folder, library: "nope" }])
      await expect(call(body)).rejects.toMatchObject({ status: 400 });
    expect(existsSync(folder)).toBe(false);
  });
});
