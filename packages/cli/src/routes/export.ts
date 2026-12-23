/**
 * Export (protocol `commands/export.ts`, core `export/project.ts`): the open design's changes as a patch, and the
 * project's code as a zip or a folder. A browser gets the file; the desktop app asks for it to be saved in Downloads.
 */
import { createReadStream } from "node:fs";
import { copyFile, constants, stat, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { ExportError, exportFolder, exportInfo, exportPatch, exportZip } from "@inspa/core";
import { exportFolderCommand, exportPatchCommand, exportZipCommand, showExportCommand } from "@inspa/protocol";
import { downloadsFolder, remember, saveToDownloads, showSaved } from "../export-save.js";
import { BadJsonError, BodyTooLargeError, bodyErrorStatus, readJsonBody, sendJson } from "../http.js";
import { isRead, reply, type RouteFactory } from "./types.js";

const attachment = (type: string, name: string, length: number) => ({
  "content-type": type,
  "content-length": length,
  "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
  "cache-control": "no-store",
});

async function answer(req: IncomingMessage, res: ServerResponse, path: string, root: string): Promise<void> {
  const body = await readJsonBody(req, { maxBytes: 10_000, empty: {} });
  const refuse = (error: string, status = 400) => sendJson(res, status, { error });
  if (path === exportPatchCommand.path) {
    const { save } = exportPatchCommand.request.parse(body);
    const { name, patch } = await exportPatch(root);
    if (save) return sendJson(res, 200, { path: await saveToDownloads(name, (to) => writeFile(to, patch, { flag: "wx" })) });
    res.writeHead(200, attachment("text/x-patch", name, patch.length));
    res.end(patch);
  } else if (path === exportZipCommand.path) {
    const { save } = exportZipCommand.request.parse(body);
    await exportZip(root, async (file, name) => {
      if (save) return sendJson(res, 200, { path: await saveToDownloads(name, (to) => copyFile(file, to, constants.COPYFILE_EXCL)) });
      res.writeHead(200, attachment("application/zip", name, (await stat(file)).size));
      await pipeline(createReadStream(file), res).catch(() => undefined); // the browser went away
    });
  } else if (path === exportFolderCommand.path) {
    const { folder } = exportFolderCommand.request.parse(body);
    const into = folder.trim().replace(/^~(?=$|[/\\])/, homedir());
    if (!isAbsolute(into)) return refuse(`Write the whole path of the folder, like ${join(homedir(), "Projects")}.`);
    sendJson(res, 200, { path: remember(await exportFolder(root, into)) });
  } else if (path === showExportCommand.path) {
    if (!showSaved(showExportCommand.request.parse(body).path)) return refuse("Inspa didn't save that.", 404);
    sendJson(res, 200, { ok: true });
  } else refuse("not found", 404);
}

export const createExportRoutes: RouteFactory = (ctx) => (req, res, path) => {
  if (path !== "/api/export" && !path.startsWith("/api/export/")) return false;
  const root = ctx.projectRoot;
  if (!root) return reply(res, { error: "no project root" }, 404);
  const failed = (e: unknown) => {
    if (res.headersSent) return res.destroy();
    if (e instanceof ExportError) return sendJson(res, 409, { error: e.message });
    if (e instanceof BodyTooLargeError || e instanceof BadJsonError || (e as Error).name === "ZodError")
      return sendJson(res, bodyErrorStatus(e), { error: "Inspa couldn't read that request." });
    console.error("Export failed:", (e as Error).message);
    sendJson(res, 500, { error: "The export didn't work. Try again." });
  };
  if (path === "/api/export") {
    if (!isRead(req)) return reply(res, { error: "method not allowed" }, 405);
    exportInfo(root).then((info) => sendJson(res, 200, { ...info, downloads: downloadsFolder() }), failed);
    return true;
  }
  if (req.method !== "POST") return reply(res, { error: "method not allowed" }, 405);
  void answer(req, res, path, root).catch(failed);
  return true;
};
