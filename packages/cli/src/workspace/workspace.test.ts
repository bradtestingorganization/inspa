import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { findWorkspace, listApps, matchesGlob, nodeWorkspaceFs, parseJsonc, pnpmWorkspacePatterns, type WorkspaceApp, type WorkspaceFs } from "./index.js";

const FIXTURES = fileURLToPath(new URL("./test/fixtures", import.meta.url));

/** The real fs, but blind outside `root`: a fixture must not see this repo's own workspaces or lockfile. */
function rootedFs(root: string): WorkspaceFs {
  const inside = (p: string) => p === root || p.startsWith(root + sep);
  return {
    readFile: (p) => (inside(p) ? nodeWorkspaceFs.readFile(p) : null),
    exists: (p) => inside(p) && nodeWorkspaceFs.exists(p),
    listDirs: (p) => (inside(p) ? nodeWorkspaceFs.listDirs(p) : []),
  };
}

/** An in-memory fs: paths map to file contents; a folder exists when a file is under it. */
function memFs(files: Record<string, string>): WorkspaceFs {
  const paths = Object.keys(files);
  return {
    readFile: (p) => files[p] ?? null,
    exists: (p) => paths.some((f) => f === p || f.startsWith(p + "/")),
    listDirs: (p) => [...new Set(paths.filter((f) => f.startsWith(p + "/") && f.slice(p.length + 1).includes("/")).map((f) => f.slice(p.length + 1).split("/")[0] ?? ""))],
  };
}

const json = (value: unknown) => JSON.stringify(value);
const reactApp = (name: string, extra: Record<string, unknown> = {}) =>
  json({ name, scripts: { dev: "vite" }, dependencies: { react: "^19.0.0" }, devDependencies: { vite: "^6.0.0" }, ...extra });

/** Look a fixture up from `from` (a path inside it) and list its apps. */
function open(fixture: string, from = ".") {
  const root = join(FIXTURES, fixture);
  const fs = rootedFs(root);
  const workspace = findWorkspace(join(root, from), fs);
  const apps = listApps(workspace, fs);
  return { root, workspace, apps, paths: apps.map((a) => a.path), app: (path: string) => apps.find((a) => a.path === path) as WorkspaceApp };
}

describe("fixture: Turborepo + pnpm", () => {
  it("finds the root, its markers and its packages", () => {
    const { root, workspace } = open("turbo-pnpm");
    expect(workspace).toMatchObject({ root, single: false, markers: ["pnpm-workspace.yaml", "turbo.json"], tools: { turbo: true, nx: false }, packageManager: "pnpm", patterns: ["apps/*", "packages/*"], current: "." });
    expect(workspace.packages.map((p) => [p.path, p.name, p.source])).toEqual([
      [".", "acme", "root"],
      ["apps/docs", "docs", "pattern"],
      ["apps/web", "web", "pattern"],
      ["packages/eslint-config", "@acme/eslint-config", "pattern"],
      ["packages/ui", "@acme/ui", "pattern"],
    ]);
  });

  it("lists the two apps; the React library, the config package and the `turbo dev` root are left out", () => {
    const { root, apps, paths, app } = open("turbo-pnpm");
    expect(paths).toEqual(["apps/docs", "apps/web"]);
    expect(app("apps/web")).toMatchObject({
      name: "web",
      dir: join(root, "apps", "web"),
      framework: "next",
      dev: { source: "script", name: "dev", command: "next dev --turbopack -p 3001" },
      devCommand: "pnpm run dev",
      devCwd: join(root, "apps", "web"),
      current: false,
      project: { port: 3001, portSource: "script", packageManager: "pnpm" },
    });
    expect(app("apps/docs")).toMatchObject({ name: "docs", framework: "vite", dev: { source: "script", name: "dev", command: "vite" }, devCommand: "pnpm run dev" });
    expect(apps.every((a) => !a.current)).toBe(true);
  });

  it.each(["apps/web", "apps/web/src/app", "apps/web/does/not/exist"])("from %s: same root, and that app is the current one", (from) => {
    const { root, workspace, apps } = open("turbo-pnpm", from);
    expect(workspace.root).toBe(root);
    expect(workspace.current).toBe("apps/web");
    expect(apps.filter((a) => a.current).map((a) => a.path)).toEqual(["apps/web"]);
    expect(apps.map((a) => a.path)).toEqual(["apps/docs", "apps/web"]);
  });

  it("from a library or a folder outside every package: no current app", () => {
    expect(open("turbo-pnpm", "packages/ui").workspace.current).toBe("packages/ui");
    expect(open("turbo-pnpm", "packages/ui").apps.some((a) => a.current)).toBe(false);
    // The package-level turbo.json (`extends`) in apps/web did not make apps/web a root.
    expect(open("turbo-pnpm", "apps").workspace).toMatchObject({ current: ".", single: false });
  });
});

