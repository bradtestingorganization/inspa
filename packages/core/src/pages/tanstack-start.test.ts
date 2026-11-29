/**
 * #445 FR-17 "Snapshot": a TanStack Start app has no snapshot build yet (Decisions › Frameworks lists it "in full", so
 * this is a stopgap, not support). It has a vite.config, so without this check it took the plain Vite path and failed
 * on a build with no index.html. It is now detected and refused plainly, with the Live and Private fallbacks, before
 * anything is built or pushed. The project carries only a package.json and a stub vite.config: nothing is installed,
 * and the remote is a local bare repo, so GitHub is never called.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isTanStackStartApp, isViteApp } from "./build.js";
import { isNextApp } from "./next-export.js";
import { isReactRouterApp } from "./react-router-export.js";
import { publishSnapshot, type SnapshotFrame, SnapshotRefusedError } from "./snapshot.js";
import { classifyPagesSupport } from "./support.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = (prefix: string) => {
  const d = mkdtempSync(path.join(tmpdir(), prefix));
  dirs.push(d);
  return d;
};

function project(deps: Record<string, string>, devDeps: Record<string, string> = {}, files: Record<string, string> = {}): string {
  const root = tmp("inspa-tss-app-");
  writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({
      name: "app",
      type: "module",
      dependencies: deps,
      devDependencies: devDeps,
    }),
  );
  writeFileSync(path.join(root, "vite.config.ts"), "export default {};\n");
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(root, name), text);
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

describe("TanStack Start snapshots (#445)", () => {
  it("detects a Start app by any of its packages, in dependencies or devDependencies", () => {
    expect(isTanStackStartApp(project({ "@tanstack/react-start": "^1.0.0", react: "^19.0.0" }))).toBe(true);
    expect(isTanStackStartApp(project({ "@tanstack/solid-start": "^1.0.0" }))).toBe(true);
    expect(isTanStackStartApp(project({}, { "@tanstack/start": "^1.0.0" }))).toBe(true);
    expect(isTanStackStartApp(project({ "@tanstack/react-router": "^1.0.0", vite: "^6.0.0" }))).toBe(false);
    expect(isTanStackStartApp(tmp("inspa-tss-empty-"))).toBe(false);
  });

  it("leaves the other kinds' detection as it was", () => {
    const spa = project({ react: "^19.0.0" }, { vite: "^6.0.0" });
    expect([isViteApp(spa), isReactRouterApp(spa), isNextApp(spa), isTanStackStartApp(spa)]).toEqual([true, false, false, false]);
    const rr = project({}, { "@react-router/dev": "^7.0.0" });
    expect([isReactRouterApp(rr), isTanStackStartApp(rr)]).toEqual([true, false]);
    const next = project({ next: "^15.0.0" }, {}, { "next.config.mjs": "export default {};\n" });
    expect([isNextApp(next), isTanStackStartApp(next)]).toEqual([true, false]);
  });

  it("refuses a Start app plainly, with the fallbacks, before anything is built or pushed", async () => {
    const root = project({ "@tanstack/react-start": "^1.0.0" }, { vite: "^6.0.0" });
    const remote = bareRemote();
    const r = publishSnapshot({
      root,
      remote,
      title: "Shop",
      frames,
      publicAcknowledged: true,
      support: live,
      env: new Map(),
    });
    await expect(r).rejects.toThrow(SnapshotRefusedError);
    await expect(r).rejects.toThrow(
      "Snapshots can't build TanStack Start apps yet, so this one can't be shared as a snapshot. Share a Live or Private link instead.",
    );
    expect(() =>
      execFileSync("git", ["rev-parse", "inspa-pages"], {
        cwd: remote,
        stdio: "ignore",
      }),
    ).toThrow();
  });

  it("still asks for the public notice and reports Pages problems first", async () => {
    const root = project({ "@tanstack/react-start": "^1.0.0" });
    const remote = bareRemote();
    const unacked = await publishSnapshot({
      root,
      remote,
      title: "Shop",
      frames,
      publicAcknowledged: false,
      support: live,
    });
    expect(unacked).toMatchObject({
      ok: false,
      reason: "public-unacknowledged",
    });
    const privateFree = classifyPagesSupport({
      owner: "acme",
      repo: "shop",
      private: true,
      plan: "free",
      pages: null,
    });
    const blocked = await publishSnapshot({
      root,
      remote,
      title: "Shop",
      frames,
      publicAcknowledged: true,
      support: privateFree,
    });
    expect(blocked).toMatchObject({ ok: false, reason: "unsupported" });
  });
});
