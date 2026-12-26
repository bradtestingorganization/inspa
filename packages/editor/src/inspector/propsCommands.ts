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

/** One prop that picks a component's look: one of `values`, or on and off. */
export interface VariantRow {
  name: string;
  kind: "choice" | "switch";
  values: string[];
  /** Which of `values` are written as numbers. */
  numbers?: string[];
  /** What it is when nothing is written, where the code says. */
  default?: string;
  description?: string;
  current?: WrittenProp;
}

/** What a place in the code writes for a prop. */
export type WrittenProp = Pick<NonNullable<PropRow["current"]>, "kind" | "value">;

/** A component at the picked place, and its variants. */
export interface VariantGroupLite {
  /** As written: `Button`. */
  component: string;
  /** Where a pick is written. */
  src: string;
  /** Props are also spread in there, so one left out may not be its default. */
  spreads: boolean;
  /** The component itself, `file#Name`, when it is the project's own. */
  definition?: string;
  props: VariantRow[];
}

export interface VariantWrite {
  component: string;
  src: string;
  name: string;
  value: { kind: "string"; value: string } | { kind: "number"; value: number } | { kind: "boolean"; value: boolean } | { kind: "remove" };
  /** What is picked on the page, when that isn't `src`: a link in a `<Button asChild>`. */
  within?: string;
  /** What the code had when it was picked; null: nothing. */
  expect: string | null;
  route?: string;
}

/** One thing in a slot, as the Slots rows show it: a component (`<Badge>`), text, or code. */
export interface SlotItemLite {
  kind: "element" | "text" | "expression";
  label: string;
  /** For text: the text, to edit. */
  text?: string;
}

/** One slot of the instance in full (`GET /api/slots`): what it holds, and whether it can be edited in place. */
export interface SlotDetail {
  name: string;
  /** Written in place; false: it is code (a render function, a `.map`), which the agent changes. */
  editable: boolean;
  required: boolean;
  items: SlotItemLite[];
}

/** One slot edit: fill, add, replace with a Library component; text; clear; move an item. */
export type SlotOpLite =
  | { op: "fill" | "insert"; slot: string; component: { name: string; file: string } }
  | { op: "replace"; slot: string; index: number; component: { name: string; file: string } }
  | { op: "text"; slot: string; text: string; index?: number }
  | { op: "clear"; slot: string; index?: number }
  | { op: "move"; slot: string; index: number; to: number };

declare module "../stores.js" {
  interface EditorCommands {
    /** The variants of the component at `src`, and of the one it is drawn as (`<Button asChild>`). `component`: the one picked, when the page doesn't say where it is used. */
    getVariants?: (src: string, component?: string) => Promise<VariantGroupLite[]>;
    /** Write one variant where the component is used, one History step. Rejects with the reason, in words for people. */
    setVariant?: (req: VariantWrite) => Promise<void>;
    /** IN-5 Slots: what the instance's slots hold (`/api/slots`) at its call site. */
    getSlots?: (site: string) => Promise<SlotDetail[]>;
    /** IN-5 Slots: one edit of a slot at the call site, one History step (`/api/slot-edit`). Rejects with the reason. */
    editSlot?: (req: { site: string; op: SlotOpLite; route?: string }) => Promise<void>;
    /** IN-5 + variant: add a value to a variant prop of `component`; an agent run on its definition (`/api/add-variant`). */
    addVariant?: (req: { component: string; prop: string; value: string; base: string; description: string; route?: string }) => Promise<void>;
    /** Swap component: what swapping the instance at `target` to `component` keeps and drops, nothing written (`/api/swap`). */
    planSwap?: (
      target: string,
      component: { name: string; file: string },
    ) => Promise<{ kept: string[]; dropped: string[]; missing: string[]; childrenHidden: boolean }>;
    /** Swap component: do it as one step (`POST /api/swap`). Rejects with the reason. */
    swapComponent?: (req: { target: string; component: { name: string; file: string }; route?: string }) => Promise<{ message: string }>;
    /** Replace text: the element's static text and where it lives (`/api/text`); `editable: false` says why. */
    readText?: (req: { src: string; usage?: string }) => Promise<{ editable: boolean; text?: string; at?: string; via?: string; reason?: string }>;
    /** Replace text: rewrite it as one step (`/api/text-edit`). Rejects with the reason. */
    editText?: (req: { src: string; usage?: string; text: string; expect?: string; at?: string; route?: string }) => Promise<{ message: string }>;

    /**
     * IN-5: the props of the component instance `component`, used at `usage` (its `data-inspa-usage`) when the page
     * stamps one. Left out, the Props section isn't shown.
     */
    getProps?: (req: { component: string; usage?: string }) => Promise<InstanceProps>;
    /** IN-5: write one prop at the call site. Rejects, or resolves false, when it can't: the row springs back. */
    setProp?: (req: PropWrite) => Promise<boolean | void>;
  }
}
