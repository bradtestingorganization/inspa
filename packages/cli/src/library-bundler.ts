/**
 * What draws the Library's previews in an app that has no Vite (Next.js, webpack): a Vite of Inspa's own, in a process
 * beside the app. Vite is the project's when it has one, else fetched once into Inspa's tools folder.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ensureScratchDir } from "@inspa/core";
import { runTool } from "./library-add.js";
import { ensurePackageManager, toolsDir } from "./launcher/package-manager.js";

const VITE = "7";

/** Whether the project itself has the package, in its own folder or, for a design, in the app's round it. */
export function hasPackage(root: string, spec: string): boolean {
  const name = spec.split("/", spec.startsWith("@") ? 2 : 1).join("/");
  for (let dir = path.resolve(root); ; dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, "node_modules", name))) return true;
    if (dir === path.dirname(dir)) return false;
  }
}

/** Whether the project's parts can be drawn this way: it is a React app. */
export function drawsReact(root: string): boolean {
  try {
    const { dependencies = {}, devDependencies = {} } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as Record<
      string,
      Record<string, string>
    >;
    return "react" in { ...dependencies, ...devDependencies } && hasPackage(root, "react-dom");
  } catch {
    return false;
  }
}

/** Two projects opened at once wait for one download. */
let fetching: Promise<string> | undefined;
async function viteDir(root: string): Promise<string> {
  const own = path.join(root, "node_modules/vite");
  try {
    if (/^7\./.test((JSON.parse(readFileSync(path.join(own, "package.json"), "utf8")) as { version: string }).version)) return realpathSync(own);
  } catch {
    // It has none.
  }
  const home = path.join(toolsDir(), `library-vite-${VITE}`);
  const vite = path.join(home, "node_modules/vite");
  if (existsSync(path.join(vite, "package.json"))) return vite;
  fetching ??= (async () => {
    const npm = await ensurePackageManager("npm", { cwd: root });
    if (!npm.ok) throw new Error("npm isn't on this computer and couldn't be fetched.");
    mkdirSync(home, { recursive: true });
    const args = ["install", "--prefix", home, "--no-audit", "--no-fund", `vite@${VITE}`];
    const why = await runTool({ bin: npm.bin, args, cwd: home, env: { ...process.env, ...npm.env } });
    if (why) throw new Error(why);
    return vite;
  })().finally(() => (fetching = undefined));
  return fetching;
}

/**
 * Starts it, and answers its address. `stop` ends it, also while it starts. `imports` are the modules the previews will
 * ask for: Vite packs every package they need before the first, as packing one more later makes each page start over.
 */
export function startBundler(root: string, imports: () => readonly string[]): { url: Promise<string>; stop: () => void } {
  let child: ChildProcess | undefined;
  let stopped = false;
  const start = async () => {
    const vite = await viteDir(root);
    if (stopped) throw new Error("stopped");
    const entry = path.join(await ensureScratchDir(root), "cache", "preview", "all.js");
    mkdirSync(path.dirname(entry), { recursive: true });
    writeFileSync(entry, [...new Set(imports())].map((i) => `import ${JSON.stringify(i)};\n`).join(""));
    const script = fileURLToPath(new URL("./library-bundler-child.js", import.meta.url));
    const proc = spawn(process.execPath, [script, root, vite], { cwd: root, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    child = proc;
    return new Promise<string>((resolve, reject) => {
      let out = "";
      let err = "";
      proc.stderr.on("data", (d) => (err = (err + String(d)).slice(-2000)));
      proc.stdout.on("data", (d) => {
        out = (out + String(d)).slice(-2000);
        const port = /\{"port":(\d+)\}/.exec(out)?.[1];
        if (port) resolve(`http://127.0.0.1:${port}/`);
      });
      proc.once("error", reject);
      proc.once("exit", () => reject(new Error(err || "It stopped before it was ready.")));
    });
  };
  return {
    url: start(),
    stop: () => {
      stopped = true;
      child?.kill();
    },
  };
}
