// The launcher's git step (#1473): skipped on a ready machine; otherwise the problem in a sentence with its one fix:
// Install for Apple's developer tools (then it checks by itself), a link for a missing or old git, two fields for a
// name and email, saved for this project unless the designer chooses the whole computer.
import { act, cleanup, fireEvent, render, screen as page, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LauncherApiError, type LauncherApi } from "../api.js";
import { useLauncher } from "../context.js";
import { Launcher } from "../Launcher.js";
import type { LauncherScreen } from "../screens/index.js";
import { steps } from "./index.js";
import { APPLE_TOOLS, CHECK, GitStep, IDENTITY, step, type GitCheck } from "./git.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const PATH = "/work/shop";
const OK: GitCheck = { ok: true, platform: "mac", git: { state: "ok", version: "2.39.5", minVersion: "2.23" }, identity: { state: "ok", name: "Dana", email: "dana@example.com", inRepo: true }, problem: null };
const problem = (code: string, action: NonNullable<GitCheck["problem"]>["action"], title: string, over: Partial<GitCheck> = {}): GitCheck => ({
  ...OK,
  ok: false,
  git: { ...OK.git, state: code === "identity" ? "ok" : (code as GitCheck["git"]["state"]) },
  problem: { code, title, message: `Why ${code} matters.`, action, blocking: code !== "identity" },
  ...over,
});
const APPLE = problem("apple-tools", { kind: "apple-install", label: "Install" }, "Inspa needs Apple's developer tools (about 1 GB)");
const MISSING = problem("missing", { kind: "link", label: "Get the Git for Windows installer", url: "https://git-scm.com/download/win" }, "Inspa needs git, and it isn't on this computer");
// Git works, so the project can open: the name and email are offered, never required.
const IDENT = problem("identity", { kind: "identity" }, "Git needs your name and email", { ok: true, identity: { state: "missing", name: "Dana Lee", email: null, inRepo: true } });

/** A launcher server whose check answers are scripted: each call takes the next one; the last one stays. */
function fakeServer(checks: GitCheck[], on: { identity?: () => GitCheck; apple?: () => { started: boolean; message: string } } = {}) {
  const answers = [...checks];
  const calls: string[] = [];
  const api: LauncherApi = {
    get: vi.fn(),
    post: vi.fn(async (path: string, body?: unknown) => {
      calls.push(`${path} ${JSON.stringify(body ?? null)}`);
      if (path === CHECK) return (answers.length > 1 ? answers.shift() : answers[0]) as never;
      if (path === IDENTITY) return (on.identity?.() ?? OK) as never;
      if (path === APPLE_TOOLS) return (on.apple?.() ?? { started: true, message: "Apple's installer is open. Follow it." }) as never;
      throw new LauncherApiError(404, "not found");
    }),
    open: vi.fn(async () => ({ editorUrl: "http://127.0.0.1:4600/" })),
  };
  return { api, calls, count: (path: string) => calls.filter((c) => c.startsWith(path)).length };
}

function Opener() {
  const { open } = useLauncher();
  return (
    <button type="button" onClick={() => open(PATH)}>
      Open shop
    </button>
  );
}
const opener: LauncherScreen = { id: "opener", Component: Opener };

function openWith(server: ReturnType<typeof fakeServer>, pollMs?: number) {
  const navigate = vi.fn();
  const used = pollMs === undefined ? step : { ...step, Component: (p: { path: string; onDone(): void }) => <GitStep {...p} pollMs={pollMs} /> };
  render(<Launcher screens={[opener]} steps={[used]} api={server.api} navigate={navigate} pickFolder={null} />);
  fireEvent.click(page.getByRole("button", { name: "Open shop" }));
  return navigate;
}

