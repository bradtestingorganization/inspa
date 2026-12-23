import { describe, expect, it } from "vitest";
import { NOTES_HEAD, saidAbout, saidWords, withNotes } from "./said.js";

describe("saidWords", () => {
  it("keeps what you wrote, with your own paragraphs", () => {
    expect(saidWords("First\n\nThen this")).toBe("First\n\nThen this");
    expect(saidWords("Rules for a good life: rest")).toBe("Rules for a good life: rest");
  });
  it("leaves out every note after it", () => {
    for (const notes of [
      "Screen: Invoices (/invoices)\nContext: file a.ts",
      "Make one new reusable component",
      "Whatever Inspa says next",
      "Home crashed: x is not a function",
    ])
      expect(saidWords(withNotes("Make it louder", notes))).toBe("Make it louder");
    expect(withNotes("a", "Screen: Home (/)")).toBe("a\n\nScreen: Home (/)");
    expect(withNotes("a", "Anything")).toBe(`a\n\n${NOTES_HEAD}\nAnything`);
  });
  it("says an instruction Inspa wrote as what you asked for", () => {
    const design = (tag: string, lines: string) =>
      `Only at: themes dark.\n\nApply these visual changes made on the Inspa design canvas. Change the source.\n\n<${tag}> at src/a.tsx:3:4:\n${lines}`;
    expect(saidWords(design("StatusPill", "- padding: 4px\n- font-size: 12px"))).toBe("Change the padding and font size of StatusPill");
    expect(saidWords(design("th", "- color: red"))).toBe("Change the color of this element");
    expect(saidWords("Give <button> no color on hover. Write it in the styling this element already uses (its CSS rule).")).toBe(
      "Change how this element moves",
    );
    expect(saidWords('Add a new variant to the <Button> component: variant="ghost".\nStart from')).toBe("Add a “ghost” kind of Button");
    expect(saidWords('Fix this error from "Make it louder": exit 1')).toBe("Fix what went wrong");
    expect(
      saidWords(
        "Create a new screen (a prototype page) in inspa/drafts/x/A.tsx, replacing its placeholder content: A board\n\nScreen: Home (/)\n\nRules for this file:\n- Keep it",
      ),
    ).toBe("A board");
    expect(
      saidWords(
        "Add Send a reminder to my app, from the prototype in inspa/drafts/remind/.\n- Send a reminder: A page at /remind\nThen delete inspa/drafts/remind/.",
      ),
    ).toBe("Add Send a reminder to my app");
    expect(saidWords('Change the prototype "A board" in inspa/drafts/board: Bigger cards\n\nRules:\n- Build')).toBe("Bigger cards");
    expect(saidWords("New screen: A kanban board")).toBe("A kanban board");
  });
});

it("saidAbout reads the page and the component picked on it", () => {
  expect(saidAbout("Louder\n\nScreen: New invoice (/invoices/new)\nElement: StatusPill (src/a.tsx:1:2)")).toEqual({
    page: "New invoice",
    element: "StatusPill",
  });
  expect(saidAbout("Louder")).toEqual({});
});
