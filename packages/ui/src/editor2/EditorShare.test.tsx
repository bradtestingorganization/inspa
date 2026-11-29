// Share link (#586, FR-17; master doc › E15, E07 SH-16, Decisions › Sharing) in the new editor: the Share popover's
// Live / Snapshot / Private links, the one-time public notice, the published link with Copy, plain reasons with no git
// words, the screens a snapshot carries, and the host's mapping of /api/share/snapshot (shareHost.ts). Plus the
// composer's agent chip, "Manage agents", opening Settings on Connections.
import { Editor, createDocStore, createSessionStore, createViewStore, type EditorCommands, type Frame, type ShareSupport } from "@inspa/editor";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PAGES_OFF_NOTE, shareCommands } from "./shareHost.js";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const frame = (id: string, name: string, route: string, extra: Partial<Frame> = {}): Frame => ({
  id,
  name,
  route,
  x: 0,
  y: 0,
  w: 1280.4,
  h: 800,
  src: null,
  ...extra,
});
const FRAMES = [frame("a", "Invoices", "/invoices"), frame("b", "Empty", "/invoices?state=empty"), frame("d", "Idea", "", { draft: true })];
const GIT = /\b(PRs?|branch|commit|push|pull|merge)\b/i;

function mount(commands: EditorCommands = {}, opts: { selection?: string[]; shipCode?: boolean } = {}) {
  const session = createSessionStore({ project: "Ledgerly", app: { state: "running", url: "http://localhost:5173" }, prompt: true } as never);
  const doc = createDocStore({ frames: FRAMES, loaded: true });
  const view = createViewStore({ reducedMotion: true, shipCode: opts.shipCode ?? false });
  if (opts.selection) view.getState().selectMany(opts.selection);
  render(<Editor session={session} doc={doc} view={view} commands={commands} />);
  fireEvent.click(screen.getByTestId("editor-share"));
  return { view };
}

const SUPPORT: ShareSupport = { snapshot: true, noticeAccepted: false, notice: "A GitHub Pages site is public to anyone with the link." };

describe("Share link (FR-17)", () => {
  it("shows Live, Snapshot and Private links; Live and Private say why they are off", () => {
    mount({ publishSnapshot: vi.fn() });
    const links = screen.getByTestId("editor-share-links");
    expect(links.textContent).toContain("Live link");
    expect(links.textContent).toContain("Snapshot link");
    expect(links.textContent).toContain("GitHub Pages · free");
    expect(screen.getByTestId("editor-share-private").textContent).toContain("Cloud");
    expect(screen.getByTestId("editor-share-private").getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByTestId("editor-share-live").getAttribute("aria-disabled")).toBe("true");
    expect(screen.queryByText("Review link")).toBeNull();
    expect(screen.getByTestId("editor-share-pop").textContent).not.toMatch(GIT);
  });

  it("asks the public notice before the first snapshot, then publishes the app's screens and shows the link", async () => {
    const publishSnapshot = vi.fn(async () => ({ ok: true as const, url: "https://acme.github.io/ledgerly/s/abc/" }));
    const shareSupport = vi.fn(async () => SUPPORT);
    mount({ shareSupport, publishSnapshot });
    fireEvent.click(screen.getByTestId("editor-share-snapshot"));
    const notice = await screen.findByTestId("editor-share-notice");
    expect(notice.textContent).toContain("public to anyone with the link");
    expect(publishSnapshot).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("editor-share-notice-ok"));
    const link = (await screen.findByTestId("editor-share-link")) as HTMLInputElement;
    expect(link.value).toBe("https://acme.github.io/ledgerly/s/abc/");
    expect(publishSnapshot).toHaveBeenCalledWith({
      title: "Ledgerly",
      acceptNotice: true,
      frames: [
        { name: "Invoices", route: "/invoices", width: 1280, height: 800 },
        { name: "Empty", route: "/invoices", search: "?state=empty", width: 1280, height: 800 },
      ],
    });
  });

  it("publishes at once when the notice was accepted before, for the selected screen only, and Copy copies the link", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const publishSnapshot = vi.fn(async () => ({ ok: true as const, url: "https://x.github.io/r/s/1/" }));
    mount({ shareSupport: async () => ({ ...SUPPORT, noticeAccepted: true }), publishSnapshot }, { selection: ["a"] });
    fireEvent.click(screen.getByTestId("editor-share-snapshot"));
    await screen.findByTestId("editor-share-link");
    expect(screen.queryByTestId("editor-share-notice")).toBeNull();
    expect(publishSnapshot).toHaveBeenCalledWith({ title: "Invoices", frames: [{ name: "Invoices", route: "/invoices", width: 1280, height: 800 }] });
    fireEvent.click(screen.getByTestId("editor-share-link-copy"));
    await waitFor(() => expect(screen.getByTestId("editor-share-link-copy").textContent).toBe("Copied"));
    expect(writeText).toHaveBeenCalledWith("https://x.github.io/r/s/1/");
  });

  it("a draft alone can't be snapshotted; a reason with git words reads plain unless I ship code is on", async () => {
    mount({ publishSnapshot: vi.fn() }, { selection: ["d"] });
    expect(screen.getByTestId("editor-share-snapshot").getAttribute("aria-disabled")).toBe("true");
    cleanup();
    const failing = async () => ({ ok: false as const, message: "Couldn't push to inspa-pages: protected branch" });
    mount({ shareSupport: async () => ({ ...SUPPORT, noticeAccepted: true }), publishSnapshot: failing });
    fireEvent.click(screen.getByTestId("editor-share-snapshot"));
    expect((await screen.findByTestId("editor-share-error")).textContent).not.toMatch(GIT);
    cleanup();
    mount({ shareSupport: async () => ({ ...SUPPORT, noticeAccepted: true }), publishSnapshot: failing }, { shipCode: true });
    fireEvent.click(screen.getByTestId("editor-share-snapshot"));
    expect((await screen.findByTestId("editor-share-error")).textContent).toContain("protected branch");
  });

  it("where Pages can't serve the project, it says why and that Live and Private still work", async () => {
    const publishSnapshot = vi.fn();
    mount({ shareSupport: async () => ({ ...SUPPORT, snapshot: false, reason: "This project is private on GitHub Free." }), publishSnapshot });
    fireEvent.click(screen.getByTestId("editor-share-snapshot"));
    const err = await screen.findByTestId("editor-share-error");
    expect(err.textContent).toBe("This project is private on GitHub Free. Live and Private links still work.");
    expect(publishSnapshot).not.toHaveBeenCalled();
  });
});

