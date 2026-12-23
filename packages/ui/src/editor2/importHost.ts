/**
 * The host side of Home's starts: a prompt as explore drafts over `/api/explore-drafts`, the composer chips' context
 * over `/api/context`, and the sample-data read (SampleChip).
 */
import { setSampleData, setSamplePages, type ContextItem, type DocStore, type EditorCommands } from "@inspa/editor";
import { createHttp } from "../api/http.js";

/** Whether sample data is on, and which pages are missing their data. */
export function readSampleData(doc: DocStore, fetchImpl: typeof fetch = (...a) => fetch(...a)): Promise<void> {
  return fetchImpl("/api/fixtures/sample").then(
    async (r) => {
      if (!r.ok) return;
      const b = (await r.json()) as { on?: boolean; onServer?: boolean; pages?: Record<string, unknown> };
      setSampleData({ on: b.on === true, onServer: b.onServer === true });
      setSamplePages(b.pages ?? {}, doc.getState().frames);
    },
    () => undefined,
  );
}

export function importCommands(refresh: () => void, base = "", fetchImpl: typeof fetch = (...a) => fetch(...a)): Partial<EditorCommands> {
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
