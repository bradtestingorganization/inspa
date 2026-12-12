// #1388: the launcher's gate (`checkProjectFolder`) opens exactly the folders the CLI's `detectProject` places, plus
// static sites; any other folder opens only on a running `url`, and is otherwise refused with the CLI's words.
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { detectProject, nodeDetectFs } from "../detect/index.js";
import { checkProjectFolder, OpenError, projectFramework } from "./session.js";

const FIXTURES = fileURLToPath(new URL("../detect/test/fixtures", import.meta.url));
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "inspa-check-folder-")));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function refusal(folder: string, url?: string): OpenError & { askUrl?: boolean } {
  try {
    checkProjectFolder(folder, url ? { url } : {});
  } catch (e) {
    return e as OpenError & { askUrl?: boolean };
  }
  throw new Error(`${folder} was not refused`);
}

function app(name: string, files: Record<string, string>): string {
  const dir = join(tmp, name);
  mkdirSync(dir, { recursive: true });
  for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text);
  return dir;
}

describe("checkProjectFolder follows detectProject", () => {
  const folders = readdirSync(FIXTURES).sort();

  it("covers every framework detectProject knows", () => {
    const seen = new Set(folders.map((f) => detectProject(join(FIXTURES, f), nodeDetectFs).framework));
    expect([...seen].sort()).toEqual(["astro", "cra", "next", "react-router", "remix", "unknown", "vite", "webpack"]);
  });

  it.each(folders)("%s: the gate's verdict is detectProject's", (name) => {
    const dir = join(FIXTURES, name);
    const { framework } = detectProject(dir, nodeDetectFs);
    if (framework === "unknown") {
      const e = refusal(dir);
      expect([e.status, e.askUrl]).toEqual([422, true]);
      expect(projectFramework(dir)).toBe("unknown");
    } else {
      expect(checkProjectFolder(dir)).toBe(realpathSync(dir));
      expect(projectFramework(dir)).toBe(framework);
    }
  });

  it("opens CRA, webpack and a Vite app with no vite.config (no config file at all)", () => {
    const cra = app("cra", {
      "package.json": JSON.stringify({ dependencies: { react: "^18.3.1", "react-scripts": "5.0.1" }, scripts: { start: "react-scripts start" } }),
    });
    const webpack = app("webpack", {
      "package.json": JSON.stringify({ devDependencies: { webpack: "^5.0.0", "webpack-dev-server": "^5.0.0" }, scripts: { dev: "webpack serve" } }),
    });
    const vite = app("vite-noconfig", {
      "package.json": JSON.stringify({ devDependencies: { vite: "^6.0.0" }, scripts: { dev: "vite" } }),
      "index.html": "<!doctype html><div id=root></div>",
    });
    expect([cra, webpack, vite].map((d) => [checkProjectFolder(d), projectFramework(d)])).toEqual([
      [cra, "cra"],
      [webpack, "webpack"],
      [vite, "vite"],
    ]);
  });

  it("opens a static site as html", () => {
    const site = app("site", { "index.html": "<!doctype html><h1>Hi</h1>" });
    expect([checkProjectFolder(site), projectFramework(site)]).toEqual([site, "html"]);
  });

  it("refuses an unknown folder with the CLI's what, why and fix, and opens it on a running url", () => {
    const notes = app("notes", { "package.json": JSON.stringify({ name: "notes" }) });
    const e = refusal(notes);
    expect(e.status).toBe(422);
    expect(e.askUrl).toBe(true);
    expect(e.message).toContain(
      `${notes} doesn't look like an app Inspa can open: Inspa can't tell what kind of app is in it (package.json names no known framework`,
    );
    expect(e.message).toContain(
      "It looked for a package.json that depends on Vite, Next.js, React Router, Remix, Astro, Create React App (react-scripts) or webpack",
    );
    expect(e.message).toContain("start your dev server yourself and enter the address it runs on.");
    expect(checkProjectFolder(notes, { url: "http://localhost:4000" })).toBe(notes);
  });

  it("still refuses a missing folder and a file, url or not", () => {
    expect(refusal(join(tmp, "missing"), "http://localhost:4000").status).toBe(422);
    writeFileSync(join(tmp, "a-file"), "x");
    expect(refusal(join(tmp, "a-file"), "http://localhost:4000").message).toContain("is a file, not a folder");
  });
});
