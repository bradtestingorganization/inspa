/**
 * #445 FR-17 "Snapshot" for TanStack Start apps (Decisions › Frameworks: "in full"). A Start app is built on a staged
 * copy with Start's prerender turned on through a Node module hook (the options live in the designer's
 * `tanstackStart({...})` call), Vite's `base` pinned to the snapshot's own `s/<id>/app/`, flattened so each route is
 * `app/<route>/index.html`, and each frame opens its route's folder. Neither Vite nor Start is a workspace dependency
 * at the versions a Start app uses, so the project carries stand-ins: a `vite` whose `build` loads the config the way
 * Vite does and writes what a prerendered Start build writes, and a `@tanstack/react-start` whose plugin hands back its
 * options. Pushed to a local bare remote; GitHub is never called.
 */
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { publishSnapshot, type SnapshotFrame } from "./snapshot.js";
import { classifyPagesSupport } from "./support.js";
import {
  START_HOOKS,
  START_PLUGIN_FILE,
  START_PLUGIN_SPECIFIER,
  stageTanStackStartProject,
  TANSTACK_START_VITE_WRAPPER,
} from "./tanstack-start-export.js";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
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

/** A stand-in for Vite: `mergeConfig`, and a `build` that loads the config and writes a prerendered Start client build. */
const FAKE_VITE_INDEX = `
const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
export async function resolveConfig() {
  return { envPrefix: "VITE_", envDir: process.cwd() };
}
export function mergeConfig(a, b) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = isObj(v) && isObj(out[k]) ? mergeConfig(out[k], v) : v;
  return out;
}
`;
const FAKE_VITE_BIN = `
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
const [cmd, flag, configName] = process.argv.slice(2);
if (cmd !== "build" || flag !== "--config") process.exit(2);
const mod = await import(pathToFileURL(path.resolve(configName)).href);
const c = await (typeof mod.default === "function" ? mod.default({ command: "build", mode: "production" }) : mod.default);
const start = (c.plugins ?? []).find((p) => p && p.name === "fake-tanstack-start");
if (!start) { console.error("no start plugin"); process.exit(3); }
const base = c.base ?? "/";
const env = existsSync(".env") ? Object.fromEntries(readFileSync(".env", "utf8").split("\\n").filter((l) => l.startsWith("VITE_")).map((l) => l.split("="))) : {};
const client = path.join("dist", "client");
mkdirSync(path.join(client, "assets"), { recursive: true });
writeFileSync(path.join(client, "assets", "app.js"), "export const env = " + JSON.stringify(env) + ";\\n//# sourceMappingURL=app.js.map\\n");
writeFileSync(path.join(client, "assets", "app.js.map"), "{}");
mkdirSync(path.join("dist", "server"), { recursive: true });
writeFileSync(path.join("dist", "server", "server.js"), "export default {}");
if (!start.options.prerender?.enabled) process.exit(0);
const pages = new Set(["/", ...(start.options.pages ?? []).map((p) => p.path)]);
for (const p of pages) {
  const dir = path.join(client, ...p.split("/").filter(Boolean));
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "index.html"), "<!doctype html><html><head><script type=module src=\\"" + base + "assets/app.js\\"></script></head><body data-route=\\"" + p + "\\" data-crawl=\\"" + start.options.prerender.crawlLinks + "\\"></body></html>");
}
`;
const FAKE_START_PLUGIN = `export function tanstackStart(options = {}) { return { name: "fake-tanstack-start", options }; }\n`;

