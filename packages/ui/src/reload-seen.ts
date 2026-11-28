/**
 * Timing (#1372): tell the local Inspa server when the app has hot-reloaded, so the edit that
 * caused it can record "hot reload seen" (`POST /api/timing/reloaded`; the server stamps its own
 * clock and decides whether the reload belongs to its last edit).
 *
 * The app frame posts `inspa:hot-update` after Vite applies an update (the plugin's client
 * module), and a fresh `inspa:ready` after a full reload. Debounced, fire-and-forget: failures
 * (no server, a hosted viewer) are ignored. When the server recorded the reload on a step,
 * `onRecorded` runs so the Changes row can show it.
 */
import { useEffect, useRef } from "react";
import { HOT_UPDATE_MESSAGE } from "./protocol.js";

export const RELOAD_SEEN_DELAY_MS = 60;

/** True for the two messages that mean "the app frame just (re)loaded code". */
export function isReloadMessage(data: unknown): boolean {
  if (!data || typeof data !== "object") return false;
  const type = (data as { type?: unknown }).type;
  return type === HOT_UPDATE_MESSAGE || type === "inspa:ready";
}

/** POST the report; resolves with whether the server recorded it on a step. Never rejects. */
export async function postReloadSeen(fetchImpl: typeof fetch | undefined = globalThis.fetch): Promise<boolean> {
  if (typeof fetchImpl !== "function") return false;
  try {
    const res = await fetchImpl("/api/timing/reloaded", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    if (!res.ok) return false;
    return ((await res.json()) as { recorded?: unknown }).recorded === true;
  } catch {
    return false;
  }
}

/** Report the app frame's hot reloads to the server (debounced); `onRecorded` runs when one landed on a step. */
export function useReloadSeen(onRecorded?: () => void): void {
  const recorded = useRef(onRecorded);
  recorded.current = onRecorded;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onMessage = (ev: MessageEvent) => {
      // Only frames inside this page (the app on the canvas) report reloads.
      if (ev.source === window || !isReloadMessage(ev.data)) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        void postReloadSeen().then((ok) => {
          if (ok) recorded.current?.();
        });
      }, RELOAD_SEEN_DELAY_MS);
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      if (timer) clearTimeout(timer);
    };
  }, []);
}