describe("fixture: Nx with project.json targets", () => {
  it("finds the projects by their project.json, without a workspaces field", () => {
    const { workspace } = open("nx-project-json", "apps/shop");
    expect(workspace).toMatchObject({ single: false, markers: ["nx.json"], tools: { turbo: false, nx: true }, packageManager: "npm", patterns: [], current: "apps/shop" });
    expect(workspace.packages.map((p) => [p.path, p.name, p.source])).toEqual([
      [".", "shop-repo", "root"],
      ["apps/admin", "admin", "project.json"],
      ["apps/api", "api", "project.json"],
      ["apps/legacy", "legacy", "project.json"],
      ["apps/shop", "shop", "project.json"],
      ["libs/ui", "ui", "project.json"],
    ]);
  });

  it("lists the projects with a dev or serve target and a known framework; React comes from the root manifest", () => {
    const { root, paths, app } = open("nx-project-json");
    // Not listed: libs/ui (no serve target), apps/api (`serve` runs Node), the root (`nx serve shop` is not an app).
    expect(paths).toEqual(["apps/admin", "apps/legacy", "apps/shop"]);
    expect(app("apps/shop")).toMatchObject({ name: "shop", framework: "vite", dev: { source: "nx-target", name: "serve", command: "@nx/vite:dev-server" }, devCommand: "npx --no-install nx run shop:serve", devCwd: root });
    expect(app("apps/admin")).toMatchObject({ name: "admin", framework: "next", dev: { source: "nx-target", name: "dev", command: "next dev -p 4300" }, devCommand: "npx --no-install nx run admin:dev", devCwd: root });
    // No config file in the project: the executor says what it is.
    expect(app("apps/legacy")).toMatchObject({ framework: "webpack", dev: { name: "serve", command: "@nx/webpack:dev-server" } });
  });
});

describe("fixture: Nx with inferred targets", () => {
  it("lists the projects a plugin in nx.json infers a dev server for", () => {
    const { root, workspace, paths, app } = open("nx-inferred", "apps/site");
    expect(workspace).toMatchObject({ root, markers: ["workspaces", "nx.json"], tools: { nx: true }, current: "apps/site" });
    // Not listed: libs/ui (a Vite config in library mode), libs/utils (no config, no React).
    expect(paths).toEqual(["apps/site", "apps/store"]);
    // project.json's name is the Nx project name; the plugin's default target for Next is `dev`.
    expect(app("apps/site")).toMatchObject({ name: "site", framework: "next", dev: { source: "nx-inferred", name: "dev", command: "@nx/next/plugin" }, devCommand: "npx --no-install nx run site:dev", devCwd: root, current: true });
    // `serveTargetName` in the plugin's options renames the target.
    expect(app("apps/store")).toMatchObject({ name: "@inferred/store", framework: "vite", dev: { source: "nx-inferred", name: "start-dev" }, devCommand: "npx --no-install nx run @inferred/store:start-dev", current: false });
  });
});

