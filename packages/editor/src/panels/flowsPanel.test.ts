import { describe, expect, it } from "vitest";
import { createViewStore } from "../view.js";
import { flowId, flowRowItems, flowSteps } from "./FlowsPanel.js";

describe("Flows panel (FR-14)", () => {
  it("a new flow walks the selected screens in selection order, drafts left out", () => {
    const frames = [{ id: "a" }, { id: "b" }, { id: "d", draft: true }, { id: "c" }];
    expect(flowSteps(["c", "d", "a"], frames)).toEqual(["c", "a"]);
    expect(flowSteps(["gone"], frames)).toEqual([]);
  });

  it("names a flow's id from its name, numbered when taken", () => {
    expect(flowId("Get paid!", [])).toBe("get-paid");
    expect(flowId("Get paid", [{ id: "get-paid", name: "", steps: [] }])).toBe("get-paid-2");
    expect(flowId("  ", [])).toBe("flow");
  });

  it("picking a flow toggles it; Play picks its flow and stops on null", () => {
    const v = createViewStore();
    v.getState().pickFlow("f");
    expect(v.getState().flow).toBe("f");
    v.getState().pickFlow("f");
    expect(v.getState().flow).toBeNull();
    v.getState().play({ flow: "g", at: 2 });
    expect(v.getState()).toMatchObject({ flow: "g", playing: { flow: "g", at: 2 } });
    v.getState().play(null);
    expect(v.getState().playing).toBeNull();
    expect(v.getState().flow).toBe("g");
  });

  it("a flow row's menu (SF-3) has the row's verbs: Pick or Put down ↵, then Play and Report only with steps", () => {
    const run = () => {};
    const open = flowRowItems({ picked: false, steps: 3, pick: run, play: run, report: run });
    expect(open.map((i) => [i.label, i.keys ?? null])).toEqual([
      ["Pick", "↵"],
      ["Play", null],
      ["Report", null],
      ["Delete flow", "⌫"],
    ]);
    expect(open[1]?.group).toBe(true);
    // Delete flow (⌫) is last, set apart, and only there when the host can delete.
    expect(open.at(-1)).toMatchObject({ id: "delete", label: "Delete flow", keys: "⌫", group: true, run: undefined });
    expect(flowRowItems({ picked: false, steps: 1, remove: run }).at(-1)?.run).toBe(run);
    expect(flowRowItems({ picked: true, steps: 3, pick: run })[0]?.label).toBe("Put down");
    // No steps: nothing to play or report, so those items have no handler and the menu leaves them out.
    const empty = flowRowItems({ picked: false, steps: 0, pick: run, play: run, report: run });
    expect(empty.filter((i) => i.run).map((i) => i.id)).toEqual(["pick"]);
  });
});
