import { describe, expect, it } from "vitest";
import { createViewStore } from "../view.js";
import { flowId, flowSteps } from "./FlowsSection.js";

describe("Flows section (FR-14)", () => {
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
});
