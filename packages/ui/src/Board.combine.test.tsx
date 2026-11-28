// Combine options on the variant board (#472).
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Board } from "./Board.js";
import { findConflicts, optionHunks } from "./combine.js";
import { createVariantsClient, type VariantInfo } from "./variantsApi.js";

afterEach(cleanup);

const diff = (file: string, text: string) => ({ file, status: "modified" as const, diff: text, added: 1, removed: 1 });

const three: VariantInfo[] = [
  {
    id: "hdr-a",
    letter: "a",
    branch: "inspa/hdr-a",
    url: "http://localhost:5201/",
    headline: "Bigger header",
    diffs: [diff("src/Header.tsx", "@@ -4 +4 @@\n-  <h1>Hi</h1>\n+  <h1 className=\"big\">Hi</h1>\n@@ -20 +20 @@\n-  gap: 4px;\n+  gap: 12px;\n")],
  },
  { id: "hdr-b", letter: "b", branch: "inspa/hdr-b", url: "http://localhost:5202/", diffs: [] },
  {
    id: "hdr-c",
    letter: "c",
    branch: "inspa/hdr-c",
    url: "http://localhost:5203/",
    diffs: [
      diff("src/Header.tsx", "@@ -4 +4 @@\n-  <h1>Hi</h1>\n+  <h1 className=\"blue\">Hi</h1>\n"),
      diff("src/Table.tsx", "@@ -9,2 +9,2 @@\n <table>\n-  <tr>\n+  <tr className=\"striped\">\n"),
    ],
  },
];

function mockClient() {
  const calls: { path: string; body: unknown }[] = [];
  let release: () => void = () => undefined;
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ path, body });
    if (path === "/api/variants/combine") {
      await new Promise<void>((r) => (release = r));
      const d: VariantInfo = {
        id: "hdr-combined-d",
        letter: "d",
        branch: "inspa/hdr-combined-d",
        url: "http://localhost:5204/",
        combinedFrom: ["a", "c"],
        direction: { name: "Combined from A + C", changes: [] },
      };
      return new Response(JSON.stringify({ variants: [...three, d], combined: d.id }));
    }
    return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
  });
  return { client: createVariantsClient("", fetchImpl as typeof fetch), calls, release: () => release() };
}

describe("combine helpers", () => {
  it("lists hunks per file with stable keys and flags overlaps across options only", () => {
    const groups = three.map((v) => ({ id: v.id, letter: v.letter!.toUpperCase(), hunks: optionHunks(v) }));
    expect(groups[0]!.hunks.map((h) => [h.key, h.label])).toEqual([
      ["src/Header.tsx#0", '<h1 className="big">Hi</h1>'],
      ["src/Header.tsx#1", "gap: 12px;"],
    ]);
    expect(findConflicts(groups, { "hdr-a": ["src/Header.tsx#0"], "hdr-c": ["src/Header.tsx#0"] })[0]!.message).toBe(
      "A and C both change src/Header.tsx line 4",
    );
    expect(findConflicts(groups, { "hdr-a": ["src/Header.tsx#1"], "hdr-c": ["src/Header.tsx#0", "src/Table.tsx#0"] })).toEqual([]);
  });
});

describe("<Board> Combine (#472)", () => {
  it("select 2 → Combine → tick parts (conflicts flagged) → a 4th tile 'Combined from A + C' appears", async () => {
    const { client, calls, release } = mockClient();
    render(<Board variants={three} client={client} />);
    expect(screen.queryByTestId("combine-selected")).toBeNull();
    fireEvent.click(screen.getByLabelText("Select A"));
    expect((screen.getByTestId("combine-selected") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText("Select C"));
    const combineBtn = screen.getByTestId("combine-selected") as HTMLButtonElement;
    expect(combineBtn.textContent).toBe("Combine (2)");
    fireEvent.click(combineBtn);

    const sheet = screen.getByTestId("combine-sheet");
    expect(within(sheet).getByText("Option A: Bigger header")).toBeTruthy();
    const run = screen.getByTestId("combine-run") as HTMLButtonElement;
    expect(run.disabled).toBe(true);

    // Same line from both: flagged before running.
    fireEvent.click(screen.getByTestId("combine-hunk-hdr-a-src/Header.tsx#0"));
    fireEvent.click(screen.getByTestId("combine-hunk-hdr-c-src/Header.tsx#0"));
    expect(screen.getByTestId("combine-conflicts").textContent).toContain("A and C both change src/Header.tsx line 4");
    // Untick C's header, keep its table row instead: no conflict.
    fireEvent.click(screen.getByTestId("combine-hunk-hdr-c-src/Header.tsx#0"));
    fireEvent.click(screen.getByTestId("combine-hunk-hdr-c-src/Table.tsx#0"));
    expect(screen.queryByTestId("combine-conflicts")).toBeNull();
    expect(run.disabled).toBe(false);
    expect(run.textContent).toBe("Make “Combined from A + C”");
    fireEvent.change(screen.getByLabelText(/Note for the combined option/), { target: { value: "keep it calm" } });
    fireEvent.click(run);

    await waitFor(() => expect(calls.some((c) => c.path === "/api/variants/combine")).toBe(true));
    expect(calls.find((c) => c.path === "/api/variants/combine")!.body).toEqual({
      picks: [
        { id: "hdr-a", hunks: ["src/Header.tsx#0"] },
        { id: "hdr-c", hunks: ["src/Table.tsx#0"] },
      ],
      note: "keep it calm",
    });
    expect(screen.getByTestId("combine-run").textContent).toBe("Combining…");
    expect((screen.getByTestId("pick-hdr-b") as HTMLButtonElement).disabled).toBe(true);
    release();

    await waitFor(() => expect(screen.getByTestId("variant-hdr-combined-d")).toBeTruthy());
    expect(screen.queryByTestId("combine-sheet")).toBeNull();
    expect(screen.getByTestId("combined-hdr-combined-d").textContent).toBe("Combined from A + C");
    // The label isn't repeated as a direction heading.
    expect(screen.queryByTestId("direction-hdr-combined-d")).toBeNull();
    expect((screen.getByTestId("pick-hdr-combined-d") as HTMLButtonElement).textContent).toBe("Pick D");
    expect((screen.getByTestId("pick-hdr-combined-d") as HTMLButtonElement).disabled).toBe(false);
  });

  it("shows the server's error in the sheet and keeps it open", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ error: "Combined from A + C failed: boom" }), { status: 500 }));
    const client = createVariantsClient("", fetchImpl as unknown as typeof fetch);
    render(<Board variants={three} client={client} />);
    fireEvent.click(screen.getByLabelText("Select A"));
    fireEvent.click(screen.getByLabelText("Select C"));
    fireEvent.click(screen.getByTestId("combine-selected"));
    fireEvent.click(screen.getByTestId("combine-hunk-hdr-a-src/Header.tsx#1"));
    fireEvent.click(screen.getByTestId("combine-hunk-hdr-c-src/Table.tsx#0"));
    fireEvent.click(screen.getByTestId("combine-run"));
    await waitFor(() => expect(screen.getByTestId("combine-error").textContent).toContain("boom"));
    expect(screen.getByTestId("combine-sheet")).toBeTruthy();
    expect(screen.queryAllByTestId(/^variant-/)).toHaveLength(3);
  });
});