describe("fixture: yarn workspaces", () => {
  it("reads the `{ packages }` form and lists the one web app", () => {
    const { workspace, paths, app } = open("yarn-workspaces", "packages/ui");
    expect(workspace).toMatchObject({ single: false, markers: ["workspaces"], packageManager: "yarn", patterns: ["apps/*", "packages/*"], current: "packages/ui" });
    expect(workspace.packages.map((p) => p.path)).toEqual([".", "apps/mobile", "apps/server", "apps/web", "packages/ui"]);
    // Not listed: mobile (`expo start` is no dev server), server (no React), ui (no dev script), the root.
    expect(paths).toEqual(["apps/web"]);
    expect(app("apps/web")).toMatchObject({ name: "web", framework: "vite", dev: { source: "script", name: "start", command: "vite --port 5200" }, devCommand: "yarn run start", project: { port: 5200 } });
  });
});

describe("fixture: npm workspaces with nested globs", () => {
  it("finds apps two and three levels deep, and honours the negated glob", () => {
    const { workspace, paths, app } = open("npm-nested", "apps/marketing/site/src");
    expect(workspace).toMatchObject({ markers: ["workspaces"], packageManager: "npm", current: "apps/marketing/site" });
    const packagePaths = workspace.packages.map((p) => p.path);
    expect(packagePaths).toEqual([".", "apps/internal/dashboard", "apps/marketing/site", "packages/design/storybook/playground", "packages/design/tokens"]);
    expect(packagePaths).not.toContain("packages/legacy/old-app");
    expect(paths).toEqual(["apps/internal/dashboard", "apps/marketing/site", "packages/design/storybook/playground"]);
    expect(app("apps/marketing/site")).toMatchObject({ name: "@nested/site", framework: "vite", devCommand: "npm run dev", current: true });
    expect(app("apps/internal/dashboard")).toMatchObject({ framework: "cra", dev: { name: "start", command: "react-scripts start" }, devCommand: "npm run start" });
  });

  it("from a folder that only groups apps, nothing is current", () => {
    expect(open("npm-nested", "apps/marketing").workspace.current).toBe(".");
    expect(open("npm-nested", "apps/marketing").apps.some((a) => a.current)).toBe(false);
  });
});

describe("fixture: single-app repo", () => {
  it.each([".", "src/components"])("from %s: returns that one app", (from) => {
    const { root, workspace, apps } = open("single-app", from);
    expect(workspace).toMatchObject({ root, single: true, markers: [], tools: { turbo: false, nx: false }, patterns: [], current: ".", packageManager: "npm" });
    expect(workspace.packages).toEqual([{ name: "solo", dir: root, path: ".", source: "root" }]);
    expect(apps).toHaveLength(1);
    expect(apps[0]).toMatchObject({ name: "solo", dir: root, path: ".", framework: "vite", dev: { source: "script", name: "dev", command: "vite" }, devCommand: "npm run dev", devCwd: root, current: true });
  });
});

