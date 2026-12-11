// E11 RN-8 Mix sections: each option of a ×3 run carries the sections of its change (the hunk keys the server's
// combine takes), and Mix sends only the sections the designer left in; an option with nothing left out goes whole.
import { createSessionStore } from "@inspa/editor";
import { describe, expect, it } from "vitest";
import type { EditRequest, InspaApi } from "../api.js";
import { createRunsController } from "./hostRuns.js";

const SEL = { src: "src/App.tsx:3:5" } as EditRequest["selection"];
const held = { approve: async () => undefined, reject: async () => undefined };
type Variants = Parameters<typeof createRunsController>[5];

const TWO_HUNKS = [
  "@@ -10,3 +10,3 @@",
  " <header",
  "-  style={{ padding: 8 }}",
  '+  style={{ padding: "var(--space-12)" }}',
  "@@ -40,1 +40,1 @@",
  "-<h1>Invoices</h1>",
  '+<h1 className="quiet">Invoices</h1>',
  "",
].join("\n");
const ONE_HUNK = ["@@ -11,1 +11,1 @@", "-  style={{ padding: 8 }}", '+  style={{ padding: "var(--space-4)" }}', ""].join("\n");

const option = (id: string, letter: string, diff: string) => ({
  id,
  letter,
  state: "ready",
  url: `http://127.0.0.1:1/${id}/`,
  changedFiles: ["src/Header.tsx"],
  diffs: [{ file: "src/Header.tsx", status: "modified", diff }],
});

describe("RN-8 Mix sections in the host", () => {
  it("gives each option its sections and sends only the sections left in", async () => {
    const sent: Array<{ id: string; hunks: string[] }[]> = [];
    const set = [option("a", "a", TWO_HUNKS), option("b", "b", ONE_HUNK), option("c", "c", ONE_HUNK)];
    const variants = {
      create: async () => set,
      combine: async (picks: { id: string; hunks: string[] }[]) => {
        sent.push(picks);
        return { variants: [...set, { ...option("m", "d", ONE_HUNK), combinedFrom: ["a", "b"] }], combined: "m" };
      },
    } as unknown as Variants;
    const api = { session: async () => ({ steps: [] }), edit: async () => ({}) } as unknown as InspaApi;
    const c = createRunsController(api, createSessionStore(), undefined, held, undefined, variants);
    const id = c.send({ prompt: "Three takes on the header", selection: SEL, x3: true });
    await expect.poll(() => c.store.getState().runs.find((r) => r.id === id)?.options?.items.length).toBe(3);
    const items = c.store.getState().runs.find((r) => r.id === id)!.options!.items;
    expect(items[0]!.sections).toEqual([
      { key: "src/Header.tsx#0", file: "src/Header.tsx", label: 'style={{ padding: "var(--space-12)" }}', start: 10, end: 12 },
      { key: "src/Header.tsx#1", file: "src/Header.tsx", label: '<h1 className="quiet">Invoices</h1>', start: 40, end: 40 },
    ]);
    expect(items[1]!.sections?.map((s) => s.key)).toEqual(["src/Header.tsx#0"]);

    // A's first section left out: A sends only its second; B, with nothing left out, goes whole.
    c.commands.combine!(id, ["a", "b"], { a: ["src/Header.tsx#1"] });
    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]).toEqual([
      { id: "a", hunks: ["src/Header.tsx#1"] },
      { id: "b", hunks: ["src/Header.tsx#0"] },
    ]);
    // The combined option joins the set.
    await expect.poll(() => c.store.getState().runs.find((r) => r.id === id)?.options?.items.length).toBe(4);

    // Without sections (whole options), every section of each is sent, as before.
    c.commands.combine!(id, ["a", "c"]);
    await expect.poll(() => sent.length).toBe(2);
    expect(sent[1]).toEqual([
      { id: "a", hunks: ["src/Header.tsx#0", "src/Header.tsx#1"] },
      { id: "c", hunks: ["src/Header.tsx#0"] },
    ]);
    c.dispose();
  });
});
