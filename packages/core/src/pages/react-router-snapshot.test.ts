/**
 * #445 FR-17 "Snapshot" for React Router 7 framework apps (Decisions › Frameworks: "in full"). A React Router app is
 * detected before the plain Vite path (whose build lands in the designer's own `build/client` with no index.html),
 * built on a staged copy with `ssr: false`, every static route prerendered and `basename`/`base` pinned to the
 * snapshot's own `s/<id>/app/`, flattened so each route is `app/<route>/index.html`, and each frame opens its route's
 * folder. `@react-router/dev` isn't a workspace dependency, so the project carries a stand-in whose `build` loads the
 * generated `react-router.config.js` the way the plugin does and writes what a prerendered build writes.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SnapshotBuildError } from "./build.js";
import {
  flattenReactRouterClient,
  isReactRouterApp,
  REACT_ROUTER_VITE_WRAPPER,
  reactRouterBase,
  reactRouterViteWrapper,
  reactRouterWrapperConfig,
  stageReactRouterProject,
} from "./react-router-export.js";
import { frameSrc, buildSnapshot, type SnapshotFrame, SnapshotRefusedError } from "./snapshot.js";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
  }).trim();

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = (prefix: string) => {
  const d = mkdtempSync(path.join(tmpdir(), prefix));
  dirs.push(d);
  return d;
};

/** What `react-router build --config <file>` does here: load the generated config, write a prerendered client build. */
const FAKE_REACT_ROUTER_BIN = `
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
const [cmd, flag, viteConfig] = process.argv.slice(2);
if (cmd !== "build" || flag !== "--config" || !existsSync(viteConfig)) process.exit(2);
const c = (await import(pathToFileURL(path.join(process.cwd(), "react-router.config.js")).href)).default;
const client = path.join(c.buildDirectory, "client");
const pages = path.join(client, ...c.basename.split("/").filter(Boolean));
const page = (t) => '<!DOCTYPE html><html><head><script type="module" src="' + c.basename + 'assets/entry.js"></script></head><body>' + t + '</body></html>';
mkdirSync(path.join(pages, "about"), { recursive: true });
mkdirSync(path.join(client, "assets"), { recursive: true });
mkdirSync(path.join(client, ".vite"), { recursive: true });
writeFileSync(path.join(pages, "index.html"), page("home"));
writeFileSync(path.join(pages, "about", "index.html"), page("about"));
writeFileSync(path.join(pages, "about.data"), "[{}]");
writeFileSync(path.join(client, "__spa-fallback.html"), page("fallback"));
writeFileSync(path.join(client, "assets", "entry.js"), "console.log(1)\\n//# sourceMappingURL=entry.js.map");
writeFileSync(path.join(client, "assets", "entry.js.map"), "{}");
writeFileSync(path.join(client, ".vite", "manifest.json"), "{}");
writeFileSync(path.join(client, "config.json"), JSON.stringify({ ...c, viteWrapper: readFileSync(viteConfig, "utf8") }));
`;

function reactRouterApp(config: string | null = 'export default { ssr: true, appDirectory: "app", buildDirectory: "dist" };\n'): string {
  const root = tmp("inspa-rr-snap-");
  const pkgDir = path.join(root, "node_modules", "@react-router", "dev");
  mkdirSync(pkgDir, { recursive: true });
  writeFileSync(
    path.join(pkgDir, "package.json"),
    JSON.stringify({ name: "@react-router/dev", version: "0.0.0-test", type: "module", bin: { "react-router": "bin.mjs" } }),
  );
  writeFileSync(path.join(pkgDir, "bin.mjs"), FAKE_REACT_ROUTER_BIN);
  writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ name: "app", private: true, type: "module", devDependencies: { "@react-router/dev": "*", vite: "*" } }),
  );
  writeFileSync(path.join(root, "vite.config.ts"), 'import { reactRouter } from "@react-router/dev/vite";\nexport default { plugins: [reactRouter()] };\n');
  if (config !== null) writeFileSync(path.join(root, "react-router.config.js"), config);
  mkdirSync(path.join(root, "app"), { recursive: true });
  writeFileSync(path.join(root, "app", "root.tsx"), "export default function App() { return null; }\n");
  // Build output and generated types of the designer's own: never staged.
  mkdirSync(path.join(root, "build", "client"), { recursive: true });
  writeFileSync(path.join(root, "build", "client", "old.js"), "stale\n");
  writeFileSync(path.join(root, ".gitignore"), "node_modules\n");
  git(root, "init", "-q", "-b", "main");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "baseline", "--no-gpg-sign");
  return root;
}

