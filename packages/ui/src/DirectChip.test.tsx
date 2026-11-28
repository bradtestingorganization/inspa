/** Agent only (#1493): the composer's quiet label for an element with no direct-write path. */
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseDirectSupport, type DirectSupport } from "./api.js";
import { AgentOnlyLabel, agentOnlyLine, useAgentOnly } from "./DirectChip.js";

afterEach(cleanup);

const SHARED: DirectSupport = { direct: false, reason: "shared", why: ".note styles other elements too, so changing its rule would change them as well." };
const INLINE: DirectSupport = { direct: false, reason: "mismatch", why: "<strong> has inline styles, which win over its stylesheet rule." };

describe("parseDirectSupport", () => {
  it.each([
    [{ direct: true, via: "css-rule" }, { direct: true }],
    [{ direct: false, via: "css-rule", reason: "shared", why: " Shared. " }, { direct: false, reason: "shared", why: "Shared." }],
    [{ direct: null, via: "tailwind" }, { direct: null }],
    [{ direct: false }, { direct: null }], // no reason given: not a clear answer, so nothing is said
    [{ error: "no project root" }, { direct: null }],
    [null, { direct: null }],
  ])("%j", (body, want) => {
    expect(parseDirectSupport(body)).toEqual(want);
  });
});

describe("agentOnlyLine", () => {
  it("keeps the refusal's sentence and drops the clause the label already says", () => {
    expect(agentOnlyLine("The rule .card in src/Card.css nests other rules, so the agent will make this change.")).toBe("The rule .card in src/Card.css nests other rules.");
    expect(agentOnlyLine("<em> has no className,\n so there is no rule of its own to change.")).toBe("<em> has no className, so there is no rule of its own to change.");
    expect(agentOnlyLine("No rule")).toBe("No rule.");
  });
});

describe("useAgentOnly", () => {
  it("asks for the selected element, answers only for it, and asks again when the selection changes", async () => {
    const answers: Record<string, DirectSupport> = { "a.tsx:1:1": SHARED, "b.tsx:2:2": { direct: true }, "c.tsx:3:3": INLINE };
    const api = { getDirectSupport: vi.fn(async (src: string) => answers[src]!) };
    const { result, rerender } = renderHook(({ src }: { src: string | null }) => useAgentOnly(api, src), { initialProps: { src: "a.tsx:1:1" as string | null } });
    expect(result.current).toBeNull(); // not known yet: nothing is said
    await waitFor(() => expect(result.current).toEqual({ reason: "shared", why: SHARED.direct === false ? SHARED.why : "" }));

    rerender({ src: "b.tsx:2:2" });
    expect(result.current).toBeNull(); // the earlier element's answer is never shown for this one
    await act(async () => {});
    expect(result.current).toBeNull(); // direct: nothing to say

    rerender({ src: "c.tsx:3:3" });
    await waitFor(() => expect(result.current?.reason).toBe("mismatch"));
    rerender({ src: null });
    expect(result.current).toBeNull();
    expect(api.getDirectSupport.mock.calls.map((c) => c[0])).toEqual(["a.tsx:1:1", "b.tsx:2:2", "c.tsx:3:3"]);
  });

  it("asks again when an edit ends, and says nothing when the server can't answer or has no such route", async () => {
    let answer: DirectSupport = SHARED;
    const api = { getDirectSupport: vi.fn(async () => answer) };
    const { result, rerender } = renderHook(({ busy }: { busy: boolean }) => useAgentOnly(api, "a.tsx:1:1", busy), { initialProps: { busy: false } });
    await waitFor(() => expect(result.current).not.toBeNull());
    answer = { direct: true }; // the edit gave the element a class of its own
    rerender({ busy: true });
    expect(result.current).not.toBeNull(); // unchanged while the edit runs
    rerender({ busy: false });
    await waitFor(() => expect(result.current).toBeNull());
    expect(api.getDirectSupport).toHaveBeenCalledTimes(2);

    const failing = { getDirectSupport: vi.fn(async () => Promise.reject(new Error("offline"))) };
    const failed = renderHook(() => useAgentOnly(failing, "a.tsx:1:1"));
    await act(async () => {});
    expect(failed.result.current).toBeNull();
    expect(renderHook(() => useAgentOnly({}, "a.tsx:1:1")).result.current).toBeNull();
  });
});

describe("AgentOnlyLabel", () => {
  it("reads Agent only, and gives the reason in one line on keyboard focus", async () => {
    render(<AgentOnlyLabel why={SHARED.direct === false ? SHARED.why : ""} />);
    const label = screen.getByTestId("agent-only");
    expect(label.textContent).toBe("Agent only");
    expect(label.getAttribute("aria-label")).toContain(".note styles other elements too");
    expect(label.tabIndex).toBe(0);
    expect(screen.queryByText(/Changes to it go to your agent/)).toBeNull();
    act(() => label.focus());
    fireEvent.focus(label);
    const tip = await screen.findByText(/\.note styles other elements too.*Changes to it go to your agent\./);
    expect(tip.textContent).not.toContain("\n");
  });
});