describe("findWorkspace: the root", () => {
  const apps = { "/repo/apps/web/package.json": reactApp("web"), "/repo/apps/admin/package.json": reactApp("admin") };

  it.each([
    ["npm/yarn workspaces array", { "/repo/package.json": json({ workspaces: ["apps/*"] }) }, ["workspaces"]],
    ["bun workspaces", { "/repo/package.json": json({ workspaces: ["apps/*"] }), "/repo/bun.lock": "" }, ["workspaces"]],
    ["pnpm-workspace.yaml", { "/repo/package.json": json({}), "/repo/pnpm-workspace.yaml": "packages:\n  - apps/*\n" }, ["pnpm-workspace.yaml"]],
    ["turbo.jsonc", { "/repo/package.json": json({ workspaces: ["apps/*"] }), "/repo/turbo.jsonc": "{ /* tasks */ }" }, ["workspaces", "turbo.json"]],
    ["nx.json", { "/repo/nx.json": "{}", "/repo/package.json": json({ workspaces: ["apps/*"] }) }, ["workspaces", "nx.json"]],
  ])("%s, from the root and from inside a package", (_what, rootFiles, markers) => {
    const fs = memFs({ ...rootFiles, ...apps });
    for (const [dir, current] of [["/repo", "."], ["/repo/apps/web", "apps/web"], ["/repo/apps/web/src/ui", "apps/web"]] as const) {
      const ws = findWorkspace(dir, fs);
      expect(ws).toMatchObject({ dir, root: "/repo", single: false, markers, current });
      expect(listApps(ws, fs).map((a) => [a.path, a.current])).toEqual([["apps/admin", false], ["apps/web", current === "apps/web"]]);
    }
  });

  it("pnpm-workspace.yaml replaces the package.json field, and without a list takes every package", () => {
    const files: Record<string, string> = { "/repo/package.json": json({ workspaces: ["nope/*"] }), "/repo/pnpm-workspace.yaml": "packages:\n  - 'apps/*'\n", ...apps, "/repo/tools/gen/package.json": json({ name: "gen" }) };
    expect(findWorkspace("/repo", memFs(files)).packages.map((p) => p.path)).toEqual([".", "apps/admin", "apps/web"]);
    files["/repo/pnpm-workspace.yaml"] = "catalog:\n  react: ^19.0.0\n";
    expect(findWorkspace("/repo", memFs(files))).toMatchObject({ patterns: ["**"], packages: [{ path: "." }, { path: "apps/admin" }, { path: "apps/web" }, { path: "tools/gen" }] });
  });

  it("takes the nearest marker, and does not look above the repo top (.git)", () => {
    const files = { "/home/package.json": json({ workspaces: ["*"] }), "/home/repo/.git/HEAD": "", "/home/repo/app/package.json": reactApp("app") };
    const ws = findWorkspace("/home/repo/app/src", memFs(files));
    expect(ws).toMatchObject({ root: "/home/repo/app", single: true, current: "." });
    expect(listApps(ws, memFs(files)).map((a) => a.name)).toEqual(["app"]);
  });

  it("a folder with no package.json anywhere: a single workspace with no packages and no apps", () => {
    const fs = memFs({ "/somewhere/notes.txt": "" });
    const ws = findWorkspace("/somewhere", fs);
    expect(ws).toMatchObject({ root: "/somewhere", single: true, packages: [], current: null, packageManager: "npm" });
    expect(listApps(ws, fs)).toEqual([]);
  });

  it("a workspace root that is itself an app is listed next to its packages", () => {
    const fs = memFs({ "/repo/package.json": reactApp("root-app", { workspaces: ["packages/*"] }), "/repo/vite.config.ts": "", "/repo/packages/ui/package.json": json({ name: "ui", dependencies: { react: "^19" } }) });
    expect(listApps(findWorkspace("/repo/packages/ui", fs), fs).map((a) => [a.path, a.name, a.current])).toEqual([[".", "root-app", false]]);
  });

  it("a standalone Nx app (nx.json and project.json at the root)", () => {
    const fs = memFs({
      "/repo/nx.json": json({ plugins: [{ plugin: "@nx/vite/plugin" }] }),
      "/repo/project.json": json({ name: "storefront" }),
      "/repo/package.json": json({ name: "storefront-repo", dependencies: { react: "^19.0.0" }, devDependencies: { vite: "^6.0.0" } }),
      "/repo/vite.config.ts": "export default {}",
      "/repo/pnpm-lock.yaml": "",
    });
    const ws = findWorkspace("/repo/src", fs);
    expect(ws).toMatchObject({ root: "/repo", single: false, current: "." });
    expect(listApps(ws, fs)).toMatchObject([{ name: "storefront", path: ".", framework: "vite", dev: { source: "nx-inferred", name: "serve" }, devCommand: "pnpm exec nx run storefront:serve", current: true }]);
  });
});

