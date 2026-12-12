// What a real-world app's direct edit records when no file got the new text (#969): the Inspa server's answer to the
// text edit, so a red cell says whether the edit was never sent, refused, or written and missed.
import { describe, expect, it } from "vitest";
import { serverSaid } from "./compat/lib/measure.mjs";

describe("a direct edit no file got: what the Inspa server said (#969)", () => {
  const text = { api: "/api/text", status: 200, editable: true };
  it("names a commit the editor never sent", () => {
    expect(serverSaid([])).toBe(" (the editor sent the Inspa server no text edit)");
    expect(serverSaid([text])).toBe(" (the editor sent the Inspa server no text edit)");
  });
  it("names the refusal, with its reason and error", () => {
    const busy = { api: "/api/text-edit", status: 409, reason: "busy", error: "Another edit is still running. Wait for it to finish." };
    expect(serverSaid([text, busy])).toBe(" (the Inspa server answered 409 busy: Another edit is still running. Wait for it to finish.)");
    expect(serverSaid([text, { api: "/api/text-edit", status: 500 }])).toBe(" (the Inspa server answered 500)");
  });
  it("says nothing more when the server wrote it (the file watch is the suspect then)", () => {
    expect(serverSaid([text, { api: "/api/text-edit", status: 200 }])).toBe("");
  });
  it("reads the last text edit", () => {
    expect(
      serverSaid([
        { api: "/api/text-edit", status: 409, reason: "busy" },
        { api: "/api/text-edit", status: 200 },
      ]),
    ).toBe("");
  });
});
