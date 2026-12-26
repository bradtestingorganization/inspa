// The launcher's Install step (#1476): one readable line while it runs, the raw output only behind Details,
// a plain reason with Retry and Copy after a failure, cancelled when the step is left, skipped when not needed.
import { StrictMode } from "react";
import { cleanup, fireEvent, render, screen as page, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LauncherApiError, type LauncherApi } from "../../api.js";
import { Launcher } from "../../Launcher.js";
import { withHome } from "../../test-home.js";
import { steps } from "../index.js";
import type { LauncherStepProps } from "../index.js";
import { detailsText, InstallProgress, step, type InstallView } from "./index.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const PATH = "/work/shop";
const RAW = "npm http fetch GET 200 https://registry.npmjs.org/is-odd 12ms";
const view = (over: Partial<InstallView>): InstallView => ({
  status: "running",
  manager: "npm",
  phase: "preparing",
  text: "Getting ready",
  logStart: 0,
  logLength: 0,
  log: [],
  ...over,
});
const OFFLINE = {
  kind: "offline",
  what: "The packages could not be downloaded: this computer could not reach the package registry (registry.npmjs.org).",
  fix: "Check the internet connection (and any VPN or proxy), then try again.",
};

/** A launcher server whose install answers are scripted: each status call takes the next view; the last one stays. */
function fakeServer(script: { needed?: boolean; start?: InstallView[]; status?: InstallView[] }) {
  const calls: string[] = [];
  const starts = [...(script.start ?? [view({})])];
  const statuses = [...(script.status ?? [])];
  const api: LauncherApi = {
    get: vi.fn(async (path: string) => {
      calls.push(`GET ${path}`);
      return (statuses.length > 1 ? statuses.shift() : statuses[0]) as never;
    }),
    post: vi.fn(async (path: string, body?: unknown) => {
      calls.push(`POST ${path} ${JSON.stringify(body)}`);
      if (path.endsWith("/check")) return { needed: script.needed ?? true } as never;
      if (path.endsWith("/start")) return (starts.length > 1 ? starts.shift() : starts[0]) as never;
      return view({ status: "cancelled" }) as never;
    }),
    open: vi.fn(async () => ({ editorUrl: "http://127.0.0.1:4600/" })),
  };
  return { api, calls, count: (start: string) => calls.filter((c) => c.startsWith(start)).length };
}

// The poll is fast here so a test does not wait on the real interval.
const fast = { ...step, Component: (props: LauncherStepProps) => <InstallProgress {...props} pollMs={5} /> };

function start(server: ReturnType<typeof fakeServer>, navigate = vi.fn()) {
  render(
    <StrictMode>
      <Launcher steps={[fast]} api={withHome(server.api)} navigate={navigate} pickFolder={async () => PATH} />
    </StrictMode>,
  );
  fireEvent.click(page.getByRole("button", { name: "Open a project" }));
  return navigate;
}

