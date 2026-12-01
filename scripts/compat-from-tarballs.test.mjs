// scripts/compat/from-tarballs.mjs (#1641): the app it installs pins every Inspa package to the tarballs.
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { installCommand, PMS, pnpmWorkspaceYaml, tarballAppPackage } from "./compat/from-tarballs.mjs";
import { PACKAGES, PINNED } from "./compat/packages.mjs";

const ROOT = join(import.meta.dirname, "..");
const tarballs = {
  "@inspa/agents": "/t/agents.tgz",
  "@inspa/core": "/t/core.tgz",
  "@inspa/data": "/t/data.tgz",
  "@inspa/protocol": "/t/protocol.tgz",
  "@inspa/overlay": "/t/overlay.tgz",
  "@inspa/ui": "/t/ui.tgz",
  "@inspa/vite-plugin": "/t/plugin.tgz",
  inspa: "/t/inspa.tgz",
};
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

  it("pins @inspa/protocol, which the plugin depends on, in every package manager (#57)", () => {
    expect(tarballAppPackage(fixture, tarballs, "npm").overrides).toMatchObject({ "@inspa/protocol": "file:/t/protocol.tgz" });
    expect(tarballAppPackage(fixture, tarballs, "yarn").resolutions).toMatchObject({ "@inspa/protocol": "file:/t/protocol.tgz" });
    expect(pnpmWorkspaceYaml(tarballs)).toContain('"@inspa/protocol": "file:/t/protocol.tgz"');
  });

  it("pins exactly the installed packages, and no pin is left without a tarball", () => {
    expect(PINNED).toEqual(["@inspa/protocol", "@inspa/agents", "@inspa/core", "@inspa/data", "@inspa/overlay", "@inspa/vite-plugin", "@inspa/ui", "inspa"]);
    expect(Object.keys(tarballAppPackage(fixture, tarballs, "npm").overrides).sort()).toEqual([...PINNED].sort());
    expect(pnpmWorkspaceYaml(tarballs)).not.toContain("undefined");
  });

  it("packs every @inspa dependency of a packed package, and packs it first", () => {
    const order = PACKAGES.map((p) => p.name);
    for (const [i, p] of PACKAGES.entries()) {
      const manifest = JSON.parse(readFileSync(join(ROOT, p.dir, "package.json"), "utf8"));
      expect(manifest.name).toBe(p.name);
      for (const f of p.required.filter((f) => !f.startsWith("dist/"))) expect(existsSync(join(ROOT, p.dir, f)), `${p.dir}/${f}`).toBe(true);
      const internal = Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies }).filter((d) => d === "inspa" || d.startsWith("@inspa/"));
      for (const dep of internal) {
        expect(order, `${p.name} depends on ${dep}`).toContain(dep);
        expect(order.indexOf(dep), `${dep} is packed before ${p.name}`).toBeLessThan(i);
        if (p.install !== false) expect(PINNED, `${p.name} is pinned, so ${dep} is too`).toContain(dep);
      }
    }
  });
});
