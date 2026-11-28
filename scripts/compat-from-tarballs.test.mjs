// scripts/compat/from-tarballs.mjs (#1641): the app it installs pins every Inspa package to the tarballs.
import { describe, expect, it } from "vitest";
import { installCommand, PMS, pnpmWorkspaceYaml, tarballAppPackage } from "./compat/from-tarballs.mjs";

const tarballs = { "@inspa/core": "/t/core.tgz", "@inspa/ui": "/t/ui.tgz", "@inspa/vite-plugin": "/t/plugin.tgz", inspa: "/t/inspa.tgz" };
const fixture = { name: "f", dependencies: { react: "19.3.1" }, devDependencies: { vite: "8.3.5" } };

describe("from-tarballs", () => {
  it("covers npm, pnpm and yarn", () => {
    expect(PMS).toEqual(expect.arrayContaining(["npm", "pnpm", "yarn"]));
    for (const pm of PMS) expect(installCommand(pm)[0]).toBe(pm);
  });

  it("adds the CLI and the plugin as tarballs and keeps the fixture's own dependencies", () => {
    const pkg = tarballAppPackage(fixture, tarballs, "npm");
    expect(pkg.dependencies).toEqual({ react: "19.3.1" });
    expect(pkg.devDependencies).toMatchObject({ vite: "8.3.5", inspa: "file:/t/inspa.tgz", "@inspa/vite-plugin": "file:/t/plugin.tgz" });
  });

  it("pins the internal dependencies to the tarballs in each package manager's own way", () => {
    expect(tarballAppPackage(fixture, tarballs, "npm").overrides).toMatchObject({ "@inspa/core": "file:/t/core.tgz", "@inspa/ui": "file:/t/ui.tgz" });
    expect(tarballAppPackage(fixture, tarballs, "yarn").resolutions).toMatchObject({ "@inspa/core": "file:/t/core.tgz" });
    const pnpm = tarballAppPackage(fixture, tarballs, "pnpm");
    expect(pnpm.overrides).toBeUndefined();
    expect(pnpmWorkspaceYaml(tarballs)).toContain('"@inspa/core": "file:/t/core.tgz"');
  });
});
