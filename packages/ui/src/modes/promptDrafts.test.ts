/** Home › From a prompt (#1195): the editor's first drafts run, drafts only, with a card that names what it made. */
import { createRunsStore } from "@inspa/editor";
import { describe, expect, it, vi } from "vitest";
import { draftKindOf, firstDraftsPrompt, PROMPT_DRAFT_COPY, promptDraftName, startFirstDrafts, withFirstDrafts } from "./promptDrafts.js";

const proto = {
  slug: "a-habit-tracker-with-a-daily-view",
  file: "inspa/drafts/a-habit-tracker-with-a-daily-view/A.tsx",
  route: "/__inspa/proto/a-habit-tracker-with-a-daily-view",
};

describe("From a prompt: first drafts", () => {
  it("reads the draft kind and the first-drafts prompt from addresses", () => {
    expect(draftKindOf("?focus=new&draft=prompt")).toBe("prompt");
    expect(draftKindOf("?draft=blank")).toBe("blank");
    expect(draftKindOf("?draft=other")).toBeNull();
    const url = withFirstDrafts("http://127.0.0.1:4557/?view=canvas", "A habit tracker with a daily view");
    expect(url).toBe("http://127.0.0.1:4557/?view=canvas&drafts=A+habit+tracker+with+a+daily+view");
    expect(firstDraftsPrompt(new URL(url).search)).toBe("A habit tracker with a daily view");
    expect(firstDraftsPrompt("?build=x")).toBeNull();
    expect(promptDraftName("A habit tracker, with a daily view")).toBe("A habit tracker");
  });

  it("starts by itself: a running card, one screen draft (never a route), then the card names the draft", async () => {
    const runs = createRunsStore();
    let resolve!: (p: typeof proto) => void;
    const newPrototype = vi.fn((_req: { prompt: string }) => new Promise<typeof proto>((r) => (resolve = r)));
    const refresh = vi.fn();
    const done = startFirstDrafts({ newPrototype }, runs, "A habit tracker with a daily view", { id: "r1", refresh });
    expect(runs.getState().runs[0]).toMatchObject({ id: "r1", state: "running", prompt: "First drafts: A habit tracker with a daily view" });
    expect(newPrototype).toHaveBeenCalledTimes(1);
    expect(newPrototype.mock.calls[0]![0]!.prompt).toMatch(/^A habit tracker with a daily view\n\nWrite the first screen of this as a draft\./);
    resolve(proto);
    expect(await done).toEqual([proto]);
    const card = runs.getState().runs[0]!;
    expect(card.state).toBe("landed");
    expect(card.changed).toEqual([proto.file]);
    expect(card.changed!.every((f) => f.startsWith("inspa/drafts/"))).toBe(true);
    expect(card.activity).toBe(`Made the draft ${proto.slug}`);
    expect(card.prompt).toBe(`First drafts: A habit tracker with a daily view · Made the draft ${proto.slug}`);
    expect(refresh).toHaveBeenCalled();
  });

  it("a failure shows on the card", async () => {
    const runs = createRunsStore();
    const made = await startFirstDrafts({ newPrototype: vi.fn(async () => Promise.reject(new Error("No agent connected"))) }, runs, "x", { id: "r2" });
    expect(made).toEqual([]);
    expect(runs.getState().runs[0]).toMatchObject({ state: "failed", error: "No agent connected" });
  });

  it("says drafts, never route, repo or git words", () => {
    const words = [PROMPT_DRAFT_COPY.title, PROMPT_DRAFT_COPY.line("~/Inspa/A habit tracker"), PROMPT_DRAFT_COPY.label, PROMPT_DRAFT_COPY.placeholder].join(
      " ",
    );
    expect(words).toMatch(/drafts/);
    expect(words).not.toMatch(/\b(route|routes|repo|repository|git|branch|commit|PR|pull|push|merge)\b/i);
  });
});
