/**
 * Which inspa command works on this machine now (ON-7). The format and P-03's switch live in
 * `@inspa/protocol` (`inspaCommand`, `INSPA_PUBLISHED_COMMAND`); this adds the Node half:
 * `inspa` when it is on PATH (the desktop shim, or a global npm install), else this Node with the
 * running CLI's own `bin/inspa.js`, which works before anything is published.
 *
 * Use it for lines read on this machine (terminal output, MCP tool messages, `.mcp.json`, agent
 * hooks). Lines read elsewhere (a PR comment, a hand-off folder) use the published form.
 */
import { statSync } from "node:fs";
import path from "node:path";
import { INSPA_PUBLISHED_COMMAND, inspaCommand, inspaCommandParts, type InspaLauncher } from "@inspa/protocol";

/** A `node_modules/.bin` folder: npm and npx put one on PATH for their scripts only, so it doesn't count. */
const isScriptBin = (dir: string) => /(^|[/\\])node_modules[/\\]\.bin[/\\]?$/.test(dir);

/**
 * Whether an executable called `name` is on `envPath` (Windows: with one of PATHEXT's extensions).
 * `node_modules/.bin` folders are skipped: a command found only there works inside `npm run`, not
 * in the person's terminal or for an agent that starts it.
 */
export function isOnPath(name: string, envPath: string = process.env.PATH ?? "", platform: NodeJS.Platform = process.platform): boolean {
  const exts = platform === "win32" ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").filter(Boolean) : [""];
  const sep = platform === "win32" ? ";" : ":";
  for (const dir of envPath.split(sep)) {
    if (!dir || isScriptBin(dir)) continue;
    for (const ext of exts) {
      try {
        const st = statSync(path.join(dir, name + ext));
        if (st.isFile() && (platform === "win32" || (st.mode & 0o111) !== 0)) return true;
      } catch {
        // not here
      }
    }
  }
  return false;
}

export interface ResolveInspaLauncherOptions {
  /** PATH to search; default `process.env.PATH`. */
  envPath?: string;
  /** The CLI's `bin/inspa.js`; default the one this process was started with, if any. */
  bin?: string;
  /** The Node to run it with; default `process.execPath` (the desktop app bundles its own). */
  node?: string;
  platform?: NodeJS.Platform;
}

/** The running process's own `bin/inspa.js`, when it was started through it. */
function startedBin(): string | undefined {
  const a = process.argv[1];
  return a && /(^|[/\\])inspa(\.js)?$/.test(a) ? path.resolve(a) : undefined;
}

/** How inspa is reached here: on PATH, else Node plus the CLI's bin. Pure given its options. */
export function resolveInspaLauncher(opts: ResolveInspaLauncherOptions = {}): InspaLauncher {
  const word = INSPA_PUBLISHED_COMMAND.split(/\s+/)[0]!;
  if (isOnPath(word, opts.envPath, opts.platform)) return { kind: "path" };
  const bin = opts.bin ?? startedBin();
  if (!bin) return { kind: "path" };
  return { kind: "node", node: opts.node ?? process.execPath, bin: path.resolve(bin) };
}

const cache = new Map<string, InspaLauncher>();

/** {@link resolveInspaLauncher} for this process, looked up once per `bin`. */
export function localInspaLauncher(bin?: string): InspaLauncher {
  const key = bin ?? "";
  let hit = cache.get(key);
  if (!hit) cache.set(key, (hit = resolveInspaLauncher({ bin })));
  return hit;
}

/** The inspa command line (with `sub`) that runs on this machine now. */
export function localInspaCommand(sub?: string, bin?: string): string {
  return inspaCommand(sub, localInspaLauncher(bin));
}

/** {@link localInspaCommand} as `{ command, args }`, for config files (`.mcp.json`, hooks). */
export function localInspaCommandParts(sub?: string, bin?: string): { command: string; args: string[] } {
  return inspaCommandParts(sub ?? [], localInspaLauncher(bin));
}
