/**
 * Per-user settings (#241): what belongs to the person, not the project, in `<config dir>/settings.json`
 * (`$INSPA_CONFIG_DIR`, else `$XDG_CONFIG_HOME/inspa`, `%APPDATA%\inspa` on Windows, `~/.config/inspa`;
 * the same folder as the Cloud login and the launcher's recents).
 *
 * `{ schemaVersion: 1, agentProvider?: AgentProviderConfig }`: the cloud the agents run through
 * (agent/provider.ts). It lives here and never in the project (`.inspa/settings.json` or `inspa/`), so a
 * company's account ids and the name of its key variable never land in a repo. The key itself is never
 * stored anywhere: it stays in the user's environment.
 *
 * Read on every run, so a change applies to the next run without a restart.
 */
import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { writeFileAtomic } from "./atomic-write.js";
import { ANTHROPIC_PROVIDER, parseAgentProvider, ProviderConfigError, type AgentProviderConfig } from "./agent/provider.js";

export const USER_SETTINGS_FILE = "settings.json";
export const USER_SETTINGS_SCHEMA_VERSION = 1;

type Env = Readonly<Record<string, string | undefined>>;

/** The per-user config dir: $INSPA_CONFIG_DIR, else $XDG_CONFIG_HOME/inspa, %APPDATA%\inspa, ~/.config/inspa. */
export function userConfigDir(env: Env = process.env, platform: string = process.platform, home: string = homedir()): string {
  const join = platform === "win32" ? path.win32.join : path.posix.join;
  if (env.INSPA_CONFIG_DIR) return env.INSPA_CONFIG_DIR;
  if (env.XDG_CONFIG_HOME) return join(env.XDG_CONFIG_HOME, "inspa");
  if (platform === "win32" && env.APPDATA) return join(env.APPDATA, "inspa");
  return join(home, ".config", "inspa");
}

export function userSettingsPath(env: Env = process.env, platform: string = process.platform, home: string = homedir()): string {
  const join = platform === "win32" ? path.win32.join : path.posix.join;
  return join(userConfigDir(env, platform, home), USER_SETTINGS_FILE);
}

/** The saved provider, or why it can't be used. A missing file (or no `agentProvider`) is `anthropic`. */
export type ProviderSetting =
  | { ok: true; provider: AgentProviderConfig; file: string; saved: boolean }
  | { ok: false; error: ProviderConfigError; file: string };

export interface ReadProviderOptions {
  env?: Env;
  platform?: string;
  home?: string;
  /** Read a text file, or undefined when it does not exist (the doctor passes its own). */
  readFile?: (file: string) => string | undefined;
}

function readText(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}

/** The agent provider from the user settings file. Never throws. */
export function readAgentProvider(opts: ReadProviderOptions = {}): ProviderSetting {
  const env = opts.env ?? process.env;
  const file = userSettingsPath(env, opts.platform ?? process.platform, opts.home ?? homedir());
  const raw = (opts.readFile ?? readText)(file);
  if (raw === undefined) return { ok: true, provider: ANTHROPIC_PROVIDER, file, saved: false };
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return {
      ok: false,
      file,
      error: new ProviderConfigError(`Your inspa settings file (${file}) isn't valid JSON.`, `Fix or delete ${file}, then pick the agent provider again in Settings.`),
    };
  }
  const saved = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>).agentProvider : undefined;
  if (saved === undefined || saved === null) return { ok: true, provider: ANTHROPIC_PROVIDER, file, saved: false };
  try {
    return { ok: true, provider: parseAgentProvider(saved), file, saved: true };
  } catch (err) {
    if (err instanceof ProviderConfigError) return { ok: false, file, error: err };
    throw err;
  }
}

/**
 * Check `provider` and save it as the user's agent provider (other user settings are kept). The file is
 * written atomically and readable by the user only. Throws a {@link ProviderConfigError} on a bad provider.
 */
export async function writeAgentProvider(provider: unknown, opts: { env?: Env; platform?: string; home?: string } = {}): Promise<AgentProviderConfig> {
  const next = parseAgentProvider(provider);
  const env = opts.env ?? process.env;
  const file = userSettingsPath(env, opts.platform ?? process.platform, opts.home ?? homedir());
  let current: Record<string, unknown> = {};
  const raw = readText(file);
  if (raw !== undefined) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) current = parsed as Record<string, unknown>;
    } catch {
      /* an unreadable file is replaced */
    }
  }
  const out = { ...current, schemaVersion: USER_SETTINGS_SCHEMA_VERSION, agentProvider: next };
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await writeFileAtomic(file, JSON.stringify(out, null, 2) + "\n", "utf8", 0o600);
  return next;
}
