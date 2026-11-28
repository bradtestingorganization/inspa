/** Send to engineers (the HTML/CSS workflow docs page): shown only in an HTML/CSS project; sends the title, notes, repository and mode. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InspaApi } from "../api.js";
import { SendToEngineers } from "./SendToEngineers.js";

afterEach(cleanup);

describe("SendToEngineers", () => {
  it("is not there in a React project", async () => {
    const api = { getStaticHandoff: vi.fn(async () => ({ static: false })), sendStaticHandoff: vi.fn() } as unknown as InspaApi;
    await act(async () => {
      render(<SendToEngineers api={api} />);
    });
    expect(screen.queryByTestId("send-to-engineers")).toBeNull();
  });

  it("sends the hand-off to the saved repository as a draft PR, and links what it opened", async () => {
    const sendStaticHandoff = vi.fn(async () => ({ rel: "handoffs/2026-11-23-pricing", pushed: true, commit: "a".repeat(40), url: "https://github.com/acme/web/pull/3" }));
    const api = { getStaticHandoff: vi.fn(async () => ({ static: true, engineersRepo: "acme/web", mode: "issue", pages: ["index.html"] })), sendStaticHandoff } as unknown as InspaApi;
    await act(async () => {
      render(<SendToEngineers api={api} />);
    });
    expect((screen.getByLabelText("Engineers' repository") as HTMLInputElement).value).toBe("acme/web");
    fireEvent.change(screen.getByLabelText("Hand-off title"), { target: { value: "Pricing" } });
    fireEvent.change(screen.getByLabelText("Notes for the engineers"), { target: { value: "Three tiers" } });
    fireEvent.click(screen.getByRole("button", { name: "Draft PR" }));
    expect(screen.getByRole("button", { name: "Draft PR" }).getAttribute("aria-pressed")).toBe("true");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
    });
    expect(sendStaticHandoff).toHaveBeenCalledWith({ title: "Pricing", notes: "Three tiers", mode: "draft-pr", to: "acme/web" });
    expect(screen.getByRole("link", { name: "Open it on GitHub" }).getAttribute("href")).toBe("https://github.com/acme/web/pull/3");
  });

  it("without a repository, only writes the hand-off", async () => {
    const sendStaticHandoff = vi.fn(async () => ({ rel: "handoffs/x", pushed: false }));
    const api = { getStaticHandoff: vi.fn(async () => ({ static: true })), sendStaticHandoff } as unknown as InspaApi;
    await act(async () => {
      render(<SendToEngineers api={api} />);
    });
    fireEvent.change(screen.getByLabelText("Hand-off title"), { target: { value: "Hero" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Write the hand-off only" }));
    });
    expect(sendStaticHandoff).toHaveBeenCalledWith({ title: "Hero", notes: "", mode: "issue", noSend: true });
  });
});
