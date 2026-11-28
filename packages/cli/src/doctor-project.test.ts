import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ExecResult } from "@inspa/core";
import { afterEach, describe, expect, it } from "vitest";
import type { DoctorLine } from "./doctor-devserver.js";
import { TIMED_OUT } from "./doctor-exec.js";
import { doctorRedactor, nodeInstalledBy, remoteHost, runProjectChecks, type ProjectDoctorDeps } from "./doctor-project.js";
import type { GitPreflight } from "./launcher/git-preflight.js";
import { nodeWorkspaceFs } from "./workspace/index.js";

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A small project folder on disk. A `.git` folder bounds every upward lookup to it. */
function project(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "inspa-doctor-"));
  made.push(dir);
  mkdirSync(join(dir, ".git"));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  return dir;
}

const json = (v: unknown) => JSON.stringify(v);
const viteApp = (react = "^19.1.0", extra: Record<string, unknown> = {}) =>
  json({ name: "shop", scripts: { dev: "vite" }, dependencies: { react }, devDependencies: { vite: "^8.0.0", "@vitejs/plugin-react": "^5" }, ...extra });
const GOOD_GIT: GitPreflight = {
  ok: true,
  platform: "mac",
  git: { state: "ok", version: "2.45.0", minVersion: "2.23" },
  identity: { state: "ok", name: "Dee", email: "dee@example.com", inRepo: true },
  problem: null,
};

function deps(dir: string, over: Partial<ProjectDoctorDeps> & { commands?: Record<string, ExecResult | null> } = {}): ProjectDoctorDeps {
  const commands: Record<string, ExecResult | null> = {
    "git rev-parse --show-toplevel": { code: 0, stdout: `${dir}\n`, stderr: "" },
    "git status --porcelain": { code: 0, stdout: "", stderr: "" },
    "git remote -v": { code: 0, stdout: "origin\tgit@github.com:acme/shop.git (fetch)\norigin\tgit@github.com:acme/shop.git (push)\n", stderr: "" },
    ...over.commands,
  };
  const { commands: _, ...rest } = over;
  return {
    fs: nodeWorkspaceFs,
    env: {},
    run: async (cmd, args) => commands[[cmd, ...args].join(" ")] ?? null,
    commandSeconds: 1.5,
    timedOut: () => [],
    installState: (d) => ({ needed: false, reason: "up-to-date", root: d }),
    installedBy: () => ({ managers: [], newestMs: null }),
    mtime: () => null,
    onPath: (name) => `/usr/local/bin/${name}`,
    findServer: async () => ({ server: null, reason: "", checked: [] }),
    legacy: () => [],
    gitPreflight: async () => GOOD_GIT,
    cliVersion: "0.0.0",
    rememberedFile: join(dir, ".no-remembered-apps.json"),
    ...rest,
  };
}

async function check(dir: string, over: Parameters<typeof deps>[1] = {}, app?: string) {
  const r = await runProjectChecks(dir, deps(dir, over), app === undefined ? {} : { app });
  const line = (id: string): DoctorLine => {
    const found = r.lines.find((l) => l.id === id);
    if (!found) throw new Error(`no ${id} line in ${r.lines.map((l) => l.id).join(", ")}`);
    return found;
  };
  return { ...r, line, status: (id: string) => (line(id).ok ? "ok" : line(id).severity) };
}

