// Which Node and package manager a project's commands get (#1469). Fake `node` executables are small sh scripts
// that print a version, so every case runs without the real thing.
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { toolsDir } from "./package-manager.js";
import {
  basePath,
  cleanPath,
  describeDropped,
  loginShellWarning,
  prepareRuntimeEnv,
  resetRuntimeEnv,
  BUNDLED_BIN_ENV,
  bundledBin,
  launcherRuntime,
  projectToolchain,
  readLoginShellPath,
  satisfies,
  toolchainView,
  wantedNode,
} from "./runtime.js";

const posix = process.platform !== "win32";
let root: string;

/** A folder with a fake `node` printing `version`, and an `npm` printing `npmVersion`. */
function fakeNode(name: string, version: string, npmVersion = "10.9.0"): string {
  const bin = join(root, name, "bin");
  mkdirSync(bin, { recursive: true });
  // `--version` answers like node; anything else prints the executable's own path, as `node -p process.execPath` does.
  writeFileSync(join(bin, "node"), `#!/bin/sh\nif [ "$1" = --version ]; then echo v${version}; else echo "$0"; fi\n`);
  writeFileSync(join(bin, "npm"), `#!/bin/sh\necho ${npmVersion}\n`);
  chmodSync(join(bin, "node"), 0o755);
  chmodSync(join(bin, "npm"), 0o755);
  return bin;
}

function project(name: string, files: Record<string, string>): string {
  const dir = join(root, "projects", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ".git"), "");
  for (const [f, text] of Object.entries(files)) writeFileSync(join(dir, f), text);
  return dir;
}

// Guard (QA of #1659): this file once wrote a fake pnpm into the real ~/.config/inspa/tools/bin, which broke pnpm
// installs on the CI runner. Every env here carries INSPA_CONFIG_DIR inside `root`, process.env too while the file
// runs, and the real tools folder (where the fake landed) must hold the same files, unchanged, at the end.
// Only that folder: other programs on this shared machine may write elsewhere in the real config folder meanwhile.
const REAL_TOOLS = join(homedir(), ".config", "inspa", "tools", "bin");
const listing = (dir: string): string[] => {
  try {
    return readdirSync(dir)
      .map((f) => `${f} ${lstatSync(join(dir, f)).mtimeMs}`)
      .sort();
  } catch {
    return [];
  }
};
let realBefore: string[] = [];
let savedConfigDir: string | undefined;
let configDir = "";

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "inspa-runtime-"));
  configDir = join(root, "config");
  realBefore = listing(REAL_TOOLS);
  savedConfigDir = process.env.INSPA_CONFIG_DIR;
  process.env.INSPA_CONFIG_DIR = configDir;
});
afterAll(() => {
  if (savedConfigDir === undefined) delete process.env.INSPA_CONFIG_DIR;
  else process.env.INSPA_CONFIG_DIR = savedConfigDir;
  rmSync(root, { recursive: true, force: true });
  expect(listing(REAL_TOOLS)).toEqual(realBefore);
});

describe("satisfies", () => {
  it.each([
    ["20.11.1", "20", true],
    ["22.1.0", "20", false],
    ["20.11.1", "v20.11.1", true],
    ["20.11.1", "20.x", true],
    ["24.22.2", ">=18", true],
    ["16.0.0", ">=18", false],
    ["24.22.2", ">=18.18 <23", false],
    ["22.3.0", ">=18.18 <23", true],
    ["20.19.0", "^20.19.0 || >=22.12.0", true],
    ["21.0.0", "^20.19.0 || >=22.12.0", false],
    ["22.12.0", "^20.19.0 || >=22.12.0", true],
    ["20.5.0", "~20.4", false],
    ["20.4.9", "~20.4", true],
    ["20.0.0", "18 - 20", true],
    ["21.0.0", "18 - 20", false],
    ["24.22.2", ">= 20", true],
    ["24.22.2", "lts/*", true],
    ["20.1.0", "lts/iron", true],
    ["24.22.2", "lts/iron", false],
    ["24.22.2", "lts/krypton", true],
    ["24.22.2", "node", true],
    ["18.0.0", "<18", false],
    ["17.9.0", "<=17", true],
    ["18.0.0", ">17", true],
    ["17.5.0", ">17", false],
  ])("%s satisfies %s: %s", (v, r, want) => expect(satisfies(v, r)).toBe(want));

  it("does not judge what it cannot read", () => {
    expect(satisfies("20.0.0", "lts/unknownname")).toBeNull();
    expect(satisfies("20.0.0", "banana")).toBeNull();
    expect(satisfies("not a version", "20")).toBeNull();
  });
});

