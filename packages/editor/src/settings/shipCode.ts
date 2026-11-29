/** "I ship code" (Terms, Settings › General): a per-person preference, remembered on this computer. */
const KEY = "inspa.editor.shipCode";

export function readShipCode(): boolean {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

export function writeShipCode(on: boolean): void {
  try {
    if (on) localStorage.setItem(KEY, "1");
    else localStorage.removeItem(KEY);
  } catch {
    // Private mode or blocked storage: the switch still holds for this window.
  }
}
