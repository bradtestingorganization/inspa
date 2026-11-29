/**
 * The lock mark (OV-11): a grey chip with the lock glyph ("PageHeader · locked", `@inspa/kit/overlay.css`
 * .k-selchip--lock), on the hovered element and on the selection. The hover outline turns grey too (.k-hover--lock);
 * the selection box stays blue, since a locked element is still yours to edit. The overlay layer places the hover chip
 * outside React, like the hover outline (OverlayLayer.tsx's draw).
 */
import "@inspa/kit/overlay.css";

export function LockGlyph() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <rect x="3" y="7" width="10" height="7" rx="1.5" />
      <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
    </svg>
  );
}

/** The chip's content: the glyph, then the label. */
export function LockLabel({ label }: { label: string }) {
  return (
    <>
      <LockGlyph />
      <span className="k-label">{label}</span>
    </>
  );
}

/** The hover's lock chip, hidden until the overlay places it over a locked element. */
export function HoverLockChip() {
  return (
    <span className="k-selchip k-selchip--lock ed-ov-at" data-testid="editor-lockchip-hover" hidden style={{ display: "none" }}>
      <LockGlyph />
      <span className="k-label" />
    </span>
  );
}
