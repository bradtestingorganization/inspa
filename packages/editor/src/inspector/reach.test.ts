import { expect, it } from "vitest";
import { answer, ask, isShared, reach, setPick } from "./reach.js";

const button = { name: "Button", file: "src/Button.tsx", places: 3, pages: ["/"] };

it("asks once for what is picked, and again after another pick", async () => {
  setPick("a");
  const first = ask(button);
  expect(reach.getState().asking?.part).toBe(button);
  answer("Button", "all");
  expect(await first).toBe("all");
  expect(reach.getState().asking).toBeNull();
  expect(await ask(button)).toBe("all");

  setPick("b");
  const again = ask(button);
  setPick("c");
  // They went on to something else: nothing is to be changed.
  expect(await again).toBeNull();
  expect(reach.getState().asking).toBeNull();
});

it("never asks about what is used once", () => {
  expect(isShared(button)).toBe(true);
  expect(isShared({ ...button, places: 1 })).toBe(false);
  expect(isShared({ ...button, places: 1, pages: ["/", "/a"] })).toBe(true);
});
