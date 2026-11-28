/** Start from zero (Ink v8): `POST /api/launcher/new` makes a committed project in the projects folder. */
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

const call = (body: unknown) => routes[0]!.handle({ json: async () => body, launcher: { version: "0.2.0" } as LauncherContext } as unknown as LauncherCall);

describe("POST /api/launcher/new", () => {
  it("names the project from the description when no name is sent, and answers its folder and the prompt", async () => {
    const res = (await call({ prompt: "A habit tracker for small teams. Daily view and team streaks." })) as { body: { path: string; name: string; prompt: string } };
    expect(res.body.name).toBe("A habit tracker for small teams");
    expect(res.body.path).toBe(path.join(root, "a-habit-tracker-for-small-teams"));
    expect(res.body.prompt).toContain("team streaks");
    expect(existsSync(path.join(res.body.path, ".git"))).toBe(true);
  });

  it("writes an HTML/CSS project from the template for kit html", async () => {
    const res = (await call({ prompt: "A landing page", kit: "html" })) as { body: { path: string; kind: string } };
    expect(res.body.kind).toBe("html");
    expect(existsSync(path.join(res.body.path, "styles", "tokens.css"))).toBe(true);
    expect(existsSync(path.join(res.body.path, "package.json"))).toBe(false);
  });

  it("refuses an empty description with 400", async () => {
    await expect(call({ prompt: "  " })).rejects.toMatchObject({ status: 400 });
  });
});