function startApp(opts: { pages?: string[]; env?: string } = {}): string {
  const root = tmp("inspa-tss-snap-");
  writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({
      name: "shop",
      type: "module",
      dependencies: { "@tanstack/react-start": "^1.0.0" },
      devDependencies: { vite: "^8.0.0" },
    }),
  );
  const pages = opts.pages
    ? `pages: ${JSON.stringify(opts.pages.map((p) => ({ path: p })))}, `
    : "";
  writeFileSync(
    path.join(root, "vite.config.mjs"),
    `import { tanstackStart } from "@tanstack/react-start/plugin/vite";\nexport default { plugins: [tanstackStart({ ${pages}prerender: { concurrency: 2 } })] };\n`,
  );
  if (opts.env) writeFileSync(path.join(root, ".env"), opts.env);
  const vite = path.join(root, "node_modules", "vite");
  mkdirSync(vite, { recursive: true });
  writeFileSync(
    path.join(vite, "package.json"),
    JSON.stringify({
      name: "vite",
      version: "8.0.0-test",
      type: "module",
      exports: { ".": "./index.mjs", "./package.json": "./package.json" },
      bin: { vite: "bin.mjs" },
    }),
  );
  writeFileSync(path.join(vite, "index.mjs"), FAKE_VITE_INDEX);
  writeFileSync(path.join(vite, "bin.mjs"), FAKE_VITE_BIN);
  const plugin = path.join(root, "node_modules", "@tanstack", "react-start");
  mkdirSync(path.join(plugin, "dist", "esm", "plugin"), { recursive: true });
  writeFileSync(
    path.join(plugin, "package.json"),
    JSON.stringify({
      name: "@tanstack/react-start",
      version: "1.0.0-test",
      type: "module",
      exports: { "./plugin/vite": "./dist/esm/plugin/vite.js" },
    }),
  );
  writeFileSync(
    path.join(plugin, "dist", "esm", "plugin", "vite.js"),
    FAKE_START_PLUGIN,
  );
  writeFileSync(path.join(root, ".gitignore"), "node_modules\n");
  git(root, "init", "-q", "-b", "main");
  git(root, "add", "-A");
  git(
    root,
    "-c",
    "user.email=t@example.invalid",
    "-c",
    "user.name=t",
    "commit",
    "-q",
    "-m",
    "baseline",
    "--no-gpg-sign",
  );
  return root;
}

function bareRemote(): string {
  const remote = path.join(tmp("inspa-tss-remote-"), "site.git");
  execFileSync("git", ["init", "-q", "--bare", remote]);
  return remote;
}

const frames: SnapshotFrame[] = [
  { name: "Home", route: "/" },
  { name: "Invoices", route: "/invoices" },
];
const live = classifyPagesSupport({
  owner: "acme",
  repo: "shop",
  private: false,
  plan: "free",
  pages: {
    buildType: "legacy",
    source: { branch: "inspa-pages", path: "/" },
    htmlUrl: "https://acme.github.io/shop/",
  },
});
const gitEnv = {
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
};

