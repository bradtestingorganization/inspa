import { describe, expect, it } from "vitest";
import { CodeConnectorSchema, projectConnectorsCommand } from "./connectors.js";
import { findCommand } from "./index.js";

/** Shaped as core `discoverConnectors` builds it (the E05 board's Globex row). */
const link = {
  id: "src/billing/InvoiceTable.tsx:link:/invoices/:param#1",
  kind: "link",
  from: ["/invoices"],
  to: "/invoices/:id",
  href: "/invoices/:param",
  text: "Globex row",
  source: { file: "src/billing/InvoiceTable.tsx", line: 31 },
  found: "code",
};

describe("connectors commands", () => {
  it("are found by method and path", () => {
    expect(findCommand("GET", "/api/connectors")?.name).toBe("project.connectors");
    expect(findCommand("HEAD", "/api/connectors")?.name).toBe("project.connectors");
    expect(findCommand("POST", "/api/connectors")).toBeUndefined();
  });

  it("check a link and a redirect from a shared file", () => {
    const redirect = { ...link, id: "src/New.tsx:redirect:/invoices#1", kind: "redirect", from: [], to: "/invoices", href: "/invoices", text: "after Create" };
    const { text: _text, ...noText } = link;
    expect(projectConnectorsCommand.response.safeParse({ connectors: [link, redirect, noText] }).success).toBe(true);
  });

  it("refuse kinds the code can't find and a missing source line", () => {
    expect(CodeConnectorSchema.safeParse({ ...link, kind: "seen" }).success).toBe(false);
    expect(CodeConnectorSchema.safeParse({ ...link, source: { file: "a.tsx" } }).success).toBe(false);
    expect(CodeConnectorSchema.safeParse({ ...link, found: "seen" }).success).toBe(false);
  });
});
