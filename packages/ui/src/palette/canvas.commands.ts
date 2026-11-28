/** Canvas commands: viewport presets, page audit, fit, compare with main, zoom. */
import type { Command, ShortcutId } from "../commands.js";
import type { ViewportId, ViewportPreset } from "../viewport.js";

export interface ViewportCommandsCtx {
  /** Device presets with a width, in shortcut order (1, 2, 3). */
  viewports: readonly ViewportPreset[];
  /** One canvas (an app is open and breakpoints are off): viewport and zoom apply. */
  singleCanvas: boolean;
  setViewport: (id: ViewportId) => void;
}

export function viewportCommands(ctx: ViewportCommandsCtx): Command[] {
  return ctx.viewports.map((v, i) => ({
    id: `viewport-${v.id}`,
    title: `${v.label} viewport`,
    group: "Canvas",
    keywords: `${v.width}px device preset`,
    shortcut: `viewport-${i + 1}` as ShortcutId,
    disabled: !ctx.singleCanvas,
    run: () => ctx.setViewport(v.id),
  }));
}

export interface AuditCommandsCtx {
  /** An app is open on the canvas. */
  hasApp: boolean;
  auditOpen: boolean;
  toggleAudit: () => void;
}

export function auditCommands(ctx: AuditCommandsCtx): Command[] {
  return [
    { id: "audit", title: ctx.auditOpen ? "Close the page audit" : "Audit this page", group: "Canvas", keywords: "off-token tokens design system contrast lint check hard-coded", disabled: !ctx.hasApp, run: ctx.toggleAudit },
  ];
}

export interface FitCompareCommandsCtx extends Pick<ViewportCommandsCtx, "singleCanvas" | "setViewport">, Pick<AuditCommandsCtx, "hasApp"> {
  compareOn: boolean;
  /** Comparing with main can't start (no API, not a git repo...). */
  compareBlocked: boolean;
  toggleCompare: (on: boolean) => void;
}

export function fitCompareCommands(ctx: FitCompareCommandsCtx): Command[] {
  return [
    { id: "viewport-fit", title: "Fit viewport", group: "Canvas", keywords: "fill device preset", disabled: !ctx.singleCanvas, run: () => ctx.setViewport("fit") },
    {
      id: "compare-main",
      title: ctx.compareOn ? "Stop comparing with main" : "Compare with main",
      group: "Canvas",
      keywords: "base branch before shipped overlay side by side difference baseline",
      disabled: !ctx.hasApp || (!ctx.compareOn && ctx.compareBlocked),
      run: () => ctx.toggleCompare(!ctx.compareOn),
    },
  ];
}

export interface ZoomCommandsCtx extends Pick<ViewportCommandsCtx, "singleCanvas"> {
  zoomStep: (dir: 1 | -1) => void;
  zoomReset: () => void;
}

export function zoomCommands(ctx: ZoomCommandsCtx): Command[] {
  return [
    { id: "zoom-in", title: "Zoom in", group: "Canvas", shortcut: "zoom-in", disabled: !ctx.singleCanvas, run: () => ctx.zoomStep(1) },
    { id: "zoom-out", title: "Zoom out", group: "Canvas", shortcut: "zoom-out", disabled: !ctx.singleCanvas, run: () => ctx.zoomStep(-1) },
    { id: "zoom-reset", title: "Reset zoom to 100%", group: "Canvas", shortcut: "zoom-reset", disabled: !ctx.singleCanvas, run: ctx.zoomReset },
  ];
}
