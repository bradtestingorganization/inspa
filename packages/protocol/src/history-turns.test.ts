import { expect, it } from "vitest";
import { changesInApp } from "./history-turns.js";

it("counts the changes still in the app: not a prototype, not a step undone or its undo", () => {
  const steps = [
    { n: 0 },
    { n: 1, files: ["src/a.tsx"] },
    { n: 2, files: ["inspa/drafts/x/A.tsx"] },
    { n: 3, files: ["src/b.tsx"] },
    { n: 4, files: ["src/b.tsx"], reverts: [3] },
  ];
  expect(changesInApp(steps, 3)).toBe(2);
  expect(changesInApp(steps, 4)).toBe(1);
  // The undo undone: the change is back.
  expect(changesInApp([...steps, { n: 5, files: ["src/b.tsx"], reverts: [4] }], 5)).toBe(2);
});
