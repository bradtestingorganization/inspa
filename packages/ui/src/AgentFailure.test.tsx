import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api.js";
import {
  retryLabel,
  AgentFailureBanner,
  describeAgentFailure,
  failureLabel,
  failureReportOf,
  NO_CHANGE_FAILURE,
  streamErrorKind,
  useAgentFailure,
  type AgentFailure,
} from "./AgentFailure.js";
import { LiveMark } from "./shell/TopBar.js";

afterEach(cleanup);

const AUTH: AgentFailure = { kind: "auth", title: "The agent is not signed in.", fix: "Sign in to Claude Code: run `claude` and type /login.", blocking: true };
const CRASH: AgentFailure = { kind: "crashed", title: "The agent stopped before it finished.", detail: "exited with code 1", blocking: false };

describe("describeAgentFailure (#1509)", () => {
  it.each([
    ["auth", "not signed in"],
    ["not-installed", "not installed"],
    ["rate-limited", "limit"],
    ["model-unavailable", "model is not available"],
  ])("%s blocks every edit: plain words plus the adapter's fix", (kind, words) => {
    const f = describeAgentFailure({ message: "raw adapter text", reason: "agent-failed", agentErrorKind: kind, hint: "Do the fix." })!;
    expect(f).toMatchObject({ kind, blocking: true, fix: "Do the fix.", detail: "raw adapter text" });
    expect(f.title).toContain(words);
  });

  it("a timeout (core's reason, or an adapter's own message), a crash and a rejection are one-off", () => {
    expect(describeAgentFailure({ message: "The agent did not finish within 10 min", reason: "timeout" })).toMatchObject({ kind: "timeout", blocking: false });
    expect(describeAgentFailure({ message: "The cursor agent failed: Cursor edit timed out after 600s; stopped it.", reason: "agent-failed" })).toMatchObject({ kind: "timeout", blocking: false });
    expect(describeAgentFailure({ message: "The fake agent failed: exited with code 1", reason: "agent-failed", agentErrorKind: "other" })).toMatchObject({ kind: "crashed", blocking: false });
    expect(describeAgentFailure({ message: "Bad selection: nope", reason: "invalid-request" })).toMatchObject({ kind: "rejected", blocking: false, detail: "Bad selection: nope" });
    expect(NO_CHANGE_FAILURE).toMatchObject({ kind: "no-change", blocking: false });
  });

  it("a lost connection blocks every edit; Stop is not a failure", () => {
    expect(describeAgentFailure({ message: "Failed to fetch", network: true })).toMatchObject({ kind: "connection", blocking: true });
    expect(describeAgentFailure({ message: "Stopped", reason: "cancelled" })).toBeNull();
  });

  it("failureReportOf reads what api.edit threw", () => {
    expect(failureReportOf(new ApiError("no", 500, "agent-failed", [], "Sign in."), "auth")).toMatchObject({ reason: "agent-failed", hint: "Sign in.", agentErrorKind: "auth", network: false });
    expect(failureReportOf(new ApiError("The Inspa server closed the connection before the edit finished", 502)).network).toBe(true);
    expect(failureReportOf(new TypeError("Failed to fetch")).network).toBe(true);
    expect(describeAgentFailure(failureReportOf(new ApiError("Another edit is running", 409)))).toMatchObject({ kind: "rejected" });
    expect(describeAgentFailure(failureReportOf(Object.assign(new Error("aborted"), { name: "AbortError" })))).toBeNull();
  });

  it("streamErrorKind reads only an error event's kind", () => {
    expect(streamErrorKind({ type: "error", agentErrorKind: "auth" })).toBe("auth");
    expect(streamErrorKind({ type: "done", agentErrorKind: "auth" })).toBeUndefined();
    expect(streamErrorKind({ type: "error" })).toBeUndefined();
    expect(streamErrorKind(null)).toBeUndefined();
  });
});

describe("useAgentFailure", () => {
  it("keeps the failure until clear; closing the banner keeps the failure; a new failure is a new banner", () => {
    const { result } = renderHook(() => useAgentFailure<string>());
    expect(result.current.shown).toBeNull();
    act(() => result.current.report(AUTH, "first"));
    expect(result.current.shown).toMatchObject({ failure: AUTH, retry: "first", n: 1, bannerClosed: false });
    act(() => result.current.closeBanner());
    expect(result.current.shown).toMatchObject({ failure: AUTH, bannerClosed: true });
    act(() => result.current.report(null, "stopped"));
    expect(result.current.shown).toMatchObject({ retry: "first" });
    act(() => result.current.report(AUTH, "second"));
    expect(result.current.shown).toMatchObject({ retry: "second", n: 2, bannerClosed: false });
    act(() => result.current.clear());
    expect(result.current.shown).toBeNull();
  });
});

