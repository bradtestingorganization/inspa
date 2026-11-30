// E11 RN-10 and E04 FR-8, Simple (E14 SY-3 Runs row; Decisions › Reliability, "one automatic retry"): on a draft file
// a failed run tries one fix by itself before the designer sees a failure. Repo files keep Fix it as the designer's.
import { createSessionStore, fixPrompt, type RunsStore } from "@inspa/editor";
import { describe, expect, it } from "vitest";
import type { EditRequest, InspaApi } from "../api.js";
import { ApiError } from "../api/http.js";
import { createRunsController, triesOneFix } from "./hostRuns.js";

const SEL = { src: "src/App.tsx:3:5" } as EditRequest["selection"];

/** An api whose edits answer from `script`, one entry per call: an error to throw, or null to land. */
function fakeApi(script: Array<Error | null>) {
  const prompts: string[] = [];
  const api = {
    edit: async (req: EditRequest) => {
      prompts.push(req.prompt);
      const next = script[prompts.length - 1] ?? null;
      if (next) throw next;
      return {};
    },
  } as unknown as InspaApi;
  return { api, prompts };
}

const held = { approve: async () => undefined, reject: async () => undefined };

function controller(api: InspaApi, draftFile: boolean) {
  return createRunsController(api, createSessionStore(), undefined, held, undefined, undefined, () => draftFile);
}

/** Resolves once every run in `store` has ended (landed or failed). */
function settled(store: RunsStore): Promise<void> {
  const done = () => store.getState().runs.length > 0 && store.getState().runs.every((r) => r.state === "landed" || r.state === "failed");
  return new Promise((ok) => {
    if (done()) return ok();
    const off = store.subscribe(() => {
      if (!done()) return;
      off();
      ok();
    });
  });
}

const broke = () => new ApiError("TypeError: items is undefined\n    at InvoiceTable.tsx:42", 500, undefined, ["src/InvoiceTable.tsx"]);

describe("a draft file's failed run tries one fix by itself", () => {
  it("fixes once with the error attached, then lands on the same card, never announced as failed", async () => {
    const { api, prompts } = fakeApi([broke(), null]);
    const c = controller(api, true);
    const said: string[] = [];
    c.store.subscribe((s) => void said.push(s.said.text));
    c.send({ prompt: "Make the table denser", selection: SEL });
    await settled(c.store);
    expect(prompts).toEqual(["Make the table denser", fixPrompt({ prompt: "Make the table denser", error: broke().message })]);
    const [run] = c.store.getState().runs;
    expect(run).toMatchObject({ prompt: "Make the table denser", state: "landed" });
    expect(run!.triedFix).toBeUndefined();
    expect(c.store.getState().runs).toHaveLength(1);
    expect(said.some((a) => a.includes("failed"))).toBe(false);
  });

  it("fails after the one fix: the card says it tried, names both tries' files, and there is no third try", async () => {
    const second = new ApiError("Still broken", 500, undefined, ["src/StatCard.tsx"]);
    const { api, prompts } = fakeApi([broke(), second, broke()]);
    const c = controller(api, true);
    c.send({ prompt: "Make the table denser", selection: SEL });
    await settled(c.store);
    expect(prompts).toHaveLength(2);
    expect(c.store.getState().runs[0]).toMatchObject({
      state: "failed",
      triedFix: true,
      error: "Still broken",
      left: ["src/InvoiceTable.tsx", "src/StatCard.tsx"],
    });
  });

  it("Retry after the tried fix sends the designer's own prompt again, not the fix", async () => {
    const { api, prompts } = fakeApi([broke(), broke(), null]);
    const c = controller(api, true);
    const id = c.send({ prompt: "Make the table denser", selection: SEL });
    await settled(c.store);
    c.commands.retry!(id);
    await settled(c.store);
    expect(prompts[2]).toBe("Make the table denser");
    expect(c.store.getState().runs[0]).toMatchObject({ state: "landed" });
    expect(c.store.getState().runs[0]!.triedFix).toBeUndefined();
  });

  it("the fix goes before a prompt queued after the run, so nothing lands on the broken step", async () => {
    const { api, prompts } = fakeApi([broke(), null, null]);
    const c = controller(api, true);
    c.send({ prompt: "First", selection: SEL });
    c.send({ prompt: "Second", selection: SEL });
    await settled(c.store);
    expect(prompts).toEqual(["First", fixPrompt({ prompt: "First", error: broke().message }), "Second"]);
  });

  it("a repo file fails at once: Fix it stays the designer's", async () => {
    const { api, prompts } = fakeApi([broke(), null]);
    const c = controller(api, false);
    c.send({ prompt: "Make the table denser", selection: SEL });
    await settled(c.store);
    expect(prompts).toHaveLength(1);
    expect(c.store.getState().runs[0]).toMatchObject({ state: "failed" });
    expect(c.store.getState().runs[0]!.triedFix).toBeUndefined();
  });

  it("Fix it on a draft file's failed card is itself a fix: it never tries another by itself", async () => {
    const { api, prompts } = fakeApi([broke(), broke(), broke(), null]);
    const c = controller(api, true);
    const id = c.send({ prompt: "Make the table denser", selection: SEL });
    await settled(c.store);
    c.commands.fix!(id);
    await settled(c.store);
    expect(prompts).toHaveLength(3);
    expect(c.store.getState().runs.map((r) => r.state)).toEqual(["failed", "failed"]);
  });
});

describe("triesOneFix", () => {
  const p = { selection: SEL };
  it("only on a draft file, once, when the agent ran and its step broke", () => {
    expect(triesOneFix(true, p, broke())).toBe(true);
    expect(triesOneFix(true, p, new Error("network"))).toBe(true);
    expect(triesOneFix(false, p, broke())).toBe(false);
    expect(triesOneFix(true, undefined, broke())).toBe(false);
    expect(triesOneFix(true, { ...p, isFix: true }, broke())).toBe(false);
  });
  it("not when the agent couldn't run, the server refused it, or for ×3 and plans", () => {
    expect(triesOneFix(true, p, new ApiError("Not logged in", 500, "agent-failed", undefined, "Sign in to Claude Code"))).toBe(false);
    expect(triesOneFix(true, p, new ApiError("busy", 409, "busy"))).toBe(false);
    expect(triesOneFix(true, { ...p, x3: true }, broke())).toBe(false);
    expect(triesOneFix(true, { ...p, plan: true }, broke())).toBe(false);
  });
});
