/**
 * Export (editor `export/ExportMenu.tsx`) over the daemon: `/api/export` and `/api/export-image`. A browser downloads the
 * file. The desktop app's window can't, so there the daemon saves it to Downloads.
 */
import type { EditorCommands, ExportCommands } from "@inspa/editor";
import type { InspaApi } from "../api.js";
import { nativeFolderPicker } from "../shell/launcherLink.js";

const base = (path: string) => path.split(/[/\\]/).pop()!;

async function post(path: string, body: object): Promise<Response> {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => {
    throw new Error("Inspa isn't answering. Check that it's still running.");
  });
  if (res.ok) return res;
  const { error, reason } = (await res.json().catch(() => ({}))) as { error?: string; reason?: string };
  if (reason === "no-browser") throw new Error("Inspa's picture tool isn't ready yet. Wait a minute, then try again.");
  if (path === "/api/export-image" && reason !== "not-found" && res.status !== 409)
    throw new Error("The picture didn't work. Check that the page shows on the canvas, then try again.");
  throw new Error(error ?? "The export didn't work. Try again.");
}

function download(blob: Blob, name: string): void {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}

export function exportCommands(api: InspaApi): Pick<EditorCommands, "exports"> {
  if (!api.exportImage) return {};
  const pickFolder = nativeFolderPicker(window, "Pick where the code goes");
  const desktop = pickFolder !== null;
  const saved = async (res: Response) => {
    const { path } = (await res.json()) as { path: string };
    return { name: base(path), path };
  };
  const file = async (path: string) => {
    const res = await post(path, desktop ? { save: true } : {});
    if (desktop) return saved(res);
    const name = decodeURIComponent(/filename\*=UTF-8''(\S+)/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "export");
    download(await res.blob(), name);
    return { name };
  };
  const exports: ExportCommands = {
    info: async () => (await fetch("/api/export")).json(),
    picture: async ({ name, element, ...shot }) => {
      const as = `${name}@${shot.scale}x.png`;
      const res = await post("/api/export-image", { ...shot, ...element, ...(desktop ? { saveAs: as } : {}) });
      if (desktop) return saved(res);
      download(await res.blob(), as);
      return { name: as };
    },
    patch: () => file("/api/export/patch"),
    zip: () => file("/api/export/zip"),
    folder: async (folder) => saved(await post("/api/export/folder", { folder })),
    show: async (path) => void (await post("/api/export/show", { path })),
    ...(pickFolder ? { pickFolder } : {}),
  };
  return { exports };
}
