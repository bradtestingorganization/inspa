/**
 * RN-8 meets V3-08 deciding: the newest ×3 run whose options wait for a pick is offered to the composer, which becomes
 * the decide strip (composer/DecideStrip.tsx). The pick goes through the host's `pick`, as the run card's did.
 */
import { useEffect } from "react";
import { useStore } from "zustand";
import { decideBridge } from "../composer/deciding.js";
import type { RunsHost } from "./Runs.js";
import { optionsDecided } from "./store.js";

export function RunsDecideBridge({ host }: { host: RunsHost }) {
  const runs = useStore(host.store, (s) => s.runs);
  const done = useStore(decideBridge, (s) => s.done);
  useEffect(() => {
    const waiting = [...runs].reverse().find((r) => r.options && !optionsDecided(r) && !done.includes(r.id) && r.options.items.some((i) => !i.failed));
    if (!waiting?.options) {
      if (decideBridge.getState().offer) decideBridge.getState().setOffer(null, null);
      return;
    }
    const { pick, keep } = host.commands;
    decideBridge.getState().setOffer(
      {
        runId: waiting.id,
        prompt: waiting.prompt,
        busy: !!waiting.options.busy,
        options: waiting.options.items.map((i) => ({
          id: i.id,
          letter: i.letter,
          frameId: i.frameId,
          ...(i.frameIds?.length ? { frameIds: i.frameIds } : {}),
          ...(i.headline ? { headline: i.headline } : {}),
          ...(i.metrics?.onSystem !== undefined ? { onSystem: i.metrics.onSystem } : {}),
          ...(i.files !== undefined ? { files: i.files } : {}),
          ...(i.findings !== undefined ? { findings: i.findings } : {}),
          ...(i.failed ? { failed: i.failed } : {}),
        })),
      },
      pick ? (runId, optionId) => pick(runId, optionId) : null,
      keep ? (runId) => keep(runId) : null,
    );
  }, [runs, done, host]);
  useEffect(() => () => decideBridge.getState().setOffer(null, null), []);
  return null;
}