describe("findWorkspace: globs", () => {
  const tree = (patterns: string[], dirs: string[]) => {
    const files: Record<string, string> = { "/repo/package.json": json({ workspaces: patterns }) };
    for (const dir of dirs) files[`/repo/${dir}/package.json`] = json({ name: dir });
    return findWorkspace("/repo", memFs(files)).packages.map((p) => p.path).filter((p) => p !== ".");
  };
  const dirs = ["apps/web", "apps/admin", "apps/team/portal", "packages/ui", "packages/core/utils", "tools/app-cli", "tools/lib-x", "apps/web/node_modules/dep", "apps/.cache/x", "docs"];

  it.each([
    [["apps/*"], ["apps/admin", "apps/web"]],
    [["./apps/*/"], ["apps/admin", "apps/web"]],
    [["apps/*/*"], ["apps/team/portal"]],
    [["apps/**"], ["apps/admin", "apps/team/portal", "apps/web"]],
    [["**/ui"], ["packages/ui"]],
    [["packages/**", "docs"], ["docs", "packages/core/utils", "packages/ui"]],
    [["tools/app-*"], ["tools/app-cli"]],
    [["{apps,packages}/*"], ["apps/admin", "apps/web", "packages/ui"]],
    [["apps/*", "!apps/admin"], ["apps/web"]],
    [["**", "!**/core/**", "!tools/*"], ["apps/admin", "apps/team/portal", "apps/web", "docs", "packages/ui"]],
    [["apps/web", "apps/web", "apps/*"], ["apps/admin", "apps/web"]],
    [["../outside", "nope/*", ""], []],
  ])("%j -> %j", (patterns, expected) => {
    expect(tree(patterns, dirs)).toEqual(expected);
  });

  it("a match without a package.json is not a package", () => {
    const fs = memFs({ "/repo/package.json": json({ workspaces: ["apps/*"] }), "/repo/apps/web/package.json": reactApp("web"), "/repo/apps/assets/logo.svg": "" });
    expect(findWorkspace("/repo", fs).packages.map((p) => p.path)).toEqual([".", "apps/web"]);
  });

  it("matchesGlob", () => {
    expect(matchesGlob("apps/*", "apps/web")).toBe(true);
    expect(matchesGlob("apps/*", "apps/team/portal")).toBe(false);
    expect(matchesGlob("**/test/**", "packages/a/test/fixtures")).toBe(true);
    expect(matchesGlob("packages/**", "packages")).toBe(true);
    expect(matchesGlob("pkg-?", "pkg-a")).toBe(true);
    expect(matchesGlob("a.b", "aXb")).toBe(false);
  });
});

