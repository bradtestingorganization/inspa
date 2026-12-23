/** Where exports are saved, and showing them in the computer's file manager. */
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { ExportError, freeName } from "@inspa/core";

export const downloadsFolder = () => join(homedir(), "Downloads");

/** What was saved while Inspa ran: only these can be shown, so a page can't have any other folder opened. */
const saved = new Set<string>();
export const remember = (path: string): string => (saved.add(path), path);

/** Saves a file as `name` in Downloads, next to what is there already, and answers where. */
export async function saveToDownloads(name: string, write: (to: string) => Promise<unknown>): Promise<string> {
  try {
    await mkdir(downloadsFolder(), { recursive: true });
    const to = freeName(downloadsFolder(), name.replace(/[^\p{L}\p{N}@._-]+/gu, "-").replace(/^[-.]+/, "") || "export");
    await write(to);
    return remember(to);
  } catch {
    throw new ExportError("Inspa couldn't save to your Downloads folder. Check that it has room and that you can add files to it.");
  }
}

/** Opens the file manager on `path`; false when Inspa did not save it. */
export function showSaved(path: string): boolean {
  if (!saved.has(path)) return false;
  const [cmd, args] =
    process.platform === "darwin"
      ? ["open", ["-R", path]]
      : process.platform === "win32"
        ? ["explorer.exe", [`/select,"${path}"`]]
        : ["xdg-open", [dirname(path)]];
  // Explorer reads its own command line, so Node must not quote it again.
  const child = spawn(cmd, args, { stdio: "ignore", detached: true, windowsVerbatimArguments: true });
  child.on("error", () => undefined);
  child.unref();
  return true;
}
