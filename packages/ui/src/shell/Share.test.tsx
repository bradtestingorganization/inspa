/** Share and "you" (Ink v8): signed out says how to sign in; signed in names the account and its workspaces. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InspaApi, SessionCard } from "../api.js";
import { initials, isPullUrl, openCommand, ShareMenu } from "./Share.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ShareMenu", () => {
  it("initials", () => {
    expect(initials("Sam Lee")).toBe("SL");
    expect(initials("", "sam@example.com")).toBe("SA");
    expect(initials(null)).toBe("");
  });

  it("signed out: the sign-in command", async () => {
    await act(async () => {
      render(<ShareMenu api={{ getCloud: async () => ({ signedIn: false }) } as unknown as InspaApi} />);
    });
    fireEvent.click(screen.getByTestId("share-menu"));
    expect(screen.getByTestId("share-pop").textContent).toContain("Sign in to Inspa Cloud once on this computer");
    expect(screen.getByTestId("you-avatar").textContent).toBe("");
  });

  it("signed in: the account, and each workspace to open or copy", async () => {
    await act(async () => {
      render(
        <ShareMenu
          api={{ getCloud: async () => ({ signedIn: true, cloud: "https://cloud.example", user: { name: "Sam Lee", email: null }, workspaces: [{ slug: "acme", name: "Acme", role: "editor" }] }) } as unknown as InspaApi}
        />,
      );
    });
    expect(screen.getByTestId("you-avatar").textContent).toBe("SL");
    fireEvent.click(screen.getByTestId("share-menu"));
    expect(screen.getByRole("link", { name: /Acme/ }).getAttribute("href")).toBe("https://cloud.example/w/acme");
  });

  // https://inspa.app/docs/no-project-hosting.html: next to Cloud sharing, the session's pull request, to open on the reviewer's computer.
  const PR = "https://github.com/acme/shop/pull/12";
  const card = (over: Partial<SessionCard>) => ({ id: "s1", name: "Pricing", steps: 2, cur: 2, updatedAt: "2026-11-23T00:00:00Z", current: true, changes: 2, screens: [], starred: [], status: "in-review", label: "In review", changedSinceHandoff: false, changesSinceHandoff: 0, ...over }) as SessionCard;
  const signedIn = async () => ({ signedIn: true, cloud: "https://cloud.example", user: { name: "Sam Lee", email: null }, workspaces: [{ slug: "acme", name: "Acme", role: "editor" }] });

  it("with the session's pull request: copy its link, open it on GitHub, copy npx inspa open, beside the Cloud workspace", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    const api = { getCloud: signedIn, sessionCards: async () => [card({ current: false, id: "old", pr: { number: 3, url: "https://github.com/acme/shop/pull/3" } }), card({ pr: { number: 12, url: PR } })] };
    await act(async () => {
      render(<ShareMenu api={api as unknown as InspaApi} />);
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId("share-menu"));
    });
    expect(screen.getByRole("link", { name: /Acme/ }).getAttribute("href")).toBe("https://cloud.example/w/acme");
    expect(screen.getByTestId("share-open-pr").getAttribute("href")).toBe(PR);
    fireEvent.click(screen.getByTestId("share-copy-pr"));
    expect(writeText).toHaveBeenLastCalledWith(PR);
    fireEvent.click(screen.getByTestId("share-copy-open"));
    expect(writeText).toHaveBeenLastCalledWith(`npx inspa open ${PR}`);
  });

  it("no pull request, or one that is not a GitHub pull request address: no pull request items", async () => {
    for (const pr of [undefined, { number: 12, url: "javascript:alert(1)" }]) {
      await act(async () => {
        render(<ShareMenu api={{ getCloud: signedIn, sessionCards: async () => [card(pr ? { pr } : {})] } as unknown as InspaApi} />);
      });
      await act(async () => {
        fireEvent.click(screen.getByTestId("share-menu"));
      });
      expect(screen.queryByTestId("share-pr")).toBeNull();
      cleanup();
    }
    expect(isPullUrl(PR)).toBe(true);
    expect(isPullUrl("https://evil.example/acme/shop/pull/1")).toBe(false);
    expect(openCommand(PR)).toBe(`npx inspa open ${PR}`);
  });
});
