/** Session handoff sheet + top-bar Hand off (#221). */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, createApi, type InspaApi, type SessionHandoffRequest, type SessionHandoffResponse, type SessionInfo } from "./api.js";
import { App } from "./App.js";
import { compareLink, handoffFiles, SessionHandoffSheet } from "./SessionHandoff.js";

afterEach(cleanup);

const APP = "http://localhost:5173";

const session: SessionInfo = {
  id: "s1",
  name: "Billing polish",
  cur: 2,
  steps: [
    { n: 0, kind: "manual", summary: "Session start", at: "" },
    { n: 1, kind: "prompt", prompt: "Bolder header", src: "src/InvoiceTable.tsx:42:7", component: "InvoiceTable", files: ["src/InvoiceTable.tsx"], at: "" },
    { n: 2, kind: "prompt", prompt: "Relabel pay", files: ["src/Button.tsx", "src/InvoiceTable.tsx"], at: "" },
    { n: 3, kind: "prompt", prompt: "Undone step", files: ["src/Undone.tsx"], at: "" },
  ],
};

const manual: SessionHandoffResponse = {
  kept: "inspa/billing-polish",
  handoff: {
    branch: "inspa/billing-polish",
    prUrl: null,
    screenshots: [],
    manualSteps: "1. git push -u origin inspa/billing-polish",
    manualReason: "gh isn't installed.",
  },
};

function sheet(onHandoff: (req: SessionHandoffRequest) => Promise<SessionHandoffResponse>) {
  const onClose = vi.fn();
  render(<SessionHandoffSheet session={session} onHandoff={onHandoff} onClose={onClose} />);
  return { onClose };
}

