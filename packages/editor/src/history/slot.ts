/**
 * Right-slot tenant model (V3-07 T-INS-12, V3-10 T-HI-02): one 296–320 px island on the right edge hosts three
 * mutually exclusive tenants (`inspect`, `run`, `history`). Opening History or a Run keeps any active selection intact
 * and closing returns the previous tenant on the same island element.
 */
export type SlotTenant = "inspect" | "run" | "history";

export interface SlotInput {
  historyOpen: boolean;
  runInspecting: string | null;
  hasSelection: boolean;
}

export const HISTORY_SLOT_WIDTH = 320;

export function activeTenant({ historyOpen, runInspecting, hasSelection }: SlotInput): SlotTenant | null {
  if (historyOpen) return "history";
  if (runInspecting) return "run";
  if (hasSelection) return "inspect";
  return null;
}

export function slotWidthFor(tenant: SlotTenant, inspectorWidth: number): number {
  return tenant === "history" ? HISTORY_SLOT_WIDTH : inspectorWidth;
}
