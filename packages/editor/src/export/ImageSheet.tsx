/**
 * Export › Image: which pages, how large, and as what. It closes once the images are saved, and a toast says where they
 * are; closing it before that stops nothing.
 */
import { useContext, useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import { Seg } from "../designs/Seg.js";
import { bare, plural } from "../designs/model.js";
import type { Frame } from "../doc.js";
import { useFramesStore } from "../frames/facts.js";
import { useThumb } from "../inspector/thumbs.js";
import { OverlayContext } from "../overlay/selection.js";
import { Sheet } from "../sheets/Sheet.js";
import { useCommands, useDoc, useViewApi, type ExportImages } from "../stores.js";
import { firstPicked, imageFrames, imageName, imageOf } from "./images.js";
import { exportStore, imagePages, runExport, startOver } from "./store.js";
import "./export.css";

type Type = ExportImages["type"];
type Scale = "1" | "2" | "3";
const TYPES = { png: "The sharpest, and the largest file.", jpg: "A smaller file that opens anywhere.", webp: "The smallest file, for the web." } as const;
/** What was picked last time. */
let last: { scale: Scale; type: Type } = { scale: "2", type: "png" };

export function ImageSheet({ onClose, closing }: { onClose: () => void; closing: boolean }) {
  const { exports: cmd } = useCommands();
  const view = useViewApi();
  const frames = useDoc((s) => s.frames);
  const facts = useFramesStore();
  const overlay = useContext(OverlayContext);
  const state = useStore(exportStore);
  // What was selected when it opened. Asked for from a page's own menu, it is about that page.
  const [element] = useState(() => (imagePages.current ? undefined : overlay?.getState().selection[0]));
  const [what, setWhat] = useState<"element" | "pages">(element ? "element" : "pages");
  const [picked, setPicked] = useState<readonly string[]>(() => {
    const { selection, focusedFrame, camera } = view.getState();
    const size = { width: window.innerWidth, height: window.innerHeight };
    return firstPicked({ frames, selection: imagePages.current ?? (focusedFrame ? [focusedFrame] : selection), camera, size });
  });
  const [scale, setScale] = useState(last.scale);
  const [type, setType] = useState(last.type);
  const open = useRef(true);
  useEffect(() => {
    open.current = !closing;
    return () => {
      open.current = false;
      imagePages.current = null;
      startOver();
    };
  }, [closing]);

  if (!cmd) return null;
  const pages = imageFrames(frames);
  const at = element && pages.find((f) => f.id === element.frameId);
  const one = what === "element" && at;
  const chosen = one ? [at] : pages.filter((f) => picked.includes(f.id));
  const busy = state.is === "busy";
  const count = chosen.length > 1 ? `${chosen.length} images` : "image";
  const widths = new Set(chosen.map((f) => f.w));
  const save = async () => {
    last = { scale, type };
    const images = chosen.map((f) => imageOf(frames, f, facts.getState(), one ? element : undefined));
    const saved = await runExport(
      `Exporting ${chosen.length > 1 ? count : images[0]!.name}`,
      () => cmd.images({ images, scale: Number(scale) as ExportImages["scale"], type }),
      // Only what went wrong is said in here.
      (ended) => ended === "failed" && open.current,
      cmd.show,
    );
    if (saved && open.current) onClose();
  };
  const error = state.is === "choose" ? state.error : undefined;
  const note = busy
    ? "You can close this. It keeps going."
    : chosen.length < 2
      ? ""
      : cmd.pickFolder
        ? "They go in a new folder in Downloads."
        : "They download as one zip file.";
  return (
    <Sheet
      size="md"
      title="Export images"
      onClose={onClose}
      closing={closing}
      testId="image-sheet"
      footer={
        <>
          <span className="ds-note" role={error ? "alert" : "status"} data-error={error ? "" : undefined}>
            {error ?? note}
          </span>
          <button type="button" className="ip-kit-btn" onClick={onClose}>
            {busy ? "Close" : "Cancel"}
          </button>
          <button
            type="button"
            className="ip-kit-btn ip-kit-btn--primary"
            disabled={!chosen.length || busy}
            onClick={() => void save()}
            data-testid="image-save"
          >
            {busy ? "Exporting…" : `Export ${count}`}
          </button>
        </>
      }
    >
      <div className="ds-form">
        {at ? (
          <Seg
            label="What to export"
            value={what}
            onPick={setWhat}
            options={[
              ["element", `Selected ${element.name}`],
              ["pages", "Pages"],
            ]}
            testId="image-what"
          />
        ) : null}
        {one ? null : (
          <div className="ds-lab" role="group" aria-label="Pages">
            <span className="ex-pages-h">
              Pages
              {pages.length > 1 ? (
                <button
                  type="button"
                  className="ds-ghost"
                  onClick={() => setPicked(chosen.length === pages.length ? [] : pages.map((f) => f.id))}
                  data-testid="image-all"
                >
                  {chosen.length === pages.length ? "Clear" : `Select all ${pages.length}`}
                </button>
              ) : null}
            </span>
            {pages.length ? (
              <div className="ex-pages">
                {pages.map((f) => (
                  <PageCard
                    key={f.id}
                    frame={f}
                    name={imageName(frames, f)}
                    on={picked.includes(f.id)}
                    onPick={(on) => setPicked((p) => (on ? [...p, f.id] : p.filter((x) => x !== f.id)))}
                  />
                ))}
              </div>
            ) : (
              <p className="ds-quiet">There are no pages on the canvas yet.</p>
            )}
          </div>
        )}
        <div className="ex-how">
          <div className="ds-lab">
            Resolution
            <Seg
              label="Resolution"
              value={scale}
              onPick={setScale}
              options={[
                ["1", "1x"],
                ["2", "2x"],
                ["3", "3x"],
              ]}
              testId="image-scale"
            />
            <span className="ds-note">
              {!one && widths.size === 1
                ? `${plural(Math.round([...widths][0]!) * Number(scale), "pixel")} wide`
                : scale === "1"
                  ? "The size on the canvas"
                  : `${scale === "2" ? "Twice" : "Three times"} the size on the canvas`}
            </span>
          </div>
          <div className="ds-lab">
            Image type
            <Seg
              label="Image type"
              value={type}
              onPick={setType}
              options={[
                ["png", "PNG"],
                ["jpg", "JPG"],
                ["webp", "WebP"],
              ]}
              testId="image-type"
            />
            <span className="ds-note">{TYPES[type]}</span>
          </div>
        </div>
      </div>
    </Sheet>
  );
}

function PageCard({ frame, name, on, onPick }: { frame: Frame; name: string; on: boolean; onPick: (on: boolean) => void }) {
  const src = useThumb(frame.id);
  return (
    <label className="ex-page" title={frame.route ? `${name} · ${bare(frame.route)}` : name} data-testid="image-page" data-frame-id={frame.id}>
      <span className="ex-shot">{src ? <img src={src} alt="" draggable={false} /> : null}</span>
      <span className="ex-name">
        <input type="checkbox" checked={on} onChange={(e) => onPick(e.target.checked)} />
        <span>{name}</span>
      </span>
    </label>
  );
}