describe("wantedNode", () => {
  it("prefers .nvmrc, then .node-version, then volta, then engines; nearest folder first", () => {
    expect(wantedNode(project("w1", { "package.json": JSON.stringify({ engines: { node: ">=20" } }) }))).toEqual({
      range: ">=20",
      from: "package.json engines.node",
    });
    expect(wantedNode(project("w2", { ".nvmrc": "v20.11.1\n", "package.json": JSON.stringify({ engines: { node: ">=18" } }) }))).toEqual({
      range: "v20.11.1",
      from: ".nvmrc",
    });
    expect(wantedNode(project("w3", { ".node-version": "# pinned\n22\n" }))).toEqual({ range: "22", from: ".node-version" });
    expect(wantedNode(project("w4", { "package.json": JSON.stringify({ volta: { node: "20.1.0" }, engines: { node: ">=18" } }) }))?.from).toBe(
      "package.json volta.node",
    );
    const top = project("mono", { ".nvmrc": "lts/iron" });
    const app = join(top, "apps", "web");
    mkdirSync(app, { recursive: true });
    writeFileSync(join(app, "package.json"), JSON.stringify({ engines: { node: ">=18" } }));
    // The app's own engines lose to the repository's .nvmrc: version managers read that one.
    expect(wantedNode(app, top)?.range).toBe("lts/iron");
    expect(wantedNode(project("w5", { "package.json": "{}" }))).toBeNull();
  });
});

describe("basePath", () => {
  it("login shell first, then what was inherited, Homebrew, the tools folder, and the app's runtime last, once each", () => {
    const p = basePath({
      inherited: ["/usr/bin", "/bin", "/rt/bin"].join(delimiter),
      login: ["/Users/x/.nvm/versions/node/v20/bin", "/usr/bin"].join(delimiter),
      bundled: "/rt/bin",
      tools: "/tools/bin",
    }).path.split(delimiter);
    expect(p[0]).toBe("/Users/x/.nvm/versions/node/v20/bin");
    expect(p.at(-1)).toBe("/rt/bin");
    expect(p.filter((x) => x === "/rt/bin")).toHaveLength(1);
    expect(p.filter((x) => x === "/usr/bin")).toHaveLength(1);
    if (posix) expect(p).toEqual(expect.arrayContaining(["/opt/homebrew/bin", "/usr/local/bin", "/tools/bin"]));
    expect(p.indexOf("/tools/bin")).toBeLessThan(p.indexOf("/rt/bin"));
  });
});

