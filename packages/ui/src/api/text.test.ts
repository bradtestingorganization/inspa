// `readText` keeps the kinds the daemon reports, translated text (`locale`, #1005) among them.
import { describe, expect, it } from "vitest";
import type { Http } from "./http.js";
import { textApi } from "./text.js";

const answering = (body: Record<string, unknown>): Http => ({
  base: "",
  fetchImpl: fetch,
  call: async <T>() => body as T,
  postJson: async <T>() => ({}) as T,
});

describe("readText", () => {
  it("keeps locale text with its file and key (OV-9, #1005)", async () => {
    const api = textApi(
      answering({ editable: true, text: "Invoices", src: "Page.tsx:3:5", kind: "locale", file: "src/locales/en.json", via: "invoices.title" }),
    );
    expect(await api.readText!("Page.tsx:3:5")).toEqual({
      editable: true,
      text: "Invoices",
      src: "Page.tsx:3:5",
      kind: "locale",
      file: "src/locales/en.json",
      via: "invoices.title",
    });
  });

  it("drops a kind it doesn't know", async () => {
    const info = await textApi(answering({ editable: true, text: "Hi", src: "A.tsx:1:1", kind: "mystery" })).readText!("A.tsx:1:1");
    expect(info).not.toHaveProperty("kind");
  });
});
