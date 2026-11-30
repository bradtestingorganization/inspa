/**
 * The inspector's commands (#545), added to `EditorCommands` from here rather than in stores.tsx, which other slices
 * are changing at the same time (#312's collision rules). Inspector.tsx imports this file, so every program that
 * imports @inspa/editor sees them.
 */
import type { Token } from "./fieldModel.js";
import type { Theme } from "./scope.js";

export {};

/** One CSS change from the inspector's Design tab (#547): the property, its new value and the value it had. */
export interface DesignChange {
  prop: string;
  value: string;
  /** The token the value is, by name (`--space-3`). */
  token?: string;
  /** The element's computed value before the change. */
  from: string;
}

/** A Design-tab write: the element's source and its changes (#547). */
export interface DesignWrite {
  src: string;
  changes: DesignChange[];
  route?: string;
  /**
   * IN-4: how far the edit reaches. "one" and "like" are an instance's edit at its call site and "component" the
   * definition (the default). The host writes a component or element edit directly and sends an instance's edit, or one
   * the daemon says it can't write, to the agent as a design instruction.
   */
  appliesTo?: "one" | "like" | "component";
  /** The element as the code names it, for that instruction: its call site, its component or tag. */
  usage?: string;
  name?: string;
  isComponent?: boolean;
  /**
   * IN-3: the Tailwind variants the scope chip writes each change under (`["md"]`, `["md:max-lg"]`, `["", "dark"]`;
   * "" is the plain class), sent as each change's `state` to `/api/tailwind-edit`. Left out: the plain class only.
   */
  states?: string[];
  /**
   * IN-3, a CSS write: the scope chip's media condition (`(min-width: 768px)`), sent as `/api/style-edit`'s `media`.
   * Left out: every size, the element's own rule.
   */
  media?: string;
  /** IN-3, a CSS write: the themes (`["dark"]`, `["light", "dark"]`). Left out: light only, the element's own rule. */
  themes?: Theme[];
}

declare module "../stores.js" {
  interface EditorCommands {
    /**
     * IN-2: open the selection's source (`file:line[:col]`, as the overlay stamps it) in the configured editor app.
     * Left out, the header's path is shown but disabled.
     */
    openSource?: (src: string) => void;
    /** IN-13, IN-14: the project's design tokens (`/api/tokens`). Left out, fields show raw values only. */
    getTokens?: () => Promise<readonly Token[]>;
    /** IN-4: how many JSX uses of `component` the app has (`/api/usages`), Component's count. Left out, no count. */
    getUses?: (component: string) => Promise<number>;
    /**
     * IN-13: write a Design-tab edit to the source (`/api/style-edit`, or `/api/tailwind-edit` in a Tailwind
     * project). Rejects, or resolves false, when it can't: the field springs back. Left out, fields are read-only.
     */
    writeStyle?: (req: DesignWrite) => Promise<boolean | void>;
  }
}

/** IN-9, #505: what the element's `alt` / `aria-label` is now, and whether the code lets it be written. */
export interface AttrInfo {
  editable: boolean;
  reason?: string;
  /** Text to offer: an icon child's meaning, or an image's file name. */
  suggestion?: string;
  current?: string;
}

/** The result of a structure edit: its message and where the element starts now. */
export interface StructureResult {
  message: string;
  src: string;
}

declare module "../stores.js" {
  interface EditorCommands {
    /** IN-9 Accessibility, Add label: read the attribute (`GET /api/set-attr`). */
    attrInfo?: (target: string, name: "alt" | "aria-label") => Promise<AttrInfo>;
    /** Add label: write it as one History step (`POST /api/set-attr`). Rejects with the reason in words. */
    setAttr?: (req: { target: string; name: "alt" | "aria-label"; value: string; expect?: string | null; route?: string }) => Promise<void>;
    /** Reset element to session start: can it (`changed`, else why not), and do it as one step (`/api/revert-element`). */
    revertInfo?: (target: string) => Promise<{ changed: boolean; error?: string }>;
    revertElement?: (target: string, route?: string) => Promise<StructureResult>;
    /** Create component from the selection (`/api/create-component`); the name is PascalCase. Rejects with the reason. */
    createComponent?: (req: { src: string; name: string; route?: string }) => Promise<StructureResult>;
    /** Detach instance: inline the component's JSX at the call site (`/api/detach`). Rejects with the reason. */
    detachInstance?: (req: { src: string; route?: string }) => Promise<StructureResult>;
    /** Code tab: the session's diff of one file (`/api/session/diff`), unified hunks; empty when the file is unchanged. */
    fileDiff?: (file: string) => Promise<string>;
  }
}
