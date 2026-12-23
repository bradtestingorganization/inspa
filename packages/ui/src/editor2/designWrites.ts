/**
 * The inspector's Design-tab write as a `/api/tailwind-edit` item's changes (#547, IN-3): one change per scope
 * variant, with the variant as its `state` (core writes `md:px-3` for `state: "md"` and replaces only the utility with
 * the same variants). The plain class ("") sends no `state`.
 */
import type { DesignWrite } from "@inspa/editor";

export interface TailwindChange {
  prop: string;
  value: string;
  token?: string;
  from?: string;
  state?: string;
}

export function tailwindChanges(req: DesignWrite): TailwindChange[] {
  const states = req.states?.length ? req.states : [""];
  return states.flatMap((state) => req.changes.map((c) => (state ? { ...c, state } : c)));
}
