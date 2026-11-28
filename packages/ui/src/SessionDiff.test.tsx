/** The diff viewer mounted in App (#241): History step → its diff; Hand off sheet → View diff. */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, createApi, type FileDiff, type InspaApi, type SessionDiffQuery, type SessionInfo } from "./api.js";
import { App } from "./App.js";
import { SessionHandoffSheet } from "./SessionHandoff.js";
import { openPanel } from "./test/panels.js";

afterEach(cleanup);

const session: SessionInfo = {
  id: "s1",
  name: "Billing polish",
  cur: 2,
  steps: [
    { n: 0, kind: "manual", summary: "Session start", at: "" },
    { n: 1, kind: "prompt", prompt: "Bolder header", files: ["src/InvoiceTable.tsx"], at: "" },
    { n: 2, kind: "prompt", prompt: "Relabel pay", files: ["src/Button.tsx"], at: "" },
  ],
};

const diffOf = (file: string, line: string): FileDiff => ({
  file,
  status: "modified",
  added: 1,
  removed: 1,
  line: 1,
  diff: `@@ -1 +1 @@\n-old\n+${line}\n`,
});

describe("SessionHandoffSheet → View diff (#241)", () => {
  it("opens the diff viewer for the ticked steps", async () => {
    const onLoadDiff = vi.fn(async (exclude: number[]) => (exclude.includes(1) ? [diffOf("src/Button.tsx", "Pay now")] : [diffOf("src/InvoiceTable.tsx", "bold"), diffOf("src/Button.tsx", "Pay now")]));
    render(<SessionHandoffSheet session={session} onHandoff={vi.fn()} onClose={vi.fn()} onLoadDiff={onLoadDiff} />);
    fireEvent.click(within(screen.getByTestId("handoff-step-1")).getByRole("checkbox"));
    await act(async () => {
      fireEvent.click(screen.getByTestId("handoff-view-diff"));
    });
    expect(onLoadDiff).toHaveBeenCalledWith([1]);
    const dialog = screen.getByTestId("diff-dialog");
    expect(dialog.getAttribute("aria-label")).toBe("Changes in 1 step");
    expect(within(dialog).getAllByTestId("dv-file").map((b) => b.textContent)).toEqual([expect.stringContaining("src/Button.tsx")]);
    expect(dialog.textContent).toContain("Pay now");
    // Escape closes the viewer, not the sheet.
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("diff-dialog")).toBeNull();
    expect(screen.getByTestId("session-handoff")).toBeTruthy();
  });

  it("shows a conflict instead of a diff; no link without onLoadDiff", async () => {
    const onLoadDiff = async () => {
      throw new ApiError("Can't drop step 1: step 2 also changed src/x.tsx.", 409, "conflict", ["src/x.tsx"]);
    };
    const { unmount } = render(<SessionHandoffSheet session={session} onHandoff={vi.fn()} onClose={vi.fn()} onLoadDiff={onLoadDiff} />);
    await act(async () => {
      fireEvent.click(screen.getByTestId("handoff-view-diff"));
    });
    expect(screen.queryByTestId("diff-dialog")).toBeNull();
    expect(screen.getByTestId("session-handoff-error").getAttribute("data-conflict")).toBe("true");
    unmount();
    render(<SessionHandoffSheet session={session} onHandoff={vi.fn()} onClose={vi.fn()} />);
    expect(screen.queryByTestId("handoff-view-diff")).toBeNull();
  });
});

describe("App mounts the diff viewer (#241)", () => {
  function api() {
    return {
      getConfig: vi.fn(async () => ({ appUrl: "http://localhost:5173" })),
      edit: vi.fn(async () => ({ ok: true, message: "", files: [] })),
      getSession: vi.fn(async () => session),
      sessionAction: vi.fn(async () => ({ session, files: [] })),
      sessionHandoff: vi.fn(),
      sessionDiff: vi.fn(async (q: SessionDiffQuery) =>
        "step" in q ? [diffOf("src/Button.tsx", `step ${q.step}`)] : [diffOf("src/InvoiceTable.tsx", "all")],
      ),
    } satisfies InspaApi;
  }

  it("History step → Diff opens that step's changes", async () => {
    const a = api();
    render(<App api={a} search="" />);
    await screen.findByTitle("Your app");
    await act(async () => {});
    openPanel("History");
    await act(async () => {
      fireEvent.click(await screen.findByTestId("history-diff-2"));
    });
    expect(a.sessionDiff).toHaveBeenCalledWith({ step: 2 });
    const dialog = screen.getByTestId("diff-dialog");
    expect(dialog.getAttribute("aria-label")).toBe("Step 2 changes");
    expect(dialog.textContent).toContain("step 2");
    fireEvent.click(within(dialog).getByRole("button", { name: "Close changes" }));
    expect(screen.queryByTestId("diff-dialog")).toBeNull();
  });

  it("Hand off sheet → View diff asks for the session diff without unticked steps", async () => {
    const a = api();
    render(<App api={a} search="" />);
    await screen.findByTitle("Your app");
    await act(async () => {});
    fireEvent.click(screen.getByTestId("topbar-handoff"));
    await act(async () => {
      fireEvent.click(screen.getByTestId("handoff-view-diff"));
    });
    expect(a.sessionDiff).toHaveBeenCalledWith({ exclude: [] });
    expect(screen.getByTestId("diff-dialog").textContent).toContain("all");
  });
});

describe("api.sessionDiff", () => {
  it("GETs step and exclude queries and parses diffs", async () => {
    const fetchImpl = vi.fn(async (_url: string) => new Response(JSON.stringify({ diffs: [diffOf("a.tsx", "x"), { bad: 1 }] })));
    const c = createApi("", fetchImpl as unknown as typeof fetch);
    expect((await c.sessionDiff!({ step: 3 })).map((d) => d.file)).toEqual(["a.tsx"]);
    await c.sessionDiff!({ exclude: [1, 4] });
    expect(fetchImpl.mock.calls.map((x) => x[0])).toEqual(["/api/session/diff?step=3", "/api/session/diff?exclude=1,4"]);
  });

  it("turns a 409 conflict into an ApiError", async () => {
    const fetchImpl = async () => new Response(JSON.stringify({ ok: false, reason: "conflict", error: "clash", files: ["a.tsx"] }), { status: 409 });
    const err = await createApi("", fetchImpl as unknown as typeof fetch).sessionDiff!({ exclude: [1] }).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 409, reason: "conflict", files: ["a.tsx"] });
  });
});
