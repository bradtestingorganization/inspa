import { describe, expect, it } from "vitest";
import type { Step } from "../session.js";
import { editTitle, handEdits, undoAllSteps } from "./edits.js";

const step = (n: number, over: Partial<Step>): Step => ({ n, label: "", kind: "inspector", route: "/invoices", ...over });
const page = (r: string) => (r === "/invoices" ? "Invoices" : undefined);

describe("Your edits", () => {
  const steps = [
    step(1, { prompt: editTitle("Button", "Fill", "accent", "ink") }),
    step(2, { kind: "prompt", prompt: "Make it calmer" }),
    step(3, { prompt: editTitle("Button", "Corners", "Medium", "Full") }),
    step(4, { prompt: editTitle("Button", "Fill", "ink", "danger") }),
    step(5, { prompt: ".card width: 10px → var(--space-5) (Card.css)", src: "src/Card.tsx:3:4" }),
    step(6, { kind: "text", prompt: 'Change the text "Hi" to "Hello"', component: "h1" }),
  ];

  it("lists what was made by hand by thing and page, one row a property", () => {
    expect(handEdits(steps, 6, page)).toEqual([
      {
        title: "Button on Invoices",
        edits: [
          { steps: [1, 4], label: "Fill", before: "accent", after: "danger" },
          { steps: [3], label: "Corners", before: "Medium", after: "Full" },
        ],
      },
      { title: "Card on Invoices", edits: [{ steps: [5], label: "Width", before: "10px", after: "space-5" }] },
      { title: "h1 on Invoices", edits: [{ steps: [6], label: 'Change the text "Hi" to "Hello"', before: null, after: null }] },
    ]);
  });

  it("leaves out what was undone, by Undo or by a revert", () => {
    const later = [...steps, step(7, { kind: "revert", reverts: [3] })];
    expect(handEdits(later, 7, page)[0]!.edits.map((e) => e.label)).toEqual(["Fill"]);
    expect(handEdits(steps, 1, page).flatMap((g) => g.edits)).toHaveLength(1);
  });

  it("Undo all takes the undos back with the edits, and never a chat's change", () => {
    const later = [...steps, step(7, { kind: "revert", reverts: [3] }), step(8, { kind: "revert", reverts: [2] })];
    expect(undoAllSteps(later, 8, [1, 4])).toEqual([1, 3, 4, 7]);
  });
});