describe("PATH entries that are not absolute (QA of #1659)", () => {
  it("are left out of the launcher's PATH, and named", () => {
    const { path, dropped } = basePath({
      inherited: ["", "/usr/bin", ".", "node_modules/.bin", "/bin"].join(delimiter),
      login: [".", "/opt/x/bin"].join(delimiter),
      bundled: null,
      tools: null,
      extras: false,
    });
    expect(path.split(delimiter)).toEqual(["/opt/x/bin", "/usr/bin", "/bin"]);
    expect(dropped).toEqual(expect.arrayContaining([".", "", "node_modules/.bin"]));
    expect(describeDropped(dropped)).toBe('".", "node_modules/.bin" and an empty entry');
  });

  it("a trailing colon and :: are empty entries, said in words; no PATH at all drops nothing", () => {
    expect(cleanPath(`/usr/bin${delimiter}`)).toEqual({ parts: ["/usr/bin"], dropped: [""] });
    expect(cleanPath(`/usr/bin${delimiter}${delimiter}/bin`)).toEqual({ parts: ["/usr/bin", "/bin"], dropped: [""] });
    expect(describeDropped([""])).toBe("an empty entry");
    expect(cleanPath(null)).toEqual({ parts: [], dropped: [] });
    expect(cleanPath("")).toEqual({ parts: [], dropped: [] });
    expect(basePath({ inherited: "/usr/bin:/bin", login: null, bundled: null, tools: null, extras: false }).dropped).toEqual([]);
    expect(describeDropped([])).toBe("");
  });

  it.skipIf(!posix)(
    "a login shell that does not answer: one warning about the default PATH, and no dropped entry",
    async () => {
      const slow = join(root, "slow-login-shell");
      writeFileSync(slow, "#!/bin/sh\nsleep 30\n");
      chmodSync(slow, 0o755);
      const bin = fakeNode("bundled-for-warning", "24.22.2", "11.19.1");
      const env: NodeJS.ProcessEnv = { PATH: "/usr/bin:/bin", SHELL: slow, HOME: root, INSPA_CONFIG_DIR: configDir, [BUNDLED_BIN_ENV]: bin };
      resetRuntimeEnv();
      try {
        const r = await prepareRuntimeEnv(env, { extras: false });
        expect(r.loginShell).toBe("failed");
        expect(r.dropped).toEqual([]);
        expect(r.warning).toBe(loginShellWarning(4));
        expect(r.warning).toContain("could not read your shell's PATH within 4 s");
        const t = await projectToolchain(project("after-slow-shell", { "package.json": "{}" }), { env, bundled: bin });
        expect(t.note).toContain("could not read your shell's PATH");
        expect(t.note).toContain("This project runs with Node.js 24.22.2 that comes with Inspa.");
        expect(t.note).not.toMatch(/empty|left .* out of the PATH/);
        // With a real empty entry as well, both are said, each once.
        resetRuntimeEnv();
        const r2 = await prepareRuntimeEnv({ ...env, PATH: "/usr/bin::/bin" }, { extras: false });
        expect(r2.dropped).toEqual([""]);
        const t2 = await projectToolchain(project("after-slow-shell-2", { "package.json": "{}" }), { env: { ...env, PATH: r2.path }, bundled: bin });
        expect(t2.note?.match(/could not read your shell's PATH/g)).toHaveLength(1);
        expect(t2.note).toContain("left an empty entry out of the PATH it runs the project with, because it is not a full folder path");
      } finally {
        resetRuntimeEnv();
      }
    },
    30_000,
  );
});

describe.skipIf(!posix)("projectToolchain", () => {
  let mine20: string;
  let inspa24: string;
  beforeAll(() => {
    mine20 = fakeNode("mine20", "20.11.1", "10.2.4");
    inspa24 = fakeNode("inspa24", "24.22.2", "11.19.1");
  });
  const env = (...dirs: string[]) => ({ PATH: [...dirs, "/usr/bin", "/bin"].join(delimiter), HOME: root, INSPA_CONFIG_DIR: configDir });

  it("uses the designer's Node when it fits the project; the app's stays last on PATH", async () => {
    const dir = project("fits", { ".nvmrc": "20", "package.json": "{}" });
    const t = await projectToolchain(dir, { env: env(mine20, inspa24), bundled: inspa24 });
    expect(t.node).toMatchObject({ path: join(mine20, "node"), version: "20.11.1", source: "yours" });
    expect(t.matches).toBe(true);
    expect(t.note).toBeNull();
    expect(t.env.PATH.split(delimiter)[0]).toBe(mine20);
    expect(t.manager).toMatchObject({ name: "npm", path: join(mine20, "npm"), version: "10.2.4" });
  });

  it("uses the designer's Node when the project asks for nothing", async () => {
    const t = await projectToolchain(project("nothing", { "package.json": "{}" }), { env: env(mine20, inspa24), bundled: inspa24 });
    expect(t.node?.source).toBe("yours");
    expect(t.wanted).toBeNull();
    expect(t.note).toBeNull();
  });

  it("puts the app's Node first, and says so, when the designer's does not fit and the app's does", async () => {
    const dir = project("needs22", { "package.json": JSON.stringify({ engines: { node: ">=22" } }) });
    const t = await projectToolchain(dir, { env: env(mine20, inspa24), bundled: inspa24 });
    expect(t.node).toMatchObject({ version: "24.22.2", source: "inspa" });
    expect(t.env.PATH.split(delimiter)[0]).toBe(inspa24);
    expect(t.manager).toMatchObject({ path: join(inspa24, "npm"), version: "11.19.1" });
    expect(t.note).toContain("asks for Node.js >=22");
    expect(t.note).toContain("20.11.1");
    expect(t.note).toContain("comes with Inspa");
  });

  it("uses the app's Node when there is no other", async () => {
    const t = await projectToolchain(project("none", { "package.json": "{}" }), { env: env(inspa24), bundled: inspa24 });
    expect(t.node?.source).toBe("inspa");
    expect(t.note).toBeNull();
    expect(toolchainView(t)).toEqual({ node: "24.22.2", nodeSource: "inspa", manager: "npm", managerVersion: "11.19.1", note: null });
  });

  it("never mismatches silently: nothing fits", async () => {
    const t = await projectToolchain(project("needs18", { ".nvmrc": "18" }), { env: env(mine20, inspa24), bundled: inspa24 });
    expect(t.node?.source).toBe("yours");
    expect(t.matches).toBe(false);
    expect(t.note).toMatch(/asks for Node\.js 18 \(\.nvmrc\), and no Node\.js here matches it/);
    const only = await projectToolchain(project("needs18b", { ".nvmrc": "18" }), { env: env(inspa24), bundled: inspa24 });
    expect(only.node?.source).toBe("inspa");
    expect(only.note).toContain("no Node.js here matches it");
  });

  it("says when the npm that runs is not the one packageManager names", async () => {
    const t = await projectToolchain(project("npm10", { "package.json": JSON.stringify({ packageManager: "npm@10.9.0" }) }), {
      env: env(inspa24),
      bundled: inspa24,
    });
    expect(t.note).toContain("asks for npm 10.9.0");
    expect(t.note).toContain("npm 11.19.1 runs it");
  });

  it("starts a project with an old lockfile with the pnpm fetched for it, before Inspa's newest one", async () => {
    const dir = project("oldlock", { "package.json": "{}", "pnpm-lock.yaml": "lockfileVersion: '6.0'\n" });
    const e = env(inspa24);
    const pnpm = (folder: string, version: string) => {
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "pnpm"), `#!/bin/sh\necho ${version}\n`);
      chmodSync(join(folder, "pnpm"), 0o755);
      return folder;
    };
    const own = pnpm(join(toolsDir(e), "pnpm-9", "node_modules", ".bin"), "9.15.9");
    const newest = pnpm(join(toolsDir(e), "bin"), "12.30.1");
    const PATH = [e.PATH, newest].join(delimiter);
    const t = await projectToolchain(dir, { env: { ...e, PATH }, bundled: inspa24 });
    expect(t.manager).toMatchObject({ path: join(own, "pnpm"), version: "9.15.9" });
    expect(t.node?.path).toBe(join(inspa24, "node"));
    // The person's own pnpm still comes first.
    const theirs = pnpm(join(root, "their-pnpm"), "8.6.0");
    expect((await projectToolchain(dir, { env: { ...e, PATH: [theirs, PATH].join(delimiter) }, bundled: inspa24 })).manager.path).toBe(join(theirs, "pnpm"));
    // Theirs can't run a project of a later pnpm: the one that installed it does.
    const settings = project("settings", {
      "package.json": "{}",
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
      "pnpm-workspace.yaml": "allowBuilds:\n  esbuild: true\n",
    });
    const ten = pnpm(join(toolsDir(e), "pnpm-10", "node_modules", ".bin"), "10.34.10");
    const chain = await projectToolchain(settings, { env: { ...e, PATH: [theirs, PATH].join(delimiter) }, bundled: inspa24 });
    expect(chain.manager.path).toBe(join(ten, "pnpm"));
    rmSync(newest, { recursive: true });
  });

  it("asks a Corepack shim of the tools folder in the project folder, and keeps its downloads there", async () => {
    const dir = project("pnpm9", { "package.json": JSON.stringify({ packageManager: "pnpm@9.15.4" }) });
    const e = env(inspa24);
    expect(toolsDir(e).startsWith(root)).toBe(true);
    const shims = join(toolsDir(e), "bin");
    mkdirSync(shims, { recursive: true });
    // Answers like Corepack: the version pinned in the folder it runs in, else its own default.
    writeFileSync(join(shims, "pnpm"), `#!/bin/sh\ngrep -q pnpm@9.15.4 package.json 2>/dev/null && echo 9.15.4 || echo 12.0.0\n`);
    chmodSync(join(shims, "pnpm"), 0o755);
    const t = await projectToolchain(dir, { env: { ...e, PATH: `${e.PATH}${delimiter}${shims}` }, bundled: inspa24 });
    expect(t.manager).toMatchObject({ name: "pnpm", version: "9.15.4", wanted: "9.15.4" });
    expect(t.env.COREPACK_HOME).toBe(join(toolsDir(e), "corepack"));
  });

  it("never runs a node or npm from the project folder through a relative PATH entry, and says it left it out", async () => {
    const dir = project("dotted", { "package.json": "{}" });
    // The project's own ./node and ./npm, which a `.` on PATH would run.
    for (const f of ["node", "npm"]) {
      writeFileSync(join(dir, f), "#!/bin/sh\necho v99.0.0\n");
      chmodSync(join(dir, f), 0o755);
    }
    const e = env(mine20, inspa24);
    const t = await projectToolchain(dir, { env: { ...e, PATH: `.${delimiter}${e.PATH}` }, bundled: inspa24 });
    expect(t.node?.path).toBe(join(mine20, "node"));
    expect(t.manager.path).toBe(join(mine20, "npm"));
    expect(t.env.PATH.split(delimiter)).not.toContain(".");
    expect(t.note).toContain('left "." out of the PATH');
    expect(t.note).not.toContain("empty");
  });

  it("says when there is no Node at all", async () => {
    const t = await projectToolchain(project("bare", { "package.json": "{}" }), { env: env(), bundled: null });
    expect(t.node).toBeNull();
    expect(t.note).toContain("Node.js is not on this computer");
  });
});

