/**
 * Mock overlay (#485): lay the designer's own reference (a Figma/PNG export) over the live app, in
 * the app frame's box, with opacity, a Difference blend and 1px / 10px nudging, to match the build
 * pixel by pixel. The image is read in the browser (paste, drop, upload) or shown from the repo's
 * assets folder; nothing is written anywhere, and it is never part of an edit or a handoff.
 * Remembered per route for the session. The layer has `pointer-events: none`, so hover, select and
 * the Inspector keep working through it.
 */
import {
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import type { ImageAssetList } from "./api.js";
import {
  clampOpacity,
  type MockImage,
  type MockOverlays,
  type MockState,
  mockBlockedReason,
  mockFileProblem,
  mockFor,
  newMock,
  nudge,
  offsetLabel,
  resetMock,
  setMockFor,
  updateMock,
  withOpacity,
} from "./mockOverlayModel.js";
import { isInspaMessage, PROTOCOL_VERSION, type UiToOverlayMessage } from "./protocol.js";

/** The overlay's state in App: on/off, every route's mock, and why it can't be on. */
export function useMockOverlay(route: string | null, blockers: { breakpoints: boolean; compare: boolean; componentView: boolean }) {
  const [on, setOn] = useState(false);
  const [all, setAll] = useState<MockOverlays>({});
  const blocked = mockBlockedReason(blockers);
  // Breakpoints, Compare with main or a component view take the canvas: put the mock away.
  useEffect(() => {
    if (on && blocked) setOn(false);
  }, [on, blocked]);
  const toggle = useCallback((next: boolean) => setOn(next && !blocked), [blocked]);
  const mock = on ? mockFor(all, route) : null;
  return {
    on,
    toggle,
    blocked,
    mock,
    set: (s: MockState | null) => setAll((a) => setMockFor(a, route, s)),
    update: (f: (s: MockState) => MockState) => setAll((a) => updateMock(a, route, f)),
  };
}

const readFile = (file: File) =>
  new Promise<string>((ok, fail) => {
    const r = new FileReader();
    r.onerror = () => fail(r.error ?? new Error("Couldn't read the image"));
    r.onload = () => ok(String(r.result));
    r.readAsDataURL(file);
  });

export interface MockLayerProps {
  mock: MockState;
  /** The app iframe's style (same size and zoom), so mock pixels land on app CSS pixels. */
  frameStyle: CSSProperties;
  /** The session app's window and origin: the mock scrolls with the page. */
  sessionWindow: () => Window | null;
  sessionOrigin: string | null;
}

/** The image over the app frame. It follows the page's scroll, so a full-page export stays aligned. */
export function MockLayer({ mock, frameStyle, sessionWindow, sessionOrigin }: MockLayerProps) {
  const [scroll, setScroll] = useState({ x: 0, y: 0 });
  useEffect(() => {
    const watch = (on: boolean) => {
      const win = sessionWindow();
      if (!win || !sessionOrigin) return;
      try {
        win.postMessage({ type: "inspa:watch-view", version: PROTOCOL_VERSION, on } satisfies UiToOverlayMessage, sessionOrigin);
      } catch {
        /* frame gone */
      }
    };
    const onMessage = (e: MessageEvent) => {
      if (!isInspaMessage(e.data) || !e.source || e.source !== sessionWindow() || e.origin !== sessionOrigin) return;
      if (e.data.type === "inspa:ready") watch(true); // the app reloaded or changed page
      else if (e.data.type === "inspa:view") setScroll({ x: Number(e.data.scrollX) || 0, y: Number(e.data.scrollY) || 0 });
    };
    window.addEventListener("message", onMessage);
    watch(true);
    return () => {
      window.removeEventListener("message", onMessage);
      watch(false);
    };
  }, [sessionWindow, sessionOrigin]);
  const style: CSSProperties = {
    ...frameStyle,
    opacity: mock.opacity / 100,
    ...(mock.difference ? { mixBlendMode: "difference" } : {}),
  };
  return (
    <div className="ip-mock-layer" style={style} aria-hidden data-testid="mock-layer" data-x={mock.x} data-y={mock.y}>
      <img
        className="ip-mock-img"
        src={mock.image.src}
        alt=""
        draggable={false}
        style={{ transform: `translate(${mock.x - scroll.x}px, ${mock.y - scroll.y}px)` }}
        data-testid="mock-img"
      />
    </div>
  );
}

export interface MockBarProps {
  mock: MockState | null;
  /** The page the mock belongs to. */
  route: string | null;
  onPick: (s: MockState | null) => void;
  onChange: (f: (s: MockState) => MockState) => void;
  onClose: () => void;
  /** The repo's images (Replace image's list), if the CLI serves them. */
  listImages?: () => Promise<ImageAssetList>;
  imageUrl?: (path: string) => string;
}

/** Typing in one of these keeps its own arrow keys. */
const ownsArrows = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "SELECT" || el.tagName === "TEXTAREA");
};