describe("the git step", () => {
  it("is in steps/, and runs before the install step", () => {
    expect(steps.some((s) => s.id === "git")).toBe(true);
    expect(step.order).toBeLessThan(10);
  });

  it("is skipped entirely on a machine that is ready", async () => {
    const server = fakeServer([OK]);
    const navigate = openWith(server);
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("http://127.0.0.1:4600/"));
    expect(server.calls).toEqual([`${CHECK} {"path":"${PATH}"}`]);
    expect(page.queryByTestId("launcher-git")).toBeNull();
  });

  it("is skipped when the launcher cannot answer: opening the project says what is wrong", async () => {
    const server = fakeServer([OK]);
    (server.api.post as ReturnType<typeof vi.fn>).mockRejectedValue(new LauncherApiError(0, "Inspa isn't answering."));
    const navigate = openWith(server);
    await waitFor(() => expect(navigate).toHaveBeenCalled());
  });

  it("offers Install for Apple's developer tools, then checks by itself until git is there", async () => {
    const server = fakeServer([APPLE, APPLE, APPLE, OK]);
    const navigate = openWith(server, 20);
    expect(await page.findByRole("heading", { name: "Inspa needs Apple's developer tools (about 1 GB)" })).toBeTruthy();
    expect(server.count(APPLE_TOOLS)).toBe(0); // nothing is installed before the press
    fireEvent.click(page.getByRole("button", { name: "Install" }));
    expect((await page.findByRole("status")).textContent).toContain("Apple's installer is open");
    expect(page.getByRole("button", { name: "I've finished installing" })).toBeTruthy();
    expect(server.count(APPLE_TOOLS)).toBe(1);
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("http://127.0.0.1:4600/"));
  });

  it("checks at once when the designer says the installer has finished, and says so when it has not", async () => {
    const server = fakeServer([APPLE, APPLE, OK]);
    const navigate = openWith(server, 60_000);
    fireEvent.click(await page.findByRole("button", { name: "Install" }));
    fireEvent.click(await page.findByRole("button", { name: "I've finished installing" }));
    await waitFor(() => expect(page.getByRole("status").textContent).toContain("aren't there yet"));
    expect(navigate).not.toHaveBeenCalled();
    fireEvent.click(page.getByRole("button", { name: "I've finished installing" }));
    await waitFor(() => expect(navigate).toHaveBeenCalled());
  });

  it("shows what Apple's installer said when it would not start", async () => {
    const server = fakeServer([APPLE], {
      apple: () => {
        throw new LauncherApiError(500, "Apple's installer didn't start. Restart your Mac and try again.");
      },
    });
    openWith(server);
    fireEvent.click(await page.findByRole("button", { name: "Install" }));
    expect((await page.findByRole("alert")).textContent).toContain("didn't start");
    expect(page.getByRole("button", { name: "Install" })).toBeTruthy();
  });

  it("links the installer when git is missing, and moves on after Check again finds it", async () => {
    const server = fakeServer([MISSING, MISSING, OK]);
    const navigate = openWith(server);
    expect(await page.findByRole("heading", { name: "Inspa needs git, and it isn't on this computer" })).toBeTruthy();
    const link = page.getByRole("link", { name: "Get the Git for Windows installer" });
    expect(link.getAttribute("href")).toBe("https://git-scm.com/download/win");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(page.queryByRole("button", { name: "Install" })).toBeNull();
    fireEvent.click(page.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(page.getByRole("status").textContent).toContain("Checked again"));
    fireEvent.click(page.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(navigate).toHaveBeenCalled());
  });

  it("does not stop a project at the door for a missing name and email", async () => {
    const server = fakeServer([IDENT]);
    const navigate = openWith(server);
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("http://127.0.0.1:4600/"));
    expect(page.queryByTestId("launcher-git")).toBeNull();
    expect(server.count(IDENTITY)).toBe(0);
  });

  it("after git is fixed, offers the name and email with a way past them", async () => {
    const server = fakeServer([MISSING, IDENT]);
    const navigate = openWith(server);
    fireEvent.click(await page.findByRole("button", { name: "Check again" }));
    await page.findByLabelText("Your name");
    expect(navigate).not.toHaveBeenCalled();
    fireEvent.click(page.getByRole("button", { name: "Not now" }));
    await waitFor(() => expect(navigate).toHaveBeenCalled());
    expect(server.count(IDENTITY)).toBe(0);
  });

  it("keeps the name git already has, and saves for this project by default", async () => {
    const server = fakeServer([MISSING, IDENT]);
    const navigate = openWith(server);
    fireEvent.click(await page.findByRole("button", { name: "Check again" }));
    const name = (await page.findByLabelText("Your name")) as HTMLInputElement;
    const email = page.getByLabelText("Your email") as HTMLInputElement;
    await waitFor(() => expect(name.value).toBe("Dana Lee"));
    // An empty email is not sent: focus goes to the field.
    fireEvent.click(page.getByRole("button", { name: "Save for this project" }));
    expect(document.activeElement).toBe(email);
    expect(server.count(IDENTITY)).toBe(0);
    fireEvent.change(email, { target: { value: "dana@example.com" } });
    fireEvent.submit(email.closest("form")!);
    await waitFor(() => expect(navigate).toHaveBeenCalled());
    expect(server.calls).toContain(`${IDENTITY} ${JSON.stringify({ path: PATH, name: "Dana Lee", email: "dana@example.com", scope: "project" })}`);
  });

  it("saves for the whole computer only from the button that says so, and shows a refusal by the field", async () => {
    let refuse = true;
    const server = fakeServer([MISSING, IDENT], {
      identity: () => {
        if (refuse) throw new LauncherApiError(400, "That doesn't look like an email address. It should look like you@example.com.");
        return OK;
      },
    });
    const navigate = openWith(server);
    fireEvent.click(await page.findByRole("button", { name: "Check again" }));
    const email = (await page.findByLabelText("Your email")) as HTMLInputElement;
    fireEvent.change(email, { target: { value: "dana@" } });
    fireEvent.click(page.getByRole("button", { name: "Use for every project on this computer" }));
    expect((await page.findByRole("alert")).textContent).toContain("doesn't look like an email");
    expect(email.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(email);
    refuse = false;
    fireEvent.change(email, { target: { value: "dana@example.com" } });
    fireEvent.click(page.getByRole("button", { name: "Use for every project on this computer" }));
    await waitFor(() => expect(navigate).toHaveBeenCalled());
    expect(server.calls.filter((c) => c.startsWith(IDENTITY)).every((c) => c.includes('"scope":"computer"'))).toBe(true);
  });

  it("goes from git to the name and email in one step, with focus on the new heading", async () => {
    const server = fakeServer([MISSING, IDENT]);
    openWith(server);
    fireEvent.click(await page.findByRole("button", { name: "Check again" }));
    const heading = await page.findByRole("heading", { name: "Git needs your name and email" });
    await waitFor(() => expect(document.activeElement === heading || document.activeElement === page.getByLabelText("Your name")).toBe(true));
    await act(async () => {});
  });
});