describe.skipIf(!posix)("the note names the Node that runs (QA of #1659): login PATH readable or not x the designer's Node found or not", () => {
  const slowShell = () => {
    const f = join(root, "slow-shell-4");
    writeFileSync(f, "#!/bin/sh\nsleep 30\n");
    chmodSync(f, 0o755);
    return f;
  };
  /** A login shell whose PATH is `path`. */
  const loginShell = (name: string, path: string) => {
    const f = join(root, name);
    writeFileSync(f, `#!/bin/sh\nPATH=${path}\neval "$2"\n`);
    chmodSync(f, 0o755);
    return f;
  };
  it.each([
    ["readable", "found"],
    ["readable", "not found"],
    ["unreadable", "found"],
    ["unreadable", "not found"],
  ] as const)(
    "login PATH %s, designer's Node %s",
    async (shellState, designer) => {
      const mine = fakeNode(`mine-${shellState}-${designer}`.replace(/ /g, ""), "20.11.1", "10.2.4");
      const inspa = fakeNode(`inspa-${shellState}-${designer}`.replace(/ /g, ""), "24.22.2", "11.19.1");
      const withMine = designer === "found";
      const shell =
        shellState === "readable"
          ? loginShell(`login-${designer.replace(/ /g, "")}`, [...(withMine ? [mine] : []), "/usr/bin", "/bin"].join(delimiter))
          : slowShell();
      // Unreadable: the designer's Node is only on the inherited PATH (as Homebrew's folder is for a Finder-started app).
      const inherited = [...(withMine && shellState === "unreadable" ? [mine] : []), "/usr/bin", "/bin"].join(delimiter);
      const env: NodeJS.ProcessEnv = { PATH: inherited, SHELL: shell, HOME: root, INSPA_CONFIG_DIR: configDir, [BUNDLED_BIN_ENV]: inspa };
      resetRuntimeEnv();
      try {
        const r = await prepareRuntimeEnv(env, { extras: false });
        expect(r.loginShell).toBe(shellState === "readable" ? "read" : "failed");
        const t = await projectToolchain(project(`four-${shellState}-${designer}`.replace(/ /g, ""), { "package.json": "{}" }), { env, bundled: inspa });
        const card = toolchainView(t);
        expect(card.nodeSource).toBe(withMine ? "yours" : "inspa");
        expect(t.node?.path).toBe(join(withMine ? mine : inspa, "node"));
        // What a dev script sees as process.execPath is the Node the card names.
        const ran = spawnSync("/bin/sh", ["-c", "node -p process.execPath"], { env: { PATH: t.env.PATH }, encoding: "utf8" }).stdout.trim();
        expect(ran).toBe(t.node?.path);
        if (shellState === "readable") expect(t.note).toBeNull();
        else {
          expect(t.note).toContain("could not read your shell's PATH");
          expect(t.note).toContain(`This project runs with Node.js ${card.node} ${withMine ? "on this computer" : "that comes with Inspa"}.`);
          expect(t.note).not.toContain(withMine ? "that comes with Inspa" : "on this computer");
        }
      } finally {
        resetRuntimeEnv();
      }
    },
    60_000,
  );
});

