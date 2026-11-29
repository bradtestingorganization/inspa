// Types for @inspa/kit/surface (surface.js): the canvas's zoom bands, the fly-in and Arrange by flow (#769).

/** The dot grid's spacing in canvas px ("off" below 25%) and the frame look (SH-3) at a zoom. */
export interface ZoomBands {
  readonly grid: "20" | "40" | "off";
  readonly lod: "block" | "tile" | "live";
}

/** The bands a zoom (1 = 100%) falls in: grid 20 at 50%+, 40 from 25%, off below; block below 15%, tile to 40%, live. */
export declare function zoomBands(zoom: number): ZoomBands;

/** Point a .k-surface at the camera: --k-zoom and --k-pan-x/y every call, data-grid and data-lod when a band changes. */
export declare function setCamera(surface: HTMLElement, camera: { zoom: number; x?: number; y?: number }): void;

/** SH-6 first open: --k-i and .k-fly-in on each frame, in order, starting at `first`. */
export declare function flyIn(frames: Iterable<HTMLElement>, first?: number): void;

/**
 * FR-15 Arrange by flow: measure, `place()`, then FLIP each frame from where it was on spring.camera; interruptible.
 * Under reduced motion each frame that moved crossfades in at its new place (.k-arranging) and none travel.
 */
export declare function arrange(frames: Iterable<HTMLElement>, place: () => void): Animation[];