describe("doctor project checks (#1444)", () => {
  describe("framework and source", () => {
    it("Vite + React 19.1 without the plugin: ok, both modes from the support table", async () => {
      const dir = project({ "package.json": viteApp(), "vite.config.ts": "export default {}", "node_modules/react/package.json": json({ version: "19.1.2" }) });
      const r = await check(dir);
      expect(r.line("framework").message).toBe("Framework: Vite, plugin-react (Babel or Oxc), React 19.1.2.");
      expect(r.status("source")).toBe("ok");
      expect(r.line("source").message).toContain("Plugin mode: supported. Zero-config mode: supported.");
      expect(r.line("source").message).toContain("`vite-react19`");
      expect(r.project).toMatchObject({ framework: "vite", variant: "babel", react: "19.1.2", support: { zeroConfig: { status: "supported" } } });
    });

    it("the plugin configured: ok, and says so", async () => {
      const dir = project({
        "package.json": viteApp(),
        "vite.config.ts": `import inspa from "@inspa/vite-plugin";\nexport default { plugins: [inspa()] };`,
        "node_modules/@inspa/vite-plugin/package.json": json({ version: "1.0.0" }),
      });
      const r = await check(dir);
      expect(r.status("source")).toBe("ok");
      expect(r.line("inspa-packages").message).toContain("@inspa/vite-plugin 1.0.0");
      expect(r.line("source").message).toContain("vite.config.ts uses the Inspa plugin");
    });

    it("the config imports the plugin but it is not installed: a problem with the add command (Vite and Next)", async () => {
      const vite = project({ "package.json": viteApp(), "pnpm-lock.yaml": "", "vite.config.ts": `import inspa from "@inspa/vite-plugin";\nexport default { plugins: [inspa()] };` });
      const r = await check(vite);
      expect(r.status("source")).toBe("error");
      expect(r.line("source").fix).toBe("Run `pnpm add -D @inspa/vite-plugin`.");
      expect(r.status("inspa-packages")).toBe("error");
      const next = project({ "package.json": json({ scripts: { dev: "next dev" }, dependencies: { next: "15.0.0", react: "19.0.0" } }), "pages/index.tsx": "", "next.config.mjs": `import withInspa from "@inspa/next";\nexport default withInspa({});` });
      const n = await check(next);
      expect(n.status("source")).toBe("error");
      expect(n.line("source").fix).toBe("Run `npm install -D @inspa/next`.");
    });

    it("broken package.json: a problem that says to fix the JSON", async () => {
      const r = await check(project({ "package.json": "{ \"name\": \"shop\", }" }));
      expect(r.status("framework")).toBe("error");
      expect(r.line("framework").fix).toContain("Fix the JSON in package.json");
    });

    it("React 19.0 on Vite: zero-config is not supported, and the fix names inspa init", async () => {
      const dir = project({ "package.json": viteApp("19.0.0"), "vite.config.ts": "export default {}", "node_modules/react/package.json": json({ version: "19.0.0" }) });
      const r = await check(dir);
      expect(r.status("source")).toBe("warning");
      expect(r.line("source").message).toContain("Zero-config mode: not supported");
      expect(r.line("source").fix).toContain("`inspa init`");
    });

    it("a combination with no row is untested, never unsupported", async () => {
      const dir = project({ "package.json": json({ scripts: { dev: "astro dev" }, dependencies: { astro: "^5", react: "^18.3.0" } }) });
      const r = await check(dir);
      expect(r.status("source")).toBe("warning");
      expect(r.line("source").message).toContain("Zero-config mode: untested");
      expect(r.line("source").message).not.toContain("not supported");
    });

    it("CRA: zero-config supported (#1614), and no plugin to add", async () => {
      const dir = project({ "package.json": json({ scripts: { start: "react-scripts start" }, dependencies: { "react-scripts": "5.0.1", react: "^18.3.1" } }) });
      const r = await check(dir);
      expect(r.line("source").message).toContain("Plugin mode: no plugin for this bundler");
      expect(r.line("source").message).toContain("Zero-config mode: supported");
      expect(r.line("source").message).not.toContain("known failing");
      expect(r.line("source").fix ?? "").not.toContain("inspa init");
    });

    it("a folder with no app: a warning that says what was looked for", async () => {
      const dir = project({ "README.md": "hi" });
      const r = await check(dir);
      expect(r.status("framework")).toBe("warning");
      expect(r.line("framework").message).toContain("no package.json");
      expect(r.lines.some((l) => l.id === "dev-script")).toBe(false);
    });
  });

  describe("package manager and dependencies", () => {
    it("ok: the manager, where it came from and where it is installed", async () => {
      const dir = project({ "package.json": viteApp(), "pnpm-lock.yaml": "" });
      const r = await check(dir);
      expect(r.line("package-manager").message).toContain("pnpm (from its lockfile, pnpm-lock.yaml), installed at /usr/local/bin/pnpm");
    });

    it("a problem when the manager is not installed, with the Corepack fix", async () => {
      const dir = project({ "package.json": viteApp(), "pnpm-lock.yaml": "" });
      const r = await check(dir, { onPath: () => null });
      expect(r.status("package-manager")).toBe("error");
      expect(r.line("package-manager").fix).toContain("corepack enable");
    });

    it("lockfiles of two managers side by side: a warning", async () => {
      const dir = project({ "package.json": viteApp(), "pnpm-lock.yaml": "", "package-lock.json": "{}" });
      const r = await check(dir);
      expect(r.status("package-manager")).toBe("warning");
      expect(r.line("package-manager").message).toContain("side by side");
    });

    it("packageManager names one manager and the lockfile is another's: a warning", async () => {
      const dir = project({ "package.json": viteApp("^19.1.0", { packageManager: "pnpm@9.15.4" }), "package-lock.json": "{}" });
      const r = await check(dir);
      expect(r.status("package-manager")).toBe("warning");
      expect(r.line("package-manager").message).toContain("but the lockfile is package-lock.json");
    });

    it.each([
      ["npm", "yarn.lock", "yarn", "Yarn"],
      ["pnpm", "package-lock.json", "npm", "npm"],
      ["yarn", "pnpm-lock.yaml", "pnpm", "pnpm"],
      ["npm", "pnpm-lock.yaml", "pnpm", "pnpm"],
    ] as const)("node_modules installed with %s while the lockfile is %s: a warning", async (installedWith, lockfile, pm, name) => {
      const dir = project({ "package.json": viteApp(), [lockfile]: "" });
      const r = await check(dir, { installedBy: () => ({ managers: [installedWith], newestMs: 1 }) });
      expect(r.status("dependencies")).toBe("warning");
      expect(r.line("dependencies").message).toContain(`but this project uses ${name}`);
      expect(r.line("dependencies").fix).toContain(`\`${pm} install\``);
    });

    it.each([
      ["npm", "package-lock.json"],
      ["pnpm", "pnpm-lock.yaml"],
      ["yarn", "yarn.lock"],
    ] as const)("installed with %s, matching %s: ok", async (pm, lockfile) => {
      const dir = project({ "package.json": viteApp(), [lockfile]: "" });
      const r = await check(dir, { installedBy: () => ({ managers: [pm], newestMs: 1 }) });
      expect(r.status("dependencies")).toBe("ok");
    });

    it("the real install markers tell the managers apart", () => {
      for (const [file, pm] of [["node_modules/.package-lock.json", "npm"], ["node_modules/.modules.yaml", "pnpm"], ["node_modules/.yarn-state.yml", "yarn"], ["node_modules/.yarn-integrity", "yarn"], [".pnp.cjs", "yarn"]] as const) {
        expect(nodeInstalledBy(project({ [file]: "" })).managers).toEqual([pm]);
      }
      expect(nodeInstalledBy(project({ "package.json": "{}" }))).toEqual({ managers: [], newestMs: null });
    });

    it("package.json changed after the install: a warning", async () => {
      const dir = project({ "package.json": viteApp(), "package-lock.json": "{}" });
      const r = await check(dir, { installedBy: () => ({ managers: ["npm"], newestMs: 1000 }), mtime: (p) => (p.endsWith("package.json") ? 60_000 : null) });
      expect(r.status("dependencies")).toBe("warning");
      expect(r.line("dependencies").message).toContain("package.json changed after the last install");
    });

    it("not installed is a problem, an old install a warning, each with the install command", async () => {
      const dir = project({ "package.json": viteApp(), "yarn.lock": "" });
      const none = await check(dir, { installState: (d) => ({ needed: true, reason: "no-node-modules", root: d }) });
      expect(none.status("dependencies")).toBe("error");
      expect(none.line("dependencies").fix).toContain("`yarn install`");
      const old = await check(dir, { installState: (d) => ({ needed: true, reason: "lockfile-newer", root: d }) });
      expect(old.status("dependencies")).toBe("warning");
    });
  });

  describe("dev script and port", () => {
    it("the command inspa would run and where it expects the server", async () => {
      const dir = project({ "package.json": viteApp("^19.1.0", { scripts: { dev: "vite --port 3001" } }), "vite.config.ts": "export default {}" });
      const r = await check(dir);
      expect(r.line("dev-script").message).toBe("Dev script: `npm run dev` (runs `vite --port 3001`), expected at http://localhost:3001 (set in the dev script).");
      expect(r.line("dev-port").message).toContain("nothing is answering yet");
    });

    it("this app's server already running: ok, inspa attaches; nothing is started", async () => {
      const dir = project({ "package.json": viteApp(), "vite.config.ts": "export default {}" });
      const asked: number[] = [];
      const server = { kind: "attached" as const, owned: false as const, url: "http://localhost:5173/", host: "localhost", port: 5173, pid: 9, verifiedBy: "cwd" as const, reason: "", stop: async () => {} };
      const r = await check(dir, { findServer: async (p) => (asked.push(p.port!), { server, reason: "", checked: [] }) });
      expect(asked).toEqual([5173]);
      expect(r.status("dev-port")).toBe("ok");
      expect(r.line("dev-port").message).toContain("this app's dev server is running at http://localhost:5173/, so `inspa` attaches to it");
    });

    it("another app on the port: a warning naming the process, and what inspa does instead", async () => {
      const dir = project({ "package.json": viteApp(), "vite.config.ts": "export default {}" });
      const checked = [{ url: "http://localhost:5173", host: "localhost", port: 5173, verdict: "other-project" as const, reason: "it runs in /work/other, outside this app.", verifiedBy: "cwd" as const, pid: 4242, cwd: "/work/other" }];
      const r = await check(dir, { findServer: async () => ({ server: null, reason: "", checked }) });
      expect(r.status("dev-port")).toBe("warning");
      expect(r.line("dev-port").message).toContain("process 4242, running in /work/other");
      expect(r.line("dev-port").fix).toContain("won't use it and starts `npm run dev`");
    });

    it("the lookup not answering in time: a warning, not a guess", async () => {
      const dir = project({ "package.json": viteApp(), "vite.config.ts": "export default {}" });
      const r = await check(dir, { findServer: async () => null });
      expect(r.status("dev-port")).toBe("warning");
    });

    it("no dev script: a warning with the --url way out", async () => {
      const dir = project({ "package.json": viteApp("^19.1.0", { scripts: { build: "vite build" } }), "vite.config.ts": "export default {}" });
      const r = await check(dir);
      expect(r.status("dev-script")).toBe("warning");
      expect(r.line("dev-script").fix).toContain("--url http://localhost:5173");
    });

    it("a secret-named variable's value is masked even when it is a path, from the environment or .env", async () => {
      const token = ["tk", "4f9e2b7c1d8a6035"].join("");
      const keyPath = `/keys/${token}`;
      const dir = project({ "package.json": viteApp("^19.1.0", { scripts: { dev: `SIGNING_KEY_FILE=${keyPath} CERT_PATH=/certs/${token}.pem vite` } }), ".env": `CERT_PATH=/certs/${token}.pem\n`, "vite.config.ts": "export default {}" });
      const r = await runProjectChecks(dir, deps(dir, { env: { SIGNING_KEY_FILE: keyPath, HOME: "/Users/dee shop" } }));
      const text = JSON.stringify(r);
      expect(text).not.toContain(token);
      expect(r.lines.find((l) => l.id === "dev-script")?.message).toContain("<SIGNING_KEY_FILE>");
      // Ordinary paths are not values of secret-named variables: they stay readable.
      expect(r.lines.find((l) => l.id === "git")?.message).toContain(dir);
    });

    it("a program path in a *_BIN variable shows by its file name, unless it is a system tool or in the project", () => {
      const token = ["tk", "77aa31bc90de4f12"].join("");
      const dir = "/work/shop";
      const redact = doctorRedactor(dir, nodeWorkspaceFs, {
        INSPA_CURSOR_BIN: `/keys/${token}/cursor-agent`,
        INSPA_GIT: "/usr/local/bin/git",
        OTHER_BIN: `${dir}/bin/tool`,
        PWD: "/Users/dee/my shop",
      });
      expect(redact(`Agent: cursor (Cursor CLI \`/keys/${token}/cursor-agent\` found)`)).toBe("Agent: cursor (Cursor CLI `cursor-agent` found)");
      expect(redact("git at /usr/local/bin/git")).toBe("git at /usr/local/bin/git");
      expect(redact(`runs ${dir}/bin/tool`)).toBe(`runs ${dir}/bin/tool`);
      expect(redact("in /Users/dee/my shop")).toBe("in /Users/dee/my shop");
    });

    it("a secret in the dev script is not printed", async () => {
      const secret = ["sv", "9f8e7d6c5b4a3210"].join("");
      const dir = project({ "package.json": viteApp("^19.1.0", { scripts: { dev: `API_TOKEN=${secret} vite` } }), ".env": `API_TOKEN=${secret}\n`, "vite.config.ts": "export default {}" });
      const r = await check(dir);
      expect(r.line("dev-script").message).not.toContain(secret);
      expect(r.project?.devCommand).not.toContain(secret);
    });
  });

  describe("framing", () => {
    const next = (config: string, extra: Record<string, string> = {}) =>
      project({ "package.json": json({ scripts: { dev: "next dev" }, dependencies: { next: "15.0.0", react: "19.0.0" } }), "next.config.mjs": config, "pages/index.tsx": "", ...extra });

    it("nothing found: ok", async () => {
      const r = await check(next("export default {}"));
      expect(r.line("framing").message).toContain("nothing in the config that commonly blocks the canvas");
    });

    it("framing headers without the plugin: ok, the proxy relaxes them", async () => {
      const r = await check(next(`export default { headers: async () => [{ source: "/(.*)", headers: [{ key: "X-Frame-Options", value: "DENY" }] }] }`));
      expect(r.status("framing")).toBe("ok");
      expect(r.line("framing").message).toContain("X-Frame-Options");
      expect(r.line("framing").message).toContain("proxy relaxes these");
    });

    it("framing headers with the plugin: a warning pointing at --proxy", async () => {
      const r = await check(next(`import withInspa from "@inspa/next";\nexport default withInspa({ headers: async () => [{ key: "Content-Security-Policy", value: "frame-ancestors 'none'" }] })`));
      expect(r.status("framing")).toBe("warning");
      expect(r.line("framing").fix).toContain("inspa --proxy");
    });

    it("a basePath: a warning with the address to pass", async () => {
      const r = await check(next(`export default { basePath: "/docs" }`));
      expect(r.status("framing")).toBe("warning");
      expect(r.line("framing").fix).toContain("inspa --url http://localhost:3000/docs");
    });

    it("a custom server: a warning", async () => {
      const dir = project({ "package.json": json({ scripts: { dev: "node server.js" }, dependencies: { next: "15.0.0", react: "19.0.0" } }), "server.js": "", "next.config.mjs": "export default {}" });
      const r = await check(dir);
      expect(r.status("framing")).toBe("warning");
      expect(r.line("framing").message).toContain("a custom server (`node server.js`)");
    });
  });

  describe("Inspa packages", () => {
    it("none: ok", async () => {
      const r = await check(project({ "package.json": viteApp(), "vite.config.ts": "export default {}" }));
      expect(r.line("inspa-packages").message).toContain("none in this project");
    });

    it("in package.json but not installed: a warning", async () => {
      const r = await check(project({ "package.json": viteApp("^19.1.0", { devDependencies: { vite: "^8", "@inspa/vite-plugin": "^1.0.0" } }), "vite.config.ts": "export default {}" }));
      expect(r.status("inspa-packages")).toBe("warning");
      expect(r.line("inspa-packages").message).toContain("@inspa/vite-plugin is in package.json but not installed");
    });

    it("a version other than this inspa's: a warning with the install command", async () => {
      const dir = project({
        "package.json": viteApp("^19.1.0", { devDependencies: { vite: "^8", "@inspa/vite-plugin": "^1.0.0" } }),
        "node_modules/@inspa/vite-plugin/package.json": json({ version: "1.0.0" }),
        "vite.config.ts": "export default {}",
      });
      const r = await check(dir, { cliVersion: "1.2.0" });
      expect(r.status("inspa-packages")).toBe("warning");
      expect(r.line("inspa-packages").message).toContain("@inspa/vite-plugin 1.0.0, and this inspa is 1.2.0");
      expect(r.line("inspa-packages").fix).toContain("npm install -D @inspa/vite-plugin@1.2.0");
      const same = await check(dir, { cliVersion: "1.0.0" });
      expect(same.status("inspa-packages")).toBe("ok");
    });
  });

  describe("monorepo", () => {
    const repo = () =>
      project({
        "package.json": json({ name: "root", private: true, workspaces: ["apps/*"] }),
        "package-lock.json": "{}",
        "apps/web/package.json": viteApp("^19.1.0", { name: "web" }),
        "apps/web/vite.config.ts": "export default {}",
        "apps/admin/package.json": viteApp("^19.1.0", { name: "admin" }),
        "apps/admin/vite.config.ts": "export default {}",
      });

    it("at the root with two apps: inspa would ask; the app checks are skipped; --app is the way", async () => {
      const r = await check(repo());
      expect(r.status("monorepo")).toBe("warning");
      expect(r.line("monorepo").message).toContain("2 apps");
      expect(r.line("monorepo").fix).toContain("inspa doctor --app <name>");
      expect(r.project).toBeNull();
      expect(r.lines.some((l) => l.id === "framework")).toBe(false);
      expect(r.lines.some((l) => l.id === "git")).toBe(true);
    });

    it("--app picks one, checks it, and names the others", async () => {
      const dir = repo();
      const r = await check(dir, {}, "web");
      expect(r.status("monorepo")).toBe("ok");
      expect(r.line("monorepo").message).toContain("would open web (apps/web), named by --app");
      expect(r.line("monorepo").message).toContain("Other apps: admin");
      expect(r.project?.dir).toBe(join(dir, "apps", "web"));
    });

    it("an --app that is not there: a problem with the list", async () => {
      const r = await check(repo(), {}, "nope");
      expect(r.status("monorepo")).toBe("error");
      expect(r.line("monorepo").message).toContain("--app nope");
    });
  });

  describe("git", () => {
    const app = () => project({ "package.json": viteApp(), "vite.config.ts": "export default {}" });

    it("clean, with a remote: ok, naming its host only", async () => {
      const dir = app();
      const token = ["tok", "x".repeat(30)].join("");
      const r = await check(dir, { commands: { "git remote -v": { code: 0, stdout: `origin\thttps://acme:${token}@github.com/acme/shop.git (push)\n`, stderr: "" } } });
      expect(r.line("git").message).toBe(`git: repository at ${dir}, no uncommitted changes; hand-off pushes to origin (github.com).`);
      expect(JSON.stringify(r.lines)).not.toContain(token);
    });

    it("uncommitted changes are counted", async () => {
      const r = await check(app(), { commands: { "git status --porcelain": { code: 0, stdout: " M a.ts\n?? b.ts\n", stderr: "" } } });
      expect(r.line("git").message).toContain("2 uncommitted changes");
    });

    it("no remote: a warning, hand-off can't push", async () => {
      const r = await check(app(), { commands: { "git remote -v": { code: 0, stdout: "", stderr: "" } } });
      expect(r.status("git")).toBe("warning");
      expect(r.line("git").fix).toContain("git remote add origin");
    });

    it("not a repository: a problem", async () => {
      const r = await check(app(), { commands: { "git rev-parse --show-toplevel": { code: 128, stdout: "", stderr: "fatal" } } });
      expect(r.status("git")).toBe("error");
    });

    it("git missing (from the launcher's preflight): a problem, and git itself is never run", async () => {
      const ran: string[] = [];
      const r = await check(app(), {
        gitPreflight: async () => ({ ...GOOD_GIT, ok: false, git: { ...GOOD_GIT.git, state: "missing" }, problem: { code: "missing", title: "Git isn't installed.", message: "Install it.", action: { kind: "link", label: "Get git", url: "https://git-scm.com" }, blocking: true } }),
        run: async (cmd, args) => (ran.push([cmd, ...args].join(" ")), null),
      });
      expect(r.status("git")).toBe("error");
      expect(r.line("git").fix).toContain("https://git-scm.com");
      expect(ran).toEqual([]);
    });

    it("no name and email: a warning with the git config commands", async () => {
      const r = await check(app(), { gitPreflight: async () => ({ ...GOOD_GIT, identity: { state: "missing", name: null, email: null, inRepo: true } }) });
      expect(r.status("git")).toBe("warning");
      expect(r.line("git").fix).toContain("git config --global user.name");
    });

    it("git not answering in time: a warning that says so", async () => {
      const r = await check(app(), { commands: { "git status --porcelain": TIMED_OUT } });
      expect(r.status("git")).toBe("warning");
      expect(r.line("git").message).toBe("git did not answer in 1.5 s, so doctor could not check the repository.");
    });

    it("remoteHost never returns credentials", () => {
      expect(remoteHost("git@github.com:a/b.git")).toBe("github.com");
      expect(remoteHost(`https://u:${"p".repeat(12)}@gitlab.com/a/b`)).toBe("gitlab.com");
      expect(remoteHost("/srv/repo.git")).toBe("a local folder");
    });
  });

  it("old-name: what an older setup left, with its fix", async () => {
    const dir = project({ "package.json": viteApp(), "vite.config.ts": "export default {}" });
    const r = await check(dir, { legacy: () => [{ file: "vite.config.ts", found: "@old/vite-plugin", fix: "import from @inspa/vite-plugin instead" }] });
    expect(r.status("old-name")).toBe("warning");
    expect(r.line("old-name").fix).toContain("vite.config.ts: import from @inspa/vite-plugin instead.");
    expect((await check(dir)).status("old-name")).toBe("ok");
  });

  it("every line has an id, a status and a message; a line that is not ok has a fix", async () => {
    const dir = project({ "package.json": viteApp(), "vite.config.ts": "export default {}" });
    const r = await check(dir, { installState: (d) => ({ needed: true, reason: "no-node-modules", root: d }), commands: { "git remote -v": { code: 0, stdout: "", stderr: "" } } });
    for (const l of r.lines) {
      expect(l.id).toMatch(/^[a-z-]+$/);
      expect(l.message.length).toBeGreaterThan(0);
      if (!l.ok) expect(l.fix ?? "").not.toBe("");
    }
  });
});
