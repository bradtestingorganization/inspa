/**
 * Coordinates all canvas-side visuals for runs (V3-09 Runs):
 * - `[data-testid="editing-live"]`: soft spark aura on edited frames (3.2 s while working, 6 s dimmed while waiting),
 *   draining (scale 1 → .985, opacity 1 → 0 over 320 ms) when landed, stopped, or failed.
 * - `[data-testid="agent-tag"]`: pill(s) inside the frame's bottom-left.
 * - `[data-testid="run-skeleton"]`: spark-tinted shimmer over the element(s) being rewritten.
 * - Landing snapshot hold (`FrameBody` `editor-frame-hold`): holds the pre-landing snapshot over the iframe until new
 *   paint commits, then crossfades (120 ms).
 * - `[data-testid="run-ripple"]`: one-time radial ink ripple per changed region (max 3 per frame).
 */
import { useCallback, useEffect, useRef } from "react";
import { overlayLink, onOverlayLink, type OverlayLink } from "../layers/overlayLink.js";
import { useOverlayCommands } from "../overlay/commands.js";
import { sameElement, type ElementRef } from "../overlay/selection.js";
import { useLocks } from "../overlay/useLockKeys.js";
import { useDocApi, useSession, useView, useViewApi } from "../stores.js";
import { DRAIN_MS, frameAuras, type FrameAuraTarget } from "./editing.js";
import {
  resetFramesRunState,
  setEditingFrames,
  setFrameAuras,
  setFrameRipples,
  setFrameSkeletons,
  setHoldingFrames,
  setOpenRunHandler,
  type FrameAuraState,
  type FrameBox,
} from "./editingFrames.js";
import { newlyLanded, washTargets } from "./landed.js";
import { MAX_RIPPLES_PER_FRAME, RIPPLE_MS, RIPPLE_REDUCED_MS, RIPPLE_STAGGER_MS, rippleBoxes } from "./ripple.js";
import { panelLink } from "../panels/panelLink.js";
import type { RunsHost } from "./cards.js";
import { Versions } from "./Versions.js";
import { SOLO, type Run } from "./store.js";
import { useStore } from "zustand";

function runSources(r: Pick<Run, "src" | "file" | "changed">): string[] {
  const out: string[] = [];
  if (r.src) out.push(r.src);
  if (r.file) out.push(r.file);
  if (r.changed) out.push(...r.changed);
  return out;
}

const MIN_HOLD_MS = 180;
const MAX_HOLD_MS = 900;

