import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EditRequest, InspaApi } from "./api.js";
import { App } from "./App.js";
import { approvedPlan, suggestPlan } from "./planFirst.js";
import { PROTOCOL_VERSION, type SelectMessage } from "./protocol.js";
import type { CreateVariantsRequest, EditPlanInfo, VariantInfo, VariantSet, VariantsClient } from "./variantsApi.js";

afterEach(cleanup);

const APP = "http://localhost:5173";
const selectMsg: SelectMessage = {
  type: "inspa:select",
  version: PROTOCOL_VERSION,
  src: "src/billing/InvoiceTable.tsx:14:5",
  source: { file: "src/billing/InvoiceTable.tsx", line: 14, column: 5 },
  component: "InvoiceTable",
  tag: "th",
  props: {},
  rect: { x: 0, y: 0, width: 10, height: 10 },
  label: "<InvoiceTable> src/billing/InvoiceTable.tsx:14",
  text: "Customer",
  styles: {},
};

const PLAN: EditPlanInfo = {
  steps: ["Bolder header (600)", "Accent links with --color-accent"],
  files: ["src/billing/InvoiceTable.tsx"],
  components: ["InvoiceTable"],
  tokens: ["--color-accent"],
  questions: ["Keep the zebra rows?", "Serif headings?"],
};

function client() {
  return {
    create: vi.fn(async (req: CreateVariantsRequest): Promise<VariantSet> => {
      const list: VariantSet = Array.from({ length: req.n ?? 3 }, (_, i): VariantInfo => ({
        id: `${req.slug}-${"abcd"[i]}`,
        letter: "abcd"[i]!,
        branch: `inspa/${req.slug}-${"abcd"[i]}`,
        url: `http://localhost:${5180 + i}/`,
        direction: { name: `Option ${"ABCD"[i]}`, changes: [] },
      }));
      list.plan = { planned: false, note: "Each option carries out your approved plan its own way." };
      return list;
    }),
    list: vi.fn(async () => []),
    handoff: vi.fn(),
    planEdit: vi.fn(async () => PLAN),
  } satisfies VariantsClient;
}

async function renderSelected(c: VariantsClient) {
  const edit = vi.fn(async (req: EditRequest) => ({ ok: true, message: `did ${req.prompt}`, files: ["src/billing/InvoiceTable.tsx"] }));
  const api: InspaApi = { getConfig: vi.fn(async () => ({ appUrl: APP })), edit };
  render(<App api={api} variantsClient={c} search="" />);
  await screen.findByTitle("Your app");
  await act(async () => {});
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data: selectMsg, origin: APP }));
  });
  return edit;
}

const input = () => screen.getByLabelText("Describe the change") as HTMLInputElement;

describe("planFirst model (#736)", () => {
  it("suggests Plan for broad prompts and selections across screens only", () => {
    expect(suggestPlan("make this page feel more premium", { selected: true })).toMatch(/broad/);
    expect(suggestPlan("bolder", { selected: true, files: ["a.tsx", "b.tsx"] })).toMatch(/more than one screen/);
    expect(suggestPlan("bolder", { selected: false })).toMatch(/Nothing is selected/);
    expect(suggestPlan("bolder", { selected: true, files: ["a.tsx"] })).toBeNull();
  });

  it("approvedPlan drops empty steps and unanswered questions", () => {
    expect(approvedPlan([" a ", "", "b"], ["q1", "q2"], ["", " yes "])).toEqual({
      steps: ["a", "b"],
      answers: [{ question: "q2", answer: "yes" }],
    });
    expect(approvedPlan(["a"], ["q1"], [])).toEqual({ steps: ["a"] });
  });
});

describe("Plan first in the App (#736)", () => {
  it("a broad prompt suggests Plan; the plan is edited and answered inline, then Run makes one edit", async () => {
    const c = client();
    const edit = await renderSelected(c);
    fireEvent.change(input(), { target: { value: "make this page feel more premium" } });
    const hint = screen.getByTestId("plan-suggest");
    expect(hint.textContent).toMatch(/broad change/);
    fireEvent.click(within(hint).getByRole("button", { name: "Plan first" }));
    expect((screen.getByTestId("plan-toggle") as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByTestId("plan-suggest")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Plan" }));
    const sheet = await screen.findByTestId("edit-plan");
    expect(c.planEdit).toHaveBeenCalledWith(expect.objectContaining({ prompt: "make this page feel more premium" }));
    expect(edit).not.toHaveBeenCalled();
    expect(within(sheet).getByTestId("edit-plan-touches").textContent).toContain("--color-accent");

    fireEvent.change(within(sheet).getByLabelText("Plan step 1"), { target: { value: "Bolder header (700)" } });
    fireEvent.click(within(sheet).getByRole("button", { name: "+ Add a step" }));
    fireEvent.change(within(sheet).getByLabelText("Plan step 3"), { target: { value: "Softer borders" } });
    fireEvent.change(within(sheet).getByLabelText("Answer: Keep the zebra rows?"), { target: { value: "yes" } });
    fireEvent.click(within(sheet).getByTestId("edit-plan-run"));

    await act(async () => {});
    expect(edit).toHaveBeenCalledTimes(1);
    const req = edit.mock.calls[0]![0];
    expect(req.prompt).toBe("make this page feel more premium");
    expect(req.plan).toEqual({
      steps: ["Bolder header (700)", "Accent links with --color-accent", "Softer borders"],
      answers: [{ question: "Keep the zebra rows?", answer: "yes" }],
    });
    expect(screen.queryByTestId("edit-plan")).toBeNull();
  });

  it("Variants run the approved plan N ways", async () => {
    const c = client();
    const edit = await renderSelected(c);
    fireEvent.click(screen.getByTestId("plan-toggle"));
    fireEvent.change(input(), { target: { value: "premium, 3 options" } });
    fireEvent.click(screen.getByRole("button", { name: "Plan" }));
    const sheet = await screen.findByTestId("edit-plan");
    expect((within(sheet).getByLabelText("Run the plan as") as HTMLSelectElement).value).toBe("3");
    fireEvent.change(within(sheet).getByLabelText("Run the plan as"), { target: { value: "2" } });
    fireEvent.click(within(sheet).getByRole("button", { name: "Run 2 ways" }));
    await act(async () => {});
    expect(c.create).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId("board-view")).toBeTruthy();
    expect(edit).not.toHaveBeenCalled();
    const req = c.create.mock.calls[0]![0];
    expect(req.n).toBe(2);
    expect(req.plan).toEqual({ steps: PLAN.steps });
    expect(req.directions).toBeUndefined();
  });

  it("a planning failure says why; Cancel drops the plan without editing", async () => {
    const c = client();
    c.planEdit.mockRejectedValueOnce(new Error("The bare agent can't plan before editing"));
    const edit = await renderSelected(c);
    fireEvent.click(screen.getByTestId("plan-toggle"));
    fireEvent.change(input(), { target: { value: "premium" } });
    fireEvent.click(screen.getByRole("button", { name: "Plan" }));
    expect((await screen.findByText(/Couldn't plan the change/)).textContent).toMatch(/can't plan before editing/);
    fireEvent.click(screen.getByRole("button", { name: "Plan" }));
    const sheet = await screen.findByTestId("edit-plan");
    fireEvent.click(within(sheet).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByTestId("edit-plan")).toBeNull();
    expect(edit).not.toHaveBeenCalled();
  });
});
