/**
 * The host side of Home's starts: a prompt as explore drafts over `/api/explore-drafts`, the composer chips' context
 * over `/api/context`, and the sample-data read (SampleChip).
 */
import { setSampleData, type ContextItem, type EditorCommands } from "@inspa/editor";
import { createHttp } from "../api/http.js";

/** Ask the daemon whether the app returns no data (so frames offer sample data) and whether sample data is on. */
export function readSampleData(fetchImpl: typeof fetch = (...a) => fetch(...a)): Promise<void> {
  return fetchImpl("/api/fixtures/sample").then(
    async (r) => {
      if (!r.ok) return;
      const b = (await r.json()) as { empty?: boolean | null; active?: boolean };
      setSampleData({ empty: b.empty === true, active: b.active === true });
    },
    () => undefined,
  );
}

export function importCommands(
  refresh: () => void,
  base = "",
  fetchImpl: typeof fetch = (...a) => fetch(...a),
): Partial<EditorCommands> {
  const http = createHttp(base, fetchImpl);
  return {
    startFromPrompt: async (prompt) => {
      await http.postJson("/api/explore-drafts", { prompt, takes: 1 });
      refresh();
    },
    listContext: async (): Promise<ContextItem[]> => {
      const r = await http.call<{ entries?: ContextItem[] }>("/api/context").catch(() => ({ entries: [] as ContextItem[] }));
      return r.entries ?? [];
    },
  };
}
