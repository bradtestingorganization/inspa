// @vitest-environment jsdom
// "Only here, or everywhere?" on the host's side: a hand edit waits for the answer, and "Only here" goes to the agent.
import { answerReach, createDocStore, createSessionStore, reach, type DesignWrite, type OverlayCommands } from "@inspa/editor";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { InspaApi } from "../api.js";
import { askedStyle, withEdits } from "./hostEdits.js";
import { saved, saving } from "./hostInspector.js";
import { sessionCommands } from "./sessionHost.js";
import { createRunsController, ONLY_THIS_PLACE, PROMPT_EVENT, type PromptDetail } from "./hostRuns.js";

const HEADER = { name: "PageHeader", file: "src/PageHeader.tsx", places: 4, pages: ["/", "/a"] };
const SRC = "src/PageHeader.tsx:14:9";
const style = { src: SRC, name: "h1", tag: "h1", changes: [{ prop: "font-weight", value: "500" }] } as unknown as DesignWrite;
const partAt = async () => HEADER;

const forget = () => reach.setState({ pick: "", answers: {}, said: null, asking: null });
beforeEach(forget);
afterEach(forget);

describe("a hand edit inside a shared part", () => {
  it("writes nothing until they answer, then everywhere, and asks once", async () => {
    const wrote: DesignWrite[] = [];
    const write = askedStyle({ partAt }, async (r) => !!wrote.push(r));
    const first = write(style);
    await expect.poll(() => reach.getState().asking?.part.name).toBe("PageHeader");
    expect(wrote).toEqual([]);
    answerReach("PageHeader", "all");
    await first;
    await write(style);
    expect(wrote).toHaveLength(2);
  });

  it("only here never writes the shared file: the agent is asked, and told to leave it", async () => {
    const sent: PromptDetail[] = [];
    const on = (e: Event) => void sent.push((e as CustomEvent<PromptDetail>).detail);
    window.addEventListener(PROMPT_EVENT, on);
    const wrote: unknown[] = [];
    const doing = askedStyle({ partAt }, async (r) => !!wrote.push(r))(style);
    await expect.poll(() => reach.getState().asking).not.toBeNull();
    answerReach("PageHeader", "here");
    await doing;
    window.removeEventListener(PROMPT_EVENT, on);
    expect(wrote).toEqual([]);
    expect(sent).toMatchObject([{ reach: "here" }]);
    expect(sent[0]!.context).toContain("Leave alone: PageHeader (src/PageHeader.tsx)");
    expect(sent[0]!.prompt).not.toContain("src/");
  });

  it("asks nothing about a part used once", async () => {
    const wrote: unknown[] = [];
    await askedStyle({ partAt: async () => ({ ...HEADER, places: 1, pages: ["/"] }) }, async (r) => !!wrote.push(r))(style);
    expect(wrote).toHaveLength(1);
  });

  it("an undo pressed while an edit is still looking up what it changes comes after it", async () => {
    const calls: string[] = [];
    let found = (_: null) => {};
    const api = {
      partAt: () => new Promise<null>((resolve) => (found = resolve)),
      readText: async () => ({}),
      editText: async () => (calls.push("edit"), { message: "Text changed" }),
      sessionAction: async (action: string) => (calls.push(action), { session: { steps: [], cur: 0 } }),
    } as unknown as InspaApi;
    const session = createSessionStore();
    session.setState({ cur: 1 });
    const doing = withEdits(api, createDocStore(), {} as OverlayCommands).editText!("f", { src: SRC, text: "Bills", before: "Invoices" });
    sessionCommands(api, session).undo!();
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toEqual([]);
    // Leaving the page now waits for both.
    expect(saving()).toBe(true);
    const left = saved().then(() => calls.push("left"));
    found(null);
    await doing;
    await left;
    expect(saving()).toBe(false);
    await expect.poll(() => calls).toEqual(["edit", "undo", "left"]);
  });

  it("deleting a piece of it waits too", async () => {
    const ops: unknown[] = [];
    const api = { partAt, structureEdit: async (r: unknown) => (ops.push(r), { message: "Deleted" }) } as unknown as InspaApi;
    const cmds = withEdits(api, createDocStore(), {} as OverlayCommands);
    const doing = cmds.structure!("f", "delete", [SRC]);
    await expect.poll(() => reach.getState().asking).not.toBeNull();
    expect(ops).toEqual([]);
    answerReach("PageHeader", "all");
    expect(await doing).toBe("Deleted");
    expect(ops).toHaveLength(1);
  });
});

it("Only here on a held message drops the change and asks again for this place alone", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const dropped: string[] = [];
  const api = {
    session: async () => ({ steps: [] }),
    edit: async (req: Record<string, unknown>, opts?: { onEvent?: (e: unknown) => void }) => {
      sent.push(req);
      const held = { needsApproval: { id: "j1", ref: "r", reasons: ["shared"], maxFiles: 5, shared: [HEADER] } };
      opts?.onEvent?.({ type: "done", jobId: `j${sent.length}`, files: [HEADER.file], summary: "Done.", ...(sent.length === 1 ? held : {}) });
      return {};
    },
  } as unknown as InspaApi;
  const c = createRunsController(api, createSessionStore(), undefined, { approve: async () => undefined, reject: async (id) => void dropped.push(id) });
  const id = c.send({ prompt: "Make it bolder", selection: { src: SRC } as PromptDetail["selection"] });
  await expect.poll(() => c.store.getState().runs.find((r) => r.id === id)?.needs?.shared?.[0]?.name).toBe("PageHeader");
  c.commands.onlyHere!(id);
  await expect.poll(() => sent.length).toBe(2);
  expect(dropped).toEqual(["j1"]);
  expect(sent[0]).not.toHaveProperty("reach");
  expect(sent[1]).toMatchObject({ reach: "here" });
  expect(sent[1]!.prompt).toMatch(/^Make it bolder\n/);
  expect(sent[1]!.prompt).toContain(ONLY_THIS_PLACE);
  c.dispose();
});
