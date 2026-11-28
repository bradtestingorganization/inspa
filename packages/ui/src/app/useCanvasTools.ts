import { useRef, useState } from "react";
import type { InspaApi } from "../api.js";
import type { ComponentView } from "../components.js";
import type { ExportTarget } from "../ExportImage.js";
import type { AppCommandContext } from "../palette/index.js";
import { PROTOCOL_VERSION, type UiToOverlayMessage } from "../protocol.js";
import type { FrameReadyHandler } from "./dispatch.js";

/**
 * The canvas tools that are a panel or a view over the page: focus order (#281), page audit
 * (#351), find and replace text (#402), the contrast matrix (#506) and Export as PNG (#471).
 */
export function useCanvasTools({
  api,
  appUrl,
  componentView,
  broadcast,
  sendTo,
}: {
  api: InspaApi;
  appUrl: string | null | undefined;
  componentView: ComponentView | null;
  broadcast: (msg: UiToOverlayMessage) => void;
  sendTo: (win: Window | null | undefined, msg: UiToOverlayMessage) => void;
}) {
  /** Focus order view (#281): the canvas numbers focusable elements in tab order. */
  const [focusOrder, setFocusOrder] = useState(false);
  const focusOrderRef = useRef(false);
  /** Page audit (#351): the panel listing off-token values and contrast failures on the page. */
  const [auditOpen, setAuditOpen] = useState(false);
  /** Find and replace text (#402). */
  const [replaceOpen, setReplaceOpen] = useState(false);
  /** Colour contrast matrix (#506). */
  const [contrastOpen, setContrastOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState<ExportTarget | null>(null); // Export as PNG (#471)
  focusOrderRef.current = focusOrder;
  const toggleFocusOrder = (on: boolean) => {
    setFocusOrder(on);
    broadcast({ type: "inspa:focus-order", version: PROTOCOL_VERSION, on });
  };
  const onFrameReady: FrameReadyHandler = ({ source }) => {
    if (focusOrderRef.current) sendTo(source, { type: "inspa:focus-order", version: PROTOCOL_VERSION, on: true });
  };
  const commands = {
    auditOpen,
    toggleAudit: () => setAuditOpen((o) => !o),
    canReplaceText: !!appUrl && !!api.findText && !!api.replaceText,
    openReplaceText: () => setReplaceOpen(true),
    openContrast: () => setContrastOpen(true),
    canExport: !!appUrl && !!api.exportImage && !componentView,
    openExport: setExportOpen,
  } satisfies Partial<AppCommandContext>;
  return {
    focusOrder, toggleFocusOrder, auditOpen, setAuditOpen, replaceOpen, setReplaceOpen, contrastOpen, setContrastOpen,
    exportOpen, setExportOpen, onFrameReady, commands,
  };
}
