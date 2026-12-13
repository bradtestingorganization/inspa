// The sample app in the desktop bundle (#1396, ON-5): what resources/sample holds, and that it starts from a copy
// outside the repo after its first-use setup, with only one Node on PATH, the way the launcher starts a project.
// The setup installs four packages at the lockfile's exact versions with --prefer-offline: CI's `npm ci` has already
// put them in npm's cache, so this reads the registry only when the cache lacks them.
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// @ts-expect-error: a plain .mjs script, no declarations
import * as sample from "../scripts/sample.mjs";
// @ts-expect-error: a plain .mjs script, no declarations
import * as setup from "../scripts/sample-setup.mjs";

const PRODUCT = fileURLToPath(new URL("../../../", import.meta.url));
// The repo's node_modules stands in for the bundle's app/node_modules: @inspa/vite-plugin and what it needs.
const MODULES = join(PRODUCT, "node_modules");

let root: string;
let staged: string;

beforeAll(() => {
  // Outside the repo, so nothing resolves from the repo's node_modules (the bundle's trap).
  root = mkdtempSync(join(tmpdir(), "inspa-sample-test-"));
  staged = sample.stageSample(join(root, "resources", "sample"));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

const files = (dir: string, base = dir): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name), base) : [join(dir, e.name).slice(base.length + 1)]));

