/**
 * Export as PNG (master doc › E12 SF-1, a Medium sheet; classic ExportImage.tsx #471): share a piece of the UI without a
 * hand-made screenshot. Pick what (the selected elements, or whole screens: the frames you chose), 1x, 2x or 3x, then
 * **Download PNG** or **Copy image**. The engine shoots the running app, session edits included, in its headless
 * screenshot browser at the frame's size (`POST /api/export-image`), clipped to the element. Several targets download
 * one file each; Copy takes one. A browser without the Clipboard API downloads instead. The file is
 * `<component-or-screen>-<route>@<scale>x.png`.
 *
 * The engine takes no transparent background or fill (its shot is the page as it renders), so the sheet offers none.
 */
import { useContext, useMemo, useState } from "react";
import { OverlayContext, type ElementRef } from "../overlay/selection.js";
import { Sheet } from "../sheets/Sheet.js";
import { useCommands, useDoc } from "../stores.js";
import type { ExportImageRequest } from "../present/host.js";
import { copyPng, downloadBlob, errorText, exportFileName, type ExportScale } from "./files.js";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";

type What = "elements" | "screens";
interface Target {
  key: string;
  label: string;
  file: (scale: ExportScale) => string;
  req: (scale: ExportScale) => ExportImageRequest;
}

const NO_ELEMENTS = createStore<{ selection: readonly ElementRef[] }>(() => ({ selection: [] }));

export function ExportSheet({ ids, onClose, closing }: { ids: readonly string[]; onClose: () => void; closing: boolean }) {
  const tools = useCommands().tools;
  const frames = useDoc((s) => s.frames);
  const overlay = useContext(OverlayContext);
  const picked = useStore(overlay ?? NO_ELEMENTS, (s) => s.selection);
  const [scale, setScale] = useState<ExportScale>(2);
  const [chosen, setChosen] = useState<What | null>(null);
  const [running, setRunning] = useState<"download" | "copy" | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const screens = useMemo(() => ids.flatMap((id) => frames.filter((f) => f.id === id && !f.draft && f.src)), [ids, frames]);
  const hasElements = picked.length > 0;
  const what: What = chosen && (chosen === "elements" ? hasElements : screens.length > 0) ? chosen : hasElements ? "elements" : "screens";

  const targets = useMemo<Target[]>(() => {
    if (what === "elements") {
      return picked.flatMap((el, i) => {
        const f = frames.find((x) => x.id === el.frameId);
        if (!f) return [];
        return [
          {
            key: `${el.frameId}:${el.src}:${el.nth}:${i}`,
            label: el.name,
            file: (s: ExportScale) => exportFileName({ name: el.name, route: f.route, scale: s }),
            req: (s: ExportScale) => ({ scale: s, route: f.route, src: el.src, ...(el.usage ? { usage: el.usage } : {}), width: f.w, height: f.h }),
          },
        ];
      });
    }
    return screens.map((f) => ({
      key: f.id,
      label: f.name,
      file: (s: ExportScale) => exportFileName({ name: "screen", route: f.route, scale: s }),
      req: (s: ExportScale) => ({ scale: s, route: f.route, width: f.w, height: f.h }),
    }));
  }, [what, picked, screens, frames]);

  const run = async (how: "download" | "copy") => {
    if (running || !tools?.exportImage || !targets.length) return;
    setRunning(how);
    setError(null);
    setDone(null);
    try {
      let copied = false;
      let last = "";
      for (const t of targets) {
        const blob = await tools.exportImage(t.req(scale));
        last = t.file(scale);
        if (how === "copy" && targets.length === 1) copied = await copyPng(blob);
        if (!copied) downloadBlob(blob, last);
      }
      const n = targets.length;
      setDone(
        copied
          ? `Copied ${last.replace(/\.png$/, "")} to the clipboard.`
          : how === "copy"
            ? n > 1
              ? `Copy takes one image, so ${n} were downloaded instead.`
              : `The clipboard isn't available here, so ${last} was downloaded instead.`
            : n === 1
              ? `Downloaded ${last}.`
              : `Downloaded ${n} images.`,
      );
    } catch (e) {
      setError(`Couldn't export: ${errorText(e)}`);
    } finally {
      setRunning(null);
    }
  };

  const none = targets.length === 0;
  const first = targets[0];
  return (
    <Sheet
      size="md"
      title="Export as PNG"
      subtitle={first ? (targets.length === 1 ? first.file(scale) : `${targets.length} images`) : undefined}
      onClose={onClose}
      closing={closing}
      testId="export-image"
      footer={
        <>
          <button
            type="button"
            className="ip-kit-btn"
            data-testid="export-copy"
            disabled={!!running || none || !tools?.exportImage}
            onClick={() => void run("copy")}
          >
            {running === "copy" ? "Copying…" : "Copy image"}
          </button>
          <button
            type="button"
            className="ip-kit-btn ip-kit-btn--primary"
            data-testid="export-download"
            disabled={!!running || none || !tools?.exportImage}
            onClick={() => void run("download")}
          >
            {running === "download" ? "Exporting…" : "Download PNG"}
          </button>
        </>
      }
    >
      <div className="ed-col ed-tool">
        <div className="ed-row" role="group" aria-label="What to export">
          <button
            type="button"
            className="v-tb v-tb--fill"
            aria-pressed={what === "elements"}
            disabled={!hasElements}
            title={hasElements ? undefined : "Select an element on a screen first"}
            data-testid="export-target-selection"
            onClick={() => setChosen("elements")}
          >
            Selection{hasElements ? ` · ${picked.length}` : ""}
          </button>
          <button
            type="button"
            className="v-tb v-tb--fill"
            aria-pressed={what === "screens"}
            disabled={screens.length === 0}
            data-testid="export-target-screen"
            onClick={() => setChosen("screens")}
          >
            {screens.length > 1 ? `${screens.length} screens` : "Whole screen"}
          </button>
        </div>
        <div className="ed-row" role="group" aria-label="Scale">
          {([1, 2, 3] as const).map((s) => (
            <button key={s} type="button" className="v-tb v-tb--fill" aria-pressed={scale === s} data-testid={`export-scale-${s}`} onClick={() => setScale(s)}>
              {s}x
            </button>
          ))}
        </div>
        {none && <span className="ed-quiet">Select a screen with the app running, or an element on one.</span>}
        {!tools?.exportImage && <span className="ed-quiet">Export needs the inspa CLI.</span>}
        {done && (
          <span role="status" data-testid="export-done">
            {done}
          </span>
        )}
        {error && (
          <p className="ip-tile-error" role="alert" data-testid="export-error">
            {error}
          </p>
        )}
      </div>
    </Sheet>
  );
}