/** The strip under the canvas toolbar: pick an image, then opacity, Difference, nudge and Reset. */
export function MockBar({ mock, route, onPick, onChange, onClose, listImages, imageUrl }: MockBarProps) {
  const [error, setError] = useState<string | null>(null);
  const [repo, setRepo] = useState<ImageAssetList | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const page = route ?? "/";

  const take = useCallback(
    async (file: File | null | undefined) => {
      if (!file) return;
      const problem = mockFileProblem(file);
      if (problem) return setError(problem);
      try {
        const src = await readFile(file);
        setError(null);
        onPick(newMock({ src, name: file.name || "Pasted image", from: "upload" }));
        requestAnimationFrame(() => barRef.current?.focus());
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [onPick],
  );

  // Paste an image (⌘V) while the picker is showing, unless a text field has focus.
  useEffect(() => {
    if (mock) return;
    const onPaste = (e: ClipboardEvent) => {
      if (ownsArrows(e.target)) return;
      const item = Array.from(e.clipboardData?.items ?? []).find((i) => i.kind === "file" && i.type.startsWith("image/"));
      if (!item) return;
      e.preventDefault();
      void take(item.getAsFile());
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [mock, take]);

  useEffect(() => {
    if (mock || !listImages || !imageUrl) return;
    let live = true;
    listImages().then(
      (r) => live && setRepo(r),
      () => live && setRepo(null),
    );
    return () => {
      live = false;
    };
  }, [mock, listImages, imageUrl]);

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (!mock || e.metaKey || e.ctrlKey || e.altKey || ownsArrows(e.target)) return;
    const next = nudge(mock, e.key, e.shiftKey);
    if (next === mock) return;
    e.preventDefault();
    onChange((s) => nudge(s, e.key, e.shiftKey));
  };
  const onDrop = (e: ReactDragEvent) => {
    e.preventDefault();
    setDragOver(false);
    void take(e.dataTransfer?.files?.[0]);
  };
  const pickRepo = (path: string, name: string) => {
    if (!imageUrl) return;
    setError(null);
    onPick(newMock({ src: imageUrl(path), name, from: "repo" } satisfies MockImage));
    requestAnimationFrame(() => barRef.current?.focus());
  };

  return (
    <div
      ref={barRef}
      className="ip-cmpbar ip-mockbar"
      role="group"
      aria-label="Mock overlay"
      tabIndex={-1}
      data-testid="mock-bar"
      data-drag={dragOver || undefined}
      onKeyDown={onKeyDown}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={onDrop}
    >
      {!mock ? (
        <>
          <span className="ip-cmpbar-note">
            Mock for <code>{page}</code>: paste, drop or
          </span>
          <button type="button" className="ip-toggle" onClick={() => fileRef.current?.click()} data-testid="mock-upload">
            Choose image…
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
            hidden
            aria-label="Mock image file"
            data-testid="mock-file"
            onChange={(e) => {
              void take(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          {repo && repo.assets.length > 0 && (
            <label className="ip-cmpbar-slider">
              or from <code>{repo.folder}</code>
              <select
                className="ip-input ip-mock-repo"
                aria-label="Mock from the assets folder"
                value=""
                onChange={(e) => {
                  const a = repo.assets.find((x) => x.path === e.target.value);
                  if (a) pickRepo(a.path, a.name);
                }}
              >
                <option value="">Pick an image…</option>
                {repo.assets.map((a) => (
                  <option key={a.path} value={a.path}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <span className="ip-muted">Stays in this browser; nothing is added to your repo.</span>
        </>
      ) : (
        <>
          <code className="ip-mock-name" title={mock.image.name}>
            {mock.image.name}
          </code>
          <label className="ip-cmpbar-slider">
            Opacity
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={mock.opacity}
              onChange={(e) => {
                const v = e.target.value;
                onChange((s) => withOpacity(s, v));
              }}
              aria-label="Mock opacity"
              data-testid="mock-opacity"
            />
            <span className="ip-cmpbar-value">{clampOpacity(mock.opacity)}%</span>
          </label>
          <button
            type="button"
            className="ip-toggle"
            aria-pressed={mock.difference}
            onClick={() => onChange((s) => ({ ...s, difference: !s.difference }))}
            title="Blend the mock with difference: matching pixels go black"
          >
            Difference
          </button>
          <span className="ip-cmpbar-note" title="With these controls focused: arrow keys move the mock 1px, Shift+arrows 10px" data-testid="mock-offset">
            {offsetLabel(mock)} · arrows nudge (⇧ 10px)
          </span>
          <button type="button" className="ip-toggle" onClick={() => onChange(resetMock)} data-testid="mock-reset">
            Reset
          </button>
          <button type="button" className="ip-link-btn" onClick={() => onPick(null)}>
            Change image
          </button>
        </>
      )}
      {error && (
        <span className="ip-cmpbar-error" role="alert">
          {error}
        </span>
      )}
      <button type="button" className="ip-link-btn ip-cmpbar-close" onClick={onClose}>
        Hide mock
      </button>
    </div>
  );
}
