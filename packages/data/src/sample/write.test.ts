import { describe, expect, it } from "vitest";
import { createSample, type SampleModel, type SampleTable } from "./engine.js";
import { sampleAsk, sampleReadingPrompt, sampleWritingPrompt, takeRead, takeWritten, unknownRequests } from "./write.js";

const table: SampleTable = {
  id: "customer",
  fields: [
    { name: "name", kind: "text" },
    { name: "email", kind: "text" },
    { name: "total", kind: "number" },
    { name: "status", kind: "choice", choices: ["active", "paused"] },
    { name: "since", kind: "text" },
  ],
  rows: [0, 1].map((i) => ({ i, values: { name: `N${i}`, email: "a@example.com", total: 5, status: "active", since: "2026-01-02" } })),
};

describe("sample data the AI writes", () => {
  it("asks for the words and numbers a person reads, not for what follows from them", () => {
    const prompt = sampleWritingPrompt(table, { app: "A shop", about: "flowers", others: ["order"], today: "2026-01-20" });
    expect(prompt).toContain('Write 2 records of "customer"');
    expect(prompt).toContain("flowers");
    expect(prompt).not.toContain('"email"');
  });

  it("keeps what fits each field and leaves out the rest", () => {
    const answer = `Sure!\n\`\`\`json\n${JSON.stringify([
      { name: "Fern & Co", email: "x@y.z", total: "12", status: "gone", since: "soon", extra: 1 },
      { name: "", total: 40, status: "paused", since: "2025-11-30" },
    ])}\n\`\`\``;
    expect(takeWritten(table, answer)).toEqual({ "customer/0": { name: "Fern & Co" }, "customer/1": { total: 40, status: "paused", since: "2025-11-30" } });
    expect(takeWritten(table, "I can't do that")).toBeNull();
    expect(takeWritten(table, "[]")).toBeNull();
  });

  it("has the AI read what the code never describes", () => {
    const model = {
      shapes: [
        { key: "GET api.pets", shape: { type: "any" } },
        { key: "POST api.pets", shape: { type: "any" } },
        { key: "GET api.owners", shape: { type: "array", items: { type: "string" } } },
      ],
    } as unknown as SampleModel;
    const keys = unknownRequests(model);
    expect(keys).toEqual(["GET api.pets"]);
    expect(sampleReadingPrompt(keys)).toContain("GET /api/pets");
    const read = takeRead(keys, 'Here: {"GET api.pets": [{"id": 1, "name": "Rex"}], "GET api.other": []}');
    expect(Object.keys(read)).toEqual(keys);
    expect(read["GET api.pets"]!.type).toBe("array");
    expect(Object.keys(takeRead(keys, 'It reads `{ pets }`, so:\n{"GET api.pets": [{"id": 1}]}'))).toEqual(keys);
    expect(takeRead(keys, "no idea")).toEqual({});
    const status = takeRead(["GET api.setup"], '{"GET api.setup": {"installed": true, "user": {"id": 1, "admin": false}}}')["GET api.setup"];
    expect(status).toMatchObject({ props: { installed: { type: "enum", values: [true] }, user: { props: { admin: { type: "boolean" } } } } });
  });

  it("has it read what a page asked for and the code only half describes", () => {
    const text = { type: "string" };
    const shapes = [
      { key: "GET list", shape: { type: "object", props: { result: { type: "any" } }, required: [] } },
      { key: "GET api.owners", shape: { type: "array", items: text } },
      { key: "GET pets", shape: { type: "any" } },
    ];
    const asked = ["/api/owners", "/api/pets", "/api/pets/:id", "/api/pets/7", "/api/pets/undefined", "/api/orders/list"];
    const keys = unknownRequests({ shapes } as unknown as SampleModel, asked);
    expect(keys).toEqual(["GET api.pets", "GET api.pets.[id]", "GET api.orders.list"]);
    const learned = Object.fromEntries(keys.map((k) => [k, text]));
    expect(unknownRequests({ shapes, learned } as unknown as SampleModel, asked)).toEqual([]);
  });

  it("keeps an app's settings as they are looked up", () => {
    const key = "GET api.setting.listAll";
    const rows = [
      { settingKey: "currency", settingValue: "USD" },
      { settingKey: "digits", settingValue: 2 },
    ];
    const shape = takeRead([key], JSON.stringify({ [key]: { success: true, result: rows } }))[key]!;
    const sample = createSample({ version: 1, seed: 1, made: "2026-01-02", shapes: [{ key, shape }], words: {}, edits: {} } as unknown as SampleModel);
    expect(sample.answer({ method: "GET", url: "http://localhost/api/setting/listAll" } as never)).toMatchObject({ body: { success: true, result: rows } });
  });

  it("reads a page's state off its address", () => {
    expect(sampleAsk("few")).toEqual({ state: "few" });
    expect(sampleAsk("is-status-paused")).toEqual({ state: "normal", look: "status-paused" });
    expect(sampleAsk(null)).toEqual({ state: "normal" });
  });
});
