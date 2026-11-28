import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  firstDifference,
  generate,
  importInputs,
  pinnedPnpm,
  pnpmEnv,
  ROOT,
  workspaceDirs,
  workspaceDrift,
  workspacePatterns,
} from "./lockfile-pnpm.mjs";

const temps = [];
const tempRepo = (files) => {
  const dir = mkdtempSync(join(tmpdir(), "lockfile-pnpm-test-"));
  temps.push(dir);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
};
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("pnpm-lock.yaml from package-lock.json (#8)", () => {
  it("needs an exact pnpm in packageManager", () => {
    expect(pinnedPnpm({ packageManager: "pnpm@10.34.9" })).toBe("10.34.9");
    for (const packageManager of [undefined, "npm@10.9.0", "pnpm@10", "pnpm@^10.34.9", "pnpm@10.34.9+sha512.abc"]) {
      expect(() => pinnedPnpm({ packageManager })).toThrow(/exact pnpm/);
    }
  });

  it("reads the packages list of pnpm-workspace.yaml", () => {
    const yaml = ['# comment', 'packages:', '  - "packages/*"', "  - 'apps/*'", "  - examples/* # demo", "", "linkWorkspacePackages: true", "  - not/this"].join("\n");
    expect(workspacePatterns(yaml)).toEqual(["packages/*", "apps/*", "examples/*"]);
    expect(workspacePatterns("linkWorkspacePackages: true\n")).toEqual([]);
  });

  it("finds the folders with a package.json that the globs match", () => {
    const dir = tempRepo({
      "packages/b/package.json": "{}",
      "packages/a/package.json": "{}",
      "packages/no-manifest/README.md": "",
      "tools/package.json": "{}",
    });
    expect(workspaceDirs(dir, ["packages/*", "tools", "missing/*"])).toEqual(["packages/a", "packages/b", "tools"]);
    expect(() => workspaceDirs(dir, ["packages/**"])).toThrow(/only "dir\/\*" and "dir"/);
  });

  it("copies only the manifests and package-lock.json into the import", () => {
    const dir = tempRepo({
      "package.json": JSON.stringify({ workspaces: ["packages/*"] }),
      "pnpm-workspace.yaml": 'packages:\n  - "packages/*"\n',
      "package-lock.json": "{}",
      "packages/a/package.json": "{}",
      "packages/a/src/index.ts": "",
    });
    expect(importInputs(dir)).toEqual(["package.json", "pnpm-workspace.yaml", "package-lock.json", "packages/a/package.json"]);
  });

  it("runs the pinned pnpm's import in a clean copy, without npm's config", () => {
    const dir = tempRepo({
      "package.json": JSON.stringify({ packageManager: "pnpm@10.34.9", workspaces: ["packages/*"] }),
      "pnpm-workspace.yaml": 'packages:\n  - "packages/*"\n',
      "package-lock.json": "{}",
      "packages/a/package.json": "{}",
      "node_modules/x/package.json": "{}",
    });
    const calls = [];
    const run = (command, args, opts) => {
      calls.push({ command, args, opts });
      expect(readFileSync(join(opts.cwd, "packages/a/package.json"), "utf8")).toBe("{}");
      expect(() => readFileSync(join(opts.cwd, "node_modules/x/package.json"))).toThrow();
      writeFileSync(join(opts.cwd, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
      return { status: 0, stdout: "", stderr: "" };
    };
    expect(generate(dir, { run })).toBe("lockfileVersion: '9.0'\n");
    expect(calls).toHaveLength(1);
    expect(calls[0].command).toBe("npx");
    expect(calls[0].args).toEqual(["--yes", "pnpm@10.34.9", "import"]);
    expect(Object.keys(calls[0].opts.env).some((k) => /^npm_/i.test(k))).toBe(false);

    const failing = () => ({ status: 1, stdout: "", stderr: "ERR_PNPM_X boom" });
    expect(() => generate(dir, { run: failing })).toThrow(/pnpm@10.34.9 import failed:\nERR_PNPM_X boom/);
  });

  it("drops npm's config variables from pnpm's environment", () => {
    const env = pnpmEnv({ PATH: "/bin", npm_config_legacy_peer_deps: "true", NPM_CONFIG_CACHE: "/c", npm_command: "install" });
    expect(env).toEqual({ PATH: "/bin", COREPACK_ENABLE_STRICT: "0" });
  });

  it("points at the first differing line", () => {
    expect(firstDifference("a\nb\n", "a\nb\n")).toBe(0);
    expect(firstDifference("a\nb\n", "a\nc\n")).toBe(2);
    expect(firstDifference("a\n", "a\nb\n")).toBe(2);
  });

  it("this repo: both workspace definitions list the same globs, and pnpm is pinned", () => {
    const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
    expect(workspaceDrift(manifest, readFileSync(join(ROOT, "pnpm-workspace.yaml"), "utf8"))).toEqual([]);
    expect(workspaceDrift({ workspaces: ["packages/*"] }, 'packages:\n  - "apps/*"\n')).toHaveLength(1);
    expect(pinnedPnpm(manifest)).toMatch(/^\d+\.\d+\.\d+$/);
    expect(manifest.scripts.postinstall).toContain("lockfile-pnpm.mjs --postinstall");
  });
});
