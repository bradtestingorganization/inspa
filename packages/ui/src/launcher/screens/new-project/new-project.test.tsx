/** Start from zero (Ink v8): describe it → POST /api/launcher/new → the project opens and the editor gets ?build=. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LauncherApi } from "../../api.js";
import { Launcher, withBuild } from "../../Launcher.js";
import { screen as newProject } from "./index.js";

afterEach(cleanup);

describe("Starting from zero", () => {
  it("withBuild puts the description on the editor's address", () => {
    expect(withBuild("http://127.0.0.1:4557/?view=canvas", "A habit tracker")).toBe("http://127.0.0.1:4557/?view=canvas&build=A+habit+tracker");
  });

  it("makes the project, opens it, and navigates to the editor with the description", async () => {
    const post = vi.fn(async () => ({ path: "/home/me/Inspa/habit-tracker", name: "Habit tracker", prompt: "A habit tracker" }));
    const open = vi.fn(async () => ({ editorUrl: "http://127.0.0.1:4557/" }));
    const navigate = vi.fn();
    const api = { get: vi.fn(), post, open } as unknown as LauncherApi;
    render(<Launcher screens={[newProject]} steps={[]} api={api} navigate={navigate} pickFolder={null} />);
    fireEvent.change(screen.getByLabelText("Describe what you are making"), { target: { value: "A habit tracker" } });
    // The starter kit (change list C2): the kit is the default; pick the app shell.
    expect(screen.getByRole("radio", { name: "Starter kit" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("radio", { name: "App shell" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Start" }));
    });
    await vi.waitFor(() => expect(navigate).toHaveBeenCalled());
    expect(post).toHaveBeenCalledWith("/api/launcher/new", { prompt: "A habit tracker", kit: "shell" });
    expect(open).toHaveBeenCalledWith("/home/me/Inspa/habit-tracker", undefined);
    expect(navigate).toHaveBeenCalledWith("http://127.0.0.1:4557/?build=A+habit+tracker");
  });

  it("a blank draft is a new named project with an empty canvas, saved in ~/Inspa/<name>, and opens with no prompt", async () => {
    window.history.pushState(null, "", "/?focus=new&draft=blank");
    try {
      const post = vi.fn(async () => ({ path: "/home/me/Inspa/Sketch", name: "Sketch", prompt: "" }));
      const open = vi.fn(async () => ({ editorUrl: "http://127.0.0.1:4557/" }));
      const navigate = vi.fn();
      const api = { get: vi.fn(), post, open } as unknown as LauncherApi;
      render(<Launcher screens={[newProject]} steps={[]} api={api} navigate={navigate} pickFolder={null} />);
      expect(screen.getByText("New draft")).toBeTruthy();
      fireEvent.change(screen.getByLabelText("Name this draft"), { target: { value: "Sketch" } });
      expect(screen.getByText(/saved in ~\/Inspa\/Sketch/)).toBeTruthy();
      expect(screen.getByRole("radio", { name: "Blank" }).getAttribute("aria-checked")).toBe("true");
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Start" }));
      });
      await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith("http://127.0.0.1:4557/"));
      expect(post).toHaveBeenCalledWith("/api/launcher/new", { name: "Sketch", kit: "blank" });
    } finally {
      window.history.pushState(null, "", "/");
    }
  });

  it("from a prompt (#1195): a draft saved like a blank one, drafts words only, and the editor starts the first drafts run", async () => {
    window.history.pushState(null, "", "/?focus=new&draft=prompt");
    try {
      const post = vi.fn(async () => ({
        path: "/home/me/Inspa/A habit tracker with a daily view",
        name: "A habit tracker with a daily view",
        prompt: "A habit tracker with a daily view",
      }));
      const open = vi.fn(async () => ({ editorUrl: "http://127.0.0.1:4557/" }));
      const navigate = vi.fn();
      const api = { get: vi.fn(), post, open } as unknown as LauncherApi;
      render(<Launcher screens={[newProject]} steps={[]} api={api} navigate={navigate} pickFolder={null} />);
      expect(screen.getByText("New draft from a prompt")).toBeTruthy();
      fireEvent.change(screen.getByLabelText("Describe the first screens"), { target: { value: "A habit tracker with a daily view" } });
      expect(screen.getByText(/saved in ~\/Inspa\/A habit tracker with a daily view/)).toBeTruthy();
      // No starter-kit picker and no route, repo or git words on the screen.
      expect(screen.queryByRole("radiogroup", { name: "Starter kit" })).toBeNull();
      const words = screen.getByTestId("launcher-new").textContent ?? "";
      expect(words).toMatch(/drafts/);
      expect(words).not.toMatch(/\b(route|routes|repo|repository|git|branch|commit|PR|pull|push|merge|React|Vite)\b/i);
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Start" }));
      });
      await vi.waitFor(() => expect(navigate).toHaveBeenCalled());
      expect(post).toHaveBeenCalledWith("/api/launcher/new", { prompt: "A habit tracker with a daily view", kit: "blank" });
      expect(navigate).toHaveBeenCalledWith("http://127.0.0.1:4557/?drafts=A+habit+tracker+with+a+daily+view");
    } finally {
      window.history.pushState(null, "", "/");
    }
  });

  it("starts an HTML/CSS project when that kit is picked (the HTML/CSS workflow docs page)", async () => {
    const post = vi.fn(async () => ({ path: "/home/me/Inspa/landing", name: "Landing", prompt: "A landing page", kind: "html" }));
    const open = vi.fn(async () => ({ editorUrl: "http://127.0.0.1:4557/" }));
    const api = { get: vi.fn(), post, open } as unknown as LauncherApi;
    render(<Launcher screens={[newProject]} steps={[]} api={api} navigate={vi.fn()} pickFolder={null} />);
    fireEvent.click(screen.getByRole("radio", { name: "HTML/CSS" }));
    expect(screen.getByText(/no build step, and your agent designs the first page/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Describe what you are making"), { target: { value: "A landing page" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Start" }));
    });
    await vi.waitFor(() => expect(open).toHaveBeenCalledWith("/home/me/Inspa/landing", undefined));
    expect(post).toHaveBeenCalledWith("/api/launcher/new", { prompt: "A landing page", kit: "html" });
  });
});
