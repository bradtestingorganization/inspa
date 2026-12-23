/** Move a folder to the computer's own Trash, where the person can take it back out. Never deletes anything. */
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { OpenError } from "./session.js";

export async function moveToTrash(
  folder: string,
  { platform = process.platform, home = homedir() }: { platform?: NodeJS.Platform; home?: string } = {},
): Promise<void> {
  const inside = path.relative(folder, home);
  // The home folder, or one it is in.
  if (!inside || !(inside.startsWith("..") || path.isAbsolute(inside)))
    throw new OpenError(400, "This folder holds more than the project, so Inspa won't delete it.");
  if (platform === "win32") {
    const script =
      "Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($env:INSPA_TRASH, 'OnlyErrorDialogs', 'SendToRecycleBin')";
    await promisify(execFile)("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
      env: { ...process.env, INSPA_TRASH: folder },
      windowsHide: true,
    }).catch(() => {
      throw refused();
    });
    return;
  }
  const trash = platform === "darwin" ? path.join(home, ".Trash") : path.join(process.env.XDG_DATA_HOME || path.join(home, ".local", "share"), "Trash");
  const files = platform === "darwin" ? trash : path.join(trash, "files");
  const base = path.basename(folder);
  let name = base;
  for (let n = 2; existsSync(path.join(files, name)); n++) name = `${base} ${n}`;
  const info = path.join(trash, "info", `${name}.trashinfo`);
  try {
    mkdirSync(files, { recursive: true, mode: 0o700 });
    if (platform !== "darwin") {
      mkdirSync(path.dirname(info), { recursive: true, mode: 0o700 });
      const at = folder.split("/").map(encodeURIComponent).join("/");
      writeFileSync(info, `[Trash Info]\nPath=${at}\nDeletionDate=${new Date().toISOString().slice(0, 19)}\n`);
    }
    renameSync(folder, path.join(files, name));
  } catch {
    if (platform !== "darwin") rmSync(info, { force: true });
    throw refused();
  }
}

const refused = () => new OpenError(500, "The folder couldn't be moved to the Trash. Nothing was deleted. Close what uses it, or delete it yourself.");