describe("the launcher's own runtime", () => {
  it("is bundled only when INSPA_BUNDLED_BIN is the running Node's folder", () => {
    expect(launcherRuntime({}).bundled).toBe(false);
    expect(launcherRuntime({}).node).toBe(process.versions.node);
    expect(bundledBin({ [BUNDLED_BIN_ENV]: join(root, "nope") })).toBeNull();
    const here = launcherRuntime({ [BUNDLED_BIN_ENV]: join(process.execPath, "..") });
    expect(here.bundled).toBe(true);
  });

  it.skipIf(!posix)("reads the login shell's PATH between markers, and gives up on a shell that hangs", async () => {
    const shell = join(root, "fake-shell");
    writeFileSync(shell, `#!/bin/sh\necho "Welcome!"\nPATH=/from/login:/usr/bin\neval "$2"\n`);
    chmodSync(shell, 0o755);
    expect(await readLoginShellPath({ shell, env: { PATH: "/usr/bin:/bin" } })).toBe("/from/login:/usr/bin");
    const slow = join(root, "slow-shell");
    writeFileSync(slow, "#!/bin/sh\nsleep 5\n");
    chmodSync(slow, 0o755);
    const t0 = Date.now();
    expect(await readLoginShellPath({ shell: slow, timeoutMs: 300, env: { PATH: "/usr/bin:/bin" } })).toBeNull();
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(await readLoginShellPath({ shell: join(root, "no-such-shell") })).toBeNull();
  });
});

