import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InspaApi } from "./api.js";
import { App } from "./App.js";
import { PROTOCOL_VERSION, type SelectMessage } from "./protocol.js";
import type { CreateVariantsRequest, PlanResponse, VariantInfo, VariantSet, VariantsClient } from "./variantsApi.js";

afterEach(cleanup);

const APP = "http://localhost:5173";
const styles = { "background-color": "rgba(0, 0, 0, 0)", "font-size": "12px" };
const selectMsg: SelectMessage = {
  type: "inspa:select",
  version: PROTOCOL_VERSION,
  src: "src/components/StatusPill.tsx:12:5",
  source: { file: "src/components/StatusPill.tsx", line: 12, column: 5 },
  component: "StatusPill",
  tag: "span",
  props: {},
  rect: { x: 0, y: 0, width: 10, height: 10 },
  label: "<StatusPill> src/components/StatusPill.tsx:12",
  text: "Paid",
  styles,
};

const PLAN: PlanResponse = {
  planned: true,
  directions: [
    { name: "Compact", changes: ["padding --space-1", "font 11px"] },
    { name: "Bold", changes: ["weight 600"] },
    { name: "Outline", changes: ["1px border --color-border"] },
  ],
};

function client() {
  return {
    create: vi.fn(async (req: CreateVariantsRequest): Promise<VariantSet> => {
      const dirs = req.directions ?? PLAN.directions.slice(0, req.n);
      const list: VariantSet = dirs.map(
        (direction, i): VariantInfo => ({
          id: `${req.slug}-${"abcd"[i]}`,
          letter: "abcd"[i]!,
          branch: `inspa/${req.slug}-${"abcd"[i]}`,
          url: `http://localhost:${5180 + i}/`,
          direction,
        }),
      );
      list.plan = { planned: true };
      return list;
    }),
    list: vi.fn(async () => []),
    handoff: vi.fn(),
    plan: vi.fn(async () => PLAN),
  } satisfies VariantsClient;
}

async function renderSelected(c: VariantsClient) {
  const api: InspaApi = { getConfig: vi.fn(async () => ({ appUrl: APP })), edit: vi.fn() };
  render(<App api={api} variantsClient={c} search="" />);
  await screen.findByTitle("Your app");
  await act(async () => {});
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data: selectMsg, origin: APP }));
  });
}

const input = () => screen.getByLabelText("Describe the change") as HTMLInputElement;

describe("planned directions in the App (#188)", () => {
  it("default flow is one click: create plans and runs; the board shows each direction and compares styles", async () => {
    const c = client();
    await renderSelected(c);
    fireEvent.change(input(), { target: { value: "denser, 3 options" } });
    expect((screen.getByTestId("review-first") as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Create 3" }));
    await screen.findByTestId("direction-denser-a");
    expect(c.plan).not.toHaveBeenCalled();
    expect(c.create.mock.calls[0]![0].directions).toBeUndefined();
    // The selection's styles went with the request (the planner uses them) and the board compares against them.
    expect(c.create.mock.calls[0]![0].selection).toMatchObject({ styles });
    expect(screen.getByTestId("direction-denser-b").textContent).toBe("Bold");
    expect(screen.getByTestId("styles-denser-a").textContent).toContain("Reading styles…");
  });

  it("Review directions first: plan, edit (rename, tweak, delete, add a 4th), then Create options", async () => {
    const c = client();
    await renderSelected(c);
    fireEvent.change(input(), { target: { value: "denser, 3 options" } });
    fireEvent.click(screen.getByTestId("review-first"));
    fireEvent.click(screen.getByRole("button", { name: "Plan 3" }));
    const editor = await screen.findByTestId("plan-editor");
    expect(c.plan).toHaveBeenCalledWith(expect.objectContaining({ prompt: "denser, 3 options", n: 3 }));
    expect(c.create).not.toHaveBeenCalled();

    fireEvent.change(within(editor).getByLabelText("Name of direction A"), { target: { value: "Tight" } });
    fireEvent.change(within(editor).getByLabelText("Direction A change 2"), { target: { value: "font 12px" } });
    fireEvent.click(within(editor).getByLabelText("Remove change 1 of direction B"));
    fireEvent.click(within(editor).getByRole("button", { name: "+ Add a direction" }));
    fireEvent.change(within(editor).getByLabelText("Name of direction D"), { target: { value: "Pill" } });
    fireEvent.change(within(editor).getByLabelText("Direction D change 1"), { target: { value: "radius --radius-full" } });

    fireEvent.click(within(editor).getByRole("button", { name: "Create 4 options" }));
    await screen.findByTestId("direction-denser-d");
    const req = c.create.mock.calls[0]![0];
    expect(req.n).toBe(4);
    expect(req.directions).toEqual([
      { name: "Tight", changes: ["padding --space-1", "font 12px"] },
      { name: "Bold", changes: [] },
      { name: "Outline", changes: ["1px border --color-border"] },
      { name: "Pill", changes: ["radius --radius-full"] },
    ]);
    expect(screen.getByTestId("direction-denser-d").textContent).toBe("Pill");
  });

  it("shows the fallback note when planning fell back, and Cancel goes back to the app", async () => {
    const c = client();
    c.plan.mockResolvedValueOnce({
      planned: false,
      note: "Couldn't plan distinct directions (bad JSON), so each option was asked for a distinct take instead.",
      directions: [
        { name: "Option A", changes: [] },
        { name: "Option B", changes: [] },
      ],
    });
    await renderSelected(c);
    fireEvent.change(input(), { target: { value: "denser, 2 options" } });
    fireEvent.click(screen.getByTestId("review-first"));
    fireEvent.click(screen.getByRole("button", { name: "Plan 2" }));
    expect((await screen.findByTestId("plan-note")).textContent).toMatch(/Couldn't plan distinct directions/);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByTestId("plan-editor")).toBeNull();
    expect(screen.getByTitle("Your app").closest("main")!.hidden).toBe(false);
  });
});
