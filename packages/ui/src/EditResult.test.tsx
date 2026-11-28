import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type EditRequest, type EditResult as EditRes, type InspaApi } from "./api.js";
import { App } from "./App.js";
import { EditResult, diffLineKind, fileLabel, findingText, outcomeLine } from "./EditResult.js";
import { PROTOCOL_VERSION, type SelectMessage } from "./protocol.js";

afterEach(cleanup);

const APP = "http://localhost:5173";

function selectMsg(over: Partial<SelectMessage> = {}): SelectMessage {
  return {
    type: "inspa:select",
    version: PROTOCOL_VERSION,
    src: "src/billing/InvoiceTable.tsx:42:7",
    source: { file: "src/billing/InvoiceTable.tsx", line: 42, column: 7 },
    component: "InvoiceTable",
    tag: "td",
    props: {},
    rect: { x: 0, y: 0, width: 10, height: 10 },
    label: "<InvoiceTable> src/billing/InvoiceTable.tsx:42",
    text: "Northwind",
    ...over,
  };
}

function post(data: unknown) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data, origin: APP }));
  });
}

/** An api whose edit is a mocked stream: it emits `events` via onEvent, then settles with `end`. */
function streamApi(end: () => Promise<EditRes>, events: { type: string; [k: string]: unknown }[] = []) {
  return {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    edit: vi.fn(async (_req: EditRequest, opts?: { onEvent?: (e: never) => void }) => {
      for (const e of events) opts?.onEvent?.(e as never);
      return end();
    }),
  } satisfies InspaApi;
}

async function runEdit(api: InspaApi, prompt = "make it bold") {
  render(<App api={api} search="" />);
  await screen.findByTitle("Your app");
  await act(async () => {});
  post(selectMsg());
  fireEvent.change(screen.getByLabelText("Describe the change"), { target: { value: prompt } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /apply/i }));
  });
}

const status = () => screen.getByRole("status");

describe("edit result after an edit (#113)", () => {
  it("success: shows the agent summary and changed files as path:line", async () => {
    const files = ["src/billing/InvoiceTable.tsx", "src/tokens.css"];
    const api = streamApi(async () => ({ ok: true, message: "Made the amount bold", files, durationMs: 1234 }), [
      { type: "started" },
      { type: "files-changed", files },
      { type: "done", files, summary: "Made the amount bold", durationMs: 1234 },
    ]);
    await runEdit(api);
    await waitFor(() => expect(status().getAttribute("data-state")).toBe("done"));
    expect(status().textContent).toBe("Made the amount bold");
    const result = screen.getByTestId("edit-result");
    expect(result.textContent).toContain("Changed 2 files");
    expect(result.textContent).toContain("1.2s");
    const items = within(result).getAllByRole("listitem").map((li) => li.textContent);
    expect(items).toEqual(["src/billing/InvoiceTable.tsx:42", "src/tokens.css"]);
  });

  it("success with no changes says so", async () => {
    await runEdit(streamApi(async () => ({ ok: true, files: [] })));
    await waitFor(() => expect(status().getAttribute("data-state")).toBe("done"));
    expect(screen.getByTestId("edit-result").textContent).toBe("No files changed.");
  });

  it("failure: one-line state, no file list", async () => {
    const api = streamApi(async () => {
      throw new ApiError("The fake agent failed: boom", 500, "agent-failed", ["src/a.tsx"]);
    });
    await runEdit(api);
    await waitFor(() => expect(status().getAttribute("data-state")).toBe("error"));
    expect(status().textContent).toBe("Edit failed: The fake agent failed: boom");
    expect(screen.queryByTestId("edit-result")).toBeNull();
  });

  it("cancel: says the edit was cancelled, no file list", async () => {
    await runEdit(streamApi(async () => Promise.reject(new ApiError("Cancelled", 500, "cancelled"))));
    await waitFor(() => expect(status().getAttribute("data-state")).toBe("error"));
    expect(status().textContent).toBe("Edit cancelled — nothing more will change.");
    expect(screen.queryByTestId("edit-result")).toBeNull();
  });

  it("timeout: says it timed out", async () => {
    await runEdit(
      streamApi(async () => Promise.reject(new ApiError("The agent did not finish within 5m", 500, "timeout"))),
    );
    await waitFor(() => expect(status().textContent).toBe("Edit timed out: The agent did not finish within 5m"));
    expect(screen.queryByTestId("edit-result")).toBeNull();
  });

  it("clears when a new element is selected", async () => {
    await runEdit(streamApi(async () => ({ ok: true, message: "ok", files: ["src/a.tsx"] })));
    await screen.findByTestId("edit-result");
    post(selectMsg({ src: "src/b.tsx:3:1", source: { file: "src/b.tsx", line: 3, column: 1 } }));
    expect(screen.queryByTestId("edit-result")).toBeNull();
    expect(status().textContent).toBe("");
  });

  it("clears when a new prompt is submitted", async () => {
    let second!: (r: EditRes) => void;
    const api = streamApi(async () => ({ ok: true, message: "first", files: ["src/a.tsx"] }));
    await runEdit(api);
    await screen.findByTestId("edit-result");
    api.edit.mockImplementationOnce(() => new Promise<EditRes>((r) => (second = r)));
    fireEvent.change(screen.getByLabelText("Describe the change"), { target: { value: "again" } });
    fireEvent.click(screen.getByRole("button", { name: /apply/i }));
    expect(screen.queryByTestId("edit-result")).toBeNull();
    expect(status().getAttribute("data-state")).toBe("pending");
    await act(async () => second({ ok: true, files: [] }));
  });
});

