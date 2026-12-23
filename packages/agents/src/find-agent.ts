/**
 * Find the agent the designer already has (#1390, ON-3). The desktop build installs inspa with `--omit=optional`
 * (apps/desktop/scripts/bundle-runtime.mjs), which leaves out the Claude Code and Codex executables the SDKs would
 * otherwise bring, so the app looks for one itself, in this order:
 *  1. `INSPA_CLAUDE_PATH` / `INSPA_CODEX_PATH`, when set (an explicit choice);
 *  2. the user's own install: every folder on PATH, then the usual install folders (the vendor installers' and
 *     package managers' bin folders, which a GUI app's PATH often leaves out);
 *  3. a copy inspa fetched itself ("Get Claude Code", agent-fetch.ts) in the app's data folder.
 * Nothing found: undefined, and the SDK falls back to the executable it ships with (present in a dev install from
 * `npm ci`, absent in the desktop build, where the run then fails as `not-installed` and setup offers the download).
 *
 * Auth rule (research §5): inspa runs the user's own Claude Code with its own login; it never mints, stores or
 * proxies OAuth tokens. Finding the executable changes nothing about that.
 *
 * Pure apart from `deps.isFile`/`deps.readDir`, so it is table-tested with a fake file system.
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { delimiter as hostDelimiter, join as hostJoin, posix, win32 } from "node:path";

export type AgentBinary = "claude" | "codex";

export interface FindAgentDeps {
  env: Record<string, string | undefined>;
  platform: NodeJS.Platform | string;
  homeDir: string;
  /** The folder fetched agents live in (`<data>/claude/<version>/claude`); undefined = none. */
  dataDir?: string;
  isFile(path: string): boolean;
  readDir(path: string): string[];
}

export function nodeFindAgentDeps(dataDir?: string): FindAgentDeps {
  return {
    env: process.env,
    platform: process.platform,
    homeDir: homedir(),
    ...(dataDir ? { dataDir } : {}),
    isFile: (p) => {
      try {
        return statSync(p).isFile();
      } catch {
        return false;
      }
    },
    readDir: (p) => {
      try {
        return existsSync(p) ? readdirSync(p) : [];
      } catch {
        return [];
      }
    },
  };
}

/** Where the executable was found: the user's own (`path`, `folder`), inspa's fetched copy, or an explicit override. */
export interface FoundAgent {
  path: string;
  source: "override" | "path" | "folder" | "fetched";
}

const OVERRIDE_ENV: Record<AgentBinary, string> = { claude: "INSPA_CLAUDE_PATH", codex: "INSPA_CODEX_PATH" };

function pathApi(platform: string) {
  return platform === "win32" ? win32 : posix;
}

/** The file names an executable can have on `platform`. Never npm's `.cmd`: Node refuses to spawn one (EINVAL). */
function exeNames(bin: AgentBinary, platform: string): string[] {
  return platform === "win32" ? [`${bin}.exe`] : [bin];
}

/** What npm's `claude.cmd` runs, from the folder it is in (`cli.js` before Claude Code shipped as an .exe). */
const NPM_CLAUDE_WIN = ["claude.cmd", "node_modules/@anthropic-ai/claude-code/bin/claude.exe", "node_modules/@anthropic-ai/claude-code/cli.js"] as const;

/** The usual install folders, after PATH: the vendor installers', npm's global bin, Homebrew, Bun, Volta. */
export function usualAgentFolders(bin: AgentBinary, platform: string, home: string, env: Record<string, string | undefined>): string[] {
  const p = pathApi(platform);
  if (platform === "win32") {
    const appData = env.APPDATA ?? p.join(home, "AppData", "Roaming");
    const local = env.LOCALAPPDATA ?? p.join(home, "AppData", "Local");
    return [p.join(home, ".local", "bin"), p.join(appData, "npm"), p.join(local, "Programs", bin), p.join(home, ".bun", "bin"), p.join(home, ".volta", "bin")];
  }
  return [
    p.join(home, ".local", "bin"),
    ...(bin === "claude" ? [p.join(home, ".claude", "local")] : []),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    p.join(home, ".npm-global", "bin"),
    p.join(home, ".bun", "bin"),
    p.join(home, ".volta", "bin"),
    "/usr/bin",
  ];
}