describe("SessionHandoffSheet", () => {
  it("lists the steps up to the current one, all ticked, with their files", () => {
    sheet(async () => manual);
    const dialog = screen.getByRole("dialog", { name: "Send to dev" });
    expect(within(dialog).getAllByRole("checkbox")).toHaveLength(2);
    expect(
      within(dialog)
        .getAllByRole("checkbox")
        .every((c) => (c as HTMLInputElement).checked),
    ).toBe(true);
    expect(screen.getByTestId("handoff-step-1").textContent).toContain("Bolder header");
    expect(screen.getByTestId("handoff-step-1").textContent).toContain("InvoiceTable · src/InvoiceTable.tsx:42");
    expect(screen.queryByText("Undone step")).toBeNull();
    expect(screen.getByTestId("handoff-files").textContent).toBe("Filessrc/Button.tsxsrc/InvoiceTable.tsx");
  });

  it("unticking a step sends it as exclude, with the notes; then shows the manual steps", async () => {
    const onHandoff = vi.fn(async (_req: SessionHandoffRequest) => manual);
    sheet(onHandoff);
    fireEvent.click(within(screen.getByTestId("handoff-step-2")).getByRole("checkbox"));
    expect(screen.getByTestId("handoff-files").textContent).toBe("Filessrc/InvoiceTable.tsx");
    fireEvent.change(screen.getByLabelText("Notes for the engineer"), { target: { value: "  Check the dark theme " } });
    await act(async () => {
      fireEvent.click(screen.getByTestId("session-handoff-submit"));
    });
    expect(onHandoff).toHaveBeenCalledWith({ exclude: [2], notes: "Check the dark theme" });
    expect(screen.getByTestId("manual-steps").textContent).toContain("git push -u origin inspa/billing-polish");
    expect(screen.getByTestId("manual-reason").textContent).toContain("gh isn't installed.");
  });

  it("shows the PR link when the draft PR was opened", async () => {
    sheet(async () => ({
      kept: "inspa/billing-polish",
      handoff: { branch: "inspa/billing-polish", prUrl: "https://github.com/acme/app/pull/9", screenshots: [] },
    }));
    await act(async () => {
      fireEvent.click(screen.getByTestId("session-handoff-submit"));
    });
    expect(screen.getByTestId("pr-url").getAttribute("href")).toBe("https://github.com/acme/app/pull/9");
  });

  describe("without gh (#1454)", () => {
    const compareUrl = "https://github.com/acme/app/compare/main...inspa/billing-polish?expand=1&title=Billing%20polish";
    const pushed = {
      kept: "inspa/billing-polish",
      handoff: {
        branch: "inspa/billing-polish",
        prUrl: null,
        screenshots: [],
        manualSteps: `1. Open a draft PR:  ${compareUrl}`,
        manualReason: "The GitHub CLI (gh) isn't installed, so Inspa pushed the branch with git.",
        compareUrl,
        prTitle: "Billing polish",
        prBody: "## Design handoff from Inspa\n\nBolder header",
      },
    } as SessionHandoffResponse;
    const handOff = async (result: SessionHandoffResponse) => {
      sheet(async () => result);
      await act(async () => {
        fireEvent.click(screen.getByTestId("session-handoff-submit"));
      });
    };
    afterEach(() => vi.unstubAllGlobals());

    it("shows one Open draft PR button for the compare URL, not the manual steps", async () => {
      await handOff(pushed);
      const open = screen.getAllByRole("link", { name: "Open draft PR" });
      expect(open).toHaveLength(1);
      expect(open[0]!.getAttribute("href")).toBe(compareUrl);
      expect(open[0]!.getAttribute("target")).toBe("_blank");
      expect(screen.getByTestId("handoff-title").textContent).toContain("One click left");
      expect(screen.getByTestId("handoff-compare").textContent).toContain("Pushed inspa/billing-polish");
      expect(screen.getByTestId("manual-reason").textContent).toContain("pushed the branch with git");
      expect(screen.queryByTestId("manual-steps")).toBeNull();
      expect(screen.queryByTestId("pr-url")).toBeNull();
      // No PR yet: the "Handed off" sticker waits for a real PR.
      expect(screen.queryByTestId("handoff-sticker")).toBeNull();
    });

    it("copies the PR body, and shows it to read", async () => {
      const writeText = vi.fn(async (_text: string) => undefined);
      vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
      await handOff(pushed);
      expect(screen.getByTestId("handoff-compare-body").textContent).toContain("Bolder header");
      await act(async () => {
        fireEvent.click(screen.getByTestId("handoff-copy-body"));
      });
      expect(writeText).toHaveBeenCalledWith("## Design handoff from Inspa\n\nBolder header");
      expect(screen.getByTestId("handoff-copy-status").textContent).toBe("PR body copied.");
    });

    it("no clipboard: says so and opens the body to select", async () => {
      vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: async () => Promise.reject(new Error("denied")) } });
      await handOff(pushed);
      await act(async () => {
        fireEvent.click(screen.getByTestId("handoff-copy-body"));
      });
      expect(screen.getByTestId("handoff-copy-status").textContent).toContain("Couldn't copy");
      expect((screen.getByTestId("handoff-compare-body") as HTMLDetailsElement).open).toBe(true);
    });

    it("falls back to the manual steps without a compare URL, or with one that is not a web address", async () => {
      await handOff({ ...pushed, handoff: { ...pushed.handoff, compareUrl: "javascript:alert(1)" } } as SessionHandoffResponse);
      expect(screen.queryByRole("link", { name: "Open draft PR" })).toBeNull();
      expect(screen.getByTestId("manual-steps").textContent).toContain("Open a draft PR");
      expect(compareLink(manual)).toBeNull();
      expect(compareLink(pushed)?.compareUrl).toBe(compareUrl);
    });
  });

  it("shows a conflict's message and files, and nothing is handed off", async () => {
    sheet(async () => {
      throw new ApiError("Can't drop step 1: step 2 builds on it in src/InvoiceTable.tsx.", 409, "conflict", ["src/InvoiceTable.tsx"]);
    });
    fireEvent.click(within(screen.getByTestId("handoff-step-1")).getByRole("checkbox"));
    await act(async () => {
      fireEvent.click(screen.getByTestId("session-handoff-submit"));
    });
    const err = screen.getByTestId("session-handoff-error");
    expect(err.textContent).toContain("Can't drop step 1");
    expect(err.textContent).toContain("src/InvoiceTable.tsx");
    expect(err.getAttribute("data-conflict")).toBe("true");
    expect(screen.queryByTestId("session-handoff-result")).toBeNull();
    // Re-ticking clears the error.
    fireEvent.click(within(screen.getByTestId("handoff-step-1")).getByRole("checkbox"));
    expect(screen.queryByTestId("session-handoff-error")).toBeNull();
  });

  it("can't hand off with every step unticked; Escape closes", () => {
    const { onClose } = sheet(async () => manual);
    for (const n of [1, 2]) fireEvent.click(within(screen.getByTestId(`handoff-step-${n}`)).getByRole("checkbox"));
    expect((screen.getByTestId("session-handoff-submit") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });

  it("handoffFiles is the sorted union over ticked steps up to cur", () => {
    expect(handoffFiles(session, new Set())).toEqual(["src/Button.tsx", "src/InvoiceTable.tsx"]);
    expect(handoffFiles(session, new Set([1, 2]))).toEqual([]);
  });
});

