import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReplaceTextRequest, TextMatchInfo, TextSearchOptions } from "./api.js";
import { replaceTextCommand } from "./commands.js";
import { ReplaceText } from "./ReplaceText.js";
import { PROTOCOL_VERSION, type UiToOverlayMessage } from "./protocol.js";

afterEach(cleanup);

const MATCHES: TextMatchInfo[] = [
  { id: "src/A.tsx:3:9#0", file: "src/A.tsx", line: 3, at: "src/A.tsx:3:9", kind: "jsx-text", text: "Invoices", before: "", match: "Invoices", after: "", src: "src/A.tsx:3:5" },
  { id: "src/Nav.tsx:4:20#0", file: "src/Nav.tsx", line: 4, at: "src/Nav.tsx:4:20", kind: "data", via: "label", text: "Invoices", before: "", match: "Invoices", after: "", src: "src/App.tsx:9:3" },
  { id: "src/B.tsx:2:7#0", file: "src/B.tsx", line: 2, at: "src/B.tsx:2:7", kind: "prop", text: "All Invoices", before: "All ", match: "Invoices", after: "" },
];

function setup() {
  const sent: UiToOverlayMessage[] = [];
  const searches: Array<[string, TextSearchOptions]> = [];
  const findText = vi.fn((find: string, opts: TextSearchOptions) => {
    searches.push([find, opts]);
    return Promise.resolve({ matches: MATCHES, truncated: false });
  });
  const replaceText = vi.fn((req: ReplaceTextRequest) =>
    Promise.resolve({ files: ["src/A.tsx", "src/Nav.tsx"], count: req.ids.length, message: `Replace "${req.find}" → "${req.replace}" (2 in 2 files)`, step: 1 }),
  );
  const onApplied = vi.fn();
  const onClose = vi.fn();
  render(
    <ReplaceText findText={findText} replaceText={replaceText} send={(m) => sent.push(m)} route={() => ({ route: "/invoices" })} onApplied={onApplied} onClose={onClose} />,
  );
  return { sent, searches, findText, replaceText, onApplied, onClose };
}

describe("ReplaceText (#402)", () => {
  it("searches with the toggles, lists matches with file:line, outlines on hover, and replaces the ticked ones as one request", async () => {
    const { sent, searches, replaceText, onApplied } = setup();
    expect(screen.getByTestId("replace-summary").textContent).toBe("Type the text to find");
    fireEvent.change(screen.getByLabelText("Find"), { target: { value: "Invoices" } });
    fireEvent.click(screen.getByLabelText("Match case"));
    fireEvent.click(screen.getByLabelText("Whole word"));
    await waitFor(() => expect(screen.getAllByTestId("replace-match")).toHaveLength(3));
    expect(searches.at(-1)).toEqual(["Invoices", { matchCase: true, wholeWord: true }]);
    expect(screen.getByTestId("replace-summary").textContent).toBe("3 matches in 3 files");
    expect(screen.getAllByTestId("replace-match")[1]!.textContent).toContain("src/Nav.tsx:4");
    expect(screen.getAllByTestId("replace-match")[1]!.textContent).toContain("data · label");

    fireEvent.mouseEnter(screen.getAllByTestId("replace-match")[0]!);
    expect(sent.at(-1)).toEqual({ type: "inspa:highlight", version: PROTOCOL_VERSION, src: "src/A.tsx:3:5" });
    fireEvent.mouseLeave(screen.getAllByTestId("replace-match")[0]!);
    expect(sent.at(-1)).toEqual({ type: "inspa:highlight", version: PROTOCOL_VERSION, src: null });

    // Same text as Find: nothing to do.
    fireEvent.change(screen.getByLabelText("Replace"), { target: { value: "Invoices" } });
    expect((screen.getByTestId("replace-apply") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Replace"), { target: { value: "Bills" } });
    fireEvent.click(screen.getByLabelText("Replace in src/B.tsx:2"));
    expect(screen.getByTestId("replace-apply").textContent).toBe("Replace 2");
    fireEvent.click(screen.getByTestId("replace-apply"));
    await waitFor(() => expect(onApplied).toHaveBeenCalledTimes(1));
    expect(replaceText).toHaveBeenCalledWith({
      find: "Invoices",
      replace: "Bills",
      matchCase: true,
      wholeWord: true,
      ids: ["src/A.tsx:3:9#0", "src/Nav.tsx:4:20#0"],
      route: "/invoices",
    });
    expect(screen.getByTestId("replace-note").textContent).toContain("Undo reverts all of it");
  });

  it("closes", () => {
    const { onClose } = setup();
    fireEvent.click(screen.getByLabelText("Close find and replace"));
    expect(onClose).toHaveBeenCalled();
  });

  it("is a ⌘K command", () => {
    const open = vi.fn();
    const c = replaceTextCommand({ enabled: true, open });
    expect(c).toMatchObject({ id: "replace-text", title: "Find and replace text", disabled: false });
    c.run();
    expect(open).toHaveBeenCalled();
    expect(replaceTextCommand({ enabled: false, open }).disabled).toBe(true);
  });
});