export function RunsCanvas({ host }: { host: RunsHost }) {
  const doc = useDocApi();
  const view = useViewApi();
  const commands = useOverlayCommands();
  const locks = useLocks(commands);
  const simple = useView((s) => s.depth === "draft");
  const reduced = useView((s) => s.reducedMotion);
  const runs = useStore(host.store, (s) => s.runs);

  const auraMap = useRef<Map<string, FrameAuraState>>(new Map());
  const drainTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const activeFramesByRun = useRef<Map<string, Set<string>>>(new Map());
  const holdingSet = useRef<Set<string>>(new Set());
  const holdStartedAt = useRef<Map<string, number>>(new Map());
  const holdTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const ripplesMap = useRef<Map<string, FrameBox[]>>(new Map());
  const rippleTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const linkRef = useRef<OverlayLink | null>(overlayLink(view));
  const reducedRef = useRef(reduced);
  reducedRef.current = reduced;

  const locksRef = useRef(locks);
  locksRef.current = locks;
  const keyOfRef = useRef(commands.lockKeyOf);
  keyOfRef.current = commands.lockKeyOf;
  const simpleRef = useRef(simple);
  simpleRef.current = simple;
  const youRef = useRef<string | null>(null);
  youRef.current = useSession((s) => s.you?.id ?? SOLO);

  useEffect(() => {
    // "Claude editing this page" opens the chat it works in.
    setOpenRunHandler((id) => {
      const chat = host.store.getState().runs.find((r) => r.id === id)?.chat;
      if (chat) host.chats?.open(chat);
      panelLink(view)?.getState().setOpen("chat");
    });
    return () => {
      setOpenRunHandler(null);
      for (const t of drainTimers.current.values()) clearTimeout(t);
      for (const t of holdTimers.current.values()) clearTimeout(t);
      for (const t of rippleTimers.current.values()) clearTimeout(t);
      drainTimers.current.clear();
      holdTimers.current.clear();
      rippleTimers.current.clear();
      resetFramesRunState();
    };
  }, [host]);

  const flushAuras = useCallback(() => {
    const out: Record<string, FrameAuraState> = {};
    for (const [id, st] of auraMap.current) out[id] = st;
    setFrameAuras(out);
  }, []);

  const releaseHold = useCallback((frameId: string) => {
    const t = holdTimers.current.get(frameId);
    if (t) {
      clearTimeout(t);
      holdTimers.current.delete(frameId);
    }
    if (!holdingSet.current.delete(frameId)) return;
    holdStartedAt.current.delete(frameId);
    setHoldingFrames(new Set(holdingSet.current));
  }, []);

  const startHold = useCallback(
    (frameIds: Iterable<string>) => {
      let changed = false;
      const now = Date.now();
      for (const id of frameIds) {
        holdingSet.current.add(id);
        holdStartedAt.current.set(id, now);
        changed = true;
        const prevTimer = holdTimers.current.get(id);
        if (prevTimer) clearTimeout(prevTimer);
        holdTimers.current.set(
          id,
          setTimeout(() => releaseHold(id), reducedRef.current ? 80 : MAX_HOLD_MS),
        );
      }
      if (changed) setHoldingFrames(new Set(holdingSet.current));
    },
    [releaseHold],
  );

  const syncActive = useCallback(() => {
    const link = linkRef.current;
    const frames = doc.getState().frames;
    const currentRuns = host.store.getState().runs;
    const selection: readonly ElementRef[] = link?.store.getState().selection ?? [];
    const srcs: Readonly<Record<string, readonly string[]>> = link?.store.getState().srcs ?? {};

    const nextAuras: FrameAuraTarget[] = frameAuras(currentRuns, selection, frames, srcs, locksRef.current, keyOfRef.current, youRef.current);
    const nextByFrame = new Map<string, FrameAuraTarget>(nextAuras.map((a) => [a.frameId, a]));

    // Record active frame ids per run so when a run lands we know which frame(s) held it even after srcs update.
    for (const a of nextAuras) {
      for (const tag of a.tags) {
        let set = activeFramesByRun.current.get(tag.runId);
        if (!set) {
          set = new Set();
          activeFramesByRun.current.set(tag.runId, set);
        }
        set.add(a.frameId);
      }
    }

    // Update frame header working spinner set.
    setEditingFrames(new Set(nextAuras.filter((a) => a.phase === "working").map((a) => a.frameId)));

    // Update aura states & drain lifecycle.
    for (const [id, next] of nextByFrame) {
      const pending = drainTimers.current.get(id);
      if (pending) {
        clearTimeout(pending);
        drainTimers.current.delete(id);
      }
      auraMap.current.set(id, {
        state: "open",
        phase: next.phase,
        agent: next.agent,
        periodMs: next.periodMs,
        dim: next.dim,
        tags: next.tags.map((t) => ({ ...t, simple: simpleRef.current })),
      });
    }
    for (const [id, prev] of auraMap.current) {
      if (nextByFrame.has(id) || prev.state === "closed") continue;
      if (reducedRef.current) {
        auraMap.current.set(id, { ...prev, tags: [], state: "closed" });
      } else if (prev.state === "open") {
        auraMap.current.set(id, { ...prev, tags: [], state: "closing" });
        drainTimers.current.set(
          id,
          setTimeout(() => {
            drainTimers.current.delete(id);
            const cur = auraMap.current.get(id);
            if (cur && cur.state === "closing") {
              auraMap.current.set(id, { ...cur, state: "closed" });
              flushAuras();
            }
          }, DRAIN_MS),
        );
      }
    }
    flushAuras();

    // Update per-frame skeletons over elements being rewritten.
    const nextSkels: Record<string, FrameBox[]> = {};
    // Only a run that is rewriting now: one waiting on the designer (approval, question, plan, options) is not.
    const liveRuns = currentRuns.filter((r) => (r.state === "running" || r.state === "landing") && !r.needs && !r.question && !r.options);
    for (const a of nextAuras) {
      const f = frames.find((fr) => fr.id === a.frameId);
      if (!f) continue;
      const runIds = new Set(a.tags.map((t) => t.runId));
      const frameRuns = liveRuns.filter((r) => runIds.has(r.id));
      if (!frameRuns.length) continue;
      const seen = new Set<string>();
      const boxes: FrameBox[] = [];
      for (const r of frameRuns) {
        // A run on the whole screen, or an open run on the screens its plan names (#1134), rewrites the whole frame.
        if (r.scope === "screen" || !r.src) {
          if (!seen.has("frame")) boxes.push({ key: `${r.id}:frame`, x: 0, y: 0, width: 0, height: 0, fill: true });
          seen.add("frame");
          continue;
        }
        // The edited element itself when the frame's boxes have it; else what else its file stamps; else the selection.
        const exact = link?.resolve(a.frameId, r.src, 0);
        const candidates: ElementRef[] = exact ? [exact] : [];
        const sources = runSources(r);
        if (!exact && link?.boxesFor && sources.length) candidates.push(...link.boxesFor(a.frameId, sources));
        for (const el of washTargets(r, selection)) {
          if (el.frameId === a.frameId && !candidates.some((c) => sameElement(c, el))) candidates.push(el);
        }
        let drawn = false;
        for (const c of candidates) {
          if (c.box.width <= 0 || c.box.height <= 0) continue;
          drawn = true;
          const bkey = `${Math.round(c.box.x)}:${Math.round(c.box.y)}:${Math.round(c.box.width)}:${Math.round(c.box.height)}`;
          if (seen.has(bkey)) continue;
          seen.add(bkey);
          boxes.push({ key: `${r.id}:${bkey}`, x: c.box.x, y: c.box.y, width: c.box.width, height: c.box.height });
        }
        // No box for it yet (the frame hasn't sent its boxes): the frame it is rewriting shimmers until one comes.
        if (!drawn && !seen.has("frame")) {
          boxes.push({ key: `${r.id}:frame`, x: 0, y: 0, width: 0, height: 0, fill: true });
          seen.add("frame");
        }
      }
      if (boxes.length) nextSkels[a.frameId] = boxes;
    }
    setFrameSkeletons(nextSkels);
  }, [doc, host.store, flushAuras]);

  // Spawn ink ripples and trigger snapshot hold when a run transitions to landing / landed.
  useEffect(
    () =>
      host.store.subscribe((s, prev) => {
        if (s.runs === prev.runs) return;
        const frames = doc.getState().frames;
        const prevMap = new Map(prev.runs.map((r) => [r.id, r]));

        // 1. Trigger snapshot hold for runs entering landing or transitioning directly to landed.
        const toHold = new Set<string>();
        for (const r of s.runs) {
          const p = prevMap.get(r.id);
          const enteredLanding = r.state === "landing" && p?.state !== "landing";
          // A run that went Landing first is held already: its hot reload has painted, so holding again would wait for
          // a paint that never comes.
          const justLanded = r.state === "landed" && p && p.state !== "landed" && p.state !== "landing";
          if (!enteredLanding && !justLanded) continue;
          for (const fid of activeFramesByRun.current.get(r.id) ?? []) toHold.add(fid);
          if (r.route) {
            for (const f of frames) if (!f.draft && f.route === r.route && !f.id.startsWith("option-")) toHold.add(f.id);
          }
        }
        if (toHold.size) startHold(toHold);

        // 2. Spawn landing ink ripples for newly landed runs (max 3 per frame).
        const link = linkRef.current;
        const selection: readonly ElementRef[] = link?.store.getState().selection ?? [];
        const landed = newlyLanded(s.runs, prev.runs);
        if (!landed.length) return;

        const lifeMs = (reducedRef.current ? RIPPLE_REDUCED_MS : RIPPLE_MS + MAX_RIPPLES_PER_FRAME * RIPPLE_STAGGER_MS) + 60;
        let rippleChanged = false;
        const flushRipples = () => {
          const out: Record<string, FrameBox[]> = {};
          for (const [fid, list] of ripplesMap.current) if (list.length) out[fid] = [...list];
          setFrameRipples(out);
        };

        for (const r of landed) {
          activeFramesByRun.current.delete(r.id);
          const sources = runSources(r);
          const candidates: ElementRef[] = [];
          if (link?.boxesFor && sources.length) {
            for (const f of frames) {
              if (!f.id.startsWith("option-")) candidates.push(...link.boxesFor(f.id, sources));
            }
          }
          for (const el of washTargets(r, selection)) {
            if (!candidates.some((c) => sameElement(c, el))) candidates.push(el);
          }
          // Include screen/selection fallback only if the landed run targeted a rendered element; no visual boxes -> none.
          const boxes = rippleBoxes(r, frames, candidates);
          if (!boxes.length) continue;

          const perFrameCount = new Map<string, number>();
          for (const b of boxes) {
            const f = frames.find((fr) => fr.id === b.frameId);
            if (!f) continue;
            const idx = perFrameCount.get(b.frameId) ?? 0;
            perFrameCount.set(b.frameId, idx + 1);
            const item: FrameBox = {
              key: b.key,
              x: b.x - f.x,
              y: b.y - f.y,
              width: b.width,
              height: b.height,
              delayMs: idx * RIPPLE_STAGGER_MS,
            };
            const list = ripplesMap.current.get(b.frameId) ?? [];
            list.push(item);
            ripplesMap.current.set(b.frameId, list);
            rippleChanged = true;

            const tKey = `${b.frameId}:${b.key}`;
            rippleTimers.current.set(
              tKey,
              setTimeout(() => {
                rippleTimers.current.delete(tKey);
                const cur = ripplesMap.current.get(b.frameId);
                if (!cur) return;
                const next = cur.filter((x) => x.key !== b.key);
                if (next.length) ripplesMap.current.set(b.frameId, next);
                else ripplesMap.current.delete(b.frameId);
                flushRipples();
              }, lifeMs),
            );
          }
        }
        if (rippleChanged) flushRipples();
      }),
    [host.store, doc, startHold],
  );

  // Re-sync when runs, frames, locks, depth, overlay selection/srcs, or paint commits change.
  useEffect(() => {
    syncActive();
  }, [runs, locks, simple, reduced, syncActive]);

  useEffect(() => {
    const offDoc = doc.subscribe(syncActive);
    let offOverlay: (() => void) | null = null;
    let offPaint: (() => void) | null = null;
    const attach = () => {
      offOverlay?.();
      offPaint?.();
      const l = overlayLink(view);
      linkRef.current = l;
      offOverlay = l ? l.store.subscribe(syncActive) : null;
      offPaint =
        l?.onFramePaint?.((frameId) => {
          if (!holdingSet.current.has(frameId)) return;
          const elapsed = Date.now() - (holdStartedAt.current.get(frameId) ?? 0);
          const waitMore = Math.max(0, MIN_HOLD_MS - elapsed);
          const finish = () => {
            requestAnimationFrame(() => requestAnimationFrame(() => releaseHold(frameId)));
          };
          if (waitMore > 0) setTimeout(finish, waitMore);
          else finish();
        }) ?? null;
      syncActive();
    };
    attach();
    const offLink = onOverlayLink(view, attach);
    return () => {
      offDoc();
      offOverlay?.();
      offPaint?.();
      offLink();
    };
  }, [doc, view, syncActive, releaseHold]);

  return <Versions host={host} />;
}
