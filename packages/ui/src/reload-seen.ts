/** Which messages of the app frame mean it hot-reloaded (#1372). */
import { HOT_UPDATE_MESSAGE } from "./protocol.js";

/** True for the two messages that mean "the app frame just (re)loaded code". */
export function isReloadMessage(data: unknown): boolean {
  if (!data || typeof data !== "object") return false;
  const type = (data as { type?: unknown }).type;
  return type === HOT_UPDATE_MESSAGE || type === "inspa:ready";
}
