/**
 * What the Design system sheet asks of the host beyond the Library's `panels` commands (master doc, E08 PN-5, PN-6;
 * classic SystemView, SystemCanvas, CanvasComponentNode). Tokens, components and the audit come from `panels`
 * (loadTokens, tokenRefs, setTokenValue, loadComponents, loadAudit); these are the rest. A command the host leaves out
 * is shown disabled.
 */
export {};

/** A fix the daemon makes (`POST /api/system/fix`): the Library's snap, plus removing an unused token and making one. */
export type SystemFix =
  | { kind: "snap"; items: Array<{ file: string; line: number; value: string; token: string }> }
  | { kind: "remove"; name: string }
  | { kind: "make-token"; name: string; value: string; tokenKind?: string; items: Array<{ file: string; line: number; value: string }> };

export interface SystemFixPlan {
  changes: Array<{ file: string; line: number; before: string; after: string | null }>;
  files: string[];
  stale: number;
  summary: string;
}

export interface SystemApi {
  /** One live render of a component through the app's harness page, or null without a running app. */
  cellUrl?: (c: { name: string; file: string }, props: Record<string, string | boolean>, state: "hover" | "disabled" | null) => string | null;
  /** Puts the component on the canvas as a frame (once), saved in the layout. */
  placeComponent?: (c: { name: string; file: string }) => Promise<void>;
  /** The components already on the canvas, as `file#name`. */
  onCanvas?: () => Promise<string[]>;
  /** A one-click fix, previewed (`dryRun`) or written as one undoable step. */
  fix?: (fix: SystemFix, dryRun?: boolean) => Promise<SystemFixPlan>;
}

declare module "../stores.js" {
  interface EditorCommands {
    system?: SystemApi;
  }
}