describe("EditResult helpers", () => {
  it("fileLabel appends the anchor line only to the matching file", () => {
    expect(fileLabel("src/a.tsx", "src/a.tsx:10:3")).toBe("src/a.tsx:10");
    expect(fileLabel("src/a.tsx", "./src/a.tsx:10")).toBe("src/a.tsx:10");
    expect(fileLabel("src/b.tsx", "src/a.tsx:10:3")).toBe("src/b.tsx");
    expect(fileLabel("src/a.tsx")).toBe("src/a.tsx");
  });

  it("outcomeLine falls back to a default done message", () => {
    expect(outcomeLine({ kind: "done", files: [] })).toMatch(/^Done/);
    expect(outcomeLine({ kind: "error", message: "x" })).toBe("Edit failed: x");
    expect(outcomeLine({ kind: "error", message: "x", reason: "agent-failed", hint: "Sign in." })).toBe("Edit failed: x — Sign in.");
  });

  it("renders nothing for no outcome or an error", () => {
    const { container } = render(<EditResult outcome={null} />);
    expect(container.innerHTML).toBe("");
    render(<EditResult outcome={{ kind: "error", message: "x" }} />);
    expect(container.innerHTML).toBe("");
  });
});

describe("per-file diffs (#127)", () => {
  const diff = {
    file: "src/billing/InvoiceTable.tsx",
    status: "modified" as const,
    diff: "@@ -43,3 +43,3 @@\n   <td>\n-    {amount}\n+    <strong>{amount}</strong>\n   </td>",
    added: 1,
    removed: 1,
    line: 44,
  };

  it("lists each diffed file compactly with +/- counts; View changes opens the diff viewer (#213)", async () => {
    const files = [diff.file, "src/other.tsx"];
    await runEdit(streamApi(async () => ({ ok: true, message: "Bold", files, diffs: [diff] })));
    await waitFor(() => expect(status().getAttribute("data-state")).toBe("done"));
    const item = screen.getByTestId("diff-file");
    expect(item.textContent).toBe("src/billing/InvoiceTable.tsx:44 +1 −1");
    // A file without a diff is still listed, path only.
    expect(within(screen.getByRole("list", { name: "Changed files" })).getAllByRole("listitem")[1]!.textContent).toBe(
      "src/other.tsx",
    );
    expect(screen.queryByTestId("diff-dialog")).toBeNull();
    fireEvent.click(screen.getByTestId("view-changes"));
    const dialog = screen.getByRole("dialog", { name: "Changes" });
    const table = within(dialog).getByLabelText("Diff of src/billing/InvoiceTable.tsx");
    const rows = [...table.querySelectorAll("tr")].map((r) => [r.getAttribute("data-kind") ?? r.className, r.textContent]);
    expect(rows).toEqual([
      ["ip-dv-hunk", "@@ -43,3 +43,3 @@"],
      ["ctx", "4343   <td>"],
      ["del", "44−    {amount}"],
      ["add", "44+    <strong>{amount}</strong>"],
      ["ctx", "4545   </td>"],
    ]);
    // Escape closes it.
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("diff-dialog")).toBeNull();
    // Clicking a file name opens the viewer on that file.
    fireEvent.click(within(item).getByRole("button"));
    expect(screen.getByLabelText("Diff of src/billing/InvoiceTable.tsx")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close changes" }));
    expect(screen.queryByTestId("diff-dialog")).toBeNull();
  });

  it("shows the edit's Design Check findings inline in the viewer", () => {
    const d = { ...diff, diff: "@@ -43,3 +43,3 @@\n   <td>\n-    {amount}\n+    <b style={{ color: \"#fde68a\" }}>{amount}</b>\n   </td>" };
    render(
      <EditResult
        outcome={{
          kind: "done",
          files: [d.file],
          diffs: [d],
          findings: [{ file: d.file, line: 44, kind: "color", value: "#fde68a", suggestion: "--color-accent" }],
        }}
      />,
    );
    fireEvent.click(screen.getByTestId("view-changes"));
    const f = screen.getByTestId("dv-finding");
    expect(f.textContent).toContain("raw colour #fde68a — use --color-accent");
    expect(f.closest("tr")!.previousElementSibling!.getAttribute("data-kind")).toBe("add");
  });

  it("drops malformed diffs from the server", async () => {
    await runEdit(streamApi(async () => ({ ok: true, files: ["a.tsx"], diffs: [{ file: "a.tsx" }, "junk"] })));
    await waitFor(() => expect(status().getAttribute("data-state")).toBe("done"));
    expect(screen.queryByTestId("diff-file")).toBeNull();
    expect(within(screen.getByTestId("edit-result")).getAllByRole("listitem").map((l) => l.textContent)).toEqual(["a.tsx"]);
  });

  it("labels added, binary, too-large and truncated files", () => {
    const base = { added: 0, removed: 0, diff: "" };
    render(
      <EditResult
        outcome={{
          kind: "done",
          files: ["n.tsx", "i.png", "big.json", "long.tsx"],
          diffs: [
            { ...base, file: "n.tsx", status: "added", diff: "@@ -0,0 +1 @@\n+x", added: 1, line: 1 },
            { ...base, file: "i.png", status: "modified", binary: true },
            { ...base, file: "big.json", status: "modified", truncated: true },
            { ...base, file: "long.tsx", status: "modified", diff: "@@ -1 +1 @@\n-a\n+b", added: 1, removed: 1, line: 1, truncated: true },
          ],
        }}
      />,
    );
    const items = screen.getAllByTestId("diff-file");
    expect(items[0]!.textContent).toBe("n.tsx:1 added +1 −0");
    const open = (i: number) => {
      fireEvent.click(within(items[i]!).getByRole("button"));
      const text = screen.getByTestId("diff-dialog").textContent;
      fireEvent.click(screen.getByRole("button", { name: "Close changes" }));
      return text;
    };
    expect(open(1)).toContain("Binary file — no text diff.");
    expect(open(2)).toContain("File too large to diff.");
    expect(open(3)).toContain("Diff cut short");
  });

  it("diffLineKind classifies lines", () => {
    expect(["@@ -1 +1 @@", "+a", "-b", " c", ""].map(diffLineKind)).toEqual(["hunk", "add", "del", "ctx", "ctx"]);
  });
});

