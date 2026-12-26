/**
 * The project's own parts, drawn live. A `Tile` is an empty box that says what goes in it; `Previews` puts one page
 * from the daemon (library-preview.ts) over all the boxes in it, tells that page where each one is, and hands back
 * what it drew. A part that can't be drawn on its own says so in its box.
 */
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useLibrary, useLibraryApi, type PartSize } from "./libraryView.js";

export interface PreviewCell {
  /** One per box in a `Previews`. */
  key: string;
  /** `file#Name`, or `file:line:column` for a piece of a page. */
  id: string;
  props?: Readonly<Record<string, string | number | boolean>>;
  state?: "hover" | "focus-visible" | "disabled";
  words?: string;
  dark?: boolean;
  /** Drawn, but not to be seen yet. */
  away?: boolean;
  /** The part alone, with nothing behind it, as big as its box says. The only one in its preview. */
  bare?: boolean;
  /** Has the whole preview to itself, so what it opens shows. */
  free?: boolean;
}

/** How the part itself is painted, as the browser worked it out. */
export interface PreviewLook {
  fill: string;
  text: string;
  corner: string;
  size: string;
}

interface Drawn {
  status: "drawn" | "alone";
  look?: PreviewLook;
}

const DrawnContext = createContext<Readonly<Record<string, Drawn>> | null>({});

export function Previews({
  children,
  className,
  onLook,
  onDrawn,
  live = false,
}: {
  children: ReactNode;
  className?: string;
  onLook?: (key: string, look: PreviewLook) => void;
  onDrawn?: (key: string, status: Drawn["status"], size?: PartSize) => void;
  /** The parts can be used: clicked, typed in, opened. */
  live?: boolean;
}) {
  const url = useLibrary((s) => s.data?.preview ?? null);
  const library = useLibraryApi();
  const box = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [drawn, setDrawn] = useState<Record<string, Drawn>>({});
  const [failed, setFailed] = useState(false);
  const look = useRef(onLook);
  look.current = onLook;
  const told = useRef(onDrawn);
  told.current = onDrawn;
  useEffect(() => {
    const el = box.current;
    if (!el || !url) return;
    let ready = false;
    let sent = "";
    let raf = 0;
    const send = () => {
      raf = 0;
      if (!ready || !frame.current) return;
      const at = el.getBoundingClientRect();
      const cells = [...el.querySelectorAll<HTMLElement>("[data-cell]")].map((t) => {
        const cell = JSON.parse(t.dataset.cell!) as PreviewCell;
        // It may be drawn scaled, which its page must not count twice.
        if (cell.bare) return { ...cell, x: 0, y: 0, w: el.offsetWidth, h: el.offsetHeight };
        const r = t.getBoundingClientRect();
        return { ...cell, x: r.left - at.left, y: r.top - at.top, w: r.width, h: r.height };
      });
      const message = { type: "inspa-library", height: el.offsetHeight, cells };
      const text = JSON.stringify(message);
      if (text === sent) return;
      sent = text;
      frame.current.contentWindow?.postMessage(message, new URL(url).origin);
    };
    const soon = () => (raf ||= requestAnimationFrame(send));
    const onMessage = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow || e.data?.type !== "inspa-library") return;
      const m = e.data as { ready?: boolean; failed?: boolean; key?: string; status?: Drawn["status"]; look?: PreviewLook; width?: number; height?: number };
      if (m.ready) {
        ready = true;
        sent = "";
        soon();
      } else if (m.failed) {
        setFailed(true);
        // Without previews every part is listed by name, as in an app that has none.
        library.setState((s) => ({ data: s.data && { ...s.data, preview: null } }));
      } else if (m.key && m.status) {
        const { key, status } = m;
        setDrawn((d) => ({ ...d, [key]: { status, ...(m.look ? { look: m.look } : {}) } }));
        if (m.look) look.current?.(key, m.look);
        told.current?.(key, status, m.width && m.height ? { w: m.width, h: m.height } : undefined);
      }
    };
    window.addEventListener("message", onMessage);
    const sizes = new ResizeObserver(soon);
    sizes.observe(el);
    const changes = new MutationObserver(soon);
    changes.observe(el, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-cell"] });
    return () => {
      window.removeEventListener("message", onMessage);
      sizes.disconnect();
      changes.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [url, library]);
  return (
    <DrawnContext.Provider value={url && !failed ? drawn : null}>
      <div ref={box} className={`ed-pvs${className ? ` ${className}` : ""}`}>
        {children}
        {url && !failed && (
          <iframe
            ref={frame}
            src={url}
            title={live ? "The component, ready to use" : "Your components, drawn live"}
            className="ed-pvs-page"
            {...(live ? { "data-live": "" } : { tabIndex: -1, "aria-hidden": true })}
          />
        )}
      </div>
    </DrawnContext.Provider>
  );
}

export function Tile({
  cell,
  className,
  alone = "Shows only inside a page",
  waiting = null,
}: {
  cell: PreviewCell;
  className?: string;
  alone?: string;
  /** What the box says until the part is drawn. */
  waiting?: string | null;
}) {
  const drawn = useContext(DrawnContext);
  const mine = drawn?.[cell.key];
  return (
    <span className={`ed-pv${className ? ` ${className}` : ""}`} data-cell={JSON.stringify(cell)} data-status={drawn ? (mine?.status ?? "drawing") : "off"}>
      {!drawn ? "No preview in this app" : mine?.status === "alone" ? alone : mine ? null : waiting}
    </span>
  );
}