describe("launcher install step", () => {
  it("is found in steps/ and runs early", () => {
    expect(steps.some((s) => s.id === "install")).toBe(true);
    expect(step.title).toBe("Installing what this project needs");
  });

  it("is skipped without being drawn when the packages are already installed", async () => {
    const server = fakeServer({ needed: false });
    const navigate = start(server);
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("http://127.0.0.1:4600/"));
    expect(server.count("POST /api/launcher/install/check")).toBe(1);
    expect(server.count("POST /api/launcher/install/start")).toBe(0);
    expect(page.queryByTestId("install-step")).toBeNull();
  });

  it("shows the current step in plain words, keeps the raw output behind Details, and moves on when done", async () => {
    const server = fakeServer({
      status: [
        view({ phase: "downloading", text: "Getting 412 packages", done: 128, total: 412, logStart: 0, logLength: 1, log: [RAW] }),
        view({ phase: "downloading", text: "Getting 412 packages", done: 300, total: 412, logStart: 1, logLength: 2, log: ["second line"] }),
      ],
    });
    const navigate = start(server);
    await page.findByText("Installing what this project needs");
    await waitFor(() => expect(page.getByTestId("install-now").textContent).toBe("Getting 412 packages"));
    const bar = await waitFor(() => {
      const el = page.getByRole("progressbar", { name: "Packages" });
      expect(el.getAttribute("aria-valuenow")).toBe("300");
      return el;
    });
    expect(bar.getAttribute("aria-valuemax")).toBe("412");
    expect(bar.getAttribute("aria-valuetext")).toBe("300 of 412 packages");
    expect(page.getByTestId("install-count").textContent).toBe("300 of 412");
    // Strict mode mounts twice; one install is started, and none is cancelled.
    expect(server.count("POST /api/launcher/install/start")).toBe(1);
    expect(server.count("POST /api/launcher/install/cancel")).toBe(0);
    expect(server.calls).toContain(`POST /api/launcher/install/start ${JSON.stringify({ path: PATH })}`);
    // Only new lines are asked for.
    expect(server.calls).toContain(`GET /api/launcher/install/status?path=${encodeURIComponent(PATH)}&since=1`);

    // No raw output on screen until Details is opened.
    expect(document.body.textContent).not.toContain("npm http");
    const details = page.getByRole("button", { name: "Details" });
    expect(details.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(details);
    expect(details.getAttribute("aria-expanded")).toBe("true");
    const log = page.getByRole("log", { name: "Install details" });
    expect(log.id).toBe(details.getAttribute("aria-controls"));
    expect(log.textContent).toBe(`${RAW}\nsecond line`);
    fireEvent.click(details);
    expect(page.queryByRole("log")).toBeNull();

    expect(navigate).not.toHaveBeenCalled();
    (server.api.get as ReturnType<typeof vi.fn>).mockImplementation(async () =>
      view({ status: "done", phase: "done", text: "Done in 3 s", logStart: 2, logLength: 2 }),
    );
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("http://127.0.0.1:4600/"));
    expect(server.count("POST /api/launcher/install/cancel")).toBe(0);
  });

  it("says what is fetched and where it goes when the package manager is missing", async () => {
    const note =
      "pnpm is the tool this project installs its packages with, and it is not on this computer yet. Inspa is downloading it into its own folder (/Users/dana/.config/inspa/tools). Nothing else on this computer is changed.";
    start(fakeServer({ start: [view({ manager: "pnpm", text: "Getting pnpm", note })], status: [view({ manager: "pnpm", text: "Getting pnpm", note })] }));
    await waitFor(() => expect(page.getByTestId("install-now").textContent).toBe("Getting pnpm"));
    expect(page.getByTestId("install-note").textContent).toBe(note);
    expect(page.queryByRole("progressbar")).toBeNull(); // no count to show
  });

  it("a failure shows the cause and the fix, Copy details hands an engineer everything, and Retry starts again", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    const log = ["npm error code ENOTFOUND", "npm error network request to https://registry.npmjs.org/is-odd failed"];
    const failed = view({ status: "failed", phase: "failed", text: OFFLINE.what, failure: OFFLINE, logStart: 0, logLength: 2, log });
    const server = fakeServer({ start: [failed, view({})], status: [view({ phase: "resolving", text: "Working out which packages are needed" })] });
    const navigate = start(server);
    const alert = await page.findByRole("alert");
    expect(alert.textContent).toContain(OFFLINE.what);
    expect(alert.textContent).toContain(OFFLINE.fix);
    expect(alert.textContent).not.toContain("ENOTFOUND");
    expect(page.queryByRole("button", { name: "Fix with AI" })).toBeNull(); // no AI brings the internet back
    const retry = page.getByRole("button", { name: "Retry" });
    await waitFor(() => expect(document.activeElement).toBe(retry));
    expect(navigate).not.toHaveBeenCalled();
    expect(page.queryByTestId("install-now")).toBeNull(); // a failure is still: nothing spins

    fireEvent.click(page.getByRole("button", { name: "Copy details" }));
    await page.findByText("Copied.");
    const copied = (writeText.mock.calls[0] as unknown as [string])[0];
    expect(copied).toBe(detailsText(PATH, { manager: "npm", failure: OFFLINE }, log));
    for (const part of [PATH, "Package manager: npm", OFFLINE.what, OFFLINE.fix, "Kind: offline", ...log]) expect(copied).toContain(part);

    // Details is there after a failure too.
    fireEvent.click(page.getByRole("button", { name: "Details" }));
    expect(page.getByRole("log").textContent).toBe(log.join("\n"));

    fireEvent.click(retry);
    await waitFor(() => expect(page.getByTestId("install-now").textContent).toBe("Working out which packages are needed"));
    expect(server.count("POST /api/launcher/install/start")).toBe(2);
    expect(page.queryByRole("alert")).toBeNull();
    expect(page.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(page.getByRole("log").textContent).not.toContain("ENOTFOUND"); // the new attempt's output
  });

  it("Fix with AI asks for the AI's way, shows what it found, and moves on when it worked", async () => {
    const failure = { kind: "unknown", what: "pnpm stopped with exit code 1.", fix: "Show the details to a developer on the team." };
    const note = "This project needs a newer pnpm.";
    const server = fakeServer({
      start: [view({ status: "failed", phase: "failed", text: failure.what, failure })],
      status: [view({ text: "Getting pnpm", note }), view({ status: "done", phase: "done", text: "Done in 3 s", note })],
    });
    const { post } = server.api;
    server.api.post = (async (path: string, body?: unknown) => {
      const said = await post(path, body);
      return path.endsWith("/install/fix") ? view({ text: "Working out what went wrong" }) : said;
    }) as LauncherApi["post"];
    const navigate = start(server);
    const fix = await page.findByRole("button", { name: "Fix with AI" });
    await waitFor(() => expect(document.activeElement).toBe(fix));
    fireEvent.click(fix);
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("http://127.0.0.1:4600/"));
    expect(server.count("POST /api/launcher/install/fix")).toBe(1);
    expect(server.count("POST /api/launcher/install/start")).toBe(1);
  });

  it("Cancel stops the install on the server and returns to the home", async () => {
    const server = fakeServer({ status: [view({ phase: "resolving", text: "Working out which packages are needed" })] });
    const navigate = start(server);
    await waitFor(() => expect(page.getByTestId("install-now").textContent).toBe("Working out which packages are needed"));
    fireEvent.click(page.getByRole("button", { name: "Cancel" }));
    expect(page.queryByTestId("install-step")).toBeNull();
    expect(page.getByRole("button", { name: "Open a project" })).toBeTruthy();
    await waitFor(() => expect(server.calls).toContain(`POST /api/launcher/install/cancel ${JSON.stringify({ path: PATH })}`));
    const polls = server.count("GET ");
    await new Promise((r) => setTimeout(r, 30));
    expect(server.count("GET ")).toBe(polls); // and it stops asking
    expect(navigate).not.toHaveBeenCalled();
  });

  it("says so when the launcher itself stops answering, and Retry is still there", async () => {
    const server = fakeServer({});
    (server.api.get as ReturnType<typeof vi.fn>).mockImplementation(async () =>
      Promise.reject(new LauncherApiError(0, "Inspa isn't answering. Quit Inspa and start it again.")),
    );
    start(server);
    expect((await page.findByRole("alert")).textContent).toContain("Inspa isn't answering");
    expect(page.getByRole("button", { name: "Retry" })).toBeTruthy();
  });
});

describe("the install's toolchain (#1469)", () => {
  it("is in the details for an engineer", () => {
    const text = detailsText(
      "/p",
      { manager: "npm", failure: undefined, toolchain: { node: "24.22.2", nodeSource: "inspa", manager: "npm", managerVersion: "11.19.1", note: "A note." } },
      [],
    );
    expect(text).toContain("Ran with: Node.js 24.22.2 (comes with Inspa) · npm 11.19.1");
    expect(text).toContain("A note.");
  });
});
