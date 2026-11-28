/**
 * Slots (competitor audit gap #2): the model behind the Design tab's Slots group. How a slot
 * and its items read, which Library components fit a slot, and the agent's instruction when a
 * slot is code Inspa can't rewrite in place. Pure, so it is unit tested without React.
 */
import type { SlotInfo, SlotItem } from "./api.js";
import type { CatalogComponent } from "./components.js";

/** `<Badge>`, `<>…</>`, `"Paid this month"`, `{total}`. */
export function slotItemLabel(item: SlotItem): string {
  if (item.kind === "element") return item.tag ? `<${item.tag}>` : "<>…</>";
  if (item.kind === "text") return `“${item.text ?? ""}”`;
  return `{${item.text ?? "…"}}`;
}

/** The slot's line under its name: what it holds now. */
export function slotSummary(slot: SlotInfo): string {
  if (slot.render) return "Render function";
  if (slot.items.length === 0) return slot.required ? "Empty (required)" : "Empty";
  if (slot.written === "code") return "Code";
  if (slot.items.length === 1) return slotItemLabel(slot.items[0]!);
  return `${slot.items.length} items`;
}

/** Refusals of `POST /api/slot-edit` the agent can still do (core's `slotNeedsAgent`). */
export function slotNeedsAgent(reason: string | undefined): boolean {
  return reason === "code" || reason === "not-text" || reason === "name-clash";
}

const REACT_TYPES = new Set(["React", "ReactNode", "ReactElement", "ReactChild", "ReactFragment", "ReactPortal", "JSX", "Element", "typeof", "Props", "ComponentProps"]);

/** Components a slot's type names: `ReactElement<typeof Icon>` → Icon, `ReactElement<ButtonProps>` → Button. */
export function namedInType(type: string | undefined): string[] {
  if (!type) return [];
  const out: string[] = [];
  for (const m of type.matchAll(/ReactElement\s*<\s*(?:typeof\s+)?([A-Z][A-Za-z0-9_]*)/g)) {
    const n = m[1]!.replace(/Props$/, "");
    if (n && !REACT_TYPES.has(n) && !out.includes(n)) out.push(n);
  }
  return out;
}

/**
 * The Library components to offer for a slot. A type that names its components
 * (`ReactElement<typeof Icon>`) fits only those; otherwise every component but the instance's own,
 * with the ones named like the slot (`icon` → `StatusIcon`) first. `others` are the rest.
 */
export function slotFits<T extends Pick<CatalogComponent, "name">>(slot: Pick<SlotInfo, "name" | "type">, catalog: readonly T[], own: string): { fits: T[]; others: T[] } {
  const named = namedInType(slot.type);
  const candidates = catalog.filter((c) => c.name !== own);
  if (named.length) {
    const fits = candidates.filter((c) => named.includes(c.name));
    if (fits.length) return { fits, others: [] };
  }
  const word = slot.name === "children" ? "" : slot.name.replace(/Slot$/, "").toLowerCase();
  if (!word) return { fits: candidates, others: [] };
  const fits = candidates.filter((c) => c.name.toLowerCase().includes(word));
  return { fits, others: candidates.filter((c) => !fits.includes(c)) };
}

export type SlotAgentAction =
  | { kind: "fill" | "insert"; component: { name: string; file: string } }
  | { kind: "replace"; index: number; component: { name: string; file: string } }
  | { kind: "text"; text: string; index?: number };

/** The agent fallback's prompt: precise about the instance, the slot and the change. */
export function slotAgentPrompt(tag: string, site: string, slot: Pick<SlotInfo, "name" | "kind" | "render" | "items">, action: SlotAgentAction): string {
  const where = slot.kind === "children" ? `the children of the <${tag}> at ${site}` : `the \`${slot.name}\` prop of the <${tag}> at ${site}`;
  const imp = (c: { name: string; file: string }) => `<${c.name} /> (import ${c.name} from ${c.file} if the file doesn't yet)`;
  const keep = slot.render ? " Keep it a render function with the same parameters." : "";
  switch (action.kind) {
    case "fill":
      return `Make ${where} render ${imp(action.component)} instead of what it renders now.${keep} Give any required props sensible values. Change nothing else.`;
    case "insert":
      return `Add ${imp(action.component)} to ${where}, after what it renders now.${keep} Give any required props sensible values. Change nothing else.`;
    case "replace": {
      const item = slot.items[action.index];
      const what = item ? slotItemLabel(item) : `item ${action.index + 1}`;
      return `In ${where}, replace ${what} with ${imp(action.component)}.${keep} Give any required props sensible values. Change nothing else.`;
    }
    case "text":
      return `Make ${where} ${action.index === undefined ? "render the plain text" : `say`} ${JSON.stringify(action.text)}${action.index === undefined ? "" : ` in place of ${slotItemLabel(slot.items[action.index] ?? { kind: "text" })}`}.${keep} Change nothing else.`;
  }
}
