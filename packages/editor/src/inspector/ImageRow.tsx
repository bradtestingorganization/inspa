/** The picture that is picked: which file it shows, and swapping it for another one of the project or one from this computer. */
import "./font.css";
import { useContext, useEffect, useRef, useState } from "react";
import { OverlayContext, sameElement, useOverlay, type ElementRef, type OverlayState, type OverlayStore } from "../overlay/selection.js";
import type { ImageSourceLite, LibAsset } from "../panels/commands.js";
import { useCommands } from "../stores.js";
import { tip } from "../surfaces/tips.js";
import { fitImage, type ImageUpload } from "./fitImage.js";

const said = (e: unknown) => (e instanceof Error ? e.message : String(e));
const fileName = (path: string) =>
  path
    .replace(/[?#].*$/, "")
    .split("/")
    .pop() || path;

/**
 * Where the picture that is picked may be written, the likeliest first; none: it is no picture. A component's (`<Image>`)
 * is where it is used, and for one that has its picture inside (`<Logo />`) where that is written.
 */
export function pictureAt(el: ElementRef): readonly string[] {
  if (!el.isComponent) return /^(img|image)$/i.test(el.name) ? [el.src] : [];
  if (el.label !== "Image" && !/image|img|picture|photo|avatar|logo/i.test(el.name)) return [];
  return el.usage && el.usage !== el.src ? [el.usage, el.src] : [el.src];
}

/**
 * Resolves once the page shows the code a write changed: since `was`, the overlay counted it, or (a design's new page, which
 * loads with the change in it) what is written at the picked place is something else. After 4 s anyway.
 */
function pageShows(overlay: OverlayStore, was: Pick<OverlayState, "rev" | "selection">): Promise<void> {
  const shows = (s: OverlayState) => s.rev !== was.rev || s.selection[0]?.name !== was.selection[0]?.name;
  if (shows(overlay.getState())) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      stop();
      clearTimeout(timer);
      resolve();
    };
    const stop = overlay.subscribe((s) => shows(s) && done());
    const timer = setTimeout(done, 4000);
  });
}

