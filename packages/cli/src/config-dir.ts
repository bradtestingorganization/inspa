/**
 * The per-user Inspa config folder (`$INSPA_CONFIG_DIR`, `$XDG_CONFIG_HOME/inspa`, `%APPDATA%\inspa`, or `~/.config/inspa`).
 * Extracted from `cloud-auth.ts` so non-cloud CLI modules keep using it after Inspa Cloud is removed from the editor.
 */
import { homedir } from "node:os";
import { join } from "node:path";

export type Env = Readonly<Record<string, string | undefined>>;

/** The per-user config dir: $INSPA_CONFIG_DIR, else $XDG_CONFIG_HOME/inspa, %APPDATA%\inspa, ~/.config/inspa. */
export function configDir(env: Env = process.env, platform: NodeJS.Platform = process.platform, home: string = homedir()): string {
  if (env.INSPA_CONFIG_DIR) return env.INSPA_CONFIG_DIR;
  if (env.XDG_CONFIG_HOME) return join(env.XDG_CONFIG_HOME, "inspa");
  if (platform === "win32" && env.APPDATA) return join(env.APPDATA, "inspa");
  return join(home, ".config", "inspa");
}
