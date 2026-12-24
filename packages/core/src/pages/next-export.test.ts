/**
 * #445 FR-17 "Snapshot" for Next apps: the export is pinned to the snapshot's sub-path by a generated wrapper config
 * on a staged copy, never by editing the designer's next.config. `next` isn't a workspace dependency, so these tests
 * install a stand-in `next` package in the temp project whose `build` loads `next.config.mjs` the way Next does
 * (default export, called with `(phase, ctx)`) and writes what it resolved, plus the env it ran with, to `out/`.
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SnapshotBuildError } from "./build.js";
import { buildNextApp, isNextApp, nextBasePath, nextExportOverrides, nextWrapperConfig, stageNextProject } from "./next-export.js";

const token = (label: string) => `${label}-${randomBytes(6).toString("hex")}`;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const FAKE_NEXT_BIN = `
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
if (process.argv[2] !== "build") process.exit(2);
const mod = await import(pathToFileURL(path.join(process.cwd(), "next.config.mjs")).href);
const c = typeof mod.default === "function" ? await mod.default("phase-production-build", { defaultConfig: {} }) : mod.default;
if (c.fail) { console.error("fake next: build failed on purpose"); process.exit(1); }
mkdirSync("out/about", { recursive: true });
writeFileSync("out/index.html", "<html><body>home</body></html>");
writeFileSync("out/about/index.html", "<html><body>about</body></html>");
writeFileSync("out/config.json", JSON.stringify({ config: c, env: Object.keys(process.env), cwd: process.cwd(), files: readdirSync(".") }));
`;

function nextProject(config: { name: string; text: string } | null, extra: Record<string, string> = {}): string {
  const root = mkdtempSync(path.join(tmpdir(), "inspa-nextapp-"));
  dirs.push(root);
  const pkgDir = path.join(root, "node_modules", "next");
  mkdirSync(pkgDir, { recursive: true });
  writeFileSync(
    path.join(pkgDir, "package.json"),
    JSON.stringify({
      name: "next",
      version: "0.0.0-test",
      type: "module",
      bin: { next: "bin.mjs" },
    }),
  );
  writeFileSync(path.join(pkgDir, "bin.mjs"), FAKE_NEXT_BIN);
  writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "app", private: true, dependencies: { next: "*" } }));
  if (config) writeFileSync(path.join(root, config.name), config.text);
  for (const [f, text] of Object.entries(extra)) {
    mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    writeFileSync(path.join(root, f), text);
  }
  return root;
}

async function exportOf(root: string, basePath = "/repo/s/abc/app") {
  const outDir = path.join(mkdtempSync(path.join(tmpdir(), "inspa-nextout-")), "out");
  dirs.push(path.dirname(outDir));
  await buildNextApp({ root, outDir, basePath });
  return {
    outDir,
    ...(JSON.parse(readFileSync(path.join(outDir, "config.json"), "utf8")) as {
      config: Record<string, unknown>;
      env: string[];
      cwd: string;
      files: string[];
    }),
  };
}

describe("nextBasePath", () => {
  it("is the snapshot's app folder on the site, without a trailing slash", () => {
    expect(nextBasePath("https://octo.github.io/shop/", "abc123")).toBe("/shop/s/abc123/app");
    expect(nextBasePath("https://octo.github.io/shop", "abc123")).toBe("/shop/s/abc123/app");
    expect(nextBasePath("https://octo.github.io/", "abc123")).toBe("/s/abc123/app");
    expect(nextBasePath("https://design.example.com/", "abc123")).toBe("/s/abc123/app");
  });

  it("refuses a basePath Next wouldn't take", () => {
    expect(() => nextExportOverrides("/x/")).toThrow(SnapshotBuildError);
    expect(() => nextExportOverrides("x")).toThrow(SnapshotBuildError);
    expect(nextExportOverrides("/x/s/1/app")).toMatchObject({
      output: "export",
      basePath: "/x/s/1/app",
      assetPrefix: "/x/s/1/app",
      trailingSlash: true,
    });
  });
});

describe("isNextApp", () => {
  it("sees a next.config or a next dependency, and nothing else", () => {
    expect(isNextApp(nextProject(null))).toBe(true);
    const bare = mkdtempSync(path.join(tmpdir(), "inspa-nextapp-"));
    dirs.push(bare);
    expect(isNextApp(bare)).toBe(false);
    writeFileSync(path.join(bare, "next.config.mjs"), "export default {};");
    expect(isNextApp(bare)).toBe(true);
  });
});

describe("buildNextApp", () => {
  it("exports with the overrides on top of the designer's object config, and keeps their own settings", async () => {
    const root = nextProject({
      name: "next.config.mjs",
      text: 'export default { reactStrictMode: true, images: { domains: ["a.test"] }, rewrites: async () => [] };',
    });
    const { config, outDir } = await exportOf(root);
    expect(config).toMatchObject({
      reactStrictMode: true,
      output: "export",
      basePath: "/repo/s/abc/app",
      assetPrefix: "/repo/s/abc/app",
      trailingSlash: true,
      productionBrowserSourceMaps: false,
      images: { domains: ["a.test"], unoptimized: true },
    });
    expect(config).not.toHaveProperty("rewrites");
    expect(readdirSync(outDir).sort()).toEqual(["about", "config.json", "index.html"]);
    expect(readFileSync(path.join(outDir, "about", "index.html"), "utf8")).toContain("about");
  });

  it("resolves the function form and a CommonJS config", async () => {
    const fn = nextProject({
      name: "next.config.mjs",
      text: "export default async (phase) => ({ env: { builtIn: phase } });",
    });
    expect((await exportOf(fn)).config).toMatchObject({
      env: { builtIn: "phase-production-build" },
      output: "export",
    });
    const cjs = nextProject({
      name: "next.config.js",
      text: "module.exports = { poweredByHeader: false, output: 'standalone' };",
    });
    expect((await exportOf(cjs)).config).toMatchObject({
      poweredByHeader: false,
      output: "export",
    });
  });

  it("works with no config at all", async () => {
    expect((await exportOf(nextProject(null), "/s/abc/app")).config).toMatchObject({
      output: "export",
      basePath: "/s/abc/app",
      images: { unoptimized: true },
    });
  });

  it("never writes to the designer's project, and builds on a staged copy without .git or old output", async () => {
    const text = "export default { reactStrictMode: true };";
    const root = nextProject(
      { name: "next.config.mjs", text },
      {
        "app/page.js": "export default () => null;",
        ".git/HEAD": "ref: x",
        ".next/old": "x",
        "out/stale.html": "x",
      },
    );
    const before = readdirSync(root).sort();
    const { cwd, files, outDir } = await exportOf(root);
    expect(
      readdirSync(root)
        .filter((f) => f !== ".inspa")
        .sort(),
    ).toEqual(before);
    expect(readdirSync(path.join(root, ".inspa", "share"))).toEqual([]);
    expect(readFileSync(path.join(root, "next.config.mjs"), "utf8")).toBe(text);
    expect(cwd).not.toBe(root);
    expect(existsSync(cwd)).toBe(false);
    expect(files).toEqual(expect.arrayContaining(["app", "next.config.mjs", "inspa-user.next.config.mjs", "package.json"]));
    expect(files).not.toContain("node_modules");
    expect(files).not.toContain(".next");
    expect(existsSync(path.join(outDir, "stale.html"))).toBe(false);
  });

  it("runs with a bare env, not the designer's shell", async () => {
    const key = `INSPA_TEST_SECRET_${randomBytes(3).toString("hex").toUpperCase()}`;
    process.env[key] = token("shell");
    try {
      const { env } = await exportOf(nextProject(null));
      expect(env).not.toContain(key);
      expect(env).toContain("NODE_ENV");
      expect(env).toContain("NEXT_TELEMETRY_DISABLED");
    } finally {
      delete process.env[key];
    }
  });

  it("wraps a TypeScript next.config.ts, transpiled to CommonJS the way Next loads it", async () => {
    const text = [
      'import type { NextConfig } from "next";',
      'import path from "node:path";',
      "const nextConfig: NextConfig = { reactStrictMode: true, env: { where: path.basename(__dirname) }, rewrites: async () => [] };",
      "export default nextConfig;",
    ].join("\n");
    const root = nextProject({ name: "next.config.ts", text });
    const { config, files, cwd } = await exportOf(root);
    expect(config).toMatchObject({ reactStrictMode: true, env: { where: path.basename(cwd) }, output: "export", basePath: "/repo/s/abc/app" });
    expect(config).not.toHaveProperty("rewrites");
    expect(files).toContain("inspa-user.next.config.cjs");
    expect(files).not.toContain("next.config.ts");
    expect(readFileSync(path.join(root, "next.config.ts"), "utf8")).toBe(text);
  });

  it("keeps a default import of an ESM-only wrapper working in a CommonJS next.config.ts (what `inspa init` writes)", async () => {
    const root = nextProject(
      {
        name: "next.config.ts",
        text: 'import type { NextConfig } from "next";\nimport withWrapper from "esm-wrapper";\n\nconst nextConfig: NextConfig = { reactStrictMode: true };\n\nexport default withWrapper(nextConfig);\n',
      },
      {
        "node_modules/esm-wrapper/package.json": JSON.stringify({
          name: "esm-wrapper",
          type: "module",
          exports: { ".": { import: "./index.js", default: "./index.js" } },
        }),
        "node_modules/esm-wrapper/index.js": "export default function withWrapper(c) { return { ...c, wrapped: true }; }\n",
      },
    );
    expect((await exportOf(root)).config).toMatchObject({ reactStrictMode: true, wrapped: true, output: "export" });
  });

  it("transpiles next.config.mts, and a .ts in an ESM package, to ESM", async () => {
    const mts = nextProject({
      name: "next.config.mts",
      text: "const phaseConfig = async (phase: string): Promise<{ env: Record<string, string> }> => ({ env: { builtIn: phase, esm: String(typeof import.meta.url) } });\nexport default phaseConfig;",
    });
    const a = await exportOf(mts);
    expect(a.config).toMatchObject({ env: { builtIn: "phase-production-build", esm: "string" }, output: "export" });
    expect(a.files).toContain("inspa-user.next.config.mjs");
    const esmPkg = nextProject({ name: "next.config.ts", text: "export default { poweredByHeader: false as boolean };" });
    writeFileSync(path.join(esmPkg, "package.json"), JSON.stringify({ name: "app", private: true, type: "module", dependencies: { next: "*" } }));
    const b = await exportOf(esmPkg);
    expect(b.config).toMatchObject({ poweredByHeader: false, output: "export" });
    expect(b.files).toContain("inspa-user.next.config.mjs");
    const cts = nextProject({ name: "next.config.cts", text: "const c: { trailingSlash: boolean } = { trailingSlash: false };\nmodule.exports = c;" });
    expect((await exportOf(cts)).config).toMatchObject({ trailingSlash: true, output: "export" });
  });

  it("says so when the export fails, when Next is missing, and for a TypeScript config it can't read", async () => {
    await expect(
      exportOf(
        nextProject({
          name: "next.config.mjs",
          text: "export default { fail: true };",
        }),
      ),
    ).rejects.toThrow(/export failed[\s\S]*failed on purpose/);
    const none = mkdtempSync(path.join(tmpdir(), "inspa-nextapp-"));
    dirs.push(none);
    await expect(
      buildNextApp({
        root: none,
        outDir: path.join(none, "o"),
        basePath: "/s/a/app",
      }),
    ).rejects.toThrow(/Couldn't find Next/);
    const ts = nextProject({
      name: "next.config.ts",
      text: "export default { reactStrictMode: true ;",
    });
    expect(() => stageNextProject(ts, "/s/a/app")).toThrow(/Couldn't read next\.config\.ts[\s\S]*Fix it, then share again/);
  });

  it("generates a wrapper that names what it wraps", () => {
    expect(nextWrapperConfig("inspa-user.next.config.mjs", nextExportOverrides("/s/a/app"))).toContain('import * as user from "./inspa-user.next.config.mjs"');
    expect(nextWrapperConfig(null, nextExportOverrides("/s/a/app"))).toContain("const base = {};");
  });
});
