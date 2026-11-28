// Builds one toolchain's app in the work folder and installs its dependencies.
import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

export function setupApp(tc, work) {
  const dir = join(work, tc.name);
  mkdirSync(join(dir, "src"), { recursive: true });
  cpSync(join(here, "shared"), join(dir, "src"), { recursive: true });
  for (const [rel, text] of Object.entries(tc.files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: `spike-${tc.name}`, private: true, type: "module", dependencies: tc.deps }, null, 2) + "\n",
  );
  if (!existsSync(join(dir, "node_modules"))) {
    const r = spawnSync("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: dir, stdio: "inherit" });
    if (r.status !== 0) throw new Error(`npm install failed for ${tc.name}`);
  }
  return dir;
}
