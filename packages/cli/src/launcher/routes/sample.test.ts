/** Try it on a sample app (#1640): GET/POST /api/launcher/sample and the copy it makes (../sample.ts). */
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findSample, repoSampleDir, SAMPLE_MARKER } from "../sample.js";
import type { LauncherCall, LauncherContext } from "../server.js";
import { routes } from "./sample.js";

let tmp = "";
let projects = "";
const saved = {
  projects: process.env.INSPA_PROJECTS_DIR,
  desktop: process.env.INSPA_DESKTOP_SAMPLE,
};
beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "inspa-sample-"));
  projects = path.join(tmp, "projects");
  process.env.INSPA_PROJECTS_DIR = projects;
  delete process.env.INSPA_DESKTOP_SAMPLE;
});
afterEach(() => {
  for (const [key, value] of [
    ["INSPA_PROJECTS_DIR", saved.projects],
    ["INSPA_DESKTOP_SAMPLE", saved.desktop],
  ] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(tmp, { recursive: true, force: true });
});

const route = (method: string) =>
  routes.find((r) => r.method === method && r.path === "/api/launcher/sample")!;
const call = async (method: "GET" | "POST") =>
  (await route(method).handle({
    json: async () => ({}),
    launcher: { version: "0.2.0" } as LauncherContext,
  } as unknown as LauncherCall)) as { body: Record<string, unknown> };

/** A desktop bundle's resources/sample (#1396's layout) whose template has the folders the copy must leave out. */
function desktopSample(): string {
  const dir = path.join(tmp, "resources", "sample");
  const template = path.join(dir, "ledgerly");
  mkdirSync(path.join(template, "src"), { recursive: true });
  writeFileSync(
    path.join(dir, "sample.json"),
    JSON.stringify({
      name: "Ledgerly",
      template: "ledgerly",
      setup: "setup.mjs",
    }),
  );
  writeFileSync(
    path.join(template, "package.json"),
    JSON.stringify({
      name: "ledgerly",
      scripts: { dev: "vite" },
      dependencies: { react: "19.2.0", vite: "8.0.0" },
    }),
  );
  writeFileSync(path.join(template, "index.html"), "<div id=root></div>");
  writeFileSync(path.join(template, "src", "main.tsx"), "export {};\n");
  for (const junk of [
    "node_modules/.cache/x",
    "node_modules/react/index.js",
    ".inspa/state.json",
    "dist/index.html",
    "src/dist/x.js",
  ]) {
    mkdirSync(path.dirname(path.join(template, junk)), { recursive: true });
    writeFileSync(path.join(template, junk), "junk");
  }
  return dir;
}

const git = (dir: string, args: string[]) =>
  execFileSync("git", args, { cwd: dir, stdio: "pipe" }).toString().trim();

describe("GET /api/launcher/sample", () => {
  it("names Ledgerly in this repository (examples/ledgerly)", async () => {
    expect(repoSampleDir()).toMatch(/examples[\\/]ledgerly$/);
    expect((await call("GET")).body).toEqual({ sample: { name: "Ledgerly" } });
  });

  it("names the desktop bundle's sample from its sample.json", async () => {
    process.env.INSPA_DESKTOP_SAMPLE = desktopSample();
    expect((await call("GET")).body).toEqual({ sample: { name: "Ledgerly" } });
  });

  it("says null when no template is found", async () => {
    process.env.INSPA_DESKTOP_SAMPLE = path.join(tmp, "nowhere");
    expect((await call("GET")).body).toEqual({ sample: null });
    expect(findSample({ desktopDir: undefined, repoDir: null })).toBeNull();
    expect(
      findSample({ desktopDir: undefined, repoDir: path.join(tmp, "nowhere") }),
    ).toBeNull();
  });

  it("does not follow a sample.json template outside its folder", () => {
    const dir = desktopSample();
    writeFileSync(
      path.join(dir, "sample.json"),
      JSON.stringify({ name: "Ledgerly", template: "../../.." }),
    );
    expect(findSample({ desktopDir: dir })).toBeNull();
  });
});

describe("POST /api/launcher/sample", () => {
  it("copies once: twice gives the same folder, with no node_modules, .inspa or dist, and one commit", async () => {
    process.env.INSPA_DESKTOP_SAMPLE = desktopSample();
    const first = (await call("POST")).body as { path: string; name: string };
    expect(first).toEqual({
      path: path.join(projects, "ledgerly"),
      name: "Ledgerly",
    });
    const madeAt = statSync(path.join(first.path, "package.json")).mtimeMs;
    writeFileSync(
      path.join(first.path, "src", "main.tsx"),
      "export const edited = 1;\n",
    ); // the person's edit stays

    const second = (await call("POST")).body as { path: string; name: string };
    expect(second).toEqual(first);
    expect(statSync(path.join(first.path, "package.json")).mtimeMs).toBe(
      madeAt,
    );
    expect(
      readFileSync(path.join(first.path, "src", "main.tsx"), "utf8"),
    ).toContain("edited");

    for (const gone of ["node_modules", ".inspa", "dist", "src/dist"])
      expect(existsSync(path.join(first.path, gone))).toBe(false);
    expect(existsSync(path.join(first.path, "index.html"))).toBe(true);
    expect(git(first.path, ["rev-list", "--count", "HEAD"])).toBe("1");
    expect(
      git(first.path, [
        "status",
        "--porcelain",
        "--",
        "package.json",
        "index.html",
      ]),
    ).toBe("");
    // The plugin the template's vite.config.ts imports is installed by the launcher's install step.
    const pkg = JSON.parse(
      readFileSync(path.join(first.path, "package.json"), "utf8"),
    );
    expect(pkg.devDependencies["@inspa/vite-plugin"]).toBe("^0.2.0");
  });

  it("copies the repository's Ledgerly so it opens outside the monorepo", async () => {
    const res = (await call("POST")).body as { path: string; name: string };
    expect(res.name).toBe("Ledgerly");
    const pkg = JSON.parse(
      readFileSync(path.join(res.path, "package.json"), "utf8"),
    );
    expect(pkg.devDependencies["@inspa/vite-plugin"]).toBe("^0.2.0");
    expect(JSON.stringify(pkg.scripts)).not.toContain("build-plugin");
    expect(pkg.scripts.dev).toBe("vite");
    for (const gone of [
      "node_modules",
      "dist",
      ".inspa",
      "vitest.config.ts",
      "scripts/build-plugin.mjs",
    ])
      expect(existsSync(path.join(res.path, gone))).toBe(false);
    expect(existsSync(path.join(res.path, "vite.config.ts"))).toBe(true);
    expect(existsSync(path.join(res.path, "src"))).toBe(true);
    expect(git(res.path, ["rev-list", "--count", "HEAD"])).toBe("1");
    expect(git(res.path, ["status", "--porcelain"])).toBe("");
  });

  it("leaves a folder of the person's that is already named ledgerly alone", async () => {
    process.env.INSPA_DESKTOP_SAMPLE = desktopSample();
    mkdirSync(path.join(projects, "ledgerly"), { recursive: true });
    writeFileSync(path.join(projects, "ledgerly", "mine.txt"), "mine");
    const res = (await call("POST")).body as { path: string };
    expect(res.path).toBe(path.join(projects, "ledgerly-2"));
    expect(existsSync(path.join(res.path, ".git", SAMPLE_MARKER))).toBe(true);
    expect(((await call("POST")).body as { path: string }).path).toBe(res.path);
    expect(existsSync(path.join(projects, "ledgerly", "package.json"))).toBe(
      false,
    );
  });

  it("refuses in plain words when there is no sample", async () => {
    process.env.INSPA_DESKTOP_SAMPLE = path.join(tmp, "nowhere");
    await expect(call("POST")).rejects.toMatchObject({
      status: 404,
      message: "There is no sample app on this computer.",
    });
  });
});
