/** The Sessions view (#1378): a card per session, its status read (never typed), and Open / Rename / Fork / Discard. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, createApi, parseSessionCards, type InspaApi, type SessionAction, type SessionActionResult, type SessionCard, type SessionInfo } from "./api.js";
import { App } from "./App.js";
import { defaultDoc } from "./canvasModel.js";
import { Home } from "./Home.js";
import { changesLabel, checkLabel, discardQuestion, SessionsSheet, type SessionsChange } from "./SessionsView.js";

afterEach(cleanup);

const APP = "http://localhost:5173";

const card = (over: Partial<SessionCard> & Pick<SessionCard, "id" | "name">): SessionCard => ({
  steps: 2,
  cur: 2,
  updatedAt: "2026-11-11T10:00:00.000Z",
  current: false,
  openable: true,
  changes: 2,
  screens: [],
  starred: [],
  status: "draft",
  label: "Draft",
  changedSinceHandoff: false,
  changesSinceHandoff: 0,
  ...over,
});

const draft = card({
  id: "s1",
  name: "Billing polish",
  current: true,
  changes: 3,
  screens: ["/invoices", "/settings"],
  check: { findings: 1, contrast: 1 },
  starred: [{ n: 2, title: "Relabel pay", reason: "The label the team agreed on" }],
});
const review = card({
  id: "s2",
  name: "Empty states",
  status: "in-review",
  label: "In review",
  branch: "inspa/empty-states",
  pr: { number: 12, url: "https://github.com/acme/app/pull/12" },
  changedSinceHandoff: true,
  changesSinceHandoff: 1,
  check: { findings: 0, contrast: 0 },
});
const approved = card({ id: "s3", name: "Header", status: "approved", label: "Approved", branch: "inspa/header", pr: { number: 13 } });
const shipped = card({ id: "s4", name: "Old nav", status: "shipped", label: "Shipped", branch: "inspa/old-nav", pr: { number: 7, url: "https://github.com/acme/app/pull/7" }, openable: false });
const handedOff = card({ id: "s5", name: "No gh here", status: "handed-off", label: "Handed off", branch: "inspa/no-gh-here", check: { error: "git diff failed." } });

const ok: SessionActionResult = { session: null, files: [] };

function sheet(cards: SessionCard[], act?: (action: SessionAction, body: { id: string; name?: string }) => Promise<SessionActionResult>) {
  const load = vi.fn(async () => cards);
  const run = vi.fn(act ?? (async () => ok));
  const onClose = vi.fn();
  const onChanged = vi.fn((_c: SessionsChange) => undefined);
  render(<SessionsSheet load={load} act={run} onClose={onClose} onChanged={onChanged} />);
  return { load, run, onClose, onChanged };
}
const cardEl = (id: string) => screen.findByTestId(`session-card-${id}`);

describe("SessionsSheet", () => {
  it("shows one card per session with its name, changes, screens touched and design check", async () => {
    sheet([draft, review]);
    const dialog = screen.getByRole("dialog", { name: "Sessions" });
    const el = await cardEl("s1");
    expect(within(dialog).getAllByRole("listitem").filter((li) => li.classList.contains("ip-session-card"))).toHaveLength(2);
    expect(within(el).getByTestId("session-card-name").textContent).toBe("Billing polish");
    expect(within(el).getByTestId("session-changes").textContent).toBe("3 changes");
    expect(within(el).getByTestId("session-screens").textContent).toContain("2 screens");
    expect(within(el).getByTestId("session-screens").textContent).toContain("/invoices");
    expect(within(el).getByTestId("session-screens").textContent).toContain("/settings");
    expect(within(el).getByTestId("session-check").textContent).toBe("2 design check findings");
    expect(within(el).getByTestId("session-check").getAttribute("data-tone")).toBe("warn");
    expect(within(el).getByTestId("session-on-canvas").textContent).toBe("On the canvas");
    expect(within(await cardEl("s2")).getByTestId("session-check").textContent).toBe("Design check passed");
  });

  it("shows the derived status of each card: Draft, In review, Approved, Shipped, and Handed off without gh", async () => {
    sheet([draft, review, approved, shipped, handedOff]);
    const status = async (id: string) => {
      const b = within(await cardEl(id)).getByTestId("session-status");
      return [b.textContent, b.getAttribute("data-status")];
    };
    expect(await status("s1")).toEqual(["Draft", "draft"]);
    expect(await status("s2")).toEqual(["In review", "in-review"]);
    expect(await status("s3")).toEqual(["Approved", "approved"]);
    expect(await status("s4")).toEqual(["Shipped", "shipped"]);
    expect(await status("s5")).toEqual(["Handed off", "handed-off"]);
  });

  it("a handed-off card shows the PR number, and Changed since handoff when it has moved on", async () => {
    sheet([draft, review, approved, handedOff]);
    const r = await cardEl("s2");
    const pr = within(r).getByTestId("session-pr");
    expect(pr.textContent).toBe("PR #12");
    expect(pr.getAttribute("href")).toBe("https://github.com/acme/app/pull/12");
    expect(within(r).getByTestId("session-changed").textContent).toBe("Changed since handoff · 1 new change");
    // A PR number without a link is plain text; no handoff, no line at all.
    const a = await cardEl("s3");
    expect(within(a).getByTestId("session-pr").textContent).toBe("PR #13");
    expect(within(a).getByTestId("session-pr").tagName).toBe("SPAN");
    expect(within(a).queryByTestId("session-changed")).toBeNull();
    expect(within(await cardEl("s1")).queryByTestId("session-handoff-line")).toBeNull();
    // Without gh there is no PR number to show: the branch stands in.
    const h = await cardEl("s5");
    expect(within(h).queryByTestId("session-pr")).toBeNull();
    expect(within(h).getByTestId("session-branch").textContent).toContain("inspa/no-gh-here");
    expect(within(h).getByTestId("session-check").textContent).toBe("Design check couldn't run");
  });

  it("lists starred changes with their reason", async () => {
    sheet([draft, review]);
    const stars = within(await cardEl("s1")).getByTestId("session-stars");
    expect(stars.textContent).toContain("Relabel pay");
    expect(stars.textContent).toContain("The label the team agreed on");
    expect(within(await cardEl("s2")).queryByTestId("session-stars")).toBeNull();
  });

  it("has no way to type or pick a status", async () => {
    sheet([draft, review, approved, shipped, handedOff]);
    const dialog = screen.getByRole("dialog", { name: "Sessions" });
    await cardEl("s1");
    expect(within(dialog).queryAllByRole("combobox")).toEqual([]);
    expect(within(dialog).queryAllByRole("radio")).toEqual([]);
    expect(within(dialog).queryAllByRole("checkbox")).toEqual([]);
    expect(within(dialog).queryAllByRole("textbox")).toEqual([]);
    for (const b of within(dialog).getAllByTestId("session-status")) {
      expect(b.tagName).toBe("SPAN");
      expect(b.closest("button, a, label")).toBeNull();
    }
    // The only buttons on a card are Open, Rename, Fork and Discard; a handed-off one also has Refresh (#1510), which reads the status again and sets nothing.
    expect(within(await cardEl("s1")).getAllByRole("button").map((b) => b.textContent)).toEqual(["Open", "Rename", "Fork", "Discard"]);
    expect(within(await cardEl("s2")).getAllByRole("button").map((b) => b.textContent)).toEqual(["Refresh", "Open", "Rename", "Fork", "Discard"]);
  });

  it("a handed-off card shows its pull request in the PR status card, and Refresh reads the sessions again (#1510)", async () => {
    const draftPr = card({
      id: "s6",
      name: "Draft PR",
      status: "in-review",
      label: "In review",
      branch: "inspa/draft-pr",
      pr: { number: 21, url: "https://github.com/acme/app/pull/21", title: "Draft PR title", draft: true, checks: { state: "failing", total: 2, failed: 1, failing: "lint" } },
    });
    const { load } = sheet([draft, draftPr]);
    const el = await cardEl("s6");
    const pr = within(el).getByTestId("pr-status-card");
    expect(within(pr).getByTestId("pr-status-title").textContent).toBe("Draft PR title");
    expect(within(pr).getByTestId("pr-status-checks").textContent).toBe("Checks failing: lint");
    // One state per card: the heading's badge says it, in the pull request's words.
    expect(within(el).getByTestId("session-status").textContent).toBe("Draft");
    expect(within(pr).queryByTestId("pr-status-state")).toBeNull();
    expect(within(await cardEl("s1")).queryByTestId("pr-status-card")).toBeNull();

    const reads = load.mock.calls.length;
    await act(async () => {
      fireEvent.click(within(pr).getByTestId("pr-status-refresh"));
    });
    expect(load.mock.calls.length).toBe(reads + 1);
  });

  it("Open switches the canvas to the session and closes; the current session and old-commit sessions can't be opened", async () => {
    const result: SessionActionResult = { session: { id: "s2", name: "Empty states", cur: 2, steps: [] }, files: ["src/App.tsx"] };
    const { run, onClose, onChanged } = sheet([draft, review, shipped], async () => result);
    expect((within(await cardEl("s1")).getByTestId("session-open") as HTMLButtonElement).disabled).toBe(true);
    const old = await cardEl("s4");
    expect((within(old).getByTestId("session-open") as HTMLButtonElement).disabled).toBe(true);
    expect((within(old).getByTestId("session-fork") as HTMLButtonElement).disabled).toBe(true);
    expect(within(old).getByTestId("session-not-openable").textContent).toContain("earlier commit");
    await act(async () => {
      fireEvent.click(within(screen.getByTestId("session-card-s2")).getByTestId("session-open"));
    });
    expect(run).toHaveBeenCalledWith("switch", { id: "s2" });
    expect(onChanged).toHaveBeenCalledWith({ what: "open", id: "s2", result });
    expect(onClose).toHaveBeenCalled();
  });

  it("Fork forks that session and closes", async () => {
    const { run, onClose, onChanged } = sheet([draft, review]);
    const el = await cardEl("s2");
    await act(async () => {
      fireEvent.click(within(el).getByTestId("session-fork"));
    });
    expect(run).toHaveBeenCalledWith("fork", { id: "s2" });
    expect(onChanged.mock.calls[0]![0].what).toBe("fork");
    expect(onClose).toHaveBeenCalled();
  });

  it("Rename edits the name in place and reloads; Escape leaves the rename, not the sheet", async () => {
    const { run, load, onClose } = sheet([draft, review]);
    const el = await cardEl("s2");
    fireEvent.click(within(el).getByTestId("session-rename"));
    const input = within(el).getByRole("textbox", { name: "Session name" }) as HTMLInputElement;
    expect(input.value).toBe("Empty states");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    expect(within(el).queryByRole("textbox")).toBeNull();

    fireEvent.click(within(el).getByTestId("session-rename"));
    fireEvent.change(within(el).getByRole("textbox", { name: "Session name" }), { target: { value: "  Empty and error states " } });
    await act(async () => {
      fireEvent.click(within(el).getByRole("button", { name: "Save name" }));
    });
    expect(run).toHaveBeenCalledWith("rename", { id: "s2", name: "Empty and error states" });
    expect(load).toHaveBeenCalledTimes(2);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("Discard asks once, then discards; Keep session backs out", async () => {
    const { run, load } = sheet([draft, review]);
    const el = await cardEl("s2");
    fireEvent.click(within(el).getByTestId("session-discard"));
    expect(run).not.toHaveBeenCalled();
    const ask = within(el).getByRole("alertdialog", { name: "Discard this session" });
    expect(ask.textContent).toContain("Discard “Empty states”? Its 2 changes are deleted and can't be brought back. Your files stay as they are. The branch and pull request stay.");
    fireEvent.click(within(ask).getByRole("button", { name: "Keep session" }));
    expect(within(el).queryByRole("alertdialog")).toBeNull();
    expect(run).not.toHaveBeenCalled();

    fireEvent.click(within(el).getByTestId("session-discard"));
    await act(async () => {
      fireEvent.click(within(el).getByTestId("session-discard-yes"));
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith("discard", { id: "s2" });
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("says what Discard does to the files", () => {
    // The session on the canvas: the files leave it, to another session when there is one.
    expect(discardQuestion(draft)).toBe("Discard “Billing polish”? Its 3 changes are deleted and can't be brought back. Your files go back to how they were when it started.");
    expect(discardQuestion(draft, true)).toBe("Discard “Billing polish”? Its 3 changes are deleted and can't be brought back. The canvas moves to another session, and your files follow it.");
    expect(discardQuestion({ ...review, changes: 1 })).toContain("Its 1 change is deleted");
    expect(discardQuestion({ ...draft, changes: 0 })).toBe("Discard “Billing polish”? It has no changes. Your files stay as they are.");
  });

  it("shows a refused action's message and files on its card, and stays open", async () => {
    const { onClose } = sheet([draft, review], async () => {
      throw new ApiError("Can't switch sessions: src/App.tsx was edited outside Inspa since this step.", 409, "conflict", ["src/App.tsx"]);
    });
    const el = await cardEl("s2");
    await act(async () => {
      fireEvent.click(within(el).getByTestId("session-open"));
    });
    const err = within(el).getByTestId("session-card-error");
    expect(err.textContent).toContain("Can't switch sessions");
    expect(err.textContent).toContain("src/App.tsx");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("says so when there are no sessions, and when they can't be read; Escape closes", async () => {
    const { onClose } = sheet([]);
    expect((await screen.findByTestId("sessions-empty")).textContent).toContain("No sessions yet");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
    cleanup();

    const load = vi.fn(async (): Promise<SessionCard[]> => {
      throw new Error("offline");
    });
    render(<SessionsSheet load={load} act={async () => ok} onClose={() => undefined} />);
    expect((await screen.findByTestId("sessions-error")).textContent).toContain("offline");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  });

  it("labels", () => {
    expect(changesLabel(0)).toBe("No changes yet");
    expect(changesLabel(1)).toBe("1 change");
    expect(checkLabel(undefined)).toBeNull();
    expect(checkLabel({ findings: 1, contrast: 0 })).toEqual({ text: "1 design check finding", tone: "warn" });
    expect(checkLabel({ error: "boom" })).toEqual({ text: "Design check couldn't run", tone: "warn", title: "boom" });
  });
});

describe("parseSessionCards / api.sessionCards", () => {
  it("keeps well-formed cards and drops the rest; a status the UI doesn't know is not shown", () => {
    const raw = [
      { ...review, extra: 1 },
      { id: "x", steps: 1, cur: 1, status: "blessed", label: "Blessed" },
      { id: "y", steps: 1, cur: 1 },
      "nope",
      { id: "z", name: "Z", steps: 0, cur: 0, status: "draft", pr: { number: "12" }, check: { findings: "1" }, starred: [{ n: 1 }, { n: 2, reason: "why" }] },
    ];
    const cards = parseSessionCards(raw);
    expect(cards.map((c) => c.id)).toEqual(["s2", "z"]);
    expect(cards[0]).toEqual(review);
    expect(cards[1]).toMatchObject({ status: "draft", label: "draft", openable: false, changes: 0, screens: [], starred: [{ n: 2, title: "Change 2", reason: "why" }] });
    expect(cards[1]).not.toHaveProperty("pr");
    expect(cards[1]).not.toHaveProperty("check");
    // A PR link must be http(s).
    expect(parseSessionCards([{ ...review, pr: { number: 12, url: "javascript:alert(1)" } }])[0]!.pr).toEqual({ number: 12 });
  });

  it("GETs /api/session/overview, and posts discard and star", async () => {
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method ?? "GET", ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
      const json = String(url).endsWith("/overview") ? { sessions: [draft] } : { ok: true, session: null, files: [] };
      return new Response(JSON.stringify(json), { status: 200, headers: { "content-type": "application/json" } });
    });
    const api = createApi("http://x", fetchImpl as unknown as typeof fetch);
    expect(await api.sessionCards!()).toEqual([draft]);
    await api.sessionAction!("discard", { id: "s1" });
    await api.sessionAction!("star", { n: 2, reason: "why" });
    expect(calls).toEqual([
      { url: "http://x/api/session/overview", method: "GET" },
      { url: "http://x/api/session/discard", method: "POST", body: { id: "s1" } },
      { url: "http://x/api/session/star", method: "POST", body: { n: 2, reason: "why" } },
    ]);
  });
});

describe("opening the Sessions view (#1378)", () => {
  const session: SessionInfo = {
    id: "s1",
    name: "Billing polish",
    cur: 1,
    steps: [
      { n: 0, kind: "manual", summary: "Session start", at: "" },
      { n: 1, kind: "prompt", prompt: "Bolder header", route: "/invoices", at: "" },
    ],
  };
  function api(over: Partial<InspaApi> = {}) {
    return {
      getConfig: vi.fn(async () => ({ appUrl: APP })),
      edit: vi.fn(async () => ({ ok: true, message: "", files: [] })),
      getSession: vi.fn(async () => session),
      sessionAction: vi.fn(async (_a: SessionAction, _b?: unknown): Promise<SessionActionResult> => ({ session: { ...session, id: "s2", name: "Empty states" }, files: ["src/App.tsx"] })),
      sessionCards: vi.fn(async () => [draft, review]),
      ...over,
    } satisfies InspaApi;
  }

  it("the editor's top bar has a Sessions button beside the session name; the name still goes back to the canvas", async () => {
    const a = api();
    const onCanvas = vi.fn();
    render(<App api={a} search="" onCanvas={onCanvas} />);
    await screen.findByTitle("Your app");
    await act(async () => {});
    const crumbs = screen.getByRole("navigation", { name: "Where you are" });
    const name = within(crumbs).getByRole("button", { name: "Billing polish, back to the canvas" });
    const open = within(crumbs).getByRole("button", { name: "Sessions" });
    // The Sessions button comes right after the name in the breadcrumb.
    expect(name.compareDocumentPosition(open) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Sessions" })).toBeNull();

    fireEvent.click(open);
    const dialog = await screen.findByRole("dialog", { name: "Sessions" });
    await within(dialog).findByTestId("session-card-s2");
    expect(a.sessionCards).toHaveBeenCalledTimes(1);
    expect(onCanvas).not.toHaveBeenCalled();

    // Open another session: the canvas's session follows and the sheet closes.
    await act(async () => {
      fireEvent.click(within(screen.getByTestId("session-card-s2")).getByTestId("session-open"));
    });
    expect(a.sessionAction).toHaveBeenCalledWith("switch", { id: "s2" });
    expect(screen.queryByRole("dialog", { name: "Sessions" })).toBeNull();
    expect(screen.getByTestId("session-name").textContent).toBe("Empty states");

    fireEvent.click(within(crumbs).getByRole("button", { name: "Empty states, back to the canvas" }));
    expect(onCanvas).toHaveBeenCalledTimes(1);
  });

  it("no Sessions button without the sessions API", async () => {
    const { sessionCards: _gone, ...rest } = api();
    render(<App api={rest} search="" />);
    await screen.findByTitle("Your app");
    await act(async () => {});
    expect(screen.queryByTestId("sessions-open")).toBeNull();
  });

  it("on the canvas home the session name opens it", async () => {
    const a = api({ getWorkspace: vi.fn(async () => ({ workspace: defaultDoc() })), saveWorkspace: vi.fn(async (d) => d) });
    render(<Home api={a} search="" />);
    const crumb = await screen.findByRole("button", { name: "Billing polish" });
    expect(crumb.getAttribute("data-testid")).toBe("canvas-crumb");
    fireEvent.click(crumb);
    const dialog = await screen.findByRole("dialog", { name: "Sessions" });
    expect((await within(dialog).findByTestId("session-card-s1")).textContent).toContain("Billing polish");
  });
});
