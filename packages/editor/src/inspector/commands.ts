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
