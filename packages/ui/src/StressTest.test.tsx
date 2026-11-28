import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PROTOCOL_VERSION, type StressBroken, type StressMode, type UiToOverlayMessage } from "./protocol.js";
import { STRESS_TEXT_REASON, StressTest, stressCommands, stressSummary, stressTextOn, toggleStressMode } from "./StressTest.js";

afterEach(cleanup);

const APP = "http://localhost:5173";

function result(modes: StressMode[], broken: StressBroken[], origin = APP) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data: { type: "inspa:stress-result", version: PROTOCOL_VERSION, modes, broken }, origin }));
  });
}

function setup(initial: StressMode[] = []) {
  const sent: UiToOverlayMessage[] = [];
  const onPick = vi.fn();
  const onClose = vi.fn();
  const onModes = vi.fn();
  function Harness() {
    const [modes, setModes] = useState<StressMode[]>(initial);
    return (
      <StressTest
        appOrigin={APP}
        send={(m) => sent.push(m)}
        modes={modes}
        onModes={(m) => {
          onModes(m);
          setModes(m);
        }}
        onPick={onPick}
        onClose={onClose}
      />
    );
  }
  return { sent, onPick, onClose, onModes, ...render(<Harness />) };
}

const ROW: StressBroken = { id: 3, src: "src/layout/PageHeader.tsx:14:7", component: "PageHeader", tag: "h1", reason: "clipped", detail: "content clipped by 38px (overflow: hidden)" };

describe("stress model (#428)", () => {
  it("toggles modes in a fixed order, knows the text modes, summarises", () => {
    expect(toggleStressMode(["rtl"], "long-text")).toEqual(["long-text", "rtl"]);
    expect(toggleStressMode(["long-text", "rtl"], "long-text")).toEqual(["rtl"]);
    expect(stressTextOn(["rtl", "text-200"])).toBe(false);
    expect(stressTextOn(["long-words"])).toBe(true);
    expect(stressSummary(0)).toBe("No breaks found");
    expect(stressSummary(1)).toBe("1 element breaks");
    expect(stressSummary(200, true)).toBe("200+ elements break");
  });

  it("offers one ⌘K command per mode", () => {
    const toggle = vi.fn();
    const cmds = stressCommands({ enabled: true, modes: ["rtl"], toggle });
    expect(cmds.map((c) => c.title)).toEqual([
      "Stress test: Long text",
      "Stress test: RTL (turn off)",
      "Stress test: Text 200%",
      "Stress test: Empty text",
      "Stress test: Long words",
    ]);
    cmds[0]!.run();
    expect(toggle).toHaveBeenCalledWith("long-text");
    expect(stressCommands({ enabled: false, modes: [], toggle }).every((c) => c.disabled)).toBe(true);
  });
});

describe("StressTest panel (#428)", () => {
  it("toggles modes, shows the reason while text is stressed, lists breaks and selects one on click", () => {
    const { sent, onPick, onModes } = setup();
    expect(screen.getByTestId("stress-summary").textContent).toContain("Pick a stress");
    fireEvent.click(screen.getByTestId("stress-long-text"));
    expect(onModes).toHaveBeenLastCalledWith(["long-text"]);
    expect(screen.getByTestId("stress-text-note").textContent).toBe(STRESS_TEXT_REASON);
    expect(screen.getByTestId("stress-summary").textContent).toBe("Checking…");

    result(["long-text"], [ROW], "http://evil.test"); // another origin: ignored
    expect(screen.queryAllByTestId("stress-row")).toHaveLength(0);
    result(["long-text"], [ROW]);
    expect(screen.getByTestId("stress-summary").textContent).toBe("1 element breaks");
    const row = screen.getByTestId("stress-row");
    expect(row.textContent).toContain("Clipped");
    expect(row.textContent).toContain("content clipped by 38px");
    expect(row.textContent).toContain("<PageHeader>");
    expect(row.textContent).toContain("PageHeader.tsx:14");

    fireEvent.mouseEnter(row);
    expect(sent.at(-1)).toMatchObject({ type: "inspa:highlight", src: ROW.src });
    fireEvent.click(row);
    expect(sent).toContainEqual({ type: "inspa:stress-select", version: PROTOCOL_VERSION, id: 3 });
    expect(onPick).toHaveBeenCalledWith(ROW);

    result(["long-text"], []);
    expect(screen.getByTestId("stress-summary").textContent).toBe("No breaks found");

    // RTL alone doesn't change text: no reason line.
    fireEvent.click(screen.getByTestId("stress-long-text"));
    fireEvent.click(screen.getByTestId("stress-rtl"));
    expect(onModes).toHaveBeenLastCalledWith(["rtl"]);
    expect(screen.queryByTestId("stress-text-note")).toBeNull();
  });

  it("closes through onClose", () => {
    const { onClose } = setup(["rtl"]);
    fireEvent.click(screen.getByRole("button", { name: "Close stress test" }));
    expect(onClose).toHaveBeenCalled();
  });
});
