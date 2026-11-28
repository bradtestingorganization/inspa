import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { FileDiff, Finding } from "./api.js";
import { collapseContext, langFor, parseHunks, splitPairs, tokenize } from "./diff.js";
import { DiffViewer } from "./DiffViewer.js";

afterEach(cleanup);

// 10 unchanged lines, a change at new line 11, then 8 unchanged lines (like a diff with -U10).
const ctx = (from: number, n: number) => Array.from({ length: n }, (_, i) => ` line ${from + i}`);
const LONG = [
  "@@ -1,19 +1,19 @@",
  ...ctx(1, 10),
  "-  <p style={{ color: \"#333\" }}>old</p>",
  "+  <p style={{ color: \"#fde68a\" }}>new</p>",
  ...ctx(12, 8),
].join("\n");

const tsx: FileDiff = { file: "src/Card.tsx", status: "modified", diff: LONG, added: 1, removed: 1, line: 11 };
const css: FileDiff = {
  file: "src/card.css",
  status: "modified",
  diff: "@@ -1,3 +1,3 @@\n .card {\n-  padding: 8px;\n+  padding: 13px;\n }",
  added: 1,
  removed: 1,
  line: 2,
};
const finding: Finding = { file: "src/Card.tsx", line: 11, kind: "color", value: "#fde68a", suggestion: "--color-accent" };

const rowsOf = (table: HTMLElement) => [...table.querySelectorAll("tbody > tr")] as HTMLTableRowElement[];

describe("<DiffViewer> (#213)", () => {
  it("renders the unified view with line numbers and a file list with +/- counts", () => {
    render(<DiffViewer diffs={[tsx, css]} />);
    const files = screen.getAllByTestId("dv-file");
    expect(files.map((f) => f.textContent)).toEqual(["src/Card.tsx +1 −1", "src/card.css +1 −1"]);
    expect(files[0]!.getAttribute("aria-current")).toBe("true");
    expect(screen.getByTestId("diff-viewer").getAttribute("data-layout")).toBe("unified");
    expect(screen.getByRole("button", { name: "Unified" }).getAttribute("aria-pressed")).toBe("true");
    const table = screen.getByLabelText("Diff of src/Card.tsx");
    const changed = rowsOf(table).filter((r) => r.dataset.kind === "del" || r.dataset.kind === "add");
    expect(changed.map((r) => [...r.cells].map((c) => c.textContent))).toEqual([
      ["11", "", '−  <p style={{ color: "#333" }}>old</p>'],
      ["", "11", '+  <p style={{ color: "#fde68a" }}>new</p>'],
    ]);
    // Switching files shows the other file's diff.
    fireEvent.click(files[1]!);
    expect(screen.queryByLabelText("Diff of src/Card.tsx")).toBeNull();
    expect(screen.getByLabelText("Diff of src/card.css").textContent).toContain("padding: 13px;");
  });

  it("renders the split view: old on the left, new on the right, paired", () => {
    render(<DiffViewer diffs={[css]} />);
    fireEvent.click(screen.getByRole("button", { name: "Split" }));
    expect(screen.getByTestId("diff-viewer").getAttribute("data-layout")).toBe("split");
    const rows = rowsOf(screen.getByLabelText("Diff of src/card.css")).slice(1); // skip the @@ header
    expect(rows.map((r) => [...r.cells].map((c) => c.textContent))).toEqual([
      ["1", ".card {", "1", ".card {"],
      ["2", "  padding: 8px;", "2", "  padding: 13px;"],
      ["3", "}", "3", "}"],
    ]);
    expect(rows[1]!.cells[1]!.className).toContain("ip-dv-del");
    expect(rows[1]!.cells[3]!.className).toContain("ip-dv-add");
  });

  it("shows a Design Check finding right under the added line it flags, in both layouts", () => {
    render(<DiffViewer diffs={[tsx]} findings={[finding, { ...finding, file: "src/other.tsx" }]} />);
    expect(screen.getByTestId("dv-file").textContent).toContain("⚠1");
    const check = () => {
      const f = screen.getByTestId("dv-finding");
      expect(f.textContent).toBe("⚠ raw colour #fde68a — use --color-accent");
      expect(f.dataset.line).toBe("11");
      const lineRow = f.closest("tr")!.previousElementSibling as HTMLTableRowElement;
      expect(lineRow.textContent).toContain('"#fde68a"');
      expect(lineRow.textContent).toContain("11");
    };
    check();
    fireEvent.click(screen.getByRole("button", { name: "Split" }));
    check();
  });

  it("lists a finding whose line isn't in the diff above the table", () => {
    render(<DiffViewer diffs={[css]} findings={[{ file: "src/card.css", line: 40, kind: "spacing", value: "13px" }]} />);
    expect(screen.getByTestId("dv-finding").textContent).toBe("⚠ line 40: raw spacing 13px");
  });

  it("folds unchanged lines beyond 3 of context and expands them on click", () => {
    render(<DiffViewer diffs={[tsx]} />);
    const table = () => screen.getByLabelText("Diff of src/Card.tsx");
    const expands = screen.getAllByTestId("dv-expand");
    expect(expands.map((b) => b.textContent)).toEqual(["↕ Expand 7 unchanged lines", "↕ Expand 5 unchanged lines"]);
    expect(table().textContent).not.toContain("line 1 ");
    expect(rowsOf(table()).filter((r) => r.dataset.kind === "ctx").map((r) => r.textContent!.trim().split(/\s+/).pop())).toEqual([
      "8", "9", "10", "12", "13", "14",
    ]);
    fireEvent.click(expands[0]!);
    expect(screen.getAllByTestId("dv-expand")).toHaveLength(1);
    expect(rowsOf(table()).filter((r) => r.dataset.kind === "ctx")).toHaveLength(13);
    // Expanding survives a layout switch.
    fireEvent.click(screen.getByRole("button", { name: "Split" }));
    expect(screen.getAllByTestId("dv-expand")).toHaveLength(1);
  });

  it("says so for an empty diff list, and for binary or empty files", () => {
    render(<DiffViewer diffs={[]} />);
    expect(screen.getByTestId("dv-empty").textContent).toBe("No changes to show.");
    cleanup();
    render(<DiffViewer diffs={[{ file: "a.png", status: "modified", diff: "", added: 0, removed: 0, binary: true }]} />);
    expect(screen.getByTestId("diff-viewer").textContent).toContain("Binary file — no text diff.");
  });

  it("opens on initialFile, and highlights tsx syntax", () => {
    render(<DiffViewer diffs={[css, tsx]} initialFile="src/Card.tsx" />);
    const table = screen.getByLabelText("Diff of src/Card.tsx");
    const add = rowsOf(table).find((r) => r.dataset.kind === "add")!;
    expect(within(add).getByText("<p").className).toBe("ip-tok-tag");
    expect(within(add).getByText("style").className).toBe("ip-tok-attr");
    expect(within(add).getByText('"#fde68a"').className).toBe("ip-tok-string");
  });
});

