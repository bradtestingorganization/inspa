/**
 * Saving what a tool made (classic ExportImage.tsx): the file name an export gets, a download, the clipboard, and a
 * Blob as a `data:` URI (the crit deck's review page inlines its shots, so it needs no network).
 */
export type ExportScale = 1 | 2 | 3;

const slug = (v: string) =>
  v
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);

/** `Invoices-invoices@2x.png`; an element is named by its component or tag; the root route is `home`. */
export function exportFileName(o: { name: string; route?: string | undefined; scale: ExportScale }): string {
  return `${slug(o.name) || "screen"}-${slug(o.route ?? "") || "home"}@${o.scale}x.png`;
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

/** A Blob as a `data:image/…` URI; an image served without its type is taken as a PNG (the shots are PNGs). */
export function blobDataUri(blob: Blob): Promise<string> {
  const typed = blob.type.startsWith("image/") ? blob : new Blob([blob], { type: "image/png" });
  return new Promise((ok, fail) => {
    const r = new FileReader();
    r.onerror = () => fail(r.error ?? new Error("Couldn't read the screenshot"));
    r.onload = () => ok(String(r.result));
    r.readAsDataURL(typed);
  });
}

export const errorText = (e: unknown): string => (e instanceof Error && e.message ? e.message : String(e));
