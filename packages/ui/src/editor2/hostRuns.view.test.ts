// RN-11 (#444, engine #1013 / #1024): each editor-2 edit names the frame it was made on, so the step's shots are taken
// at its size and the check pass renders it in the frame's states and on the screens Used on names (`view`).
import { createSessionStore, type RunsStore } from "@inspa/editor";
import { describe, expect, it } from "vitest";
import type { EditRequest, InspaApi } from "../api.js";
import { createRunsController, pickView, withPromptView } from "./hostRuns.js";

const SEL = { src: "src/App.tsx:3:5" } as EditRequest["selection"];
const VIEW = { width: 1280, height: 800, state: "empty", states: ["error"], usedOn: ["/customers"] };

function fakeApi() {
  const reqs: EditRequest[] = [];
  const api = {
    edit: async (req: EditRequest) => {
      reqs.push(req);
      return {};
    },
  } as unknown as InspaApi;
  return { api, reqs };
}

const held = { approve: async () => undefined, reject: async () => undefined };

function landed(store: RunsStore, n: number): Promise<void> {
  const done = () => store.getState().runs.filter((r) => r.state === "landed").length >= n;
  return new Promise((ok) => {
    if (done()) return ok();
    const off = store.subscribe(() => {
      if (!done()) return;
      off();
      ok();
    });
  });
}

describe("an edit names its frame's view for the check pass", () => {
  it("sends the prompt's view with the edit, and again on a Follow up", async () => {
    const { api, reqs } = fakeApi();
    const c = createRunsController(api, createSessionStore(), undefined, held);
    const id = c.send({ prompt: "Overdue rows louder", selection: SEL, route: "/invoices", view: VIEW });
    await landed(c.store, 1);
    expect(reqs[0]).toMatchObject({ prompt: "Overdue rows louder", route: "/invoices", view: VIEW });
    c.commands.followUp!(id, "tighter");
    await landed(c.store, 2);
    expect(reqs[1]).toMatchObject({ prompt: "tighter", view: VIEW });
  });

  it("sends no view when the prompt has none", async () => {
    const { api, reqs } = fakeApi();
    const c = createRunsController(api, createSessionStore(), undefined, held);
    c.send({ prompt: "Overdue rows louder", selection: SEL });
    await landed(c.store, 1);
    expect(reqs[0]).not.toHaveProperty("view");
  });
});

describe("pickView", () => {
  it("keeps the frame's size and theme for the pick's shots", () => {
    expect(pickView(VIEW)).toEqual({ view: { width: 1280, height: 800 } });
    expect(pickView({ width: 390, height: 844, theme: "dark", states: ["empty"] })).toEqual({
      view: { width: 390, height: 844, theme: "dark" },
    });
  });
  it("sends no view without a size", () => {
    expect(pickView(undefined)).toEqual({});
    expect(pickView({ state: "empty" } as unknown as EditRequest["view"])).toEqual({});
  });
});

describe("withPromptView", () => {
  it("keeps a prompt event's view to the request's fields", () => {
    expect(withPromptView(VIEW)).toEqual({ view: VIEW });
    expect(withPromptView({ width: 390, height: 844, states: ["empty", 3], usedOn: [null], extra: 1 })).toEqual({
      view: { width: 390, height: 844, states: ["empty"] },
    });
  });
  it("leaves out a view with no size, or none at all", () => {
    expect(withPromptView(undefined)).toEqual({});
    expect(withPromptView({ state: "empty" })).toEqual({});
    expect(withPromptView("1280x800")).toEqual({});
  });
});
