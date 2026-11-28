import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run } from "./index.js";
import { INSTALL_COMMAND, installCommand, runInit, type InitOptions } from "./init.js";

let dir: string;
let published: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "inspa-init-"));
  // Pretend the CLI was installed from npm, so init prints the registry install command.
  published = join(dir, "node_modules", "inspa");
  // An ES-module package, as Vite's templates create: the config gets an `import` line (#1571).
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "app", type: "module" }));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** `inspa init --yes` (the diff is shown, the change is written without a question). */
async function init(opts: InitOptions = { yes: true }) {
  let out = "";
  let err = "";
  const code = await runInit({ out: (t) => (out += t), err: (t) => (err += t) }, dir, published, opts);
  return { code, out, err };
}

const CONFIG = `import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
});
`;

describe("inspa init", () => {
  it("adds the plugin, prints what changed, and is a no-op the second time", async () => {
    const file = join(dir, "vite.config.ts");
    writeFileSync(file, CONFIG);

    const first = await init();
    expect(first.code).toBe(0);
    expect(first.out).toContain("Updated vite.config.ts");
    expect(first.out).toContain(INSTALL_COMMAND);
    const edited = readFileSync(file, "utf8");
    expect(edited).toContain('import inspa from "@inspa/vite-plugin";');
    expect(edited).toContain("plugins: [react(), inspa()]");

    const second = await init();
    expect(second.code).toBe(0);
    expect(second.out).toContain("nothing to change");
    expect(readFileSync(file, "utf8")).toBe(edited);
  });

  it("finds .mjs configs", async () => {
    writeFileSync(join(dir, "vite.config.mjs"), "export default {}\n");
    expect((await init()).code).toBe(0);
    expect(readFileSync(join(dir, "vite.config.mjs"), "utf8")).toContain("plugins: [inspa()]");
  });

  it("explains when there is no vite config", async () => {
    const r = await init();
    expect(r.code).toBe(1);
    expect(r.err).toContain("no Vite config found");
    expect(r.err).toContain("vite.config.ts");
  });

  it("prints the lines to paste when it can't edit safely, and leaves the file alone", async () => {
    const file = join(dir, "vite.config.ts");
    const fn = 'import { defineConfig } from "vite";\nexport default defineConfig(() => ({}));\n';
    writeFileSync(file, fn);
    const r = await init();
    expect(r.code).toBe(1);
    expect(r.err).toContain('import inspa from "@inspa/vite-plugin";');
    expect(r.err).toContain(INSTALL_COMMAND);
    expect(readFileSync(file, "utf8")).toBe(fn);
  });

  it("is reachable as `inspa init` through the CLI's arg parser", async () => {
    writeFileSync(join(dir, "vite.config.js"), "export default { plugins: [] };\n");
    let out = "";
    const code = await run(["init", "--yes"], { out: (t) => (out += t), err: () => {} }, dir);
    expect(code).toBe(0);
    expect(out).toContain("Updated vite.config.js");
    expect(readFileSync(join(dir, "vite.config.js"), "utf8")).toContain("plugins: [inspa()]");
  });
});

describe("inspa init in a Next.js app", () => {
  it("wraps an existing next.config in withInspa and exits 0", async () => {
    const config = "/** @type {import('next').NextConfig} */\nexport default { reactStrictMode: true };\n";
    writeFileSync(join(dir, "next.config.mjs"), config);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ dependencies: { next: "15.0.0" } }));
    const r = await init();
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    expect(r.out).toContain("Updated next.config.mjs");
    expect(r.out).toContain("@inspa/next");
    const after = readFileSync(join(dir, "next.config.mjs"), "utf8");
    expect(after).toContain("@inspa/next");
    expect(after).toContain("export default withInspa({ reactStrictMode: true })");
  });

  it("works with only a next dependency (no config yet)", async () => {
    writeFileSync(join(dir, "package.json"), JSON.stringify({ devDependencies: { next: "14.2.0" } }));
    const r = await init();
    expect(r.code).toBe(0);
    expect(r.out).toContain("Create next.config.mjs");
    expect(r.out).toContain("npm install -D @inspa/next");
    expect(readdirSync(dir)).toEqual(["package.json"]);
  });

  it("still edits vite.config when both are present", async () => {
    writeFileSync(join(dir, "vite.config.ts"), CONFIG);
    writeFileSync(join(dir, "next.config.js"), "module.exports = {};\n");
    const r = await init();
    expect(r.code).toBe(0);
    expect(r.out).toContain("Updated vite.config.ts");
  });
});

describe("installCommand", () => {
  function fakeCheckout(pluginName = "@inspa/vite-plugin") {
    const packages = join(dir, "inspa", "product", "packages");
    mkdirSync(join(packages, "cli"), { recursive: true });
    mkdirSync(join(packages, "vite-plugin"), { recursive: true });
    writeFileSync(join(packages, "vite-plugin", "package.json"), JSON.stringify({ name: pluginName }));
    return packages;
  }

  it("points at the checkout's vite-plugin folder when run from a local checkout", () => {
    const packages = fakeCheckout();
    expect(installCommand(join(packages, "cli"))).toBe(`npm install -D ${resolve(packages, "vite-plugin")}`);
  });

  it("uses the registry name when installed under node_modules", () => {
    expect(installCommand(join(dir, "app", "node_modules", "inspa"))).toBe(INSTALL_COMMAND);
    expect(INSTALL_COMMAND).toBe("npm install -D @inspa/vite-plugin");
  });

  it("uses the registry name when there is no sibling vite-plugin package", () => {
    mkdirSync(join(dir, "cli"));
    expect(installCommand(join(dir, "cli"))).toBe(INSTALL_COMMAND);
    const packages = fakeCheckout("something-else");
    expect(installCommand(join(packages, "cli"))).toBe(INSTALL_COMMAND);
  });

  it("quotes paths with spaces", () => {
    const packages = join(dir, "my code", "packages");
    mkdirSync(join(packages, "vite-plugin"), { recursive: true });
    writeFileSync(join(packages, "vite-plugin", "package.json"), JSON.stringify({ name: "@inspa/vite-plugin" }));
    expect(installCommand(join(packages, "cli"))).toBe(`npm install -D "${resolve(packages, "vite-plugin")}"`);
  });

  it("from this repo, init prints the local path, not the unpublished package name", async () => {
    writeFileSync(join(dir, "vite.config.ts"), CONFIG);
    let out = "";
    expect(await runInit({ out: (t) => (out += t), err: () => {} }, dir, undefined, { yes: true })).toBe(0);
    const pluginDir = realpathSync(fileURLToPath(new URL("../../vite-plugin", import.meta.url)));
    expect(out).toContain(`npm install -D ${pluginDir}`);
    expect(out).not.toContain(INSTALL_COMMAND);
  });
});