describe("guardrail warnings (#117)", () => {
  const findings = [
    { file: "src/components/Button.tsx", line: 12, kind: "color", value: "#fde68a", suggestion: "--color-warning-bg" },
    { file: "src/components/Button.tsx", line: 12, kind: "spacing", value: "13px" },
  ];

  it("lists each off-system value as file:line, the raw value and the suggested token", async () => {
    const files = ["src/components/Button.tsx"];
    await runEdit(streamApi(async () => ({ ok: true, message: "Yellow", files, findings })));
    await waitFor(() => expect(status().getAttribute("data-state")).toBe("done"));
    const guard = screen.getByTestId("guardrail");
    expect(guard.getAttribute("role")).toBe("alert");
    expect(guard.textContent).toContain("2 off-system values (1 colour, 1 spacing)");
    const items = [...screen.getByLabelText("Off-system values").querySelectorAll("li")].map((li) => li.textContent);
    expect(items).toEqual([
      "src/components/Button.tsx:12 raw colour #fde68a — use --color-warning-bg",
      "src/components/Button.tsx:12 raw spacing 13px",
    ]);
    // Under the status line, above the changed-files list.
    const result = screen.getByTestId("edit-result");
    expect(result.firstElementChild).toBe(guard);
  });

  it("shows a small on-system ✓ when the check found nothing", async () => {
    await runEdit(streamApi(async () => ({ ok: true, files: ["a.tsx"], findings: [] })));
    await waitFor(() => expect(status().getAttribute("data-state")).toBe("done"));
    expect(screen.getByTestId("guardrail").textContent).toBe("on-system ✓");
  });

  it("shows nothing when the server didn't run the check, and drops malformed findings", async () => {
    await runEdit(streamApi(async () => ({ ok: true, files: ["a.tsx"] })));
    await waitFor(() => expect(status().getAttribute("data-state")).toBe("done"));
    expect(screen.queryByTestId("guardrail")).toBeNull();
    cleanup();
    await runEdit(streamApi(async () => ({ ok: true, files: ["a.tsx"], findings: [{ file: "a.tsx" }, "junk", findings[1]] })));
    await waitFor(() => expect(status().getAttribute("data-state")).toBe("done"));
    expect(screen.getByTestId("guardrail").textContent).toContain("1 off-system value (1 spacing) —");
  });

  it("findingText formats colour, spacing and unknown kinds", () => {
    expect(findingText({ file: "a", line: 1, kind: "color", value: "#fff", suggestion: "--ink" })).toBe("raw colour #fff — use --ink");
    expect(findingText({ file: "a", line: 1, kind: "spacing", value: "6px" })).toBe("raw spacing 6px");
    expect(findingText({ file: "a", line: 1, kind: "radius", value: "3px" })).toBe("raw radius 3px");
    expect(findingText({ file: "a", line: 1, kind: "font-size", value: "15px", suggestion: "--font-size-md" })).toBe(
      "raw font size 15px — use --font-size-md",
    );
    expect(findingText({ file: "a", line: 1, kind: "shadow", value: "x" })).toBe("raw shadow x");
  });

  it("findingText shows a client-boundary finding's message, with a fallback (#1203)", () => {
    const msg = '`useState` only works in a Client Component — add "use client" at the top of the file.';
    expect(findingText({ file: "a", line: 1, kind: "client-boundary", value: "useState", message: msg })).toBe(msg);
    expect(findingText({ file: "a", line: 1, kind: "client-boundary", value: "onClick" })).toBe('needs "use client" for onClick');
  });

  it("counts client-boundary findings apart from off-system values (#1203)", async () => {
    const msg = '`useState` only works in a Client Component — add "use client" at the top of the file.';
    const client = { file: "app/page.tsx", line: 3, kind: "client-boundary", value: "useState", message: msg };
    await runEdit(streamApi(async () => ({ ok: true, files: ["app/page.tsx"], findings: [findings[0], client] })));
    await waitFor(() => expect(status().getAttribute("data-state")).toBe("done"));
    const guard = screen.getByTestId("guardrail");
    expect(guard.textContent).toContain("1 off-system value (1 colour) —");
    expect(guard.textContent).toContain('Needs "use client"');
    expect(guard.textContent).not.toContain("raw client-boundary");
    const off = [...screen.getByLabelText("Off-system values").querySelectorAll("li")].map((li) => li.textContent);
    expect(off).toEqual(["src/components/Button.tsx:12 raw colour #fde68a — use --color-warning-bg"]);
    const cb = [...screen.getByLabelText("Client-boundary issues").querySelectorAll("li")].map((li) => li.textContent);
    expect(cb).toEqual([`app/page.tsx:3 ${msg}`]);
  });

  it("shows only the client-boundary head when there are no off-system values (#1203)", async () => {
    const client = { file: "app/page.tsx", line: 3, kind: "client-boundary", value: "onClick", message: "needs it" };
    await runEdit(streamApi(async () => ({ ok: true, files: ["app/page.tsx"], findings: [client] })));
    await waitFor(() => expect(status().getAttribute("data-state")).toBe("done"));
    const guard = screen.getByTestId("guardrail");
    expect(guard.textContent).not.toContain("off-system");
    expect(guard.textContent).toContain('⚠ Needs "use client" —');
    expect(screen.queryByLabelText("Off-system values")).toBeNull();
  });
});
