import { describe, expect, it } from "vitest";
import { fakeHeadline } from "./fake.js";
import { headlineFrom, MAX_HEADLINE, splitHeadline } from "@inspa/agents";
import type { EditTask } from "@inspa/agents";

describe("headlines (#334)", () => {
  it("splits a `Headline:` first line off the agent's reply", () => {
    expect(splitHeadline("Headline: Larger, bolder header with more spacing\nSet font-size to var(--text-xl) in src/Header.tsx.")).toEqual({
      headline: "Larger, bolder header with more spacing",
      summary: "Set font-size to var(--text-xl) in src/Header.tsx.",
    });
    expect(splitHeadline("**Headline:** Softer card\n\nDetails.").headline).toBe("Softer card");
    expect(splitHeadline("Clean, no leftovers. Both files updated.\n\n**Headline:** Security card leads with its status\n\nDetails.")).toEqual({
      headline: "Security card leads with its status",
      summary: "Details.",
    });
    expect(splitHeadline("Headline: Only this").summary).toBe("Only this");
  });

  it("falls back to the first sentence, truncated at a word", () => {
    expect(splitHeadline("Made the header bigger. Changed src/App.tsx line 4.")).toEqual({
      headline: "Made the header bigger",
      summary: "Made the header bigger. Changed src/App.tsx line 4.",
    });
    expect(headlineFrom("Set padding in src/a.tsx to 4px")).toBe("Set padding in src/a.tsx to 4px");
    const long = headlineFrom("word ".repeat(40));
    expect(long.length).toBeLessThanOrEqual(MAX_HEADLINE);
    expect(long.endsWith("…")).toBe(true);
    expect(long).not.toMatch(/ …$/);
  });

  it("the FakeAgent's headline is deterministic and never names a file", () => {
    const base: EditTask = { prompt: "x", context: { target: { file: "src/App.tsx", line: 1 } } };
    expect(fakeHeadline(base, "New background colour on the selected element")).toBe("New background colour on the selected element");
    expect(fakeHeadline({ ...base, direction: { name: "Warm", changes: [] } }, "New background colour on the selected element")).toBe(
      "Warm: new background colour on the selected element",
    );
    expect(fakeHeadline({ ...base, context: { ...base.context, also: [{ target: { file: "src/B.tsx", line: 2 } }] } }, "Restyled the selected element")).toBe(
      "Restyled the selected element (+1 more)",
    );
  });
});
