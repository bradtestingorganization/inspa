/** One change on elements in several files runs as one agent call per file (#1367): the shape of those calls. */

/** One agent call of a running or finished change: one source file. */
export interface EditGroup {
  /** The call's source file, root-relative. */
  file: string;
  /** How many of the selected elements are in it. */
  elements: number;
  state: "queued" | "running" | "done" | "failed";
  /** The latest thing the call said while running, e.g. `Edited src/Button.tsx`. */
  step?: string;
  /** Why it failed. */
  error?: string;
}