/** `el` after a write moved what is at `target` to `now`: an import added at the top pushes the whole file down. */
export function movedWith(el: ElementRef, target: string, now: string): ElementRef {
  const at = (src: string) => /^(.*):(\d+):(\d+)$/.exec(src.replace(/#.*$/, ""));
  const a = at(target);
  const b = at(now);
  const by = a && b && a[1] === b[1] ? Number(b[2]) - Number(a[2]) : 0;
  if (!by) return el;
  const shift = (src: string) => {
    const s = at(src);
    return s && s[1] === a![1] ? `${s[1]}:${Number(s[2]) + by}:${s[3]}` : src;
  };
  return { ...el, src: shift(el.src), ...(el.usage ? { usage: shift(el.usage) } : {}) };
}

/** The project's file a picture shows, among `assets`. */
export function assetOf(from: ImageSourceLite, assets: readonly LibAsset[]): LibAsset | undefined {
  if (/^(https?:|data:|\/\/)/.test(from.value)) return undefined;
  const path = from.value
    .replace(/[?#].*$/, "")
    .replace(/^(\.\.?\/|[@~]\/)+/, "")
    .replace(/^\//, "");
  if (from.kind === "literal") return assets.find((a) => a.path === `public/${path}` || a.path === path);
  return assets.find((a) => a.path === path || a.path.endsWith(`/${path}`));
}

export function ImageRow({ el, onDone }: { el: ElementRef; onDone: () => void }) {
  const { panels } = useCommands();
  const overlay = useContext(OverlayContext);
  const [from, setFrom] = useState<ImageSourceLite | null>(null);
  const [assets, setAssets] = useState<readonly LibAsset[] | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  /** Why it can't be swapped here. */
  const [refused, setRefused] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const places = pictureAt(el).join("\n");
  /** The one of them its picture was found at. */
  const [target, setTarget] = useState<string | null>(null);
  const load = panels?.loadAssets;
  const source = panels?.imageSource;
  const replace = panels?.replaceImage;
  const [rev, setRev] = useState(0);
  /** The page shows changed code (this swap, an undo): read again. */
  const shown = useOverlay((s) => s.rev);
  useEffect(() => {
    setOpen(false);
    setNote(null);
  }, [places]);
  useEffect(() => {
    if (!places || !source || !load) return;
    let live = true;
    let again: ReturnType<typeof setTimeout> | undefined;
    setRefused(null);
    const find = async (left: number) => {
      let why: string | undefined;
      for (const place of places.split("\n")) {
        try {
          const found = await source(place);
          if (!live) return;
          setTarget(place);
          setFrom(found);
          return;
        } catch (e) {
          why = (e as { reason?: string } | undefined)?.reason;
          // The page hasn't shown the changed code yet: what is known stays, and it is read again.
          if (why === "stale-source") {
            if (live && left > 0) again = setTimeout(() => void find(left - 1), 1000);
            return;
          }
        }
      }
      if (!live) return;
      setFrom(null);
      // A component with "image" in its name and no picture of its own is not one.
      if (why === "computed") setRefused("Which picture this is comes from your app's data or code. Ask for another one in the chat.");
    };
    void find(5);
    load().then(
      (r) => live && setAssets(r.assets),
      () => live && setAssets([]),
    );
    return () => {
      live = false;
      clearTimeout(again);
    };
  }, [places, source, load, rev, shown]);
  if (!places || !replace || !source || !load) return null;
  if (refused)
    return (
      <div className="v-sec" data-testid="editor-design-image">
        <span className="v-sh">Image</span>
        <p className="ed-insp-note">{refused}</p>
      </div>
    );
  if (!from || !target) return null;
  const now = assetOf(from, assets ?? []);
  const swap = async (next: () => Promise<string | ImageUpload>) => {
    setBusy(true);
    setNote(null);
    const was = overlay?.getState();
    try {
      const { src } = await replace(target, await next());
      if (overlay && was && src) await pageShows(overlay, was);
      const now = src ? movedWith(el, target, src) : el;
      // Still picked, where it is written now; not when the person picked something else meanwhile.
      const picked = overlay?.getState().selection ?? [];
      if (now !== el && picked.length === 1 && sameElement(picked[0]!, el)) overlay!.getState().setSelection([now]);
      setOpen(false);
      onDone();
      setRev((n) => n + 1);
    } catch (e) {
      setNote(said(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="v-sec" data-testid="editor-design-image" aria-busy={busy}>
      <span className="v-sh">Image</span>
      <div className="ed-image">
        {now ? <img src={now.url} alt="" /> : <span className="none" />}
        <span className="n" title={from.value}>
          {fileName(from.value)}
        </span>
        <button type="button" className="ip-kit-btn ip-kit-btn--sm" aria-expanded={open} data-testid="editor-image-replace" onClick={() => setOpen(!open)}>
          Swap
        </button>
      </div>
      {open && (
        <>
          <button type="button" className="ip-kit-btn ip-kit-btn--sm" disabled={busy} data-testid="editor-image-upload" onClick={() => file.current?.click()}>
            {busy ? "Saving…" : "Use one from this computer…"}
          </button>
          <input
            ref={file}
            type="file"
            hidden
            accept="image/png,image/jpeg,image/webp,image/svg+xml"
            aria-label="Image file"
            onChange={(e) => {
              const picked = e.target.files?.[0];
              e.target.value = "";
              if (picked) void swap(() => fitImage(picked));
            }}
          />
          {assets && assets.length > 0 && (
            <div className="ed-images" role="group" aria-label="Images in this project">
              {assets.map((a) => (
                <button
                  key={a.path}
                  type="button"
                  aria-label={a.name}
                  {...tip(a.name)}
                  aria-pressed={a === now}
                  disabled={busy}
                  onClick={() => (a === now ? setOpen(false) : void swap(async () => a.path))}
                >
                  <img src={a.url} alt="" loading="lazy" />
                </button>
              ))}
            </div>
          )}
        </>
      )}
      {note && (
        <p className="ed-insp-note" role="alert">
          {note}
        </p>
      )}
    </div>
  );
}
