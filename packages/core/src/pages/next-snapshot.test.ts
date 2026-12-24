/**
 * #445 FR-17 "Snapshot" for Next apps, end to end through {@link buildSnapshot}: a Next app is detected, exported
 * with its basePath pinned to the snapshot's own `s/<id>/app`, every exported page gets the boot script (no `<base>`
 * pin), and each frame opens its route's folder. `next` isn't a workspace dependency, so the project carries a
 * stand-in `next` whose `build` loads `next.config.mjs` the way Next does and exports two pages plus the config it
 * resolved.
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildSnapshot, type SnapshotFrame } from "./snapshot.js";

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

const FAKE_NEXT_BIN = `
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
if (process.argv[2] !== "build") process.exit(2);
const mod = await import(pathToFileURL(path.join(process.cwd(), "next.config.mjs")).href);
const c = typeof mod.default === "function" ? await mod.default("phase-production-build", { defaultConfig: {} }) : mod.default;
const page = (t) => '<!DOCTYPE html><html><head><script src="' + c.assetPrefix + '/_next/static/app.js"></script></head><body>' + t + '</body></html>';
mkdirSync("out/about", { recursive: true });
mkdirSync("out/_next/static", { recursive: true });
writeFileSync("out/index.html", page("home"));
writeFileSync("out/about/index.html", page("about"));
writeFileSync("out/_next/static/app.js", "console.log(" + JSON.stringify(c.env ?? {}) + ")");
writeFileSync("out/config.json", JSON.stringify(c));
`;

function nextApp(config = 'export default { reactStrictMode: true, distDir: "build" };\n'): string {
  const root = mkdtempSync(path.join(tmpdir(), "inspa-next-snap-"));
  dirs.push(root);
  const pkgDir = path.join(root, "node_modules", "next");
  mkdirSync(pkgDir, { recursive: true });
  writeFileSync(path.join(pkgDir, "package.json"), JSON.stringify({ name: "next", version: "0.0.0-test", type: "module", bin: { next: "bin.mjs" } }));
  writeFileSync(path.join(pkgDir, "bin.mjs"), FAKE_NEXT_BIN);
  writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "app", private: true, dependencies: { next: "*" } }));
  // A distDir the export must not follow (with output: "export" it would move the export out of out/).
  writeFileSync(path.join(root, "next.config.mjs"), config);
  // A root index.html too: it must not turn the Next app into an HTML/CSS project.
  writeFileSync(path.join(root, "index.html"), "<!doctype html><html><body>not the app</body></html>\n");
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

describe("buildSnapshot for a Next app", () => {
  it("exports under the snapshot's own path, boots every page and opens each route's folder", async () => {
    const root = nextApp();
    const r = await buildSnapshot({ root, siteUrl, frames, id: "nextsnap1" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const show = (f: string) => String(r.files.find((x) => x.path === f)!.data);
    const config = JSON.parse(show("app/config.json")) as Record<string, unknown>;
    expect(config).toMatchObject({ output: "export", basePath: "/shop/s/nextsnap1/app", assetPrefix: "/shop/s/nextsnap1/app", reactStrictMode: true });
    expect(config.distDir).toBeUndefined();
    expect(r.kind).toBe("next");
    expect(r.pages.map((p) => p.src)).toEqual(["app/", "app/about/?state=sample"]);
    for (const page of ["app/index.html", "app/about/index.html"]) {
      const html = show(page);
      expect(html).toContain("data-inspa-snapshot");
      // No <base> pin: the export's URLs are absolute under its basePath.
      expect(html).not.toContain("document.head.prepend(b)");
    }
    expect(show("app/about/index.html")).toContain('new URL("../",location.href)');
    // The project's own index.html isn't the app.
    expect(show("app/index.html")).not.toContain("not the app");
  });

  it("blocks a value the config's env puts in the bundle, whatever its name", async () => {
    // Next inlines config.env into the client bundle; a server-only name (no NEXT_PUBLIC_) still ships.
    const value = `srv${randomBytes(12).toString("hex")}`;
    const root = nextApp(`export default { env: { SERVER_TOKEN: ${JSON.stringify(value)}, MODE: "prod" } };\n`);
    const r = await buildSnapshot({ root, siteUrl, frames, env: new Map() });
    expect(r.ok).toBe(false);
    if (r.ok) throw new Error("expected a scan block");
    expect(r.findings.map((f) => f.file)).toContain("app/_next/static/app.js");
    // Every hit is the token; a short value ("prod") identifies nothing and is not searched for.
    expect(r.findings.every((f) => f.what === "built env value SERVER_TOKEN (next.config env)")).toBe(true);
    expect(r.message).toContain("SERVER_TOKEN (next.config env)");
    expect(r.message).not.toContain(value);
  });

  it("refuses a frame on a route the export has no page for", async () => {
    const root = nextApp();
    await expect(buildSnapshot({ root, siteUrl, frames: [{ name: "Invoice", route: "/invoices/42" }] })).rejects.toThrow(/no page for \/invoices\/42/);
  });
});