describe("TanStack Start snapshot builds (#445)", () => {
  it("wraps the Start plugin by its import name and by its resolved file", () => {
    for (const s of [
      "@tanstack/react-start/plugin/vite",
      "@tanstack/solid-start/plugin/vite",
      "@tanstack/vue-start/plugin/vite",
      "@tanstack/start/plugin/vite",
    ])
      expect(START_PLUGIN_SPECIFIER.test(s)).toBe(true);
    expect(START_PLUGIN_SPECIFIER.test("@tanstack/react-start")).toBe(false);
    expect(
      START_PLUGIN_FILE.test(
        "file:///w/node_modules/@tanstack/react-start/dist/esm/plugin/vite.js",
      ),
    ).toBe(true);
    expect(
      START_PLUGIN_FILE.test(
        "file:///w/node_modules/@tanstack/react-start-rsc/dist/esm/plugin/vite.js",
      ),
    ).toBe(false);
    expect(
      START_PLUGIN_FILE.test(
        "file:///w/node_modules/@tanstack/start-plugin-core/dist/esm/vite.js",
      ),
    ).toBe(false);
  });

  it("stages a copy without build output, with the wrapper config and the hook, and leaves the project untouched", () => {
    const root = startApp();
    mkdirSync(path.join(root, "dist", "client"), { recursive: true });
    writeFileSync(path.join(root, "dist", "client", "stale.html"), "old");
    const stage = stageTanStackStartProject(root, "/shop/s/x/app/", [
      "/invoices",
    ]);
    dirs.push(stage);
    expect(existsSync(path.join(stage, "dist"))).toBe(false);
    expect(
      readFileSync(path.join(stage, TANSTACK_START_VITE_WRAPPER), "utf8"),
    ).toContain('base: "/shop/s/x/app/"');
    expect(existsSync(path.join(stage, START_HOOKS))).toBe(true);
    expect(
      readFileSync(path.join(stage, "inspa.snapshot.start-loader.mjs"), "utf8"),
    ).toContain('[{"path":"/invoices"}]');
    expect(
      readFileSync(path.join(root, "dist", "client", "stale.html"), "utf8"),
    ).toBe("old");
    expect(existsSync(path.join(root, TANSTACK_START_VITE_WRAPPER))).toBe(
      false,
    );
  });

  it("refuses an app with no vite.config before staging anything", () => {
    const root = startApp();
    rmSync(path.join(root, "vite.config.mjs"));
    expect(() => stageTanStackStartProject(root, "/shop/s/x/app/", [])).toThrow(
      /no vite.config/,
    );
  });

  it("builds under the snapshot's own path with prerender on, the frames' routes added, and opens each route's folder", async () => {
    const root = startApp({ pages: ["/about"] });
    const remote = bareRemote();
    const r = await publishSnapshot({
      root,
      remote,
      id: "tss1",
      title: "Shop",
      frames,
      publicAcknowledged: true,
      support: live,
      env: new Map(),
      gitEnv,
    });
    expect(r.ok).toBe(true);
    const show = (f: string) => git(remote, "show", `inspa-pages:s/tss1/${f}`);
    const record = JSON.parse(show("snapshot.json")) as {
      kind: string;
      frames: { route: string; page: string }[];
    };
    expect(record.kind).toBe("tanstack-start");
    expect(record.frames.map((f) => f.page)).toEqual([
      "index.html",
      "invoices/index.html",
    ]);
    const files = git(
      remote,
      "ls-tree",
      "-r",
      "--name-only",
      "inspa-pages",
      "s/tss1/",
    ).split("\n");
    // The designer's own page, the frame's route, and the root; prerender on with link crawling; no server build or maps.
    expect(files).toEqual(
      expect.arrayContaining([
        "s/tss1/app/index.html",
        "s/tss1/app/invoices/index.html",
        "s/tss1/app/about/index.html",
        "s/tss1/app/assets/app.js",
      ]),
    );
    expect(files.some((f) => f.includes("server") || f.endsWith(".map"))).toBe(
      false,
    );
    const inv = show("app/invoices/index.html");
    expect(inv).toContain('src="/shop/s/tss1/app/assets/app.js"');
    expect(inv).toContain('data-crawl="true"');
    expect(show("app/assets/app.js")).not.toContain("sourceMappingURL");
    expect(show("index.html")).toContain("app/invoices/");
    expect(git(root, "status", "--porcelain")).toBe("");
  });

  it("blocks a planted VITE_ key with its file and line, and pushes nothing", async () => {
    const key = [
      "sk",
      "live",
      "x".repeat(4),
      "9f8e7d6c5b4a39281706f5e4d3c2b1a0",
    ].join("_");
    const root = startApp({ env: `VITE_STRIPE_KEY=${key}\n` });
    const remote = bareRemote();
    const r = await publishSnapshot({
      root,
      remote,
      id: "tss2",
      title: "Shop",
      frames,
      publicAcknowledged: true,
      support: live,
      gitEnv,
    });
    expect(r.ok).toBe(false);
    if (r.ok || r.reason !== "scan") throw new Error("expected a scan block");
    expect(r.message).toMatch(/app\/assets\/app\.js:1/);
    expect(() => git(remote, "rev-parse", "inspa-pages")).toThrow();
  });

  it("refuses before building when the site's address can't be known", async () => {
    const root = startApp();
    const remote = bareRemote();
    await expect(
      publishSnapshot({
        root,
        remote,
        title: "Shop",
        frames,
        publicAcknowledged: true,
        env: new Map(),
      }),
    ).rejects.toThrow(
      "A TanStack Start app's snapshot needs its GitHub Pages address",
    );
  });
});