const siteUrl = "https://files.invalid/shop/";
const frames: SnapshotFrame[] = [
  { name: "Home", route: "/" },
  { name: "About", route: "/about", search: "?state=sample" },
];

describe("React Router app detection and settings", () => {
  it("is a React Router app with a react-router.config or @react-router/dev, and nothing else is", () => {
    const withConfig = tmp("inspa-rr-detect-");
    writeFileSync(path.join(withConfig, "react-router.config.ts"), "export default {};\n");
    expect(isReactRouterApp(withConfig)).toBe(true);
    const withDep = tmp("inspa-rr-detect-");
    writeFileSync(path.join(withDep, "package.json"), JSON.stringify({ devDependencies: { "@react-router/dev": "^7.0.0" } }));
    expect(isReactRouterApp(withDep)).toBe(true);
    const viteOnly = tmp("inspa-rr-detect-");
    writeFileSync(path.join(viteOnly, "package.json"), JSON.stringify({ dependencies: { "react-router": "^7.0.0" } }));
    writeFileSync(path.join(viteOnly, "vite.config.ts"), "export default {};\n");
    // A Vite SPA that uses react-router as a library is a plain Vite app.
    expect(isReactRouterApp(viteOnly)).toBe(false);
  });

  it("takes a base path with one trailing slash and refuses one it can't serve", () => {
    expect(reactRouterBase("/shop/s/abc/app")).toBe("/shop/s/abc/app/");
    expect(reactRouterBase("/s/abc/app")).toBe("/s/abc/app/");
    for (const bad of ["", "/", "shop/app", "/shop/app/", "/shop app", "/shop?x"]) expect(() => reactRouterBase(bad)).toThrow(SnapshotBuildError);
  });

  it("the generated config forces ssr off, the basename and the build folder, and keeps the designer's prerender list", () => {
    const text = reactRouterWrapperConfig("inspa-user.react-router.config.ts", "/s/abc/app/");
    expect(text).toContain('import user from "./inspa-user.react-router.config.ts";');
    expect(text).toContain("ssr: false");
    expect(text).toContain('basename: "/s/abc/app/"');
    expect(text).toContain('buildDirectory: "build"');
    expect(text).toContain("prerender: config.prerender ? config.prerender : true");
    expect(reactRouterWrapperConfig(null, "/s/abc/app/")).toContain("const user = {};");
    const vite = reactRouterViteWrapper("vite.config.ts", "/s/abc/app/");
    expect(vite).toContain('import * as user from "./vite.config.ts";');
    expect(vite).toContain('base: "/s/abc/app/"');
    expect(vite).toContain("sourcemap: false");
  });

  it("stages a copy without build output, with the configs generated and the designer's own renamed", () => {
    const root = reactRouterApp();
    const stage = stageReactRouterProject(root, "/s/abc/app/");
    dirs.push(stage);
    expect(existsSync(path.join(stage, "build"))).toBe(false);
    expect(existsSync(path.join(stage, "app", "root.tsx"))).toBe(true);
    expect(readFileSync(path.join(stage, "inspa-user.react-router.config.js"), "utf8")).toContain("buildDirectory");
    expect(readFileSync(path.join(stage, "react-router.config.js"), "utf8")).toContain("Generated by inspa");
    expect(readFileSync(path.join(stage, REACT_ROUTER_VITE_WRAPPER), "utf8")).toContain("./vite.config.ts");
    // The designer's project is untouched.
    expect(readFileSync(path.join(root, "react-router.config.js"), "utf8")).not.toContain("Generated by inspa");
    expect(git(root, "status", "--porcelain")).toBe("");
  });

  it("refuses an app with no vite.config before staging anything", () => {
    const root = reactRouterApp();
    rmSync(path.join(root, "vite.config.ts"));
    expect(() => stageReactRouterProject(root, "/s/abc/app/")).toThrow(/no vite.config/);
  });

  it("flattens the pages under the base next to the assets and drops Vite's manifest", () => {
    const work = tmp("inspa-rr-flatten-");
    const client = path.join(work, "client");
    mkdirSync(path.join(client, "shop", "s", "abc", "app", "about"), { recursive: true });
    mkdirSync(path.join(client, "assets"), { recursive: true });
    mkdirSync(path.join(client, ".vite"), { recursive: true });
    writeFileSync(path.join(client, "shop", "s", "abc", "app", "index.html"), "<html>home</html>");
    writeFileSync(path.join(client, "shop", "s", "abc", "app", "about", "index.html"), "<html>about</html>");
    writeFileSync(path.join(client, "assets", "a.js"), "1");
    writeFileSync(path.join(client, "favicon.ico"), "ico");
    // A public file under the base's first segment (public/shop/logo.png) is the app's, not the base's.
    writeFileSync(path.join(client, "shop", "logo.png"), "png");
    writeFileSync(path.join(client, ".vite", "manifest.json"), "{}");
    const out = path.join(work, "out");
    flattenReactRouterClient(client, "/shop/s/abc/app/", out);
    const list = execFileSync("find", [".", "-type", "f"], { cwd: out, encoding: "utf8" }).trim().split("\n").sort();
    expect(list).toEqual(["./about/index.html", "./assets/a.js", "./favicon.ico", "./index.html", "./shop/logo.png"]);
  });

  it("keeps Vite's assets when the repo is called assets", () => {
    const work = tmp("inspa-rr-flatten-");
    const client = path.join(work, "client");
    mkdirSync(path.join(client, "assets", "s", "abc", "app"), { recursive: true });
    writeFileSync(path.join(client, "assets", "s", "abc", "app", "index.html"), "<html>home</html>");
    writeFileSync(path.join(client, "assets", "entry.js"), "1");
    const out = path.join(work, "out");
    flattenReactRouterClient(client, "/assets/s/abc/app/", out);
    const list = execFileSync("find", [".", "-type", "f"], { cwd: out, encoding: "utf8" }).trim().split("\n").sort();
    expect(list).toEqual(["./assets/entry.js", "./index.html"]);
  });

  it("refuses a build that prerendered no page for /", () => {
    const work = tmp("inspa-rr-flatten-");
    mkdirSync(path.join(work, "client", "assets"), { recursive: true });
    expect(() => flattenReactRouterClient(path.join(work, "client"), "/s/abc/app/", path.join(work, "out"))).toThrow(/no page for \//);
  });
});

describe("buildSnapshot for a React Router app", () => {
  it("builds under the snapshot's own path, boots every page and opens each route's folder", async () => {
    const root = reactRouterApp();
    const r = await buildSnapshot({ root, siteUrl, frames, id: "rrsnap1", env: new Map() });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const show = (f: string) => String(r.files.find((x) => x.path === f)!.data);
    const config = JSON.parse(show("app/config.json")) as Record<string, unknown>;
    expect(config).toMatchObject({ ssr: false, prerender: true, basename: "/shop/s/rrsnap1/app/", buildDirectory: "build", appDirectory: "app" });
    expect(config.viteWrapper).toContain('base: "/shop/s/rrsnap1/app/"');
    expect(r.kind).toBe("react-router");
    expect(r.pages.map((p) => p.src)).toEqual(["app/", "app/about/?state=sample"]);
    for (const page of ["app/index.html", "app/about/index.html"]) {
      const html = show(page);
      expect(html).toContain("data-inspa-snapshot");
      expect(html).not.toContain("document.head.prepend(b)");
    }
    expect(show("app/about/index.html")).toContain('new URL("../",location.href)');
    const files = r.files.map((f) => f.path);
    expect(files).toContain("app/about.data");
    expect(files).toContain("app/assets/entry.js");
    expect(files.some((f) => f.includes(".vite/") || f.endsWith(".map") || f.includes("old.js"))).toBe(false);
    expect(show("app/assets/entry.js")).not.toContain("sourceMappingURL");
    // Nothing was built in, or written to, the designer's folder.
    expect(git(root, "status", "--porcelain")).toBe("");
    expect(existsSync(path.join(root, "dist"))).toBe(false);
  });

  it("builds an app with no react-router.config of its own", async () => {
    const root = reactRouterApp(null);
    const r = await buildSnapshot({ root, siteUrl, frames, id: "rrsnap2", env: new Map() });
    if (!r.ok) throw new Error(r.message);
    const config = JSON.parse(String(r.files.find((f) => f.path === "app/config.json")!.data)) as Record<string, unknown>;
    expect(config).toMatchObject({ ssr: false, prerender: true, basename: "/shop/s/rrsnap2/app/" });
  });

  it("refuses a frame on a route the build has no page for", async () => {
    const root = reactRouterApp();
    const r = buildSnapshot({
      root,
      siteUrl,
      frames: [{ name: "Invoice", route: "/invoices/3" }],
      env: new Map(),
    });
    await expect(r).rejects.toThrow(SnapshotRefusedError);
  });

  it("opens a react-router frame at its route's folder", () => {
    expect(frameSrc({ name: "About", route: "/about" }, "react-router", "about/index.html")).toBe("app/about/");
    expect(frameSrc({ name: "Home", route: "/", search: "?state=empty" }, "react-router", "index.html")).toBe("app/?state=empty");
  });
});
