import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import withInspa, { JSX_TEST, LOADER_PATH, PHASE_DEVELOPMENT_SERVER, PREVIEW_BUILD_ENV, mergeTurboRules, readsTurbopackKey, type NextConfig } from "../src/index.js";

type Rule = { test?: RegExp; enforce?: string; exclude?: RegExp; use?: { loader: string; options?: object }[] };

function runWebpack(config: NextConfig, dev: boolean) {
  const webpackConfig: { module: { rules: unknown[] }; [k: string]: unknown } = { module: { rules: [] } };
  const out = config.webpack ? config.webpack(webpackConfig, { dev }) : webpackConfig;
  return out as { module: { rules: Rule[] }; [k: string]: unknown };
}

describe("withInspa", () => {
  it("adds a pre-loader rule for project .jsx/.tsx in dev", () => {
    const config = withInspa({ reactStrictMode: true }, { dev: true });
    expect(config.reactStrictMode).toBe(true);
    const rules = runWebpack(config, true).module.rules;
    expect(rules).toHaveLength(1);
    const rule = rules[0]!;
    expect(rule.enforce).toBe("pre");
    expect(rule.test).toBe(JSX_TEST);
    expect(rule.test!.test("app/page.tsx")).toBe(true);
    expect(rule.test!.test("app/Card.jsx")).toBe(true);
    expect(rule.test!.test("lib/util.ts")).toBe(false);
    expect(rule.test!.test("pages/_app.js")).toBe(true);
    expect(rule.test!.test("src/pages/index.mjs")).toBe(true);
    expect(rule.test!.test("next.config.cjs")).toBe(false);
    expect(rule.exclude!.test("/shop/node_modules/react/index.js")).toBe(true);
    expect(rule.exclude!.test("/shop/node_modules/x/a.tsx")).toBe(true);
    expect(rule.exclude!.test("/shop/app/page.tsx")).toBe(false);
    expect(rule.use![0]!.loader).toBe(LOADER_PATH);
  });

  it("does not add the webpack rule when webpack itself is not in dev mode", () => {
    const config = withInspa({}, { dev: true });
    expect(runWebpack(config, false).module.rules).toHaveLength(0);
  });

  it("keeps the user's own webpack function", () => {
    const config = withInspa(
      {
        webpack(cfg, ctx) {
          (cfg.module!.rules as unknown[]).push({ test: /\.svg$/, use: ["@svgr/webpack"] });
          cfg.userRan = ctx.dev;
          return cfg;
        },
      },
      { dev: true },
    );
    const out = runWebpack(config, true);
    expect(out.userRan).toBe(true);
    expect(out.module.rules).toHaveLength(2);
    expect(out.module.rules[0]!.test!.source).toBe("\\.svg$");
    expect(out.module.rules[1]!.enforce).toBe("pre");
  });

  it("adds Turbopack rules and merges existing ones", () => {
    const config = withInspa(
      {
        turbopack: {
          resolveAlias: { underscore: "lodash" },
          rules: { "*.svg": { loaders: ["@svgr/webpack"], as: "*.js" }, "*.tsx": { loaders: ["my-loader"] } },
        },
      },
      { dev: true, stampComposites: false },
    );
    const t = config.turbopack!;
    expect(t.resolveAlias).toEqual({ underscore: "lodash" });
    expect(t.rules!["*.svg"]).toEqual({ loaders: ["@svgr/webpack"], as: "*.js" });
    expect(t.rules!["*.tsx"]).toEqual({ loaders: ["my-loader", { loader: LOADER_PATH, options: { stampComposites: false } }] });
    expect(t.rules!["*.jsx"]).toEqual({ loaders: [{ loader: LOADER_PATH, options: { stampComposites: false } }] });
    expect(t.rules!["*.js"]).toEqual({ loaders: [{ loader: LOADER_PATH, options: { stampComposites: false } }] });
    expect(t.rules!["*.mjs"]).toEqual({ loaders: [{ loader: LOADER_PATH, options: { stampComposites: false } }] });
  });

  it("sets `as` only where Turbopack needs it: new *.tsx/*.jsx rules before Next 15.3, never from 15.3 (file.tsx.tsx) and never on *.js/*.mjs (file.js.js)", () => {
    const viaOldKey = withInspa({ experimental: { turbo: { rules: {} } } }, { dev: true, nextVersion: "16.0.1" }).experimental!.turbo!.rules!;
    for (const rules of [withInspa({}, { dev: true, nextVersion: "15.5.29" }).turbopack!.rules!, mergeTurboRules(undefined), viaOldKey]) {
      for (const glob of ["*.tsx", "*.jsx", "*.js", "*.mjs"]) {
        expect(rules[glob]).toBeDefined();
        expect(rules[glob]).not.toHaveProperty("as");
      }
    }
    const old = withInspa({ experimental: { turbo: { rules: {} } } }, { dev: true, nextVersion: "14.2.35" }).experimental!.turbo!.rules!;
    for (const rules of [old, mergeTurboRules(undefined, {}, true)]) {
      expect(rules["*.tsx"]).toHaveProperty("as", "*.tsx");
      expect(rules["*.jsx"]).toHaveProperty("as", "*.jsx");
      expect(rules["*.js"]).not.toHaveProperty("as");
      expect(rules["*.mjs"]).not.toHaveProperty("as");
    }
  });

  it("merges into experimental.turbo only when the config already uses it (Next < 15.3)", () => {
    const old = withInspa({ experimental: { turbo: { rules: { "*.md": ["md-loader"] } }, ppr: true } }, { dev: true });
    expect(old.experimental!.ppr).toBe(true);
    expect(Object.keys(old.experimental!.turbo!.rules!).sort()).toEqual(["*.js", "*.jsx", "*.md", "*.mjs", "*.tsx"]);
    expect(withInspa({}, { dev: true }).experimental).toBeUndefined();
  });

  it("leaves conditional/unknown rule shapes alone and appends to plain loader arrays", () => {
    const conditional = [{ condition: "browser", loaders: ["x"] }];
    const rules = mergeTurboRules({ "*.tsx": conditional, "*.jsx": ["a-loader"], "*.js": { loaders: ["js-loader"], as: "*.js" }, "*.mjs": conditional });
    expect(rules["*.tsx"]).toBe(conditional);
    expect(rules["*.mjs"]).toBe(conditional);
    expect(rules["*.js"]).toEqual({ loaders: ["js-loader", { loader: LOADER_PATH, options: {} }], as: "*.js" });
    expect(rules["*.jsx"]).toEqual(["a-loader", { loader: LOADER_PATH, options: {} }]);
  });

  it("knows which Next versions read the top-level turbopack key (15.3 and later)", () => {
    for (const version of ["15.3.0", "15.5.29", "16.0.1", "17.0.0-canary.1"]) expect(readsTurbopackKey(version), version).toBe(true);
    for (const version of ["13.5.6", "14.2.35", "15.0.0", "15.2.4"]) expect(readsTurbopackKey(version), version).toBe(false);
    // Unknown counts as current.
    expect(readsTurbopackKey(undefined)).toBe(true);
    expect(readsTurbopackKey("workspace")).toBe(true);
  });

  it("does not write the turbopack key for a Next that would reject it (#1613)", () => {
    const prev = process.env.TURBOPACK;
    delete process.env.TURBOPACK;
    try {
      // Next 14 with webpack: neither Turbopack key, so no "Unrecognized key(s)" warning and no "Experiments: turbo" line.
      const webpackOnly = withInspa({ reactStrictMode: true }, { dev: true, nextVersion: "14.2.35" });
      expect(webpackOnly).not.toHaveProperty("turbopack");
      expect(webpackOnly).not.toHaveProperty("experimental");
      expect(runWebpack(webpackOnly, true).module.rules).toHaveLength(1);

      // Next 14 under Turbopack (`next dev --turbo` sets TURBOPACK): the rules go where that version reads them.
      process.env.TURBOPACK = "1";
      const turbo = withInspa({ experimental: { typedRoutes: true } }, { dev: true, nextVersion: "14.2.35" });
      expect(turbo).not.toHaveProperty("turbopack");
      expect(turbo.experimental!.typedRoutes).toBe(true);
      expect(turbo.experimental!.turbo!.rules!["*.tsx"]).toEqual({ loaders: [{ loader: LOADER_PATH, options: {} }], as: "*.tsx" });

      // Next 15.3+: `turbopack` only, even under Turbopack.
      const modern = withInspa({}, { dev: true, nextVersion: "15.5.29" });
      expect(modern.turbopack!.rules!["*.tsx"]).toBeDefined();
      expect(modern).not.toHaveProperty("experimental");
    } finally {
      if (prev === undefined) delete process.env.TURBOPACK;
      else process.env.TURBOPACK = prev;
    }
  });

  it("still merges into a Turbopack key the user's own config already has, whatever the version", () => {
    const old = withInspa({ turbopack: { rules: { "*.svg": ["@svgr/webpack"] } } }, { dev: true, nextVersion: "14.2.35" });
    expect(old.turbopack!.rules!["*.svg"]).toEqual(["@svgr/webpack"]);
    expect(old.turbopack!.rules!["*.tsx"]).toBeDefined();
    const modern = withInspa({ experimental: { turbo: { rules: {} } } }, { dev: true, nextVersion: "16.0.1" });
    expect(modern.experimental!.turbo!.rules!["*.tsx"]).toBeDefined();
    expect(modern.turbopack!.rules!["*.tsx"]).toBeDefined();
  });

  it("adds only the preview flag (\"0\") in production", () => {
    const user = { reactStrictMode: true, turbopack: { rules: {} } };
    const out = withInspa(user, { dev: false, preview: false });
    expect(out).toEqual({ ...user, env: { [PREVIEW_BUILD_ENV]: "0" } });
    expect(out.webpack).toBeUndefined();
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      const config = withInspa({ reactStrictMode: true });
      expect(config.webpack).toBeUndefined();
      expect(config.turbopack).toBeUndefined();
      expect(config.env).toEqual({ [PREVIEW_BUILD_ENV]: "0" });
    } finally {
      process.env.NODE_ENV = prev;
    }
  });

  it("defaults to dev when NODE_ENV is not production", () => {
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = "development";
    try {
      expect(runWebpack(withInspa(), true).module.rules).toHaveLength(1);
    } finally {
      process.env.NODE_ENV = prev;
    }
  });

  it("wraps function configs and decides by Next's phase", async () => {
    const wrapped = withInspa(async (phase) => ({ env: { PHASE: phase } }));
    const dev = await wrapped(PHASE_DEVELOPMENT_SERVER, { defaultConfig: {} });
    expect(dev.env).toEqual({ PHASE: PHASE_DEVELOPMENT_SERVER, INSPA_ROOT: process.cwd().replace(/\\/g, "/") });
    expect(runWebpack(dev, true).module.rules).toHaveLength(1);
    const prod = await wrapped("phase-production-build", { defaultConfig: {} });
    expect(prod.webpack).toBeUndefined();
    expect(prod.turbopack).toBeUndefined();
    expect(prod.env).toEqual({ PHASE: "phase-production-build", [PREVIEW_BUILD_ENV]: "0" });
  });

  it("publishes the project root to client code as INSPA_ROOT in dev only (read by @inspa/next/client)", () => {
    expect(withInspa({ env: { A: "1" } }, { dev: true, root: "/projects/shop" }).env).toEqual({ A: "1", INSPA_ROOT: "/projects/shop" });
    expect(withInspa({}, { dev: false, preview: false }).env).toEqual({ [PREVIEW_BUILD_ENV]: "0" });
    expect(withInspa({}, { dev: false, preview: true, root: "/projects/shop" }).env).toEqual({ [PREVIEW_BUILD_ENV]: "1" });
  });
});

