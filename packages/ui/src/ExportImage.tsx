/**
 * Export as PNG (#471): share a piece of the UI without a hand-made screenshot. Pick 1x/2x/3x and
 * "Selection" or "Whole screen", then **Download PNG** or **Copy image**. The CLI shoots the live
 * app (session edits included) in the headless screenshot browser at the canvas size
 * (`POST /api/export-image`), clipped to the selected element. Copy uses the Clipboard API and
 * downloads instead when it isn't available. The file is `<component-or-tag>-<route>@<scale>x.png`.
 */
import { useState } from "react";
import type { ExportImageRequest } from "./api.js";

export type ExportScale = 1 | 2 | 3;
export type ExportTarget = "selection" | "screen";

export interface ExportImageProps {
  /** The selected element; null = only "Whole screen" is possible. */
  selection: { src: string; tag: string; component?: string; usage?: string } | null;
  exportImage: (req: ExportImageRequest) => Promise<Blob>;
  /** The canvas route (`{ route: "/invoices" }`), as the other popovers send it. */
  route?: () => { route?: string };
  /** The canvas viewport in CSS pixels, when known. */
  viewport?: () => { width: number; height: number } | null;
  /** What to export first (the palette's "Export screen as PNG" opens on Whole screen). */
  initialTarget?: ExportTarget;
  onClose: () => void;
  /** Injectable for tests: save a blob as a file. Default: an `<a download>` click. */
  download?: (blob: Blob, filename: string) => void;
  /** Injectable for tests: put a PNG on the clipboard; false when the Clipboard API can't. */
  copy?: (blob: Blob) => Promise<boolean>;
}

const slug = (v: string) =>
  v
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);

/** `InvoiceTable-invoices@2x.png`; the root route is `home`, a whole-screen export is `screen`. */
export function exportFileName(o: { target: ExportTarget; component?: string | undefined; tag?: string | undefined; route?: string | undefined; scale: ExportScale }): string {
  const name = o.target === "screen" ? "screen" : slug(o.component || o.tag || "") || "element";
  const route = slug(o.route ?? "") || "home";
  return `${name}-${route}@${o.scale}x.png`;
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Copy a PNG with the async Clipboard API; false when the browser can't (no ClipboardItem, denied, http). */
export async function copyPng(blob: Blob): Promise<boolean> {
  const Item = (globalThis as { ClipboardItem?: typeof ClipboardItem }).ClipboardItem;
  const clipboard = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
  if (!Item || !clipboard || typeof clipboard.write !== "function") return false;
  try {
    await clipboard.write([new Item({ "image/png": blob })]);
    return true;
  } catch {
    return false;
  }
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function ExportImage({ selection, exportImage, route, viewport, initialTarget, onClose, download = downloadBlob, copy = copyPng }: ExportImageProps) {
  const [scale, setScale] = useState<ExportScale>(2);
  const [chosen, setChosen] = useState<ExportTarget>(initialTarget ?? (selection ? "selection" : "screen"));
  const [running, setRunning] = useState<"download" | "copy" | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const target: ExportTarget = selection ? chosen : "screen";
  const routeNow = route?.().route;
  const filename = exportFileName({ target, component: selection?.component, tag: selection?.tag, route: routeNow, scale });

  const run = async (how: "download" | "copy") => {
    if (running) return;
    setRunning(how);
    setError(null);
    setDone(null);
    try {
      const size = viewport?.() ?? null;
      const blob = await exportImage({
        scale,
        ...(routeNow ? { route: routeNow } : {}),
        ...(target === "selection" && selection ? { src: selection.src, ...(selection.usage ? { usage: selection.usage } : {}) } : {}),
        ...(size && size.width >= 50 && size.height >= 50 ? { width: Math.round(size.width), height: Math.round(size.height) } : {}),
      });
      if (how === "copy" && (await copy(blob))) {
        setDone(`Copied ${filename.replace(/\.png$/, "")} to the clipboard.`);
      } else {
        download(blob, filename);
        setDone(how === "copy" ? `The clipboard isn't available here, so ${filename} was downloaded instead.` : `Downloaded ${filename}.`);
      }
    } catch (e) {
      setError(`Couldn't export: ${message(e)}`);
    } finally {
      setRunning(null);
    }
  };

  return (
    <section className="ip-audit ip-export" aria-label="Export as PNG" data-testid="export-image">
      <header className="ip-audit-head">
        <strong>Export as PNG</strong>
        <span className="ip-audit-summary" data-testid="export-filename">
          {filename}
        </span>
        <button type="button" className="ip-audit-close" aria-label="Close export" title="Close" onClick={onClose}>
          ×
        </button>
      </header>
      <div className="ip-export-body">
        <div className="ip-export-row" role="group" aria-label="What to export">
          <button
            type="button"
            className="ip-insp-state"
            aria-pressed={target === "selection"}
            disabled={!selection}
            title={selection ? undefined : "Select an element on the canvas first"}
            data-testid="export-target-selection"
            onClick={() => setChosen("selection")}
          >
            Selection
          </button>
          <button type="button" className="ip-insp-state" aria-pressed={target === "screen"} data-testid="export-target-screen" onClick={() => setChosen("screen")}>
            Whole screen
          </button>
        </div>
        <div className="ip-export-row" role="group" aria-label="Scale">
          {([1, 2, 3] as const).map((s) => (
            <button key={s} type="button" className="ip-insp-state" aria-pressed={scale === s} data-testid={`export-scale-${s}`} onClick={() => setScale(s)}>
              {s}x
            </button>
          ))}
        </div>
        <div className="ip-export-actions">
          <button type="button" className="ip-toggle" data-testid="export-copy" disabled={!!running} onClick={() => void run("copy")}>
            {running === "copy" ? "Copying…" : "Copy image"}
          </button>
          <button type="button" className="ip-replace-apply" data-testid="export-download" disabled={!!running} onClick={() => void run("download")}>
            {running === "download" ? "Exporting…" : "Download PNG"}
          </button>
        </div>
        {done && (
          <p className="ip-replace-done" role="status" data-testid="export-done">
            {done}
          </p>
        )}
        {error && (
          <p className="ip-audit-note" role="alert" data-testid="export-error">
            {error}
          </p>
        )}
      </div>
    </section>
  );
}