describe("listApps: what counts as an app", () => {
  const list = (pkg: Record<string, unknown>, extra: Record<string, string> = {}) => {
    const fs = memFs({ "/repo/package.json": json({ workspaces: ["apps/*"] }), "/repo/yarn.lock": "", "/repo/apps/a/package.json": json({ name: "a", ...pkg }), ...extra });
    return listApps(findWorkspace("/repo", fs), fs);
  };

  it.each([
    ["React and a dev script", { scripts: { dev: "vite" }, dependencies: { react: "^19" } }, true],
    ["React as a devDependency", { scripts: { dev: "vite" }, devDependencies: { react: "^19", vite: "^6" } }, true],
    ["a custom dev server (framework unknown)", { scripts: { dev: "node server.js" }, dependencies: { react: "^19" } }, true],
    ["no dev script (a library)", { scripts: { build: "tsup" }, dependencies: { react: "^19" } }, false],
    ["`start` that serves a build", { scripts: { start: "serve -s dist" }, dependencies: { react: "^19" } }, false],
    ["no React", { scripts: { dev: "vite" }, dependencies: { vue: "^3" } }, false],
    ["no scripts or dependencies at all", {}, false],
  ])("%s -> %s", (_what, pkg, listed) => {
    expect(list(pkg).map((a) => a.name)).toEqual(listed ? ["a"] : []);
  });

  it("React hoisted into the root's node_modules does not make a package a React app", () => {
    expect(list({ scripts: { dev: "vite" }, dependencies: { vue: "^3" } }, { "/repo/node_modules/react/package.json": '{"version":"19.0.0"}' })).toEqual([]);
  });

  it.each([
    ["npm", "package-lock.json", "npm run dev", "npx --no-install nx run a:serve"],
    ["pnpm", "pnpm-lock.yaml", "pnpm run dev", "pnpm exec nx run a:serve"],
    ["yarn", "yarn.lock", "yarn run dev", "yarn nx run a:serve"],
    ["bun", "bun.lock", "bun run dev", "bunx --no-install nx run a:serve"],
  ])("devCommand with %s", (_pm, lockfile, script, nx) => {
    const base = { "/repo/package.json": json({ workspaces: ["apps/*"], dependencies: { react: "^19" } }), [`/repo/${lockfile}`]: "" };
    const scripted = memFs({ ...base, "/repo/apps/a/package.json": reactApp("a") });
    expect(listApps(findWorkspace("/repo", scripted), scripted)).toMatchObject([{ devCommand: script, devCwd: "/repo/apps/a" }]);
    const target = memFs({ ...base, "/repo/nx.json": "{}", "/repo/apps/a/project.json": json({ name: "a", targets: { serve: { executor: "@nx/vite:dev-server" } } }) });
    expect(listApps(findWorkspace("/repo", target), target)).toMatchObject([{ devCommand: nx, devCwd: "/repo" }]);
  });

  it("Nx: a package.json dev script wins over a target, and targets need a known framework", () => {
    const nxRepo = (project: Record<string, string>) => {
      const fs = memFs({ "/repo/nx.json": "{}", "/repo/package.json": json({ dependencies: { react: "^19" } }), ...Object.fromEntries(Object.entries(project).map(([k, v]) => [`/repo/apps/a/${k}`, v])) });
      return listApps(findWorkspace("/repo", fs), fs).map((a) => [a.dev.source, a.dev.name, a.dev.command, a.framework]);
    };
    const serve = json({ name: "a", targets: { serve: { executor: "@nx/vite:dev-server" } } });
    expect(nxRepo({ "project.json": serve, "package.json": reactApp("a") })).toEqual([["script", "dev", "vite", "vite"]]);
    expect(nxRepo({ "project.json": json({ name: "a", targets: { serve: { command: "vite" } } }), "vite.config.ts": "" })).toEqual([["nx-target", "serve", "vite", "vite"]]);
    expect(nxRepo({ "project.json": json({ name: "a", targets: { dev: { executor: "nx:run-commands", options: { commands: [{ command: "next dev" }] } } } }), "next.config.js": "" })).toEqual([["nx-target", "dev", "next dev", "next"]]);
    expect(nxRepo({ "project.json": json({ name: "a", targets: { serve: { executor: "@nrwl/next:server" } } }) })).toEqual([["nx-target", "serve", "@nrwl/next:server", "next"]]);
    // A serve target on something that is no known framework, and a project with its own non-React dependencies.
    expect(nxRepo({ "project.json": json({ name: "a", targets: { serve: { executor: "@nx/js:node" } } }) })).toEqual([]);
    expect(nxRepo({ "project.json": serve, "package.json": json({ name: "a", dependencies: { vue: "^3" } }) })).toEqual([]);
    // No plugin in nx.json: a config file alone infers nothing.
    expect(nxRepo({ "project.json": json({ name: "a" }), "vite.config.ts": "" })).toEqual([]);
  });
});

