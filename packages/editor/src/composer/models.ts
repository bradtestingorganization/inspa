/** The models of the agent in use, which one runs and how much it thinks: read and picked through `/api/settings`. */
import { useCallback, useEffect, useRef, useState } from "react";
import type { Effort } from "@inspa/protocol";

export interface Model {
  id: string;
  hint: string;
  name?: string;
  /** One of a long list to offer without searching. */
  pick?: true;
  efforts?: readonly Effort[];
}
export interface ModelSettings {
  resolved: { provider: string; edit: string; effort?: Effort };
  providers: ReadonlyArray<{ id: string; models: readonly Model[]; usual?: string }>;
  /** The agent is being asked for its list: worth another look in a moment. */
  reading?: true;
}

export interface Models {
  all: readonly Model[];
  /** The id in `all` of the one that runs. */
  current: string | null;
  /** Its name; null when only the agent itself knows. */
  name: string | null;
  /** How much it can be asked to think; empty: it can't be asked. */
  efforts: readonly Effort[];
  effort: Effort | null;
}

export const NO_MODELS: Models = { all: [], current: null, name: null, efforts: [], effort: null };

export const EFFORT_LABEL: Record<Effort, string> = { low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max" };
export const EFFORT_HINT: Record<Effort, string> = {
  low: "Fastest answers",
  medium: "For most changes",
  high: "For harder changes",
  xhigh: "Slower, for hard problems",
  max: "Slowest, uses the most",
};

/** "Claude Opus" for `opus`: a model the agent hasn't named. */
const wordsFor = (provider: string, id: string): string =>
  provider === "claude" && !/^claude/.test(id) ? `Claude ${id[0]?.toUpperCase() ?? ""}${id.slice(1)}` : id.replace(/^gpt/, "GPT");

export function modelsOf({ resolved, providers }: ModelSettings): Models {
  const from = providers.find((p) => p.id === resolved.provider);
  const current = resolved.edit === "default" ? (from?.usual ?? "default") : resolved.edit;
  const all = (from?.models ?? []).map((m) => ({ ...m, name: m.name ?? wordsFor(resolved.provider, m.id) }));
  const row = all.find((m) => m.id === current);
  // "Default model" says nothing beside the box: the agent is named instead.
  const known = current !== "default" || !!from?.usual;
  return {
    all,
    current,
    name: known ? (row?.name ?? wordsFor(resolved.provider, current)) : null,
    efforts: row?.efforts ?? [],
    effort: resolved.effort ?? null,
  };
}

const ask = (patch?: { model?: string; effort?: Effort }): Promise<ModelSettings | null> =>
  fetch(
    patch ? "/api/settings" : "/api/settings?models=live",
    patch && { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(patch) },
  )
    .then((r) => (r.ok ? (r.json() as Promise<ModelSettings>) : null))
    .then((s) => (s?.resolved && Array.isArray(s.providers) ? s : null))
    .catch(() => null);

const LOOK_AGAIN_MS = 500;
const LOOKS = 20;

export interface ModelPicker {
  models: Models;
  reload: () => void;
  pickModel: (id: string) => void;
  pickEffort: (effort: Effort) => void;
}

/** Read again when `agent` changes, and while the agent is still being asked. */
export function useModels(agent: string | undefined): ModelPicker {
  const [models, setModels] = useState(NO_MODELS);
  // Only the latest read or pick shows: an earlier answer that comes late would undo it.
  const turn = useRef(0);
  const run = useCallback((patch?: { model?: string; effort?: Effort }) => {
    const mine = ++turn.current;
    const look = async (left: number): Promise<void> => {
      const s = await ask();
      if (mine !== turn.current) return;
      if (s) setModels(modelsOf(s));
      if (!s?.reading || left <= 0) return;
      await new Promise((r) => setTimeout(r, LOOK_AGAIN_MS));
      if (mine === turn.current) await look(left - 1);
    };
    void (async () => {
      if (patch) {
        const s = await ask(patch);
        if (mine !== turn.current) return;
        if (s) setModels(modelsOf(s));
      }
      await look(LOOKS);
    })();
  }, []);
  useEffect(() => {
    run();
    return () => {
      turn.current++;
    };
  }, [run, agent]);
  return {
    models,
    reload: useCallback(() => run(), [run]),
    pickModel: useCallback((id) => run({ model: id === "default" ? "" : id }), [run]),
    pickEffort: useCallback((effort) => run({ effort }), [run]),
  };
}
