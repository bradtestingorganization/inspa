// What a real-world app's direct edit records when no file got the new text (#969): the Inspa server's answer to the
// text edit, so a red cell says whether the edit was never sent, refused, or written and missed.
import { describe, expect, it } from "vitest";
import { isTextApi, serverSaid, textAnswer } from "./compat/lib/measure.mjs";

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

describe("the direct edit's trace: one entry per answer to /api/text or /api/text-edit (#1523)", () => {
  const base = "http://127.0.0.1:4100";
  const tokenHeader = { "x-inspa-selection-tokens": ["app/routes/_marketing/index.tsx:55:7", "1"].join("#") };
  it("reads only the text inspection and the text edit", () => {
    expect(isTextApi(`${base}/api/text?src=a.tsx:1:1`)).toBe(true);
    expect(isTextApi(`${base}/api/text-edit`)).toBe(true);
    expect(isTextApi(`${base}/api/edit`)).toBe(false);
    expect(isTextApi("not a url")).toBe(false);
  });
  it("records which element the editor asked about, so a gesture that queries an ancestor shows", () => {
    const url = `${base}/api/text?src=${encodeURIComponent("app/routes/_marketing/index.tsx:32:3#rev.mark")}&usage=${encodeURIComponent("app/root.tsx:223:6")}`;
    expect(textAnswer({ t: 5, url, status: 200, body: { editable: false }, headers: tokenHeader })).toEqual({
      t: 5,
      api: "/api/text",
      status: 200,
      src: "app/routes/_marketing/index.tsx:32:3#rev.mark",
      usage: "app/root.tsx:223:6",
      tokens: true,
      editable: false,
    });
  });
  it("keeps a refusal's reason, why and at, and whether the request carried the selection's tokens", () => {
    const body = { ok: false, reason: "stale-source", why: "no-token", at: "app/root.tsx:222:20", error: "x".repeat(300) };
    const answer = textAnswer({ t: 9, url: `${base}/api/text?src=app/root.tsx:222:20`, status: 409, body });
    expect(answer).toMatchObject({
      status: 409,
      reason: "stale-source",
      why: "no-token",
      at: "app/root.tsx:222:20",
      tokens: false,
      src: "app/root.tsx:222:20",
    });
    expect(answer.error).toHaveLength(200);
  });
  it("gives a text edit no src or editable field", () => {
    const answer = textAnswer({ t: 1, url: `${base}/api/text-edit`, status: 200, body: { ok: true }, headers: tokenHeader });
    expect(answer).toEqual({ t: 1, api: "/api/text-edit", status: 200, tokens: true });
    expect(serverSaid([answer])).toBe("");
  });
});