describe("neither function throws", () => {
  it("an fs that throws on every call", () => {
    const boom = () => {
      throw new Error("EACCES");
    };
    const fs: WorkspaceFs = { readFile: boom, exists: boom, listDirs: boom };
    const ws = findWorkspace("/app", fs);
    expect(ws).toEqual({ dir: "/app", root: "/app", single: true, markers: [], tools: { turbo: false, nx: false }, packageManager: "npm", patterns: [], packages: [], current: null });
    expect(listApps(ws, fs)).toEqual([]);
  });

  it.each([
    ["package.json is not JSON", { "/repo/package.json": "{ nope" }],
    ["workspaces of the wrong type", { "/repo/package.json": json({ workspaces: "apps/*" }) }],
    ["workspaces with odd entries", { "/repo/package.json": json({ workspaces: [1, null, "apps/*", {}] }) }],
    ["a broken pnpm-workspace.yaml", { "/repo/package.json": "{}", "/repo/pnpm-workspace.yaml": "packages: {{{\n\t- :" }],
    ["broken nx.json, turbo.json and project.json", { "/repo/package.json": "{}", "/repo/nx.json": "[", "/repo/turbo.json": "nope", "/repo/apps/web/project.json": '{"targets":7}' }],
  ])("%s", (_what, rootFiles) => {
    const fs = memFs({ ...rootFiles, "/repo/apps/web/package.json": reactApp("web") });
    for (const dir of ["/repo", "/repo/apps/web"]) {
      const ws = findWorkspace(dir, fs);
      expect(Array.isArray(listApps(ws, fs))).toBe(true);
      expect(ws.root.startsWith("/repo")).toBe(true);
    }
  });

  it("a folder listing that never ends stays bounded", () => {
    const fs: WorkspaceFs = { readFile: (p) => (p === "/repo/package.json" ? json({ workspaces: ["**"] }) : null), exists: (p) => p === "/repo/package.json", listDirs: () => ["a", "b", "c"] };
    expect(findWorkspace("/repo", fs).packages.map((p) => p.path)).toEqual(["."]);
  });

  it("nodeWorkspaceFs reads this repo: the CLI package is in a pnpm workspace and is not an app", () => {
    const cli = fileURLToPath(new URL("../..", import.meta.url)).replace(/[\\/]$/, "");
    const ws = findWorkspace(join(cli, "src", "workspace"), nodeWorkspaceFs);
    expect(ws).toMatchObject({ single: false, packageManager: "pnpm" });
    expect(ws.markers).toContain("workspaces");
    expect(ws.markers).toContain("pnpm-workspace.yaml");
    expect(ws.packages.find((p) => p.dir === cli)?.path).toBe(ws.current);
    expect(listApps(ws, nodeWorkspaceFs).some((a) => a.dir === cli)).toBe(false);
    expect(nodeWorkspaceFs.listDirs(join(cli, "nope"))).toEqual([]);
  });
});

describe("helpers", () => {
  it("pnpmWorkspacePatterns", () => {
    expect(pnpmWorkspacePatterns("packages:\n  - apps/*\n  - \"packages/**\"\n  # comment\n\n  - '!**/test/**' # not tests\ncatalog:\n  - nope\n")).toEqual(["apps/*", "packages/**", "!**/test/**"]);
    expect(pnpmWorkspacePatterns("# top\npackages: ['apps/*', \"libs/*\"]\n")).toEqual(["apps/*", "libs/*"]);
    expect(pnpmWorkspacePatterns("packages:\r\n- apps/*\r\n")).toEqual(["apps/*"]);
    expect(pnpmWorkspacePatterns("packages:\n")).toEqual([]);
    expect(pnpmWorkspacePatterns("onlyBuiltDependencies:\n  - esbuild\n")).toBeNull();
  });

  it("parseJsonc", () => {
    expect(parseJsonc('{"a":1}')).toEqual({ a: 1 });
    expect(parseJsonc('{\n  // note\n  "url": "https://x.dev/a", /* b */ "list": [1, 2,],\n}')).toEqual({ url: "https://x.dev/a", list: [1, 2] });
    expect(parseJsonc("nope")).toBeNull();
  });
});
