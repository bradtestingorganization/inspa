/**
 * Export (editor `export/ExportMenu.tsx`) over the daemon: `/api/export` and `/api/export-images`. A browser downloads the
 * file. The desktop app's window can't, so there the daemon saves it to Downloads.
 */
import type { EditorCommands, ExportCommands } from "@inspa/editor";
import type { InspaApi } from "../api.js";
import { viewerScheme } from "../CanvasShot.js";
import { folderPickerIn, nativeFolderPicker } from "../shell/launcherLink.js";
import type { TabLink } from "../shell/tabLink.js";

const base = (path: string) => path.split(/[/\\]/).pop()!;

async function post(path: string, body: object): Promise<Response> {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => {
    throw new Error("Inspa isn't answering. Check that it's still running.");
  });
  if (res.ok) return res;
  const { error, reason } = (await res.json().catch(() => ({}))) as { error?: string; reason?: string };
  if (reason === "no-browser") throw new Error("Inspa's image tool isn't ready yet. Wait a minute, then try again.");
  throw new Error(error ?? "The export didn't work. Try again.");
}

function download(blob: Blob, name: string): void {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}

export function exportCommands(api: InspaApi, link: TabLink | null = null): Pick<EditorCommands, "exports"> {
  if (!api.exportImage) return {};
  const title = "Pick where the code goes";
  const pickFolder = link ? folderPickerIn(link, title) : nativeFolderPicker(window, title);
  const desktop = pickFolder !== null;
  const saved = async (res: Response) => {
    const { path } = (await res.json()) as { path: string };
    return { name: base(path), path };
  };
  const file = async (path: string, body: object = {}) => {
    const res = await post(path, { ...body, ...(desktop ? { save: true } : {}) });
    if (desktop) return saved(res);
    const name = decodeURIComponent(/filename\*=UTF-8''(\S+)/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "export");
    download(await res.blob(), name);
    return { name };
  };
  const exports: ExportCommands = {
    info: async () => (await fetch("/api/export")).json(),
    images: (what) => file("/api/export-images", { ...what, scheme: viewerScheme() }),
    patch: () => file("/api/export/patch"),
    zip: () => file("/api/export/zip"),
    folder: async (folder) => saved(await post("/api/export/folder", { folder })),
    show: async (path) => void (await post("/api/export/show", { path })),
    ...(pickFolder ? { pickFolder } : {}),
  };
  return { exports };
}
