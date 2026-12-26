/** The Variants rows: what each shows, and what a pick writes. Pure, so it is tested without React. */
import type { VariantRow, VariantWrite, WrittenProp } from "./propsCommands.js";

/** `iconPosition` as people read it: "Icon position". */
export function variantName(name: string): string {
  const words = name
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .replace(/[-_]+/g, " ")
    .toLowerCase()
    .trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The value a row shows: what is written, else the default; null when the code doesn't say. */
export const variantShown = (row: VariantRow): string | null => row.current?.value ?? row.default ?? null;

/** What picking `choice` writes, and what the code then has. "" takes the prop away. */
export function variantPick(row: VariantRow, choice: string, spreads: boolean): { value: VariantWrite["value"]; next: WrittenProp | undefined } {
  // The default is what leaving it out gives, unless a spread could be giving something else.
  const usual = row.default ?? (row.kind === "switch" ? "false" : undefined);
  if (choice === "" || (choice === usual && !spreads)) return { value: { kind: "remove" }, next: undefined };
  if (row.kind === "switch" || choice === "true" || choice === "false")
    return { value: { kind: "boolean", value: choice === "true" }, next: { kind: "boolean", value: choice } };
  if (row.numbers?.includes(choice)) return { value: { kind: "number", value: Number(choice) }, next: { kind: "number", value: choice } };
  return { value: { kind: "string", value: choice }, next: { kind: "string", value: choice } };
}
