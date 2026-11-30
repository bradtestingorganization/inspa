/**
 * What the tools of this folder ask the host for (EditorCommands.tools): the engine's `POST /api/export-image`, and the
 * session's before shots. Everything else (Present, the Crit deck's slides, the flow report, the Changed chip) is the
 * editor's own, read off the doc, session and frame stores. A slot the host leaves out disables its control.
 */
import type { CritOptionSet } from "../crit/model.js";

/** `POST /api/export-image`: the page at `route` (or one element of it) shot at 1x, 2x or 3x. */
export interface ExportImageRequest {
  scale: 1 | 2 | 3;
  route?: string;
  /** The element's `data-inspa-src`, and its call site, to clip to it; neither = the whole page. */
  src?: string;
  usage?: string;
  width?: number;
  height?: number;
}

/** The before picture of a changed page: the before shot of the first change made on it (`/api/session/shots`). */
export interface BeforeShot {
  /** The change the picture is the before of. */
  step: number;
  src: string;
  /** The width it was shot at, when known. */
  width?: number;
}

export interface ToolsHost {
  /** Export as PNG; rejects with the daemon's words (no screenshot browser, element not found). */
  exportImage?: (req: ExportImageRequest) => Promise<Blob>;
  /** The options asked on screens, by frame id, for the crit deck's option slides; none when the host has no options. */
  critOptions?: (ids: readonly string[]) => Record<string, CritOptionSet>;
  /** Each changed page's before picture, by page path (`/invoices`): the Changed chip and hold \ read it. */
  beforeShots?: () => Promise<Record<string, BeforeShot>>;
}