describe("diff helpers", () => {
  it("parseHunks numbers lines and skips no-newline markers", () => {
    const [h] = parseHunks("@@ -5,2 +5,3 @@ fn\n a\n-b\n+c\n+d\n\\ No newline at end of file\n");
    expect(h!.header).toBe("@@ -5,2 +5,3 @@ fn");
    expect(h!.lines).toEqual([
      { kind: "ctx", text: "a", oldNo: 5, newNo: 5 },
      { kind: "del", text: "b", oldNo: 6 },
      { kind: "add", text: "c", newNo: 6 },
      { kind: "add", text: "d", newNo: 7 },
    ]);
    expect(parseHunks("")).toEqual([]);
  });

  it("collapseContext keeps a single hidden line inline", () => {
    const lines = parseHunks(["@@ -1,5 +1,5 @@", ...ctx(1, 4), "-x", "+y"].join("\n"))[0]!.lines;
    expect(collapseContext(lines, 3).map((r) => r.type)).toEqual(["line", "line", "line", "line", "line", "line"]);
    expect(collapseContext(lines, 2).map((r) => r.type)).toEqual(["gap", "line", "line", "line", "line"]);
  });

  it("splitPairs pads uneven del/add runs", () => {
    const lines = parseHunks("@@ -1,2 +1,1 @@\n-a\n-b\n+c")[0]!.lines;
    expect(splitPairs(lines).map((p) => [p.left?.text, p.right?.text])).toEqual([
      ["a", "c"],
      ["b", undefined],
    ]);
  });

  it("tokenize round-trips every language and classifies the basics", () => {
    const samples: Array<[string, Parameters<typeof tokenize>[1]]> = [
      ['import { x } from "./y"; // hi', "ts"],
      ["  <Button variant='primary' onClick={() => go(1)}>Save</Button>", "ts"],
      ["  color: var(--ip-text); padding: 4px 1.5rem; /* c */", "css"],
      ['  "name": "inspa", "n": -1.5, "ok": true', "json"],
      ["anything", null],
    ];
    for (const [line, lang] of samples) expect(tokenize(line, lang).map((t) => t.text).join("")).toBe(line);
    const kinds = (line: string, lang: Parameters<typeof tokenize>[1]) =>
      Object.fromEntries(tokenize(line, lang).filter((t) => t.kind !== "text" && t.kind !== "punct").map((t) => [t.text.trim(), t.kind]));
    expect(kinds('import { x } from "./y"; // hi', "ts")).toMatchObject({ import: "keyword", from: "keyword", '"./y"': "string", "// hi": "comment" });
    expect(kinds("  padding: 4px #fff;", "css")).toMatchObject({ padding: "prop", "4px": "number", "#fff": "number" });
    expect(kinds('"n": 2, "ok": null', "json")).toMatchObject({ '"n"': "prop", "2": "number", null: "keyword" });
    expect(langFor("a/b.TSX")).toBe("ts");
    expect(langFor("x.scss")).toBe("css");
    expect(langFor("p.json")).toBe("json");
    expect(langFor("README")).toBeNull();
  });
});
