import { describe, expect, it } from "vitest";
import { formatSourceLabel, parseSourceLocation } from "./source.js";

describe("formatSourceLabel", () => {
  it("formats component, file and line", () => {
    expect(
      formatSourceLabel({ file: "src/billing/InvoiceTable.tsx", line: 42, component: "InvoiceTable" }),
    ).toBe("<InvoiceTable> src/billing/InvoiceTable.tsx:42");
  });

  it("omits the component when unknown and includes the column when given", () => {
    expect(formatSourceLabel({ file: "src/App.tsx", line: 3, column: 7 })).toBe("src/App.tsx:3:7");
  });

  it("normalises Windows path separators", () => {
    expect(formatSourceLabel({ file: "src\\App.tsx", line: 1 })).toBe("src/App.tsx:1");
  });

  it("rejects invalid lines", () => {
    expect(() => formatSourceLabel({ file: "a.tsx", line: 0 })).toThrow();
  });
});

describe("parseSourceLocation", () => {
  it("round-trips file:line:column", () => {
    expect(parseSourceLocation("src/App.tsx:12:5")).toEqual({ file: "src/App.tsx", line: 12, column: 5 });
  });

  it("handles Windows drive letters", () => {
    expect(parseSourceLocation("C:\\repo\\src\\App.tsx:9")).toEqual({ file: "C:/repo/src/App.tsx", line: 9 });
  });

  it("rejects garbage", () => {
    expect(() => parseSourceLocation("nope")).toThrow();
  });
});