describe("AgentFailureBanner", () => {
  const banner = (shown: Parameters<typeof AgentFailureBanner>[0]["shown"], over: Partial<Parameters<typeof AgentFailureBanner>[0]> = {}) => (
    <AgentFailureBanner shown={shown} busy={false} onRetry={() => {}} onClose={() => {}} {...over} />
  );

  it("is the one banner pattern: an error alert with what happened, the fix, Check again (signed out, #1453) and a close", () => {
    const onRetry = vi.fn();
    const onClose = vi.fn();
    render(banner({ failure: AUTH, n: 1, bannerClosed: false }, { onRetry, onClose }));
    const el = screen.getByRole("alert");
    expect(el.className).toBe("ip-banner");
    expect(el.getAttribute("data-kind")).toBe("error");
    expect(el.querySelector(".ip-banner-text")?.textContent).toBe(`${AUTH.title} ${AUTH.fix}`);
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("does not take focus when it appears", () => {
    const { rerender } = render(
      <>
        <input aria-label="Describe the change" />
        {banner(null)}
      </>,
    );
    const input = screen.getByLabelText("Describe the change");
    input.focus();
    rerender(
      <>
        <input aria-label="Describe the change" />
        {banner({ failure: AUTH, n: 1, bannerClosed: false })}
      </>,
    );
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(document.activeElement).toBe(input);
  });

  it("is announced once per failure: the same alert stays while a retry runs, a new failure is a new alert, success removes it", () => {
    const { rerender } = render(banner({ failure: AUTH, n: 1, bannerClosed: false }));
    const first = screen.getByRole("alert");
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    rerender(banner({ failure: AUTH, n: 1, bannerClosed: false }, { busy: true }));
    expect(screen.getByRole("alert")).toBe(first);
    expect((screen.getByRole("button", { name: "Check again" }) as HTMLButtonElement).disabled).toBe(true);
    rerender(banner({ failure: AUTH, n: 2, bannerClosed: false }));
    expect(screen.getByRole("alert")).not.toBe(first);
    rerender(banner(null));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a one-off failure, or a closed banner, shows no banner", () => {
    const { rerender } = render(banner({ failure: CRASH, n: 1, bannerClosed: false }));
    expect(screen.queryByRole("alert")).toBeNull();
    rerender(banner({ failure: AUTH, n: 1, bannerClosed: true }));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("LiveMark with a failure", () => {
  const mark = (failure: AgentFailure | null, busy = false, on: { onRetry?: () => void; onDismiss?: () => void } = {}) => (
    <LiveMark setup={null} busy={busy} appUrl="http://localhost:5173" failure={failure ? { failure, busy, onRetry: on.onRetry ?? (() => {}), onDismiss: on.onDismiss ?? (() => {}) } : undefined} />
  );

  it("is in the failed state, named in words, and its popover gives the failure, the fix, Retry and Dismiss", () => {
    const onRetry = vi.fn();
    const onDismiss = vi.fn();
    render(mark(AUTH, false, { onRetry, onDismiss }));
    const status = screen.getByTestId("agent-status");
    expect(status.getAttribute("data-state")).toBe("error");
    expect(status.getAttribute("aria-label")).toBe(failureLabel(AUTH));
    expect(screen.getByTestId("inspa-home").querySelector(".ip-live")?.getAttribute("data-state")).toBe("error");
    const pop = screen.getByTestId("live-mark-pop");
    expect(pop.textContent).toContain(AUTH.title);
    expect(pop.textContent).toContain(AUTH.fix);
    fireEvent.click(screen.getByTestId("agent-failure-pop-retry"));
    expect(onRetry).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("agent-failure-dismiss"));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("a one-off failure fails the mark too, with the adapter's message", () => {
    render(mark(CRASH));
    expect(screen.getByTestId("agent-status").getAttribute("data-state")).toBe("error");
    expect(screen.getByTestId("live-mark-pop").textContent).toContain("exited with code 1");
  });

  it("steps while a retry runs, and is back to normal without a failure", () => {
    const { rerender } = render(mark(AUTH, true));
    expect(screen.getByTestId("agent-status").getAttribute("data-state")).toBe("busy");
    expect(screen.queryByTestId("agent-failure-dismiss")).toBeNull();
    rerender(mark(null));
    expect(screen.getByTestId("agent-status").getAttribute("data-state")).toBe("unknown");
  });
});

describe("retryLabel (#1453)", () => {
  it("says Check again for a signed-out agent and Retry for anything else", () => {
    expect(retryLabel(AUTH)).toBe("Check again");
    expect(retryLabel(CRASH)).toBe("Retry");
  });
});
