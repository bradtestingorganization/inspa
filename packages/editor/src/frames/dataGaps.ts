/**
 * Missing data on a frame (DA-6; master doc › Architecture 3 · Data without a backend): the calls the app made that no
 * fixture answers, as the overlay's `inspa:data-gaps` reports them. The host feeds `setFrameGaps`; the chip
 * (DataGapChip.tsx) lists them. A gap is filled when the host saves a fixture for it (`resolveGap`) and a page load
 * starts the list over (`clearFrameGaps`, on `inspa:ready`). The pure parts, the chip's words and the paste check,
 * live here with tests.
 */
import { useSyncExternalStore } from "react";
import type { DataGap } from "@inspa/protocol";

export type { DataGap };

/** The result of a data command: what the chip shows when it isn't a plain success. */
export type DataResult = { ok: true } | { ok: false; reason: "no-agent" | "unavailable" | "error"; message?: string };

const EMPTY: readonly DataGap[] = [];
const gaps = new Map<string, readonly DataGap[]>();
const dismissed = new Map<string, Set<string>>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

const visible = (frameId: string, all: readonly DataGap[]) => all.filter((g) => !dismissed.get(frameId)?.has(g.key));

/** The page's whole list of unanswered calls (the overlay sends every one each time); what was dismissed stays gone for this load. */
export function setFrameGaps(frameId: string, next: readonly DataGap[]): void {
  gaps.set(frameId, visible(frameId, next));
  emit();
}

/** A page load starts over: nothing is missing until the new page says so, and dismissals are forgotten. */
export function clearFrameGaps(frameId: string): void {
  if (!gaps.has(frameId) && !dismissed.has(frameId)) return;
  gaps.delete(frameId);
  dismissed.delete(frameId);
  emit();
}

/** The call is answered now (a fixture was saved) or the person is done with it: it leaves the list. */
export function resolveGap(frameId: string, key: string, options: { dismiss?: boolean } = {}): void {
  if (options.dismiss) dismissed.set(frameId, (dismissed.get(frameId) ?? new Set()).add(key));
  gaps.set(
    frameId,
    (gaps.get(frameId) ?? EMPTY).filter((g) => g.key !== key),
  );
  emit();
}

export const getFrameGaps = (frameId: string): readonly DataGap[] => gaps.get(frameId) ?? EMPTY;

export function useFrameGaps(frameId: string): readonly DataGap[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => gaps.get(frameId) ?? EMPTY,
  );
}

/** The call as a person reads it: `GET /api/invoices`, `GraphQL GetCustomers`, `tRPC invoices.list`. */
export function gapLabel(g: DataGap): string {
  if (g.key.startsWith("gql.")) return `GraphQL ${g.key.slice(4)}`;
  if (g.key.startsWith("trpc.")) return `tRPC ${g.key.slice(5)}`;
  return `${g.method} ${g.path.split("?")[0]}`;
}

/** What the chip says: null when nothing is missing. When every call is one only a Live URL can answer, it says so. */
export function gapChipText(list: readonly DataGap[]): { label: string; count: number | null; needsLive: boolean } | null {
  if (!list.length) return null;
  const needsLive = list.every((g) => g.needsLive);
  return needsLive ? { label: "Needs a Live URL", count: null, needsLive } : { label: "Missing data", count: list.length, needsLive };
}

/** The calls Generate can make fixtures for (not the ones only a Live URL answers). */
export const generatable = (list: readonly DataGap[]): string[] => list.filter((g) => !g.needsLive).map((g) => g.key);

/** The paste sheet's check: the JSON text and an optional status, or what is wrong with them in plain words. */
export function parsePaste(text: string, status: string): { ok: true; body: unknown; status?: number } | { ok: false; error: string } {
  if (!text.trim()) return { ok: false, error: "Paste the JSON this call should answer with." };
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch (e) {
    return { ok: false, error: `That isn't valid JSON: ${(e as Error).message.replace(/^JSON\.parse: /, "")}` };
  }
  const s = status.trim();
  if (!s) return { ok: true, body };
  const n = Number(s);
  if (!Number.isInteger(n) || n < 100 || n > 599) return { ok: false, error: "A status is a number from 100 to 599, like 200 or 500." };
  return { ok: true, body, ...(n !== 200 ? { status: n } : {}) };
}

/** A note for a command that didn't succeed. */
export function resultNote(r: DataResult): string | null {
  if (r.ok) return null;
  if (r.reason === "no-agent") return "Connect an agent in Settings to generate data.";
  if (r.reason === "unavailable") return "Generating data isn't available in this version of inspa. Paste JSON instead.";
  return r.message ?? "That didn't work.";
}
