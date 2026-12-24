/**
 * What the rail's Library, Checks and Comments panels ask of the host (master doc › E08 Panels, PN-5 to PN-9), added to
 * `EditorCommands` from here as the inspector's commands are (inspector/commands.ts), so stores.tsx stays as it is. The
 * types are the shapes of the daemon's answers (`/api/components`, `/api/tokens*`, `/api/system/*`,
 * `/api/session/notes*`), kept structural: @inspa/editor does not import @inspa/ui. A command the host leaves out is
 * shown but disabled.
 */
import type { ImageUpload } from "../inspector/fitImage.js";

/** A component in the repo (`GET /api/components`). */
export interface LibComponent {
  name: string;
  file: string;
  line: number;
  folder: string;
  shared: boolean;
  props: Array<{ name: string; type: string; optional: boolean; values?: string[]; default?: string }>;
  description?: string;
  /** Uses across the app. */
  uses: number;
}

/** A design token (`GET /api/tokens`), with its per-theme values when a theme overrides it. */
export interface LibToken {
  name: string;
  value: string;
  file: string;
  themes?: Record<string, string>;
}

/** One place a token's value is written (`GET /api/tokens/model`, TK-4 #1693): where an edit of that mode goes, or why not. */
export interface LibTokenDefinition {
  file: string;
  /** `base` or a theme id. */
  mode: string;
  /** This file is generated from that tokens source; an edit goes there. */
  generatedFrom?: string;
  editable: true | { reason: string };
}

/** One source line that references a token. */
export interface LibTokenRef {
  file: string;
  line: number;
  text: string;
  definition?: boolean;
}

/** An image in the project's assets folder. */
export interface LibAsset {
  name: string;
  /** Path under the project, `public/images/logo.svg`. */
  path: string;
  /** Where the browser loads it from. */
  url: string;
}

/** Where a picture's `src` comes from (`GET /api/replace-image`): an address in the code, or an imported file. */
export interface ImageSourceLite {
  kind: "literal" | "import";
  value: string;
}

/** A Google font (`GET /api/fonts`). */
export interface LibFont {
  family: string;
  category: string;
}

/** `GET /api/system/audit`: each token's uses, and the values written by hand where a token could be. */
export interface SystemAuditLite {
  uses: Record<string, { n: number; files: string[] }>;
  raw: Array<{ kind: "color" | "spacing" | "radius" | "font-size"; value: string; prop: string; file: string; line: number }>;
  rawTruncated: boolean;
  files: number;
}

/** One thing the Checks panel lists: a value off the tokens (with the nearest token when there is one), or text below AA. */
export interface CheckRow {
  id: string;
  kind: "off-token" | "contrast";
  /** The element's `data-inspa-src`, and what it is as the code names it. */
  src: string;
  component: string;
  tag: string;
  /** `src/Badge.tsx:12`. */
  where: string;
  /** Instances of it on the screen. */
  count: number;
  /** The property: `padding`, `color`. */
  prop: string;
  /** The value on the page now. */
  from: string;
  /** The nearest token (`--space-3`) and what the fix writes (`var(--space-3)`); none when nothing is near. */
  token?: string;
  distance?: string;
  /** Further than a snap should take unseen. */
  far?: boolean;
  /** Contrast: the ratio now and the AA ratio it needs. */
  ratio?: number;
  required?: number;
}

/** A pin and its thread's first message (`GET /api/session/notes`). */
export interface PinNote {
  id: string;
  n: number;
  src: string;
  component?: string;
  /** Which element written at `src` (0 = the first): the pin sticks to that one, not its siblings. */
  nth?: number;
  route?: string;
  text: string;
  detached?: boolean;
  resolved?: boolean;
  /** Who pinned it, the people the text names, and the thread under the pin (E13 PP-5, PP-6). */
  author?: string;
  mentions?: string[];
  replies?: PinReply[];
  resolvedBy?: string;
  /** It was put into the chat. */
  sent?: boolean;
  at?: string;
}

/** One reply in a pin's thread. */
export interface PinReply {
  id: string;
  author: string;
  text: string;
  mentions?: string[];
  at: string;
}