describe("resources/sample", () => {
  it("holds the template, setup.mjs and sample.json, and none of the sample's tests or repo hooks", () => {
    const all = files(staged);
    expect(all).toContain("setup.mjs");
    expect(all).toContain("sample.json");
    for (const f of [
      "ledgerly/index.html",
      "ledgerly/vite.config.ts",
      "ledgerly/tsconfig.json",
      "ledgerly/package.json",
      "ledgerly/src/main.tsx",
      "ledgerly/src/App.tsx",
      "ledgerly/src/tokens.css",
    ])
      expect(all).toContain(f);
    expect(all.filter((f) => /\.test\.|vitest|scripts\/|node_modules/.test(f))).toEqual([]);
    // Source only: well under a MiB, so the 280 MiB budget is not touched.
    expect(all.reduce((n, f) => n + readFileSync(join(staged, f)).length, 0)).toBeLessThan(1024 * 1024);
  });

  it("pins the run dependencies to the lockfile's exact versions, and runs `vite` as its dev script", () => {
    const lock = JSON.parse(readFileSync(join(PRODUCT, "package-lock.json"), "utf8"));
    const pkg = JSON.parse(readFileSync(join(staged, "ledgerly", "package.json"), "utf8"));
    expect(Object.keys(pkg.dependencies).sort()).toEqual(["@vitejs/plugin-react", "react", "react-dom", "vite"]);
    for (const [n, v] of Object.entries(pkg.dependencies)) expect(v).toBe(lock.packages[`node_modules/${n}`].version);
    expect(pkg.devDependencies).toBeUndefined();
    expect(pkg.scripts.dev).toBe("vite");
    expect(pkg.scripts.predev).toBeUndefined();
    const manifest = JSON.parse(readFileSync(join(staged, "sample.json"), "utf8"));
    expect(manifest).toMatchObject({ name: "Ledgerly", template: "ledgerly", setup: "setup.mjs", linked: ["@inspa/vite-plugin"] });
  });

  it("finds the npm next to a Node in Node's own layout", () => {
    expect(setup.npmCliNextTo("/R/runtime/bin/node", "darwin")).toBe(join("/R/runtime/bin", "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"));
    expect(setup.npmCliNextTo("/R/runtime/node.exe", "win32")).toBe(join("/R/runtime", "node_modules", "npm", "bin", "npm-cli.js"));
  });

  it("never sets up over a folder that holds other files", () => {
    const busy = join(root, "busy");
    mkdirSync(busy);
    writeFileSync(join(busy, "notes.txt"), "mine");
    expect(setup.canSetUpIn(busy)).toBe(false);
    expect(setup.canSetUpIn(join(root, "missing"))).toBe(true);
    writeFileSync(join(busy, setup.MARKER), JSON.stringify({ ready: false }));
    expect(setup.canSetUpIn(busy)).toBe(true);
  });

  it("starts from a copy outside the repo after its first-use setup, with only one Node on PATH; a second setup is a no-op", async () => {
    const to = join(root, "home", "Ledgerly");
    const nodeBin = dirname(process.execPath);
    // This machine's environment (its npm cache, any proxy) with one Node on PATH: the launcher's PATH rule for a project.
    const others = Object.entries(process.env).filter(([k]) => k.toUpperCase() !== "PATH");
    const path = process.platform === "win32" ? `${nodeBin};${process.env.SystemRoot ?? "C:\\Windows"}\\System32` : `${nodeBin}:/usr/bin:/bin`;
    const env = { ...Object.fromEntries(others), PATH: path };
    const r = await sample.setUpAndFetch({ node: process.execPath, sampleDir: staged, to, env, modules: MODULES, preferOffline: true });
    const steps = r.setup.map((s: { step: string }) => s.step);
    expect(steps[0]).toBe("copy");
    expect(steps).toContain("install");
    expect(steps).toContain("plugin");
    // A copy, so its peer `vite` resolves to the sample's own (from the bundle's app/ there is none).
    expect(lstatSync(join(to, "node_modules", "@inspa", "vite-plugin")).isSymbolicLink()).toBe(false);
    expect(r.setup.find((s: { step: string }) => s.step === "plugin").copied).toEqual(
      expect.arrayContaining(["@inspa/vite-plugin", "@inspa/overlay", "@inspa/protocol"]),
    );
    expect(r.setup.at(-1)).toMatchObject({ step: "done", name: "Ledgerly", path: to, already: false });
    expect(r.html).toContain('<div id="root"></div>');
    expect(r.invoices.length).toBeGreaterThan(0);
    expect(r.invoices[0]).toHaveProperty("customer");
    // React compiled by the sample's own Vite and plugin-react.
    expect(r.main).toContain("createRoot");
    expect(existsSync(join(to, "node_modules", ".bin"))).toBe(true);
    expect(JSON.parse(readFileSync(join(to, setup.MARKER), "utf8")).ready).toBe(true);

    const again = await sample.setUpAndFetch({ node: process.execPath, sampleDir: staged, to, env, modules: MODULES, preferOffline: true });
    expect(again.setup).toHaveLength(1);
    expect(again.setup[0]).toMatchObject({ step: "done", already: true });

    // #1812: run from a path through a symlink, as from macOS's temp folder (/var -> /private/var), setup.mjs still runs.
    if (process.platform !== "win32") {
      const link = join(root, "linked-resources");
      symlinkSync(join(root, "resources"), link);
      const linked = await sample.setUpAndFetch({ node: process.execPath, sampleDir: join(link, "sample"), to, env, modules: MODULES, preferOffline: true });
      expect(linked.setup).toEqual([expect.objectContaining({ step: "done", already: true })]);
    }
  }, 240_000);

  it("runs its main when started through a symlinked path, and only then", () => {
    const real = join(staged, "setup.mjs");
    const url = pathToFileURL(real).href;
    expect(setup.isMain(url, real)).toBe(true);
    expect(setup.isMain(url, join(staged, "sample.json"))).toBe(false);
    expect(setup.isMain(url, undefined)).toBe(false);
    if (process.platform !== "win32") {
      const link = join(root, "linked-sample");
      symlinkSync(staged, link);
      expect(setup.isMain(url, join(link, "setup.mjs"))).toBe(true);
    }
  });

  it("says why a setup failed, never with an empty reason", async () => {
    const busy = join(root, "busy-setup");
    mkdirSync(busy);
    writeFileSync(join(busy, "notes.txt"), "mine");
    await expect(sample.setUpAndFetch({ node: process.execPath, sampleDir: staged, to: busy, env: process.env, modules: MODULES })).rejects.toThrow(
      /sample setup failed: .*already holds other files/,
    );
    // A run that ended with no line at all (#1812's macOS run): its status, signal and that it printed nothing.
    expect(sample.setupFailure({ status: 0, signal: null, stdout: "", stderr: "" }, undefined)).toBe('exit status 0, no "done" step; it printed nothing');
    expect(sample.setupFailure({ status: null, signal: "SIGKILL", stdout: "", stderr: "" }, undefined)).toBe(
      'exit status none, signal SIGKILL, no "done" step; it printed nothing',
    );
    expect(sample.setupFailure({ status: 1, signal: null, stdout: '{"step":"copy"}\n', stderr: "boom\n" }, { step: "copy" })).toBe(
      'exit status 1, last step "copy", no "done"; stderr: boom; stdout: {"step":"copy"}',
    );
  });
});
