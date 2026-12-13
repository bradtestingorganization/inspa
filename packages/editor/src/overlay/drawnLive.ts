/**
 * Whether a frame is drawn live (master doc › E03 Canvas, SH-3; lod.ts): its body (`.ed-frame`, FrameBody) says which
 * tier it shows in `data-detail`. Only a live app's elements can be hovered, pressed or entered from the overlay. A
 * frame drawn as a picture (its snapshot tile, or a block below 15%) has no elements under the pointer, only the
 * screen: a click there selects the screen and a double-click focuses it (E04 FR-1), which the canvas does. Hit-testing
 * the frame's cached boxes there would hover, select and enter its root component instead (#1770).
 *
 * `root` is the canvas element the frames are in. A frame whose body is not found (not mounted) is not drawn live.
 */
export function frameDrawnLive(root: ParentNode, frameId: string): boolean {
  for (const body of root.querySelectorAll<HTMLElement>(".ed-frame[data-detail]")) {
    if (body.closest<HTMLElement>("[data-frame]")?.dataset.frame === frameId) return body.dataset.detail === "live";
  }
  return false;
}
