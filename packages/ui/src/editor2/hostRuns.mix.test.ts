// Mix: two versions of a ×3 run go to the server's combine whole, and what comes back joins the set.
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

describe("Mix in the host", () => {
  it("sends every change of the two versions, and adds the mixed one", async () => {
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
    c.commands.combine!(id, ["a", "b"]);
    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]).toEqual([
      { id: "a", hunks: ["src/Header.tsx#0", "src/Header.tsx#1"] },
      { id: "b", hunks: ["src/Header.tsx#0"] },
    ]);
    // The combined option joins the set.
    await expect.poll(() => c.store.getState().runs.find((r) => r.id === id)?.options?.items.length).toBe(4);
    c.dispose();
  });
});
