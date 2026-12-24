import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, it } from "vitest";
import { nextEnv, nextRootEnv } from "./next-root.js";

const top = mkdtempSync(path.join(tmpdir(), "inspa-next-root-"));
afterEach(() => rmSync(top, { recursive: true, force: true }));

it("a design's Next.js looks for packages from the repository's top; the project's own is left alone", () => {
  mkdirSync(path.join(top, ".git"));
  const app = path.join(top, "apps", "web");
  const design = path.join(app, ".inspa", "worktrees", "designs", "new-design", "apps", "web");
  expect(nextRootEnv(app)).toEqual({});
  expect(nextRootEnv(design)).toEqual({ NEXT_PRIVATE_OUTPUT_TRACE_ROOT: top });
  // A version is made inside a design.
  expect(nextRootEnv(path.join(design, ".inspa", "worktrees", "louder-a"))).toEqual({ NEXT_PRIVATE_OUTPUT_TRACE_ROOT: top });
});

it("next dev is not told that a coding agent runs it, so it writes no AGENTS.md or CLAUDE.md into the app", () => {
  expect(nextEnv(top, { CLAUDECODE: "1", PATH: "/bin" })).toEqual({ CLAUDECODE: "" });
});

it("Next.js 15's prerender manifest is never left half written when many pages open at once", () => {
  const next = path.join(top, "node_modules", "next");
  mkdirSync(next, { recursive: true });
  const installed = (version: string) => writeFileSync(path.join(next, "package.json"), JSON.stringify({ name: "next", version }));
  installed("16.0.0");
  const watchOnly = nextEnv(top, {});
  installed("15.5.12");
  expect(nextEnv(top, {})).not.toEqual(watchOnly);
  const env = nextEnv(top, { NODE_OPTIONS: "--no-deprecation" });
  expect(env.NODE_OPTIONS).toMatch(/^--no-deprecation --import=data:\S+$/);

  const file = path.join(top, "prerender-manifest.json");
  // As next-dev-server.js saves it: a long save and a short one at the same time. The first is done before the second starts.
  const script = `const fs = require("fs"); const f = process.argv[1];
    fs.promises.writeFile(f, JSON.stringify("x".repeat(50000))); const first = fs.readFileSync(f, "utf8").length;
    fs.promises.writeFile(f, "{}"); console.log(first, fs.readFileSync(f, "utf8"));`;
  const out = execFileSync(process.execPath, ["-e", script, file], { env: { ...process.env, ...env }, encoding: "utf8" });
  expect(out.trim()).toBe("50002 {}");
  expect(readFileSync(file, "utf8")).toBe("{}");

  // The made-up data's preload is an --import too, and `next dev` passes on only the last one.
  const other = path.join(top, "other.mjs");
  writeFileSync(other, "globalThis.other = true;");
  const both = nextEnv(top, { NODE_OPTIONS: `--import ${pathToFileURL(other).href}` }).NODE_OPTIONS!;
  const last = both.slice(both.lastIndexOf("--import"));
  const seen = execFileSync(process.execPath, ["-e", "console.log(globalThis.other, fs.promises.writeFile.length)"], {
    env: { ...process.env, NODE_OPTIONS: last },
  });
  expect(seen.toString().trim()).toBe("true 1");
  expect(nextEnv(top, { NODE_OPTIONS: "--import some-package" })).toEqual({});
});

it("Next.js's file watcher sees nothing in the app's .inspa folder, whatever the version", () => {
  const next = path.join(top, "node_modules", "next");
  mkdirSync(next, { recursive: true });
  writeFileSync(path.join(next, "package.json"), JSON.stringify({ name: "next", version: "16.0.0" }));
  for (const d of [".inspa/worktrees", "src"]) mkdirSync(path.join(top, d), { recursive: true });
  writeFileSync(path.join(top, "src", "page.tsx"), "");
  // As watchpack looks at a folder: it reads it, and is told of what changes in it.
  const script = `const fs = require("fs"), path = require("path"); const seen = [];
    for (const d of [".inspa", ".inspa/worktrees", "src"]) fs.watch(path.join(process.argv[1], d)).on("change", () => seen.push(d)).on("error", () => {});
    fs.readdir(path.join(process.argv[1], ".inspa"), (e, own) => fs.readdir(path.join(process.argv[1], "src"), (e2, src) => {
      for (const d of [".inspa", ".inspa/worktrees", "src"]) fs.writeFileSync(path.join(process.argv[1], d, "new.txt"), "");
      setTimeout(() => { console.log(JSON.stringify([own, src, [...new Set(seen)]])); process.exit(); }, 500);
    }));`;
  const out = execFileSync(process.execPath, ["-e", script, top], { env: { ...process.env, ...nextEnv(top, {}) }, encoding: "utf8" });
  expect(JSON.parse(out)).toEqual([[], ["page.tsx"], ["src"]]);
});
