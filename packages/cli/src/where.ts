/**
 * `inspa where` (ON-7b, #1671): how the inspa command is reached on this machine.
 *
 *  - `shim`: an `inspa` on PATH (the desktop app's "Install the inspa command" shim, a symlink or
 *    a `.cmd`, or a global npm install). Lines inspa prints can say `inspa …`.
 *  - `npx`: no `inspa` on PATH, but the project has one in `node_modules/.bin` (cwd or a parent),
 *    so `npx inspa …` works there.
 *  - `none`: neither. This CLI still runs as `node <its own bin/inspa.js>`.
 *
 * The desktop app reads `inspa where --json`; doctor reports the same (`command` line).
 * `node_modules/.bin` folders on PATH are skipped: npm puts them there for its scripts only.
 */
import { realpathSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { CliIO } from "./index.js";

export type InspaReach =
  | { how: "shim"; path: string; target: string }
  | { how: "npx"; path: string; target: string }
  | { how: "none" };

export interface WhereDeps {
  env: Record<string, string | undefined>;
  platform: NodeJS.Platform | string;
  cwd: string;
  /** True when `file` is a file this user can run (Windows: any file). */
  isExecutable(file: string): boolean;
  /** The real path of `file` (symlinks resolved); the path itself when it can't be resolved. */
  realpath(file: string): string;
}

export function nodeWhereDeps(cwd: string, env: Record<string, string | undefined> = process.env): WhereDeps {
  return {
    env,
    platform: process.platform,
    cwd,
    isExecutable: (file) => {
      try {
        const st = statSync(file);
        return st.isFile() && (process.platform === "win32" || (st.mode & 0o111) !== 0);
      } catch {
        return false;
      }
    },
    realpath: (file) => {
      try {
        return realpathSync(file);
      } catch {
        return file;
      }
    },
  };
}

const isScriptBin = (dir: string) => /(^|[/\\])node_modules[/\\]\.bin[/\\]?$/.test(dir);

function pathApi(platform: string) {
  return platform === "win32" ? path.win32 : path.posix;
}

/** The names `inspa` answers to in a folder on this platform. */
function names(deps: WhereDeps): string[] {
  if (deps.platform !== "win32") return ["inspa"];
  const exts = (deps.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean);
  return exts.map((e) => `inspa${e.toLowerCase()}`);
}

function findIn(dir: string, deps: WhereDeps): string | undefined {
  const p = pathApi(String(deps.platform));
  for (const name of names(deps)) {
    const file = p.join(dir, name);
    if (deps.isExecutable(file)) return file;
  }
  return undefined;
}

/** How inspa is reached from `deps.cwd`: a shim on PATH first, then the project's own npx bin. */
export function whereInspa(deps: WhereDeps): InspaReach {
  const p = pathApi(String(deps.platform));
  const sep = deps.platform === "win32" ? ";" : ":";
  const envPath = deps.env.PATH ?? deps.env.Path ?? "";
  for (const dir of envPath.split(sep)) {
    if (!dir || isScriptBin(dir)) continue;
    const hit = findIn(dir, deps);
    if (hit) return { how: "shim", path: hit, target: deps.realpath(hit) };
  }
  for (let dir = p.resolve(deps.cwd); ; dir = p.dirname(dir)) {
    const hit = findIn(p.join(dir, "node_modules", ".bin"), deps);
    if (hit) return { how: "npx", path: hit, target: deps.realpath(hit) };
    if (p.dirname(dir) === dir) return { how: "none" };
  }
}

/** This CLI's own `bin/inspa.js`, symlinks resolved (from `src/` in tests and `dist/` when built alike). */
export function ownBin(): string {
  const bin = fileURLToPath(new URL("../bin/inspa.js", import.meta.url));
  try {
    return realpathSync(bin);
  } catch {
    return bin;
  }
}

const quote = (w: string) => (/^[\w@%+=:,./\\-]+$/.test(w) ? w : `"${w.replace(/(["\\$`])/g, "\\$1")}"`);

/** The command line that runs `inspa <sub>` given how it is reached. */
export function commandFor(reach: InspaReach, sub = "", bin: string = ownBin(), node: string = process.execPath): string {
  const head = reach.how === "shim" ? "inspa" : reach.how === "npx" ? "npx inspa" : `${quote(node)} ${quote(bin)}`;
  return sub ? `${head} ${sub}` : head;
}

/** Where the desktop app installs the shim, for the fix lines. */
export const INSTALL_HINT = "In the inspa desktop app, choose inspa › Install the inspa command (or Settings › General).";

export const WHERE_HELP = `Usage: inspa where [--json]

Prints how the inspa command is reached on this machine:
  shim   \`inspa\` is on PATH (the desktop app's shim, or a global install)
  npx    only through this project's node_modules (\`npx inspa\`)
  none   not on PATH; run it as \`node <path to bin/inspa.js>\`

--json prints { how, path, target, command }. Exits 1 when the answer is none.
`;

export function runWhere(argv: readonly string[], io: CliIO, cwd: string, deps: WhereDeps = nodeWhereDeps(cwd)): number {
  if (argv.includes("--help") || argv.includes("-h")) {
    io.out(WHERE_HELP);
    return 0;
  }
  const unknown = argv.find((a) => a !== "--json");
  if (unknown !== undefined) {
    io.err(`inspa where: unknown option ${unknown}\n\n${WHERE_HELP}`);
    return 1;
  }
  const reach = whereInspa(deps);
  const command = commandFor(reach);
  if (argv.includes("--json")) {
    io.out(`${JSON.stringify({ ...reach, command })}\n`);
  } else if (reach.how === "none") {
    io.out(`none\nThe inspa command isn't on PATH. Run it as: ${command}\n${INSTALL_HINT}\n`);
  } else {
    const via = reach.target !== reach.path ? ` -> ${reach.target}` : "";
    io.out(`${reach.how} ${reach.path}${via}\nRun it as: ${command}\n`);
  }
  return reach.how === "none" ? 1 : 0;
}
