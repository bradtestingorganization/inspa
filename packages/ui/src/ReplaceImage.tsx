/**
 * Replace image (#410): the picker for "show another image here". It says where the selected
 * image's `src` comes from (`GET /api/replace-image`; a computed src is refused up front with the
 * reason), lists the images already in the repo as thumbnails with a name filter, and offers an
 * upload (Asset drop's checks: SVG, PNG, JPEG or WebP, at most 2 MB, SVGs without scripts).
 * Choosing one rewrites the `src` at its source as one History step, no agent; Undo restores it.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { ImageAssetList, ImageSourceInfo, ReplaceImageRequest, ReplaceImageResponse } from "./api.js";
import { assetProblem, readAssetFile, uploadRequest } from "./assets.js";

export interface ReplaceImageProps {
  /** The selected image element (`file:line:col`) and its tag. */
  target: { src: string; tag: string };
  imageSource: (target: string) => Promise<ImageSourceInfo>;
  listImages: () => Promise<ImageAssetList>;
  /** A thumbnail URL for a repo image. */
  imageUrl: (path: string) => string;
  replaceImage: (req: ReplaceImageRequest) => Promise<ReplaceImageResponse>;
  route?: () => { route?: string };
  /** Another edit is running: Replace waits. */
  busy?: boolean;
  onApplied: (res: ReplaceImageResponse) => void;
  onClose: () => void;
}

type Load<T> = { kind: "loading" } | { kind: "ok"; value: T } | { kind: "error"; message: string };

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** `./assets/logo.svg` imported from `src/App.tsx` → `src/assets/logo.svg`. */
export function resolveImport(fromFile: string, spec: string): string {
  const parts = fromFile.split("/").slice(0, -1);
  for (const seg of spec.replace(/\?.*$/, "").split("/")) {
    if (seg === "..") parts.pop();
    else if (seg && seg !== ".") parts.push(seg);
  }
  return parts.join("/");
}

/** Does the current src (in `file`) already point at this repo image? */
function isCurrent(source: ImageSourceInfo | null, file: string, path: string): boolean {
  if (!source) return false;
  if (source.kind === "literal") return path.startsWith("public/") && source.value === path.slice("public".length);
  return source.value.startsWith(".") && resolveImport(file, source.value) === path;
}

export function ReplaceImage({ target, imageSource, listImages, imageUrl, replaceImage, route, busy, onApplied, onClose }: ReplaceImageProps) {
  const [source, setSource] = useState<Load<ImageSourceInfo>>({ kind: "loading" });
  const [images, setImages] = useState<Load<ImageAssetList>>({ kind: "loading" });
  const [query, setQuery] = useState("");
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => searchRef.current?.focus(), []);
  useEffect(() => {
    let live = true;
    setSource({ kind: "loading" });
    setError(null);
    imageSource(target.src).then(
      (value) => live && setSource({ kind: "ok", value }),
      (e: unknown) => live && setSource({ kind: "error", message: message(e) }),
    );
    return () => {
      live = false;
    };
  }, [target.src, imageSource]);
  useEffect(() => {
    let live = true;
    listImages().then(
      (value) => live && setImages({ kind: "ok", value }),
      (e: unknown) => live && setImages({ kind: "error", message: message(e) }),
    );
    return () => {
      live = false;
    };
  }, [listImages]);

  const filtered = useMemo(() => {
    if (images.kind !== "ok") return [];
    const q = query.trim().toLowerCase();
    return q ? images.value.assets.filter((a) => a.path.toLowerCase().includes(q)) : images.value.assets;
  }, [images, query]);

  const current = source.kind === "ok" ? source.value : null;
  const blocked = source.kind === "error";
  const disabled = applying || !!busy || source.kind !== "ok";

  const apply = async (req: Omit<ReplaceImageRequest, "target" | "route">) => {
    if (disabled) return;
    setApplying(true);
    setError(null);
    try {
      onApplied(await replaceImage({ target: target.src, ...req, ...(route?.() ?? {}) }));
    } catch (e) {
      setError(`Couldn't replace the image: ${message(e)}`);
    } finally {
      setApplying(false);
    }
  };

  const upload = async (file: File | undefined) => {
    if (!file) return;
    const problem = assetProblem(file);
    if (problem) return setError(problem);
    try {
      await apply({ upload: uploadRequest(await readAssetFile(file)) });
    } catch (e) {
      setError(message(e));
    }
  };

  return (
    <section className="ip-audit ip-swap ip-replace-image" aria-label="Replace image" data-testid="replace-image">
      <header className="ip-audit-head">
        <strong>Replace image</strong>
        <span className="ip-audit-summary" data-testid="replace-image-current">
          {source.kind === "loading" && "Checking…"}
          {current && (
            <>
              <code>{`<${current.tag}>`}</code> shows <code>{current.value}</code>
              {current.shared ? " (shared with other elements; they keep it)" : ""}
            </>
          )}
        </span>
        <button type="button" className="ip-audit-close" aria-label="Close replace image" title="Close" onClick={onClose}>
          ×
        </button>
      </header>
      {blocked && (
        <p className="ip-audit-note" role="alert" data-testid="replace-image-refused">
          {source.message}
        </p>
      )}
      <div className="ip-replace-form">
        <input
          ref={searchRef}
          type="search"
          className="ip-comps-search"
          placeholder="Filter images by name"
          aria-label="Filter images by name"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button type="button" className="ip-link-btn" data-testid="replace-image-upload" disabled={disabled} onClick={() => fileRef.current?.click()}>
          Upload…
        </button>
        <input
          ref={fileRef}
          type="file"
          hidden
          accept="image/svg+xml,image/png,image/jpeg,image/webp"
          data-testid="replace-image-file"
          onChange={(e) => {
            void upload(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
      </div>
      {images.kind === "loading" && <p className="ip-replace-done">Loading images…</p>}
      {images.kind === "error" && <p className="ip-audit-note">Couldn't list images: {images.message}</p>}
      {images.kind === "ok" && filtered.length === 0 && (
        <p className="ip-replace-done">{query ? `No images match “${query}”.` : `No images in ${images.value.folder}/ yet; upload one.`}</p>
      )}
      {filtered.length > 0 && (
        <ul className="ip-image-grid" aria-label="Images in the repo">
          {filtered.map((a) => {
            const same = isCurrent(current, target.src.replace(/:\d+(:\d+)?$/, ""), a.path);
            return (
              <li key={a.path}>
                <button
                  type="button"
                  className="ip-image-choice"
                  data-testid="replace-image-choice"
                  disabled={disabled || same}
                  title={same ? `It already shows ${a.path}` : a.path}
                  onClick={() => void apply({ asset: a.path })}
                >
                  <img src={imageUrl(a.path)} alt="" loading="lazy" />
                  <span className="ip-swap-file">{same ? "current" : a.name}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {images.kind === "ok" && images.value.truncated && <p className="ip-replace-done">Showing the first {images.value.assets.length}; filter to find more.</p>}
      {applying && (
        <p className="ip-replace-done" role="status">
          Replacing…
        </p>
      )}
      {error && (
        <p className="ip-audit-note" role="alert" data-testid="replace-image-error">
          {error}
        </p>
      )}
    </section>
  );
}
