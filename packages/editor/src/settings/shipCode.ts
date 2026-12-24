/** "I ship code" (Terms, Settings › General): a per-person preference, remembered on this computer. */
const KEY = "inspa.editor.shipCode";

export function readShipCode(): boolean {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}