describe("shareHost: /api/share/snapshot in the editor's words", () => {
  function fake(replies: { get?: unknown; post?: unknown }) {
    const calls: Array<{ method: string; body?: unknown }> = [];
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push({ method, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
      return new Response(JSON.stringify(method === "GET" ? replies.get : replies.post), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    return { cmds: shareCommands("", fetchImpl), calls };
  }

  it("maps support, the notice and a publish with Pages off (link to come, a plain note)", async () => {
    const { cmds, calls } = fake({
      get: {
        support: { ok: false, reason: "pages-off", message: "Pages is off.", canPublish: true },
        publicAcknowledged: false,
        publicNotice: "Public by URL.",
      },
      post: {
        ok: true,
        url: null,
        commit: "abc",
        branch: "inspa-pages",
        pagesSetup: { message: "Select the inspa-pages branch", steps: [], url: "https://o.github.io/r/s/1/" },
      },
    });
    expect(await cmds.shareSupport!()).toEqual({ snapshot: true, noticeAccepted: false, notice: "Public by URL." });
    const r = await cmds.publishSnapshot!({ title: "T", frames: [{ name: "A", route: "/" }], acceptNotice: true });
    expect(r).toEqual({ ok: true, url: "https://o.github.io/r/s/1/", note: PAGES_OFF_NOTE });
    expect(calls[1]).toEqual({ method: "POST", body: { title: "T", frames: [{ name: "A", route: "/" }], publicAcknowledged: true } });
  });

  it("an unacknowledged publish asks for the notice; an unsupported repo gives its reason", async () => {
    const a = fake({ post: { ok: false, reason: "public-unacknowledged", message: "Accept the notice first." } });
    expect(await a.cmds.publishSnapshot!({ title: "T", frames: [{ name: "A", route: "/" }] })).toMatchObject({ ok: false, needsNotice: true });
    const b = fake({ get: { support: { ok: false, reason: "private-free", message: "Private on Free." }, publicAcknowledged: true, publicNotice: "n" } });
    expect(await b.cmds.shareSupport!()).toEqual({ snapshot: false, reason: "Private on Free.", noticeAccepted: true, notice: "n" });
  });
});

describe("composer › Manage agents (C10)", () => {
  it("the agent chip's Connect another agent opens Settings on Connections", async () => {
    const session = createSessionStore({ project: "Ledgerly", app: { state: "running", url: "http://localhost:5173" } });
    const view = createViewStore({ reducedMotion: true });
    render(<Editor session={session} view={view} commands={{ prompt: async () => undefined } as EditorCommands} />);
    act(() => screen.getByTestId("composer-input").focus());
    fireEvent.click(await screen.findByTestId("composer-agent"));
    fireEvent.click(screen.getByTestId("composer-agent-connect"));
    expect(view.getState().sheet).toBe("settings");
    expect(view.getState().settingsSection).toBe("connections");
  });
});
