/**
 * The selection's name tab (master doc › V3-03 Selection › Name tab, DOM contract `editor-selbar-tag`; #1191 retired the
 * old `editor-selchip` id), on a live frame. Its label (master doc › E06 Overlay, OV-3): "Its label crossfades 80 ms; width changes are instant."
 * The markup is the kit's (@inspa/kit/overlay.css): when the words change, a new .k-label is keyed in and the old one
 * stays before it as .k-label-out until its animationend. The outgoing label is out of flow, so the chip takes the new
 * width in the same frame. Under reduced motion the old label goes at once (it is already invisible: the kit's
 * animation only runs with no-preference). A chip that appears from nothing does not fade: it mounts with no old label.
 *
 * And the chip itself (OV-3 "Click: shows it in Layers"): a button that opens the rail's Layers panel, which opens its
 * tree to the selection and scrolls its row into view (layers/LayersPanel.tsx). It is a mouse shortcut inside the
 * aria-hidden overlay layer, so it is out of the tab order; ⌘3 is the keyboard's way to Layers.
 */
import { useEffect, useState, type ReactNode } from "react";

interface Label {
  key: number;
  text: string;
}

/** The chip's words, crossfading when `text` changes. `instant` (reduced motion) drops the old words at once. */
export function ChipLabel({ text, instant = false, children }: { text: string; instant?: boolean; children?: ReactNode }) {
  const [state, setState] = useState<{ cur: Label; out: Label | null }>(() => ({ cur: { key: 0, text }, out: null }));
  if (state.cur.text !== text) {
    // Derived during render, so the new label and the old one's exit land in the same commit (no frame of old width).
    setState({ cur: { key: state.cur.key + 1, text }, out: instant ? null : state.cur });
  }
  useEffect(() => {
    if (!state.out) return;
    // A fallback in case animationend never comes (the element was hidden, the animation was cancelled).
    const t = setTimeout(() => setState((s) => (s.out ? { ...s, out: null } : s)), 200);
    return () => clearTimeout(t);
  }, [state.out]);
  return (
    <>
      {children}
      {state.out && (
        <span
          key={`out-${state.out.key}`}
          className="k-label k-label-out"
          data-testid="editor-selbar-tag-out"
          onAnimationEnd={() => setState((s) => ({ ...s, out: null }))}
        >
          {state.out.text}
        </span>
      )}
      <span key={`in-${state.cur.key}`} className="k-label">
        {state.cur.text}
      </span>
    </>
  );
}

/**
 * The chip: `onShow` set makes it the "Show in Layers" button; without it (no rail, or a depth with no Layers) it is
 * a plain label.
 */
export function SelectionChip({
  className,
  text,
  instant,
  onShow,
  locked = false,
  state,
  children,
}: {
  className: string;
  text: string;
  instant: boolean;
  onShow: (() => void) | null;
  locked?: boolean;
  state?: "entering" | "open" | "closing";
  children?: ReactNode;
}) {
  const label = (
    <ChipLabel text={text} instant={instant}>
      {children}
    </ChipLabel>
  );
  const lockAttr = locked ? { "data-locked": "" } : {};
  const stateAttr = state ? { "data-state": state } : {};
  if (!onShow)
    return (
      <div className={className} data-testid="editor-selbar-tag" {...lockAttr} {...stateAttr}>
        {label}
      </div>
    );
  return (
    <button
      type="button"
      tabIndex={-1}
      className={`${className} ed-selchip-btn`}
      data-testid="editor-selbar-tag"
      title="Show in Layers"
      onClick={onShow}
      {...lockAttr}
      {...stateAttr}
    >
      {label}
    </button>
  );
}