// AC of #1469: the app's own runtime, with no Node on PATH, opens a Vite project and its dev server answers.
// Needs the bundle (`node apps/desktop/scripts/bundle-runtime.mjs`), so it is skipped where there is none (CI).
// It runs on a copy outside the repo: inside it, Node would find missing packages in product/node_modules.
const RESOURCES = fileURLToPath(new URL("../../../../apps/desktop/src-tauri/resources/", import.meta.url));
const VITE = fileURLToPath(new URL("../../../../node_modules/vite/package.json", import.meta.url));
const haveBundle =
  posix && existsSync(join(RESOURCES, "runtime", "bin", "node")) && existsSync(join(RESOURCES, "app", "node_modules", "inspa", "bin", "inspa.js"));

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the routes' answers, read loosely
type Json = Record<string, any>;

describe.skipIf(!haveBundle || !existsSync(VITE))("the bundled runtime with no Node on PATH", () => {
  let copy: string;
  let child: ReturnType<typeof spawn> | null = null;
  beforeAll(() => {
    copy = mkdtempSync(join(tmpdir(), "inspa-bundled-"));
    cpSync(join(RESOURCES, "runtime"), join(copy, "runtime"), { recursive: true });
    cpSync(join(RESOURCES, "app"), join(copy, "app"), { recursive: true });
  }, 120_000);
  afterAll(async () => {
    if (child?.pid && child.exitCode === null) {
      child.kill("SIGTERM");
      await new Promise((r) => child?.once("exit", r));
    }
    rmSync(copy, { recursive: true, force: true });
  });

  it("opens a Vite project on the app's Node, says so, and its dev server answers", async () => {
    // A Vite project whose packages are the repo's own (a link: no download), outside the repo.
    const app = join(copy, "site");
    mkdirSync(app);
    writeFileSync(join(app, "package.json"), JSON.stringify({ name: "site", private: true, type: "module", scripts: { dev: "vite" } }));
    writeFileSync(join(app, "vite.config.js"), "export default {};\n");
    writeFileSync(join(app, "index.html"), "<!doctype html><title>bundled</title><h1>Hello from the bundled runtime</h1>");
    symlinkSync(join(dirname(VITE), ".."), join(app, "node_modules"), "dir");
    const bin = join(copy, "runtime", "bin");
    const env = {
      PATH: "/usr/bin:/bin",
      HOME: join(copy, "home"),
      INSPA_CONFIG_DIR: join(copy, "config"),
      [BUNDLED_BIN_ENV]: bin,
      INSPA_LOGIN_SHELL: "0",
      INSPA_AGENT: "fake",
      INSPA_SKIP_BROWSER_CHECK: "1",
    };
    mkdirSync(env.HOME);
    expect(spawnSync("/bin/sh", ["-c", "command -v node"], { env }).status).not.toBe(0);
    child = spawn(join(bin, "node"), [join(copy, "app", "node_modules", "inspa", "bin", "inspa.js"), "desktop", "--port", "0", "--no-open", "--json"], {
      env,
      stdio: ["pipe", "pipe", "pipe"],
      cwd: copy,
    });
    let err = "";
    child.stderr?.on("data", (b: Buffer) => (err += b.toString()));
    const line = await new Promise<string>((resolve, reject) => {
      let out = "";
      child!.stdout?.on("data", (b: Buffer) => {
        out += b.toString();
        if (out.includes("\n")) resolve(out.split("\n")[0]!);
      });
      child!.once("exit", (code) => reject(new Error(`launcher exited ${code}: ${err}`)));
    });
    const { url, token } = JSON.parse(line) as { url: string; token: string };
    const call = async (method: string, route: string, body?: unknown) => {
      const res = await fetch(new URL(route, url), {
        method,
        headers: { "content-type": "application/json", "x-inspa-token": token },
        body: body ? JSON.stringify(body) : undefined,
      });
      return (await res.json()) as Json;
    };
    const health = await call("GET", "/api/launcher/health");
    expect(health.runtime).toMatchObject({ bundled: true });
    expect(health.runtime.node).toMatch(/^24\./);
    await call("POST", "/api/launcher/devserver/start", { path: app });
    let view: Json = {};
    for (let i = 0; i < 150 && view.state !== "running" && view.state !== "crashed" && !view.error; i++) {
      await new Promise((r) => setTimeout(r, 200));
      view = await call("GET", `/api/launcher/devserver?path=${encodeURIComponent(app)}`);
    }
    expect(view.state, `${JSON.stringify(view)}\n${err}`).toBe("running");
    expect(view.toolchain).toMatchObject({ nodeSource: "inspa", manager: "npm" });
    expect(view.toolchain.node).toMatch(/^24\./);
    expect(await (await fetch(view.url)).text()).toContain("Hello from the bundled runtime");
    await call("POST", "/api/launcher/devserver/stop", { path: app });
  }, 120_000);
});
