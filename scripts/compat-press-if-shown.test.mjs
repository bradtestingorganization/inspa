// `pressIfShown` (scripts/compat/lib/measure.mjs): the press the real-app check makes while it waits for an answer.
import { expect, it } from "vitest";
import { pressIfShown } from "./compat/lib/measure.mjs";

// Stand-ins for the page and a locator whose element shows at `at` (null: covered or disabled; an Error: not there).
const setup = (at) => {
  const clicks = [];
  const target = {
    first: () => target,
    evaluate: async () => {
      if (at instanceof Error) throw at;
      return at;
    },
    click: async () => {
      throw new Error("Playwright's click() leaves the page dead to clicks when its short time runs out halfway");
    },
  };
  return { page: { mouse: { click: async (x, y) => clicks.push([x, y]) } }, target, clicks };
};

it("presses what shows with the mouse", async () => {
  const { page, target, clicks } = setup({ x: 100, y: 70 });
  expect(await pressIfShown(page, target)).toBe(true);
  expect(clicks).toEqual([[100, 70]]);
});

it("leaves what is covered or not there alone", async () => {
  for (const at of [null, new Error("Timeout 200ms exceeded")]) {
    const { page, target, clicks } = setup(at);
    expect(await pressIfShown(page, target)).toBe(false);
    expect(clicks).toEqual([]);
  }
});
