import { readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { detectFramework } from "../devserver.js";
import { detectProject, nodeDetectFs, portInConfig, scriptTakesPort, splitScript, type DetectFs, type DetectedProject } from "./index.js";

const FIXTURES = fileURLToPath(new URL("./test/fixtures", import.meta.url));

/** The real fs, but blind outside `root`: a fixture must not see this repo's own lockfile or node_modules. */
function rootedFs(root: string): DetectFs {
  const inside = (p: string) => p === root || p.startsWith(root + sep);
  return {
    readFile: (p) => (inside(p) ? nodeDetectFs.readFile(p) : null),
    exists: (p) => inside(p) && nodeDetectFs.exists(p),
  };
}

/** An in-memory fs: paths map to file contents; a folder exists when a file is under it. */
function memFs(files: Record<string, string>): DetectFs {
  const paths = Object.keys(files);
  return {
    readFile: (p) => files[p] ?? null,
    exists: (p) => paths.some((f) => f === p || f.startsWith(p + "/")),
  };
}

const pkgJson = (extra: Record<string, unknown> = {}) => JSON.stringify({ name: "app", ...extra });

type Expected = Omit<DetectedProject, "dir" | "configFile" | "reason"> & { configFile: string | null; reason?: RegExp };

const base = { next: null, vite: null } as const;
const npm = { packageManager: "npm", packageManagerSource: "lockfile" } as const;
const pnpm = { packageManager: "pnpm", packageManagerSource: "lockfile" } as const;
const yarn = { packageManager: "yarn", packageManagerSource: "lockfile" } as const;
const bun = { packageManager: "bun", packageManagerSource: "lockfile" } as const;

/** [fixture folder (project dir inside it, if not the folder itself), every field of the result]. */
const TABLE: Array<[string, Expected]> = [
  [
    "vite-babel-npm",
    {
      ...base,
      ...npm,
      framework: "vite",
      configFile: "vite.config.js",
      vite: { reactPlugin: "babel" },
      reactMajor: 18,
      devScript: { name: "dev", command: "vite" },
      port: 5173,
      portSource: "default",
    },
  ],
  [
    "vite-swc-pnpm",
    {
      ...base,
      ...pnpm,
      framework: "vite",
      configFile: "vite.config.mjs",
      vite: { reactPlugin: "swc" },
      reactMajor: 19,
      devScript: { name: "dev", command: "vite --host --port 4000" },
      port: 4000,
      portSource: "script",
    },
  ],
  [
    // `start` runs Vite; `serve` is `vite preview`, not a dev server. The port is server.port, not preview's.
    "vite-config-port-yarn",
    {
      ...base,
      ...yarn,
      framework: "vite",
      configFile: "vite.config.js",
      vite: { reactPlugin: "babel" },
      reactMajor: 18,
      devScript: { name: "start", command: "vite" },
      port: 5180,
      portSource: "config",
    },
  ],
  [
    // packageManager says pnpm; the stray yarn.lock loses.
    "vite-packagemanager-field",
    {
      ...base,
      framework: "vite",
      configFile: "vite.config.js",
      vite: { reactPlugin: "babel" },
      reactMajor: 18,
      packageManager: "pnpm",
      packageManagerSource: "packageManager",
      devScript: { name: "dev", command: "vite" },
      port: 5173,
      portSource: "default",
    },
  ],
  [
    "next-app-npm",
    {
      ...base,
      ...npm,
      framework: "next",
      configFile: "next.config.mjs",
      next: { router: "app", turbopack: true },
      reactMajor: 19,
      devScript: { name: "dev", command: "next dev --turbopack" },
      port: 3000,
      portSource: "default",
    },
  ],
  [
    // No next.config: the `next` dependency is enough. `start` is `next start`, so `dev` it is.
    "next-pages-yarn",
    {
      ...base,
      ...yarn,
      framework: "next",
      configFile: null,
      next: { router: "pages", turbopack: false },
      reactMajor: 18,
      devScript: { name: "dev", command: "next dev -p 3005" },
      port: 3005,
      portSource: "script",
    },
  ],
  [
    // src/app + src/pages; Next 16 runs Turbopack without a flag.
    "next-both-bun",
    {
      ...base,
      ...bun,
      framework: "next",
      configFile: "next.config.js",
      next: { router: "both", turbopack: true },
      reactMajor: 19,
      devScript: { name: "dev", command: "next dev" },
      port: 3000,
      portSource: "default",
    },
  ],
  [
    "react-router-pnpm",
    {
      ...base,
      ...pnpm,
      framework: "react-router",
      configFile: "vite.config.js",
      reactMajor: 19,
      devScript: { name: "dev", command: "react-router dev" },
      port: 5173,
      portSource: "default",
    },
  ],
  [
    "remix-vite-npm",
    {
      ...base,
      ...npm,
      framework: "remix",
      configFile: "vite.config.js",
      reactMajor: 18,
      devScript: { name: "dev", command: "remix vite:dev" },
      port: 3333,
      portSource: "config",
    },
  ],
  [
    // Classic Remix (no vite.config) serves on 3000.
    "remix-classic-yarn",
    {
      ...base,
      ...yarn,
      framework: "remix",
      configFile: null,
      reactMajor: 18,
      devScript: { name: "dev", command: "remix dev" },
      port: 3000,
      portSource: "default",
    },
  ],
  [
    "astro-react-pnpm",
    {
      ...base,
      ...pnpm,
      framework: "astro",
      configFile: "astro.config.mjs",
      reactMajor: 19,
      devScript: { name: "dev", command: "astro dev" },
      port: 4321,
      portSource: "default",
    },
  ],
  [
    "cra-env-yarn",
    {
      ...base,
      ...yarn,
      framework: "cra",
      configFile: null,
      reactMajor: 18,
      devScript: { name: "start", command: "react-scripts start" },
      port: 3100,
      portSource: "env",
    },
  ],
  [
    // PORT on the script beats PORT in .env.development.
    "cra-script-port-npm",
    {
      ...base,
      ...npm,
      framework: "cra",
      configFile: null,
      reactMajor: 17,
      devScript: { name: "start", command: "cross-env PORT=3006 react-scripts start" },
      port: 3006,
      portSource: "script",
    },
  ],
  [
    "webpack-npm",
    {
      ...base,
      ...npm,
      framework: "webpack",
      configFile: "webpack.config.js",
      reactMajor: 18,
      devScript: { name: "start", command: "webpack serve --mode development" },
      port: 9000,
      portSource: "config",
    },
  ],
  [
    // `start` is `node server.js`; `serve` runs the dev server.
    "webpack-bun",
    {
      ...base,
      ...bun,
      framework: "webpack",
      configFile: "webpack.config.js",
      reactMajor: 18,
      devScript: { name: "serve", command: "webpack-dev-server --mode development" },
      port: 8080,
      portSource: "default",
    },
  ],
  [
    // The lockfile is two folders up, at the workspace root.
    "monorepo-pnpm/apps/web",
    {
      ...base,
      ...pnpm,
      framework: "vite",
      configFile: "vite.config.js",
      vite: { reactPlugin: "babel" },
      reactMajor: 18,
      devScript: { name: "dev", command: "vite" },
      port: 5173,
      portSource: "default",
    },
  ],
  [
    // No React: the framework is still reported, reactMajor is null.
    "no-react-vue-npm",
    {
      ...base,
      ...npm,
      framework: "vite",
      configFile: "vite.config.js",
      vite: { reactPlugin: null },
      reactMajor: null,
      devScript: { name: "dev", command: "vite" },
      port: 5173,
      portSource: "default",
    },
  ],
  [
    "node-server-npm",
    { ...base, ...npm, framework: "unknown", reason: /no known framework/, configFile: null, reactMajor: null, devScript: null, port: null, portSource: null },
  ],
  [
    "no-package-json",
    {
      ...base,
      framework: "unknown",
      reason: /no package\.json/,
      configFile: null,
      reactMajor: null,
      packageManager: "npm",
      packageManagerSource: "default",
      devScript: null,
      port: null,
      portSource: null,
    },
  ],
];

describe("detectProject over the fixture trees", () => {
  it("has a table row for every fixture folder", () => {
    const folders = readdirSync(FIXTURES).sort();
    expect([...new Set(TABLE.map(([name]) => name.split("/")[0]))].sort()).toEqual(folders);
    expect(folders.length).toBeGreaterThanOrEqual(14);
  });

  it.each(TABLE)("%s", (name, expected) => {
    const root = join(FIXTURES, name.split("/")[0] ?? name);
    const dir = join(FIXTURES, name);
    const got = detectProject(dir, rootedFs(root));
    const { reason, ...fields } = expected;
    expect({ ...got, configFile: got.configFile && relative(dir, got.configFile) }).toEqual({ ...fields, dir, reason: got.reason });
    if (reason) expect(got.reason).toMatch(reason);
    else expect(got.reason).toBeNull();
  });

  it.each(TABLE)("%s: agrees with detectFramework (devserver.ts)", (name, expected) => {
    const legacy = detectFramework(join(FIXTURES, name));
    if (legacy === "next") expect(expected.framework).toBe("next");
    else if (legacy === "vite") expect(["vite", "react-router", "remix"]).toContain(expected.framework);
    else expect(["vite", "next"]).not.toContain(expected.framework);
  });
});

describe("detectProject: package manager", () => {
  const detect = (files: Record<string, string>, dir = "/repo") => {
    const r = detectProject(dir, memFs(files));
    return [r.packageManager, r.packageManagerSource];
  };

  it.each([
    ["package-lock.json", "npm"],
    ["npm-shrinkwrap.json", "npm"],
    ["pnpm-lock.yaml", "pnpm"],
    ["yarn.lock", "yarn"],
    ["bun.lock", "bun"],
    ["bun.lockb", "bun"],
  ])("%s -> %s", (lockfile, pm) => {
    expect(detect({ "/repo/package.json": pkgJson(), [`/repo/${lockfile}`]: "" })).toEqual([pm, "lockfile"]);
  });

  it.each(["npm@10.9.0", "pnpm@9.12.0+sha512.abc", "yarn@4.5.1", "bun@1.2.0"])("packageManager %s beats a lockfile", (field) => {
    const files = { "/repo/package.json": pkgJson({ packageManager: field }), "/repo/package-lock.json": "", "/repo/yarn.lock": "" };
    expect(detect(files)).toEqual([field.split("@")[0], "packageManager"]);
  });

  it("ignores a packageManager field it does not know", () => {
    expect(detect({ "/repo/package.json": pkgJson({ packageManager: "deno@2" }), "/repo/yarn.lock": "" })).toEqual(["yarn", "lockfile"]);
  });

  it("takes the nearest lockfile, and a packageManager field at the workspace root over it", () => {
    const files: Record<string, string> = {
      "/repo/package.json": pkgJson({ workspaces: ["apps/*"] }),
      "/repo/yarn.lock": "",
      "/repo/apps/web/package.json": pkgJson(),
      "/repo/apps/web/package-lock.json": "",
    };
    expect(detect(files, "/repo/apps/web")).toEqual(["npm", "lockfile"]);
    files["/repo/package.json"] = pkgJson({ workspaces: ["apps/*"], packageManager: "yarn@4.5.1" });
    expect(detect(files, "/repo/apps/web")).toEqual(["yarn", "packageManager"]);
  });

  it.each([
    ["workspaces", { "/home/repo/package.json": pkgJson({ workspaces: ["apps/*"] }) }],
    ["pnpm-workspace.yaml", { "/home/repo/pnpm-workspace.yaml": "" }],
    [".git", { "/home/repo/.git/HEAD": "" }],
  ])("stops walking up at the workspace root (%s)", (_marker, rootFiles) => {
    const files = {
      ...rootFiles,
      "/home/repo/apps/web/package.json": pkgJson(),
      "/home/pnpm-lock.yaml": "",
      "/home/package.json": pkgJson({ packageManager: "bun@1.2.0" }),
    };
    expect(detect(files, "/home/repo/apps/web")).toEqual(["npm", "default"]);
  });

  it("walks to the top of the disk when there is no workspace root", () => {
    expect(detect({ "/a/b/c/package.json": pkgJson(), "/a/yarn.lock": "" }, "/a/b/c")).toEqual(["yarn", "lockfile"]);
  });
});

describe("detectProject: dev script and port", () => {
  const detect = (pkg: Record<string, unknown>, files: Record<string, string> = {}) =>
    detectProject("/app", memFs({ "/app/package.json": pkgJson(pkg), ...Object.fromEntries(Object.entries(files).map(([k, v]) => [`/app/${k}`, v])) }));
  const vite = { devDependencies: { vite: "^6.0.0" }, dependencies: { react: "^18.3.1" } };

  it.each([
    // [scripts, chosen script name]
    [{ dev: "vite", start: "node server.js" }, "dev"],
    [{ dev: "vite build --watch", start: "vite" }, "start"],
    [{ start: "vite preview", develop: "vite dev" }, "develop"],
    [{ start: "node dist/server.js", serve: "vite serve" }, "serve"],
    [{ dev: 'concurrently "tsc -w" "vite --port 5200"' }, "dev"],
    [{ dev: "node server.js", start: "serve dist" }, "dev"],
    [{ dev: "next dev", start: "vite" }, "start"],
    [{ develop: "gatsby develop" }, "develop"],
    [{ start: "node server.js", serve: "serve -s dist" }, null],
    [{ build: "vite build" }, null],
  ])("%j -> %s", (scripts, name) => {
    expect(detect({ ...vite, scripts }).devScript?.name ?? null).toBe(name);
  });

  it.each([
    ["vite --port 3001", 3001],
    ["vite --port=3002 --host", 3002],
    ["next dev -p 3003", 3003],
    ["PORT=3004 vite", 3004],
    ['cross-env PORT="3005" vite', 3005],
    ["tsc -b && vite --port 3006", 3006],
    ['concurrently "tsc -w --port 1" "vite --port 3007"', 3007],
    ["./node_modules/.bin/vite --port 3008", 3008],
    ["PORT=3009 node server.js", 3009],
  ])("port from the script: %s -> %i", (dev, port) => {
    const r = detect({ ...vite, scripts: { dev } }, { ".env": "PORT=9999\n" });
    expect([r.port, r.portSource]).toEqual([port, "script"]);
  });

  it.each(["vite --port", "vite --port $PORT", "vite --port 99999", "vite --port 0"])("no literal port in %j: falls through to .env", (dev) => {
    const r = detect({ ...vite, scripts: { dev } }, { ".env": "PORT=4100\n" });
    expect([r.port, r.portSource]).toEqual([4100, "env"]);
  });

  it("reads PORT from the .env files in dev-mode order", () => {
    const files: Record<string, string> = { ".env": "# PORT=1\nAPI_PORT=2\nPORT=4001 # web\n", "vite.config.ts": "export default { server: { port: 4500 } }" };
    const pkg = { ...vite, scripts: { dev: "vite" } };
    expect([detect(pkg, files).port, detect(pkg, files).portSource]).toEqual([4001, "env"]);
    files[".env.development"] = "export PORT='4002'\n";
    expect(detect(pkg, files).port).toBe(4002);
    files[".env.local"] = "PORT=4003\n";
    expect(detect(pkg, files).port).toBe(4003);
    files[".env.development.local"] = 'PORT="4004"\n';
    expect(detect(pkg, files).port).toBe(4004);
  });

  it.each([
    ["vite.config.ts", "export default defineConfig({ server: { host: true, port: 4500 } })", 4500, "config"],
    ["vite.config.mts", "export default { server: {\n  proxy: { '/api': { port: 1 } },\n  port: 4501\n} }", 4501, "config"],
    ["vite.config.cjs", "module.exports = { server: { /* port: 1, */ strictPort: true, port: 4502, } }", 4502, "config"],
    ["vite.config.ts", "export default { preview: { port: 4999 } }", 5173, "default"],
    ["vite.config.ts", "export default { server: { port: Number(process.env.PORT) || 3000 } }", 5173, "default"],
    ["vite.config.ts", "const port = 4000;\nexport default { server: { port } }", 5173, "default"],
  ])("%s %j -> %i (%s)", (file, source, port, from) => {
    const r = detect({ ...vite, scripts: { dev: "vite" } }, { [file]: source });
    expect([r.port, r.portSource, r.configFile]).toEqual([port, from, `/app/${file}`]);
  });

  it("reads the port from astro.config and webpack.config", () => {
    const astro = detect(
      { dependencies: { astro: "^5.0.0" }, scripts: { dev: "astro dev" } },
      { "astro.config.ts": "export default defineConfig({ server: { port: 4400 } })" },
    );
    expect([astro.framework, astro.port, astro.portSource]).toEqual(["astro", 4400, "config"]);
    const webpack = detect(
      { devDependencies: { webpack: "^5.0.0" }, scripts: { start: "webpack serve" } },
      { "webpack.config.ts": "export default { devServer: { port: 9001 } }" },
    );
    expect([webpack.framework, webpack.port, webpack.portSource]).toEqual(["webpack", 9001, "config"]);
  });
});

describe("detectProject: framework details", () => {
  const detect = (pkg: Record<string, unknown>, files: Record<string, string> = {}) =>
    detectProject("/app", memFs({ "/app/package.json": pkgJson(pkg), ...Object.fromEntries(Object.entries(files).map(([k, v]) => [`/app/${k}`, v])) }));

  it.each([
    ["next dev --turbopack", "15.3.0", true],
    ["next dev --turbo", "^14.2.0", true],
    ["next dev", "^15.0.0", false],
    ["next dev", "^16.0.0", true],
    ["next dev --webpack", "^16.0.0", false],
    ["next dev", "latest", false],
  ])("Turbopack: %j with next %s -> %s", (dev, version, turbopack) => {
    expect(detect({ dependencies: { next: version }, scripts: { dev } }).next).toEqual({ router: null, turbopack });
  });

  it.each([
    [["app/page.tsx"], "app"],
    [["src/app/layout.tsx"], "app"],
    [["pages/index.tsx"], "pages"],
    [["src/pages/_app.tsx"], "pages"],
    [["app/page.tsx", "pages/api/hello.ts"], "both"],
    [[], null],
  ])("Next router: %j -> %s", (paths, router) => {
    const files = Object.fromEntries(paths.map((p) => [p, ""]));
    expect(detect({ dependencies: { next: "15.0.0" } }, { "next.config.mts": "", ...files }).next?.router).toBe(router);
  });

  it("Vite: the config's import decides between the React plugins when both are installed", () => {
    const both = { devDependencies: { vite: "^6", "@vitejs/plugin-react": "^4", "@vitejs/plugin-react-swc": "^3" } };
    expect(detect(both, { "vite.config.ts": 'import react from "@vitejs/plugin-react";' }).vite).toEqual({ reactPlugin: "babel" });
    expect(detect(both, { "vite.config.ts": 'import react from "@vitejs/plugin-react-swc";' }).vite).toEqual({ reactPlugin: "swc" });
    expect(detect(both, { "vite.config.ts": "export default {}" }).vite).toEqual({ reactPlugin: "swc" });
  });

  it("a vite.config wins over a next dependency, as in detectFramework", () => {
    expect(detect({ dependencies: { next: "15.0.0" } }, { "vite.config.ts": "" }).framework).toBe("vite");
  });

  it("a vite dependency without a config file is still Vite", () => {
    const r = detect({ devDependencies: { vite: "^6.0.0" } });
    expect([r.framework, r.configFile, r.port]).toEqual(["vite", null, 5173]);
  });

  it.each([
    ["^18.3.1", 18],
    ["19.0.0-rc.1", 19],
    [">=16.8.0", 16],
    ["npm:react@18.2.0", 18],
    ["latest", null],
    ["workspace:*", null],
  ])("reactMajor from the range %s -> %s", (range, major) => {
    expect(detect({ dependencies: { react: range }, devDependencies: { vite: "^6" } }).reactMajor).toBe(major);
  });

  it("reactMajor: the installed react wins over the range, also when hoisted to the workspace root", () => {
    const pkg = { dependencies: { react: "latest" }, devDependencies: { vite: "^6" } };
    expect(detect(pkg, { "node_modules/react/package.json": '{"version":"19.1.0"}' }).reactMajor).toBe(19);
    const fs = memFs({
      "/repo/package.json": pkgJson({ workspaces: ["apps/*"] }),
      "/repo/node_modules/react/package.json": '{"version":"18.3.1"}',
      "/repo/apps/web/package.json": pkgJson(pkg),
    });
    expect(detectProject("/repo/apps/web", fs).reactMajor).toBe(18);
  });
});

describe("detectProject never throws", () => {
  it.each([
    ["not JSON", "{ nope", /not a valid JSON object/],
    ["an array", "[]", /not a valid JSON object/],
    ["empty", "", /not a valid JSON object/],
    ["odd field types", '{"scripts":"x","dependencies":[1],"packageManager":7,"workspaces":null}', /no known framework/],
  ])("package.json that is %s", (_what, text, reason) => {
    const r = detectProject("/app", memFs({ "/app/package.json": text }));
    expect([r.framework, r.devScript, r.port]).toEqual(["unknown", null, null]);
    expect(r.reason).toMatch(reason);
  });

  it("an fs that throws on every call", () => {
    const boom = () => {
      throw new Error("EACCES");
    };
    const r = detectProject("/app", { readFile: boom, exists: boom });
    expect(r).toEqual({
      dir: "/app",
      framework: "unknown",
      reason: "no package.json in /app",
      configFile: null,
      next: null,
      vite: null,
      reactMajor: null,
      packageManager: "npm",
      packageManagerSource: "default",
      devScript: null,
      port: null,
      portSource: null,
    });
  });

  it("nodeDetectFs reads this repo: the CLI package itself is not an app", () => {
    const cli = fileURLToPath(new URL("../..", import.meta.url));
    const r = detectProject(cli, nodeDetectFs);
    // npm installs this repo, and the root package.json says so in `packageManager` (#8).
    expect([r.framework, r.packageManager, r.packageManagerSource]).toEqual(["unknown", "npm", "packageManager"]);
    expect(nodeDetectFs.readFile(join(cli, "nope.json"))).toBeNull();
  });
});

describe("helpers", () => {
  it("splitScript", () => {
    expect(splitScript('cross-env A="1" vite --port 3000 && echo "done" | tee log; x & y || z')).toEqual([
      ["cross-env", "A=1", "vite", "--port", "3000"],
      ["echo", "done"],
      ["tee", "log"],
      ["x"],
      ["y"],
      ["z"],
    ]);
    // A quoted string with a space is a command of its own; one without stays an argument.
    expect(splitScript(`concurrently "vite" 'tsc -w'`)).toEqual([
      ["tsc", "-w"],
      ["concurrently", "vite"],
    ]);
  });

  it("portInConfig only reads a literal directly inside the block", () => {
    expect(portInConfig("export default { server: { port: 3000 } }", "server")).toBe(3000);
    expect(portInConfig("export default { server: { hmr: { port: 3001 } } }", "server")).toBeNull();
    expect(portInConfig("export default { server: { // port: 3000\n open: true } }", "server")).toBeNull();
    expect(portInConfig('export default { server: { origin: "http://localhost:8080", port: 3002 } }', "server")).toBe(3002);
    expect(portInConfig("module.exports = { devServer: { port: 9000 } }", "devServer")).toBe(9000);
    expect(portInConfig("export default { server: { port: 3000 } }", "devServer")).toBeNull();
  });
});

describe("dev scripts that are not called dev", () => {
  const find = (scripts: Record<string, string>, devDependencies: Record<string, string>, files: Record<string, string> = {}) => {
    const { framework, devScript } = detectProject("/app", memFs({ "/app/package.json": pkgJson({ scripts, devDependencies }), ...files }));
    return [framework, devScript?.name];
  };

  it("a webpack app that has vite for its tests, whose dev server is `start:dev`", () => {
    const scripts = { start: "sirv dist", "start:dev": "webpack serve --config webpack.dev.js", test: "vitest run" };
    expect(find(scripts, { vite: "^6", vitest: "^4", webpack: "^5" }, { "/app/webpack.dev.js": "" })).toEqual(["webpack", "start:dev"]);
  });

  it("a script that calls the one that runs the dev server, by name or by pattern", () => {
    expect(find({ start: "npm run webapp:dev --", "webapp:dev": "vite" }, { vite: "^6" })).toEqual(["vite", "start"]);
    expect(find({ dev: 'node build.mjs && pnpm run --parallel "/^dev:/"', "dev:next": "next dev" }, { next: "^16" })).toEqual(["next", "dev"]);
    expect(find({ start: "npm run start" }, { vite: "^6" })).toEqual(["vite", undefined]);
  });
});

describe("scriptTakesPort", () => {
  it.each([
    [{ dev: "vite" }, true],
    [{ dev: "prisma generate && next dev" }, true],
    [{ dev: "node server.ts" }, true],
    [{ dev: "npm run web --", web: "vite" }, true],
    [{ dev: "npm run web", web: "vite" }, false],
    [{ dev: "yarn web", web: "vite" }, true],
    [{ dev: 'concurrently "vite" "tsc -w"' }, false],
    [{ dev: 'build && pnpm run --parallel "/^dev:/"', "dev:next": "next dev" }, false],
  ])("%j", (scripts, takes) => expect(scriptTakesPort("dev", scripts)).toBe(takes));
});
