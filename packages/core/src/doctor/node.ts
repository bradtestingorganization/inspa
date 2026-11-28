/** Real (Node) implementations of `DoctorDeps`. Not unit-tested against real tools on purpose. */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, parse } from "node:path";
import { fileURLToPath } from "node:url";
import type { DoctorDeps } from "./index.js";

/** Directory @inspa/core is installed in (the Claude SDK is imported from here). */
export function coreModuleDir(): string {
  return dirname(fileURLToPath(import.meta.url));
}

/** Walk up from `fromDir` looking for `node_modules/<name>/package.json`. */
function findPackage(name: string, fromDir: string): boolean {
  let dir = fromDir;
  const { root } = parse(dir);
  for (;;) {
    if (existsSync(join(dir, "node_modules", name, "package.json"))) return true;
    if (dir === root) return false;
    const parent = dirname(dir);
    if (parent === dir) return false;
    dir = parent;
  }
}

export function nodeDoctorDeps(): DoctorDeps {
  return {
    nodeVersion: process.versions.node,
    platform: process.platform,
    env: process.env,
    homeDir: homedir(),
    exec(cmd, args, cwd) {
      const r = spawnSync(cmd, args, { cwd, encoding: "utf8", timeout: 15_000, windowsHide: true });
      if (r.error) {
        if ((r.error as NodeJS.ErrnoException).code === "ENOENT") return null;
        return { code: 1, stdout: r.stdout ?? "", stderr: String(r.error.message) };
      }
      return { code: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
    },
    readFile(path) {
      try {
        return readFileSync(path, "utf8");
      } catch {
        return undefined;
      }
    },
    resolvePackage: findPackage,
  };
}