describe("top-bar Hand off (#221)", () => {
  function api(s: SessionInfo | null) {
    return {
      getConfig: vi.fn(async () => ({ appUrl: APP })),
      edit: vi.fn(async () => ({ ok: true, message: "", files: [] })),
      getSession: vi.fn(async () => s),
      sessionAction: vi.fn(async () => ({ session: s, files: [] })),
      sessionHandoff: vi.fn(async (_req: SessionHandoffRequest) => manual),
    } satisfies InspaApi;
  }

  it("is disabled before the session has steps", async () => {
    render(<App api={api(null)} search="" />);
    await screen.findByTitle("Your app");
    await act(async () => {});
    expect((screen.getByTestId("topbar-handoff") as HTMLButtonElement).disabled).toBe(true);
  });

  it("opens the review sheet and hands off through the API", async () => {
    const a = api(session);
    render(<App api={a} search="" />);
    await screen.findByTitle("Your app");
    await act(async () => {});
    const btn = screen.getByTestId("topbar-handoff");
    expect((btn as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(btn);
    expect(screen.getByRole("dialog", { name: "Send to dev" })).toBeTruthy();
    fireEvent.click(within(screen.getByTestId("handoff-step-1")).getByRole("checkbox"));
    await act(async () => {
      fireEvent.click(screen.getByTestId("session-handoff-submit"));
    });
    expect(a.sessionHandoff).toHaveBeenCalledWith({ exclude: [1] });
    expect(screen.getByTestId("manual-steps")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog", { name: "Send to dev" })).toBeNull();
  });
});

describe("api.sessionHandoff", () => {
  it("posts the request and parses the result", async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ handoff: manual.handoff, kept: manual.kept })));
    const res = await createApi("", fetchImpl as unknown as typeof fetch).sessionHandoff!({ exclude: [2], notes: "n" });
    expect(res.kept).toBe("inspa/billing-polish");
    expect(fetchImpl.mock.calls[0]![0]).toBe("/api/session/handoff");
    expect(JSON.parse(String(fetchImpl.mock.calls[0]![1]!.body))).toEqual({ exclude: [2], notes: "n" });
  });

  it("turns a 409 conflict into an ApiError with reason and files", async () => {
    const fetchImpl = async () => new Response(JSON.stringify({ ok: false, reason: "conflict", error: "clash", files: ["a.tsx"] }), { status: 409 });
    const err = await createApi("", fetchImpl as unknown as typeof fetch).sessionHandoff!({ exclude: [1] }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 409, reason: "conflict", files: ["a.tsx"], message: "clash" });
  });
});

describe("SessionHandoffSheet pinned designer notes (#290)", () => {
  it("lists the notes ticked by default; unticked ones go as excludeNotes", async () => {
    const onHandoff = vi.fn(async (_req: SessionHandoffRequest) => manual);
    render(
      <SessionHandoffSheet
        session={session}
        onHandoff={onHandoff}
        onClose={() => undefined}
        pinnedNotes={[
          { id: "a", n: 1, src: "src/InvoiceTable.tsx:42:7", component: "InvoiceTable", text: "kept 16px to align" },
          { id: "b", n: 2, src: "src/Old.tsx:3:1", text: "gone now", detached: true },
        ]}
      />,
    );
    expect(screen.getByTestId("handoff-note-1").textContent).toContain("InvoiceTable · src/InvoiceTable.tsx:42");
    expect(screen.getByTestId("handoff-note-2").textContent).toContain("(detached)");
    const box = within(screen.getByTestId("handoff-note-2")).getByRole("checkbox") as HTMLInputElement;
    expect(box.checked).toBe(true);
    fireEvent.click(box);
    await act(async () => {
      fireEvent.click(screen.getByTestId("session-handoff-submit"));
    });
    expect(onHandoff).toHaveBeenCalledWith({ exclude: [], excludeNotes: ["b"] });
  });

  it("shows no Designer notes section without notes", () => {
    sheet(async () => manual);
    expect(screen.queryByTestId("handoff-pinned-notes")).toBeNull();
  });
});
