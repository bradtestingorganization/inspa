/**
 * IN-5 Props (#547, master doc › E09 Inspector): the commands the Props section reads and writes through, added to
 * `EditorCommands` from here (not stores.tsx or commands.ts, which other slices are changing). Props.tsx imports this
 * file. The host builds every row from the component's TypeScript types (`/api/components/:id`) and what the call
 * site writes (`/api/props`), and turns a row's input into the attribute it writes (`/api/prop-edit`): the editor only
 * draws the rows and hands back what the designer did.
 */
export {};

/** How a prop is edited: an enum is a menu, a boolean a toggle, a string text, a number a stepper; code is read-only. */
export type PropRowKind = "select" | "toggle" | "text" | "number" | "code";

/** One prop of the selected instance, as the host read it. */
export interface PropRow {
  name: string;
  kind: PropRowKind;
  /** The type as written in the component (empty for a prop only the call site has). */
  type: string;
  /** For `select`: the literal options. */
  values?: string[];
  /** The component's default, as written. */
  default?: string;
  description?: string;
  /** What the call site writes now; absent when it isn't set there. */
  current?: { name: string; kind: "string" | "boolean" | "number" | "expression"; value: string; line: number };
  /** Not one of the component's declared props (set on this instance only, e.g. `className`). */
  extra?: boolean;
}

/** One slot of the instance: its children, or a prop the component types as JSX. */
export interface SlotRow {
  name: string;
  /** How many things it holds. */
  count: number;
}

/** The selected instance's props (IN-5). */
export interface InstanceProps {
  /** The call site the props are written at (`file:line:col`), or null when it isn't known: every row is read-only. */
  site: string | null;
  props: PropRow[];
  slots: SlotRow[];
}

/** What the designer did to a row: the host turns it into the attribute it writes (or removes). */
export type PropInput =
  | { kind: "toggle"; on: boolean }
  | { kind: "select"; choice: string }
  | { kind: "text"; text: string }
  | { kind: "number"; text: string };

export interface PropWrite {
  site: string;
  row: PropRow;
  input: PropInput;
  route?: string;
}

declare module "../stores.js" {
  interface EditorCommands {
    /**
     * IN-5: the props of the component instance `component`, used at `usage` (its `data-inspa-usage`) when the page
     * stamps one. Left out, the Props section isn't shown.
     */
    getProps?: (req: { component: string; usage?: string }) => Promise<InstanceProps>;
    /** IN-5: write one prop at the call site. Rejects, or resolves false, when it can't: the row springs back. */
    setProp?: (req: PropWrite) => Promise<boolean | void>;
  }
}
