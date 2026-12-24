import { describe, expect, it } from "vitest";
import { componentJsx } from "./component-jsx.js";

describe("componentJsx", () => {
  it("sets props on the part, over the ones it had, and its words", () => {
    expect(componentJsx(`<Button size="sm" onClick={() => { go("}"); }}>Save</Button>`, "Button", { size: "lg", disabled: true }, "Send")).toBe(
      `<Button size="lg" onClick={() => { go("}"); }} disabled>Send</Button>`,
    );
    expect(componentJsx(`<Slider defaultValue={[40]} />`, "Slider", { disabled: false, max: 5 })).toBe(
      `<Slider defaultValue={[40]} disabled={false} max={5} />`,
    );
  });

  it("finds the part inside what goes round it, and leaves other parts and their words alone", () => {
    const tip = `<TooltipProvider>\n  <Tooltip>\n    <TooltipContent>Hi</TooltipContent>\n  </Tooltip>\n</TooltipProvider>`;
    expect(componentJsx(tip, "Tooltip", { defaultOpen: true }, "No")).toBe(tip.replace("<Tooltip>", "<Tooltip defaultOpen>"));
    expect(componentJsx(`<Tabs.Root value="a">x</Tabs.Root>`, "Tabs.Root", { value: "b" }, `1 < 2`)).toBe(`<Tabs.Root value="b">{"1 < 2"}</Tabs.Root>`);
  });
});