describe("withInspa preview mode (opt-in only, https://inspa.app/docs/no-project-hosting.html)", () => {
  const HOST_VARS = ["VERCEL", "VERCEL_ENV", "NETLIFY", "CONTEXT", "RENDER", "IS_PULL_REQUEST", "INSPA_PREVIEW", "INSPA_PREVIEW_LOGGED", "NEXT_PHASE"];
  const saved: Record<string, string | undefined> = {};
  let logs: string[] = [];
  let restoreLog: () => void = () => {};
  beforeEach(() => {
    for (const k of HOST_VARS) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
    logs = [];
    const spy = vi.spyOn(console, "log").mockImplementation((m: unknown) => void logs.push(String(m)));
    restoreLog = () => spy.mockRestore();
  });
  afterEach(() => {
    for (const k of HOST_VARS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    vi.unstubAllEnvs();
    restoreLog();
  });

  const hosts: [string, Record<string, string>, boolean][] = [
    // Inspa does not host whole apps (https://inspa.app/docs/no-project-hosting.html): a host's preview build is not preview mode.
    ["Vercel preview", { VERCEL: "1", VERCEL_ENV: "preview" }, false],
    ["Netlify deploy-preview", { NETLIFY: "true", CONTEXT: "deploy-preview" }, false],
    ["Netlify branch-deploy", { NETLIFY: "true", CONTEXT: "branch-deploy" }, false],
    ["Render pull request", { RENDER: "true", IS_PULL_REQUEST: "true" }, false],
    ["INSPA_PREVIEW=1", { INSPA_PREVIEW: "1" }, true],
    ["Vercel production with INSPA_PREVIEW=1", { VERCEL: "1", VERCEL_ENV: "production", INSPA_PREVIEW: "1" }, true],
  ];
  for (const [name, env, preview] of hosts) {
    it(`${name}: the production build is ${preview ? "stamped and loads the overlay" : "left alone"}`, async () => {
      Object.assign(process.env, env);
      const wrapped = withInspa(async () => ({}));
      const config = await wrapped("phase-production-build", { defaultConfig: {} });
      expect(config.env?.[PREVIEW_BUILD_ENV]).toBe(preview ? "1" : "0");
      expect(config.env?.INSPA_ROOT).toBeUndefined(); // never the absolute path in a deployable build
      expect(runWebpack(config, false).module.rules).toHaveLength(preview ? 1 : 0);
      expect(config.turbopack?.rules?.["*.tsx"] !== undefined).toBe(preview);
      // Loading the config prints nothing; the build itself does (Next asks for the build id once per `next build`).
      expect(logs).toHaveLength(0);
      await config.generateBuildId?.();
      expect(logs.filter((l) => l.includes("[inspa] Preview mode on"))).toHaveLength(preview ? 1 : 0);
    });
  }

  it("preview: false wins over INSPA_PREVIEW=1; preview: true turns it on", () => {
    process.env.INSPA_PREVIEW = "1";
    expect(withInspa({}, { dev: false, preview: false }).env).toEqual({ [PREVIEW_BUILD_ENV]: "0" });
    delete process.env.INSPA_PREVIEW;
    expect(withInspa({}, { dev: false, preview: true }).env).toEqual({ [PREVIEW_BUILD_ENV]: "1" });
  });

  // Only `next build` asks a loaded config for the build id: in its main process before any worker starts
  // (next/dist/build/index.js), and a Turbopack build once more in its worker (serializeNextConfig in
  // next/dist/build/swc/index.js). `next start`, a custom server and the other workers load the config and never call it.
  const nextBuild = async (config: NextConfig) => (config.generateBuildId ? await config.generateBuildId() : null);

  for (const [kind, load] of [
    [
      "a config object (the usual `withInspa(nextConfig)`, which is not told the phase)",
      async (c: NextConfig, _phase: string) => {
        vi.stubEnv("NODE_ENV", "production"); // what `next build` and `next start` set before loading the config
        return withInspa(c);
      },
    ],
    ["a config function", (c: NextConfig, phase: string) => withInspa(async () => c)(phase, { defaultConfig: {} })],
  ] as const) {
    it(`${kind}: the line is printed once per build and never when the config is only loaded`, async () => {
      process.env.INSPA_PREVIEW = "1";
      // `next start` (and every restart of it), with INSPA_PREVIEW still set at run time.
      for (let i = 0; i < 3; i++) await load({}, "phase-production-server");
      expect(logs).toHaveLength(0);
      // `next build`: the main process and each worker load the config; only the main one generates the id.
      const main = await load({}, "phase-production-build");
      expect(logs).toHaveLength(0);
      expect(await nextBuild(main)).toBeNull(); // Next's default: it makes the id itself
      expect(logs).toHaveLength(1);
      // The workers start afterwards and inherit the environment; Turbopack's asks for the id again.
      for (let i = 0; i < 4; i++) await load({}, "phase-production-build");
      expect(await nextBuild(await load({}, "phase-production-build"))).toBeNull();
      expect(logs).toHaveLength(1);
      expect(logs[0]).toContain("[inspa] Preview mode on: INSPA_PREVIEW=1");
    });

    it(`${kind}: the app's own generateBuildId still decides the build id`, async () => {
      process.env.INSPA_PREVIEW = "1";
      const config = await load({ generateBuildId: async () => "release-42" }, "phase-production-build");
      expect(await nextBuild(config)).toBe("release-42");
      expect(logs).toHaveLength(1);
    });

    it(`${kind}: a build that is not a preview leaves generateBuildId alone and prints nothing`, async () => {
      Object.assign(process.env, { VERCEL: "1", VERCEL_ENV: "preview" }); // a host's preview is not preview mode
      const own = () => "release-42";
      const config = await load({ generateBuildId: own }, "phase-production-build");
      expect(config.generateBuildId).toBe(own);
      expect((await load({}, "phase-production-build")).generateBuildId).toBeUndefined();
      await nextBuild(config);
      expect(logs).toHaveLength(0);
    });
  }

  it("`next dev` never prints it, with INSPA_PREVIEW=1 or preview: true", async () => {
    process.env.INSPA_PREVIEW = "1";
    const fromObject = withInspa({}, { dev: true, preview: true });
    const fromFunction = await withInspa(async () => ({}), { preview: true })("phase-development-server", { defaultConfig: {} });
    expect(fromObject.generateBuildId).toBeUndefined();
    expect(fromFunction.generateBuildId).toBeUndefined();
    expect(logs).toHaveLength(0);
  });

  it("dev is unchanged by a preview host", () => {
    Object.assign(process.env, { VERCEL: "1", VERCEL_ENV: "preview" });
    const config = withInspa({}, { dev: true, root: "/projects/shop" });
    expect(config.env).toEqual({ INSPA_ROOT: "/projects/shop" });
    expect(logs).toHaveLength(0);
  });
});
