/** PR status card (#1510): the pull request of a handed-off session. Nothing here talks to GitHub: the status is a fixture or an injected loader. */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionHandoffResponse, SessionInfo } from "./api.js";
import { parseSessionCards } from "./api.js";
import { changedLabel, checksLabel, handedOffInfo, PrStatusCard, prStatusLabel, SessionPrStatus, type PrStatusInfo } from "./PrStatusCard.js";
import { SessionHandoffSheet } from "./SessionHandoff.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const PR_URL = "https://github.com/acme/app/pull/12";
const info = (over: Partial<PrStatusInfo> = {}): PrStatusInfo => ({
  status: "in-review",
  label: "In review",
  branch: "inspa/invoice-polish",
  pr: { number: 12, url: PR_URL, title: "Invoice polish" },
  changedSinceHandoff: false,
  changesSinceHandoff: 0,
  ...over,
});
const text = (id: string) => screen.getByTestId(id).textContent;

describe("PrStatusCard", () => {
  it("shows the PR's number, title and state, with the number as the link", () => {
    render(<PrStatusCard info={info()} />);
    const card = screen.getByRole("group", { name: "Pull request" });
    const pr = within(card).getByTestId("session-pr");
    expect(pr.textContent).toBe("PR #12");
    expect(pr.getAttribute("href")).toBe(PR_URL);
    expect(text("pr-status-title")).toBe("Invoice polish");
    expect(text("pr-status-state")).toBe("In review");
    expect(screen.queryByTestId("pr-status-unavailable")).toBeNull();
    expect(screen.queryByTestId("session-changed")).toBeNull();
  });

  it.each([
    ["Draft", info({ pr: { number: 12, url: PR_URL, draft: true } })],
    ["In review", info()],
    ["Approved", info({ status: "approved", label: "Approved" })],
    ["Shipped", info({ status: "shipped", label: "Shipped" })],
    ["Closed", info({ status: "closed", label: "Closed" })],
  ])("reads %s from the pull request", (label, i) => {
    render(<PrStatusCard info={i} />);
    expect(text("pr-status-state")).toBe(label);
  });

  it("an approved pull request reads Approved even while it is still a draft", () => {
    expect(prStatusLabel(info({ status: "approved", label: "Approved", pr: { number: 12, draft: true } }))).toBe("Approved");
  });

  it("says whether the checks pass, run, or fail, naming the first failing one", () => {
    const withChecks = (checks: NonNullable<PrStatusInfo["pr"]>["checks"]) => info({ pr: { number: 12, url: PR_URL, ...(checks ? { checks } : {}) } });
    const { rerender } = render(<PrStatusCard info={withChecks({ state: "passing", total: 3, failed: 0 })} />);
    expect(text("pr-status-checks")).toBe("Checks passing");
    expect(screen.getByTestId("pr-status-checks").getAttribute("data-tone")).toBe("ok");

    rerender(<PrStatusCard info={withChecks({ state: "running", total: 3, failed: 0 })} />);
    expect(text("pr-status-checks")).toBe("Checks running");

    rerender(<PrStatusCard info={withChecks({ state: "failing", total: 3, failed: 1, failing: "lint" })} />);
    expect(text("pr-status-checks")).toBe("Checks failing: lint");
    expect(screen.getByTestId("pr-status-checks").getAttribute("data-tone")).toBe("warn");

    expect(checksLabel({ state: "failing", total: 5, failed: 3, failing: "lint" }).text).toBe("Checks failing: lint and 2 more");
    expect(checksLabel({ state: "failing", total: 5, failed: 3 }).text).toBe("Checks failing");

    // A pull request without checks has no checks line.
    rerender(<PrStatusCard info={withChecks(undefined)} />);
    expect(screen.queryByTestId("pr-status-checks")).toBeNull();
  });

  it("says Changed since handoff when the session moved on", () => {
    render(<PrStatusCard info={info({ changedSinceHandoff: true, changesSinceHandoff: 2 })} />);
    expect(text("session-changed")).toBe("Changed since handoff · 2 new changes");
    expect(changedLabel({ changesSinceHandoff: 0 })).toBe("Changed since handoff");
  });

  it("without gh it says Handed off with the link and Status unavailable, and no error", () => {
    render(<PrStatusCard info={info({ status: "handed-off", label: "Handed off", pr: { number: 12, url: PR_URL } })} />);
    expect(text("pr-status-state")).toBe("Handed off");
    expect(screen.getByTestId("session-pr").getAttribute("href")).toBe(PR_URL);
    expect(text("pr-status-unavailable")).toBe("Status unavailable");
    expect(screen.queryByTestId("pr-status-checks")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("names the branch when no pull request is known, and draws nothing for a session that was never handed off", () => {
    const { rerender, container } = render(<PrStatusCard info={{ status: "handed-off", label: "Handed off", branch: "inspa/x", changedSinceHandoff: false, changesSinceHandoff: 0 }} />);
    expect(text("session-branch")).toContain("inspa/x");
    expect(screen.queryByTestId("session-pr")).toBeNull();
    rerender(<PrStatusCard info={{ status: "draft", label: "Draft", changedSinceHandoff: false, changesSinceHandoff: 0 }} />);
    expect(container.textContent).toBe("");
  });

  it("Refresh is there only with a handler, and is off while a read runs", () => {
    const onRefresh = vi.fn();
    const { rerender } = render(<PrStatusCard info={info()} />);
    expect(screen.queryByTestId("pr-status-refresh")).toBeNull();
    rerender(<PrStatusCard info={info()} onRefresh={onRefresh} />);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
    rerender(<PrStatusCard info={info()} onRefresh={onRefresh} refreshing />);
    expect((screen.getByTestId("pr-status-refresh") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("handedOffInfo", () => {
  it("is Handed off with the link a handoff answered with", () => {
    expect(handedOffInfo({ branch: "inspa/x", prUrl: PR_URL })).toMatchObject({ status: "handed-off", label: "Handed off", branch: "inspa/x", pr: { number: 12, url: PR_URL } });
    expect(handedOffInfo({ branch: "inspa/x", prUrl: null }).pr).toBeUndefined();
    expect(handedOffInfo({ branch: "inspa/x", prUrl: "javascript:alert(1)" }).pr).toBeUndefined();
  });
});

describe("the session cards' pull request (GET /api/session/overview)", () => {
  const row = (pr: unknown) => ({ id: "s1", name: "S", steps: 1, cur: 1, updatedAt: "", current: true, status: "in-review", label: "In review", pr });
  it("keeps the title, the draft flag and a well-formed check roll-up, and drops anything else", () => {
    const [card] = parseSessionCards([row({ number: 12, url: PR_URL, title: "Invoice polish", draft: true, checks: { state: "failing", total: 2, failed: 1, failing: "lint" } })]);
    expect(card?.pr).toEqual({ number: 12, url: PR_URL, title: "Invoice polish", draft: true, checks: { state: "failing", total: 2, failed: 1, failing: "lint" } });
    const [odd] = parseSessionCards([row({ number: 12, title: 7, draft: "yes", checks: { state: "exploded" } })]);
    expect(odd?.pr).toEqual({ number: 12 });
  });
});

describe("SessionPrStatus", () => {
  it("reads once when it mounts and once per Refresh, and never on a timer", async () => {
    vi.useFakeTimers();
    let n = 0;
    const load = vi.fn(async () => info(++n > 1 ? { status: "approved", label: "Approved" } : {}));
    await act(async () => {
      render(<SessionPrStatus load={load} />);
    });
    expect(load).toHaveBeenCalledTimes(1);
    expect(text("pr-status-state")).toBe("In review");

    // An hour with the sheet open: no background read.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    });
    expect(load).toHaveBeenCalledTimes(1);

    await act(async () => {
      fireEvent.click(screen.getByTestId("pr-status-refresh"));
    });
    expect(load).toHaveBeenCalledTimes(2);
    expect(text("pr-status-state")).toBe("Approved");
  });

  it("draws nothing for a session that was never handed off", async () => {
    const load = vi.fn(async () => info({ status: "draft", label: "Draft" }));
    await act(async () => {
      render(<SessionPrStatus load={load} />);
    });
    expect(screen.queryByTestId("pr-status-card")).toBeNull();
  });

  it("a read that fails keeps what was there, with no error", async () => {
    const load = vi.fn(async (): Promise<PrStatusInfo | undefined> => {
      throw new Error("offline");
    });
    await act(async () => {
      render(<SessionPrStatus load={load} initial={handedOffInfo({ branch: "inspa/x", prUrl: PR_URL })} />);
    });
    expect(text("pr-status-state")).toBe("Handed off");
    expect(text("pr-status-unavailable")).toBe("Status unavailable");
    expect(screen.getByTestId("session-pr").getAttribute("href")).toBe(PR_URL);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("the Hand off sheet's pull request card", () => {
  const session: SessionInfo = {
    id: "s1",
    name: "Invoice polish",
    cur: 1,
    steps: [
      { n: 0, kind: "manual", summary: "Session start", at: "" },
      { n: 1, kind: "prompt", prompt: "Bolder header", files: ["src/InvoiceTable.tsx"], at: "" },
    ],
  };
  const opened: SessionHandoffResponse = { kept: "inspa/invoice-polish", handoff: { branch: "inspa/invoice-polish", prUrl: PR_URL, screenshots: [] } };

  it("opened on a handed-off session, it shows the card, read for that session", async () => {
    const onLoadPrStatus = vi.fn(async (_id: string) => info({ changedSinceHandoff: true, changesSinceHandoff: 1, pr: { number: 12, url: PR_URL, title: "Invoice polish", checks: { state: "passing", total: 2, failed: 0 } } }));
    await act(async () => {
      render(<SessionHandoffSheet session={session} onHandoff={async () => opened} onClose={() => undefined} onLoadPrStatus={onLoadPrStatus} />);
    });
    expect(onLoadPrStatus).toHaveBeenCalledWith("s1");
    const card = within(screen.getByTestId("session-handoff")).getByTestId("pr-status-card");
    expect(within(card).getByTestId("session-pr").textContent).toBe("PR #12");
    expect(within(card).getByTestId("pr-status-checks").textContent).toBe("Checks passing");
    expect(within(card).getByTestId("session-changed").textContent).toBe("Changed since handoff · 1 new change");
    // The sheet still hands off again from here.
    expect(screen.getByTestId("session-handoff-submit")).toBeTruthy();
  });

  it("a session that was never handed off has no card until the handoff, then the card is read again", async () => {
    let handedOff = false;
    const onLoadPrStatus = vi.fn(async (_id: string) => (handedOff ? info({ pr: { number: 12, url: PR_URL, title: "Invoice polish", draft: true } }) : undefined));
    await act(async () => {
      render(
        <SessionHandoffSheet
          session={session}
          onHandoff={async () => {
            handedOff = true;
            return opened;
          }}
          onClose={() => undefined}
          onLoadPrStatus={onLoadPrStatus}
        />,
      );
    });
    expect(screen.queryByTestId("pr-status-card")).toBeNull();
    const before = onLoadPrStatus.mock.calls.length;
    await act(async () => {
      fireEvent.click(screen.getByTestId("session-handoff-submit"));
    });
    expect(onLoadPrStatus.mock.calls.length).toBe(before + 1);
    const card = within(screen.getByTestId("session-handoff-result")).getByTestId("pr-status-card");
    expect(within(card).getByTestId("pr-status-state").textContent).toBe("Draft");
    expect(within(card).getByTestId("pr-status-title").textContent).toBe("Invoice polish");
  });

  it("without gh the result still ends in a card: Handed off, the link, Status unavailable", async () => {
    // What the server answers when `gh` can't read the PR: the recorded number and link, nothing else.
    const onLoadPrStatus = vi.fn(async (_id: string) => info({ status: "handed-off", label: "Handed off", pr: { number: 12, url: PR_URL } }));
    await act(async () => {
      render(<SessionHandoffSheet session={session} onHandoff={async () => opened} onClose={() => undefined} onLoadPrStatus={onLoadPrStatus} />);
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId("session-handoff-submit"));
    });
    const card = within(screen.getByTestId("session-handoff-result")).getByTestId("pr-status-card");
    expect(within(card).getByTestId("pr-status-state").textContent).toBe("Handed off");
    expect(within(card).getByTestId("session-pr").getAttribute("href")).toBe(PR_URL);
    expect(within(card).getByTestId("pr-status-unavailable").textContent).toBe("Status unavailable");
    expect(within(screen.getByTestId("session-handoff")).queryByRole("alert")).toBeNull();
  });

  it("a branch pushed without gh keeps its Open draft PR button, with the card beneath it (#1454)", async () => {
    const pushed = {
      kept: "inspa/invoice-polish",
      handoff: { branch: "inspa/invoice-polish", prUrl: null, screenshots: [], compareUrl: "https://github.com/acme/app/compare/main...inspa/invoice-polish?expand=1" },
    } as SessionHandoffResponse;
    const onLoadPrStatus = vi.fn(async (_id: string) => info({ status: "handed-off", label: "Handed off", pr: undefined }));
    await act(async () => {
      render(<SessionHandoffSheet session={session} onHandoff={async () => pushed} onClose={() => undefined} onLoadPrStatus={onLoadPrStatus} />);
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId("session-handoff-submit"));
    });
    const result = screen.getByTestId("session-handoff-result");
    const open = within(result).getByRole("link", { name: /Open draft PR/ });
    const card = within(result).getByTestId("pr-status-card");
    expect(open.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(card).getByTestId("session-branch").textContent).toContain("inspa/invoice-polish");
    expect(within(card).getByTestId("pr-status-unavailable").textContent).toBe("Status unavailable");
    expect(within(screen.getByTestId("session-handoff")).queryByRole("alert")).toBeNull();
  });

  it("`onLoadPrStatus={null}` leaves the card out", async () => {
    await act(async () => {
      render(<SessionHandoffSheet session={session} onHandoff={async () => opened} onClose={() => undefined} onLoadPrStatus={null} />);
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId("session-handoff-submit"));
    });
    expect(screen.getByTestId("pr-url")).toBeTruthy();
    expect(screen.queryByTestId("pr-status-card")).toBeNull();
  });
});