/** A reviewer's @agent request waiting for an editor (PP-7). */
export interface ProposedRun {
  id: string;
  from: string;
  role?: string;
  at?: string;
  text: string;
  /** The pin it was asked on, and the element. */
  noteId?: string;
  src?: string;
  component?: string;
  route?: string;
}

export interface PanelsApi {
  /** Layers: move the JSX at `src` before or after a sibling, as one step (`POST /api/move`). Rejects with the reason. */
  moveElement?: (req: { src: string; target: string; where: "before" | "after"; route?: string }) => Promise<{ message: string }>;
  /** Library › Components. `harness` is false when the app can't draw a component alone (a Next app). */
  loadComponents?: () => Promise<{ components: LibComponent[]; harness: boolean }>;
  /** Library › Components: write the component's JSX (and its import) before, after or inside an element (`POST /api/insert`). */
  insertComponent?: (req: {
    target: string;
    where: "before" | "after" | "inside";
    component: { name: string; file: string };
    props?: Record<string, string | number | boolean>;
    /** The words inside it. */
    children?: string;
    /** The Library's id of it: its whole example goes in, with `props` on the part itself. */
    part?: string;
    route?: string;
  }) => Promise<{ message: string; src: string }>;
  /** Library › Components › Add variant: asks the agent to add `value` to a union prop, starting from `base` (`GET /api/add-variant`, then the run). */
  addVariant?: (req: { component: string; prop: string; value: string; base: string; description: string }) => Promise<{ message: string }>;
  /** Library › Tokens. */
  loadTokens?: () => Promise<{ tokens: LibToken[]; files: string[] }>;
  tokenRefs?: (name: string) => Promise<{ refs: LibTokenRef[]; truncated: boolean }>;
  /** `notice`: said once after the write, e.g. "Saved to tokens/tokens.json. src/tokens.css is generated; …" (TK-4). */
  setTokenValue?: (name: string, value: string, mode?: string) => Promise<void | { notice?: string }>;
  /** Every token's definitions by name, for "Edits go to <file>" and refused tokens (TK-2 line 7, TK-4 #1693). */
  loadTokenModel?: () => Promise<Record<string, LibTokenDefinition[]>>;
  addToken?: (token: { name: string; value: string }) => Promise<void>;
  /** Library › Assets. */
  loadAssets?: () => Promise<{ folder: string; assets: LibAsset[] }>;
  /** Where an image element's `src` comes from; rejects with a `reason` (`computed`, `no-src`) when it can't be swapped. */
  imageSource?: (target: string) => Promise<ImageSourceLite>;
  /** Point an image element's `src` at an asset (its path) or a new file, as one step; `src`: where the element is written after it (`POST /api/replace-image`). */
  replaceImage?: (target: string, image: string | ImageUpload) => Promise<{ message: string; src?: string }>;
  /** Google Fonts by name; the popular ones for an empty `query`. */
  searchFonts?: (query: string) => Promise<LibFont[]>;
  /** Adds a font to the project's stylesheet as a token, as one step (`POST /api/fonts`). */
  addFont?: (
    font: { source: "google"; family: string; category: string } | { source: "local"; family: string; mediaType: string; data: string },
  ) => Promise<{ token: string; value: string }>;
  /** Library › Tokens: each token's uses in code (`GET /api/system/audit`). */
  loadAudit?: () => Promise<SystemAuditLite>;
  /** Checks: classifies the overlay's `inspa:audit` facts against the project's tokens (the page audit's model). */
  auditPage?: (elements: unknown[]) => Promise<CheckRow[]>;
  /** Comments: the pins, and resolving, reopening or deleting one. Each resolves to the notes after it. */
  loadNotes?: () => Promise<PinNote[]>;
  /** Comments: pin a comment to an element (`POST /api/session/notes`). */
  addNote?: (req: { src: string; text: string; component?: string; route?: string }) => Promise<PinNote[]>;
  resolveNote?: (id: string, resolved: boolean) => Promise<PinNote[]>;
  deleteNote?: (id: string) => Promise<PinNote[]>;
  /** Comments › Proposed runs: reviewers' requests, and running or declining one. */
  loadProposed?: () => Promise<ProposedRun[]>;
  runProposed?: (id: string) => Promise<void>;
  declineProposed?: (id: string) => Promise<void>;
}

declare module "../stores.js" {
  interface EditorCommands {
    panels?: PanelsApi;
  }
}
