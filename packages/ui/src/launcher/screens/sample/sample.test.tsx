// Try it on a sample app (ON-5, #1393): the row is there only when the launcher has a sample, one click makes the
// person's own copy and opens it through the shell (set-up steps, then the editor), and a copy that fails says so.
import { cleanup, fireEvent, render, screen as page, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LauncherApiError, type LauncherApi } from "../../api.js";
import { Launcher } from "../../Launcher.js";
import { screens } from "../index.js";
import { SAMPLE_ROUTE, sampleOf, screen } from "./index.js";

afterEach(cleanup);

function fakeApi(opts: { get?: () => Promise<unknown>; post?: () => Promise<unknown> } = {}) {
  const api: LauncherApi = {
    get: vi.fn(opts.get ?? (async () => ({ sample: { name: "Ledgerly" } }))) as LauncherApi["get"],
    post: vi.fn(opts.post ?? (async () => ({ path: "/home/you/Inspa/ledgerly", name: "Ledgerly" }))) as LauncherApi["post"],
    open: vi.fn(async () => ({ editorUrl: "http://127.0.0.1:4555/" })),
  };
  return api;
}

describe("try it on a sample app", () => {
  it("is found in screens/ and sits right after Open a project", () => {
    const ids = screens.map((s) => s.id);
    expect(ids).toContain("sample");
    expect(ids.indexOf("sample")).toBe(ids.indexOf("open-folder") + 1);
  });

  it("reads only a named sample from the answer", () => {
    expect(sampleOf({ sample: { name: "Ledgerly", path: "/x" } })).toEqual({
      name: "Ledgerly",
    });
    expect(sampleOf({ sample: null })).toBeNull();
    expect(sampleOf({ sample: { name: "  " } })).toBeNull();
    expect(sampleOf(null)).toBeNull();
  });

  it("draws nothing when the launcher has no sample route", async () => {
    const api = fakeApi({
      get: async () => Promise.reject(new LauncherApiError(404, "Not found")),
    });
    const { container } = render(<Launcher screens={[screen]} steps={[]} api={api} pickFolder={null} />);
    await waitFor(() => expect(api.get).toHaveBeenCalledWith(SAMPLE_ROUTE));
    expect(container.querySelector('[data-screen="sample"]')!.childElementCount).toBe(0);
  });

  it("draws nothing when no sample is shipped", async () => {
    const api = fakeApi({ get: async () => ({ sample: null }) });
    const { container } = render(<Launcher screens={[screen]} steps={[]} api={api} pickFolder={null} />);
    await waitFor(() => expect(api.get).toHaveBeenCalled());
    await Promise.resolve();
    expect(container.querySelector('[data-screen="sample"]')!.childElementCount).toBe(0);
  });

  it("one click makes the copy and opens it, then goes to the editor", async () => {
    const api = fakeApi();
    const navigate = vi.fn();
    render(<Launcher screens={[screen]} steps={[]} api={api} navigate={navigate} pickFolder={null} />);
    expect(await page.findByText("Try it on a sample app")).toBeTruthy();
    fireEvent.click(page.getByRole("button", { name: "Open Ledgerly" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(SAMPLE_ROUTE));
    await waitFor(() => expect(api.open).toHaveBeenCalledWith("/home/you/Inspa/ledgerly", undefined));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("http://127.0.0.1:4555/"));
  });

  it("says why when the copy can't be made, and the button works again", async () => {
    let fail = true;
    const api = fakeApi({
      post: async () => {
        if (fail) throw new LauncherApiError(507, "There isn't enough space on this computer for the sample app.");
        return { path: "/home/you/Inspa/ledgerly", name: "Ledgerly" };
      },
    });
    render(<Launcher screens={[screen]} steps={[]} api={api} navigate={vi.fn()} pickFolder={null} />);
    fireEvent.click(await page.findByRole("button", { name: "Open Ledgerly" }));
    expect((await page.findByRole("alert")).textContent).toBe("There isn't enough space on this computer for the sample app.");
    expect(api.open).not.toHaveBeenCalled();
    fail = false;
    fireEvent.click(page.getByRole("button", { name: "Open Ledgerly" }));
    await waitFor(() => expect(api.open).toHaveBeenCalledWith("/home/you/Inspa/ledgerly", undefined));
  });

  it("keeps focus on the button while the copy is made, and asks once", async () => {
    let finish: (v: unknown) => void = () => undefined;
    const api = fakeApi({ post: () => new Promise((ok) => (finish = ok)) });
    render(<Launcher screens={[screen]} steps={[]} api={api} navigate={vi.fn()} pickFolder={null} />);
    const button = await page.findByRole("button", { name: "Open Ledgerly" });
    button.focus();
    fireEvent.click(button);
    const busy = await page.findByRole("button", { name: "Getting Ledgerly ready…" });
    expect(busy.getAttribute("aria-disabled")).toBe("true");
    expect(busy.hasAttribute("disabled")).toBe(false);
    expect(document.activeElement).toBe(busy);
    fireEvent.click(busy);
    expect(api.post).toHaveBeenCalledTimes(1);
    finish({ path: "/home/you/Inspa/ledgerly", name: "Ledgerly" });
    await waitFor(() => expect(api.open).toHaveBeenCalledTimes(1));
  });

  it("an answer without a path is a failure in words, not an open of nothing", async () => {
    const api = fakeApi({ post: async () => ({}) });
    render(<Launcher screens={[screen]} steps={[]} api={api} pickFolder={null} />);
    fireEvent.click(await page.findByRole("button", { name: "Open Ledgerly" }));
    expect((await page.findByRole("alert")).textContent).toMatch(/couldn't be made ready/);
    expect(api.open).not.toHaveBeenCalled();
  });
});