/** Compare dotted versions numerically (newest first when used in sort). */
function byVersionDesc(a: string, b: string): number {
  const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pb[i] ?? 0) - (pa[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/** The newest copy inspa fetched (`<dataDir>/<bin>/<version>/<exe>`), if any. */
export function fetchedAgentPath(bin: AgentBinary, deps: Pick<FindAgentDeps, "dataDir" | "platform" | "isFile" | "readDir">): string | undefined {
  if (!deps.dataDir) return undefined;
  const p = pathApi(deps.platform);
  const root = p.join(deps.dataDir, bin);
  for (const version of deps
    .readDir(root)
    .filter((v) => /^\d+(\.\d+)*$/.test(v))
    .sort(byVersionDesc)) {
    for (const name of exeNames(bin, deps.platform)) {
      const file = p.join(root, version, name);
      if (deps.isFile(file)) return file;
    }
  }
  return undefined;
}

/** Find `bin` (see the header for the order); undefined when there is none. */
export function findAgentExecutable(bin: AgentBinary, deps: FindAgentDeps): FoundAgent | undefined {
  const override = deps.env[OVERRIDE_ENV[bin]]?.trim();
  if (override) return { path: override, source: "override" };
  const p = pathApi(deps.platform);
  const sep = deps.platform === "win32" ? ";" : deps.platform === process.platform ? hostDelimiter : ":";
  const pathDirs = (deps.env.PATH ?? deps.env.Path ?? "").split(sep).filter(Boolean);
  const seen = new Set<string>();
  const look = (dirs: string[], source: FoundAgent["source"]): FoundAgent | undefined => {
    for (const dir of dirs) {
      if (seen.has(dir)) continue;
      seen.add(dir);
      for (const name of exeNames(bin, deps.platform)) {
        const file = p.join(dir, name);
        if (deps.isFile(file)) return { path: file, source };
      }
      if (bin !== "claude" || deps.platform !== "win32" || !deps.isFile(p.join(dir, NPM_CLAUDE_WIN[0]))) continue;
      for (const inside of NPM_CLAUDE_WIN.slice(1)) {
        const file = p.join(dir, inside);
        if (deps.isFile(file)) return { path: file, source };
      }
    }
    return undefined;
  };
  const fetched = fetchedAgentPath(bin, deps);
  return (
    look(pathDirs, "path") ??
    look(usualAgentFolders(bin, deps.platform, deps.homeDir, deps.env), "folder") ??
    (fetched ? { path: fetched, source: "fetched" } : undefined)
  );
}

/** The default folder for fetched agents under inspa's per-user config folder (core `userConfigDir`). */
export function agentDataDir(configDir: string): string {
  return hostJoin(configDir, "agents");
}

/**
 * The executable the SDK ships with (its optional per-platform package): there in a dev install from `npm ci`, not in
 * the desktop build (`--omit=optional`). The SDK runs it without being told where it is; signing in needs the path.
 */
export function bundledAgentPath(bin: AgentBinary, platform: string = process.platform, arch: string = process.arch): string | undefined {
  const name = bin === "claude" ? `@anthropic-ai/claude-agent-sdk-${platform}-${arch}` : `@openai/codex-${platform}-${arch}`;
  const exe = platform === "win32" ? `${bin}.exe` : bin;
  for (const dir of createRequire(import.meta.url).resolve.paths(name) ?? [])
    for (const pkg of [hostJoin(dir, name), hostJoin(dir, `${name}-musl`)]) {
      if (!existsSync(pkg)) continue;
      const vendor = hostJoin(pkg, "vendor");
      const files = bin === "claude" ? [hostJoin(pkg, exe)] : existsSync(vendor) ? readdirSync(vendor).map((t) => hostJoin(vendor, t, "bin", exe)) : [];
      const found = files.find((f) => existsSync(f));
      if (found) return found;
    }
  return undefined;
}
