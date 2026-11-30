// openSource for the new editor (IN-2, E05 › Select's Go to source; #742).
import { describe, expect, it } from "vitest";
import { parseSource, sourceCommands, sourceUrl } from "./hostSource.js";

describe("hostSource", () => {
  it("splits file:line[:col]; nothing without a line", () => {
    expect(parseSource("src/InvoiceTable.tsx:31")).toEqual({ file: "src/InvoiceTable.tsx", line: 31 });
    expect(parseSource("src/InvoiceTable.tsx:31:7")).toEqual({ file: "src/InvoiceTable.tsx", line: 31, col: 7 });
    expect(parseSource("src/InvoiceTable.tsx")).toBeNull();
  });

  it("resolves a relative file against the root; an absolute or drive path stays", () => {
    expect(sourceUrl({ file: "src/a.tsx", line: 3 }, "/work/app/")).toBe("vscode://file/work/app/src/a.tsx:3");
    expect(sourceUrl({ file: "/abs/a.tsx", line: 3, col: 2 }, "/work/app")).toBe("vscode://file/abs/a.tsx:3:2");
    const win = ["C:", "app", "a.tsx"].join(String.fromCharCode(92));
    expect(sourceUrl({ file: win, line: 9 }, "")).toBe("vscode://file/C:/app/a.tsx:9");
  });

  it("opens the file and line from the project root in /api/config", async () => {
    const opened: string[] = [];
    const asked: string[] = [];
    const { openSource } = sourceCommands(
      async (u) => {
        asked.push(u);
        return { json: async () => ({ root: "/work/ledgerly" }) };
      },
      (url) => opened.push(url),
    );
    openSource!("src/components/Nav.tsx:12");
    await new Promise((r) => setTimeout(r, 0));
    expect(asked).toEqual(["/api/config"]);
    expect(opened).toEqual(["vscode://file/work/ledgerly/src/components/Nav.tsx:12"]);
  });
});
