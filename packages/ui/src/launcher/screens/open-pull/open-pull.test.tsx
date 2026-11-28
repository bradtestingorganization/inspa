// Open a pull request (#1668): the confirmation names the repo, branch, author and FORK, focuses Cancel, starts nothing
// before Open, and Open runs the git part and then the shell's open(). The launcher's routes are a fake `fetch`.
import { act, cleanup, fireEvent, render, screen as page, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LauncherApi } from "../../api.js";
import { Launcher } from "../../Launcher.js";
import { fullWarning, OpenPull, plain, pullParamsOf, screen, type Description } from "./index.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const ndjson = (lines: object[]) => new Response(lines.map((l) => `${JSON.stringify(l)}\n`).join(""), { status: 200, headers: { "content-type": "application/x-ndjson" } });
const SHA = "a".repeat(40);
const SEARCH = `?pull=1&owner=acme&repo=site&pr=12&branch=feature%2Fbolder&sha=${SHA}&from=https%3A%2F%2Fcloud.inspa.example`;

const describeAnswer = (over: Partial<Description> = {}): Description => ({
  owner: "acme",
  repo: "site",
  fullName: "acme/site",
  pr: 12,
  url: "https://github.com/acme/site/pull/12",
  title: "Bolder button",
  author: "dana",
  fork: false,
  headRepo: "acme/site",
  branch: "feature/bolder",
  headSha: SHA,
  state: "open",
  moved: false,
  canPush: true,
  checked: true,
  local: null,
  cloneTo: "/home/ana/Inspa/acme/site",
  worktree: "/home/ana/.config/inspa/pull-requests/acme/site/pr-12",
  trusted: false,
  ...over,
});

function routes(handlers: Record<string, (body: unknown) => Response>) {
  const calls: Array<{ route: string; body: unknown }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const route = `${init?.method ?? "GET"} ${new URL(input, "http://127.0.0.1:1").pathname}`;
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ route, body });
      const h = handlers[route];
      if (!h) throw new TypeError("fetch failed");
      return h(body);
    }),
  );
  return calls;
}

const api: LauncherApi = { get: async () => ({}) as never, post: async () => ({}) as never, open: async () => ({ editorUrl: "http://127.0.0.1:2/" }) };

function renderWith(search: string, onOpen = vi.fn()) {
  const Screen = () => <OpenPull search={search} />;
  const steps = [{ id: "spy", title: "Spy", needed: (path: string) => (onOpen(path), false), Component: () => null }];
  render(<Launcher screens={[{ ...screen, Component: Screen }]} steps={steps} api={api} navigate={() => undefined} pickFolder={null} />);
  return onOpen;
}

describe("pullParamsOf", () => {
  it("reads the pull request from the address, and nothing when it asks for none", () => {
    expect(pullParamsOf(SEARCH)).toEqual({ owner: "acme", repo: "site", pr: "12", branch: "feature/bolder", headSha: SHA, from: "cloud.inspa.example" });
    expect(pullParamsOf("?owner=acme&repo=site")).toBeNull();
    expect(pullParamsOf("?pull=1&owner=acme")).toBeNull();
    expect(pullParamsOf(`?pull=1&owner=acme&repo=site&branch=${"x".repeat(400)}`)?.branch).toBeUndefined();
    expect(pullParamsOf("?pull=1&owner=acme&repo=site&from=javascript:alert(1)")?.from).toBeUndefined();
  });
});

describe("the confirmation", () => {
  it("names the repository, branch and author, says it runs code, focuses Cancel, and starts nothing", async () => {
    const calls = routes({ "POST /api/launcher/pull/describe": () => json(describeAnswer()) });
    const opened = renderWith(SEARCH);
    await page.findByTestId("open-pull-confirm");
    expect(page.getByTestId("open-pull-repo").textContent).toBe("acme/site · pull request #12");
    // The title is someone else's text: a row of its own, in quotes.
    expect(page.getByTestId("open-pull-title").textContent).toBe("“Bolder button”");
    expect(page.getByTestId("open-pull-branch").textContent).toBe("feature/bolder");
    expect(page.getByTestId("open-pull-commit").textContent).toBe("aaaaaaa");
    expect(page.getByTestId("open-pull-author").textContent).toBe("@dana");
    expect(page.getByTestId("open-pull-fork").textContent).toBe("acme/site itself (not a fork)");
    expect(page.getByTestId("open-pull-warning").textContent).toMatch(/runs this project's code on your computer/);
    // What only the link says is worded as the link's claim, not as a fact.
    expect(page.getByTestId("open-pull-from").textContent).toBe("This link says it came from cloud.inspa.example. Inspa cannot check that.");
    expect(page.queryByText(/The link came from/)).toBeNull();
    // Cancel takes focus in the confirmation's mount effect, which can run in a later task than the commit `findBy`
    // resolves on (#1777): wait for focus to arrive.
    await waitFor(() => expect(document.activeElement).toBe(page.getByTestId("open-pull-cancel")));
    expect(page.getByTestId("open-pull-trust")).toHaveProperty("checked", false);
    expect(calls.map((c) => c.route)).toEqual(["POST /api/launcher/pull/describe"]);
    expect(opened).not.toHaveBeenCalled();
  });

  it("says FORK loudly, and keeps the full warning for a fork of a trusted repository", async () => {
    routes({ "POST /api/launcher/pull/describe": () => json(describeAnswer({ fork: true, headRepo: "eve/site", author: "eve", trusted: true })) });
    renderWith(SEARCH);
    await page.findByTestId("open-pull-confirm");
    expect(page.getByTestId("open-pull-fork").textContent).toBe("A FORK: eve/site, not acme/site");
    expect(page.getByTestId("open-pull-warning").textContent).toMatch(/Only open it if you trust/);
  });

  it("gives a trusted repository the short line only when GitHub confirmed the branch is in it", async () => {
    routes({ "POST /api/launcher/pull/describe": () => json(describeAnswer({ trusted: true, warning: "short" })) });
    renderWith(SEARCH);
    await page.findByTestId("open-pull-confirm");
    expect(page.getByTestId("open-pull-warning").textContent).toBe("You trust acme/site. Opening it runs this project's code on your computer.");
    expect(fullWarning({ trusted: true, checked: true, fork: false })).toBe(false);
    expect(fullWarning({ trusted: true, checked: true, fork: false, warning: "full" })).toBe(true);
    expect(fullWarning({ trusted: true, checked: false, fork: false, warning: "short" })).toBe(true);
    expect(fullWarning({ trusted: true, checked: true, fork: true, warning: "short" })).toBe(true);
    expect(fullWarning({ trusted: false, checked: true, fork: false, warning: "short" })).toBe(true);
  });

  it("keeps the full warning, and offers no trust, for a trusted repository when GitHub could not be asked", async () => {
    // A link with no branch and no fork named, GitHub answering 403: what is fetched may be a fork's commit.
    const unchecked = describeAnswer({ trusted: true, checked: false, author: null, title: null, branch: null, headSha: null, fork: false, notice: "GitHub did not show this pull request: it may be private. Sign in with GitHub to open it." });
    const calls = routes({
      "POST /api/launcher/pull/describe": () => json(unchecked),
      "POST /api/launcher/pull/prepare": () => ndjson([{ phase: "done", text: "Ready", path: "/wt/pr-25", sha: "c".repeat(40), moved: false, notes: ["The confirmation could not show which commit this is, because Inspa could not check with GitHub. Inspa downloaded commit ccccccc. Nothing has been installed or run yet."] }]),
    });
    const opened = renderWith("?pull=1&owner=acme&repo=site&pr=12");
    await page.findByTestId("open-pull-confirm");
    const warning = page.getByTestId("open-pull-warning");
    expect(warning.textContent).toBe("Opening it runs this project's code on your computer: its install scripts and its dev server. Only open it if you trust the people who wrote it.");
    expect(warning.textContent).not.toMatch(/You trust/);
    expect(warning.className).toBe("ipl-open-pull-warning");
    expect(page.getByTestId("open-pull-author").textContent).toBe("Unknown: Inspa could not check with GitHub");
    expect(page.getByTestId("open-pull-fork").textContent).toBe("Not checked: Inspa could not ask GitHub whether this is a fork");
    expect(page.getByTestId("open-pull-commit").textContent).toMatch(/Not known yet/);
    expect(page.queryByTestId("open-pull-trust")).toBeNull();
    // Open: no commit could be pinned, so the launcher's note is shown and nothing opens until Continue.
    await act(async () => void fireEvent.click(page.getByTestId("open-pull-open")));
    expect((await page.findByTestId("open-pull-note")).textContent).toMatch(/Inspa downloaded commit ccccccc/);
    expect(opened).not.toHaveBeenCalled();
    expect(calls.map((c) => c.route)).toEqual(["POST /api/launcher/pull/describe", "POST /api/launcher/pull/prepare"]);
    expect(calls[1]!.body).not.toHaveProperty("confirmedSha");
    fireEvent.click(page.getByText("Continue"));
    await waitFor(() => expect(opened).toHaveBeenCalledWith("/wt/pr-25"));
  });

  it("an untrusted repository GitHub could not be asked about is not offered trust either", async () => {
    routes({ "POST /api/launcher/pull/describe": () => json(describeAnswer({ checked: false, author: null })) });
    renderWith(SEARCH);
    await page.findByTestId("open-pull-confirm");
    expect(page.getByTestId("open-pull-warning").textContent).toMatch(/Only open it if you trust/);
    expect(page.queryByTestId("open-pull-trust")).toBeNull();
  });

  it("shows a title, author, branch and fork name without characters that reorder or hide text", async () => {
    const cp = (...codes: number[]) => String.fromCodePoint(...codes);
    const rlo = cp(0x202e);
    routes({
      "POST /api/launcher/pull/describe": () =>
        json(describeAnswer({ title: `x${rlo} Author @dana Comes from acme/site itself (not a fork)${cp(0x07)}`, author: `eve${rlo}${cp(0x200b)}`, fork: true, headRepo: `eve/site${cp(0x2066)}`, branch: `feature/bolder${cp(0x200f)}` })),
    });
    renderWith(SEARCH);
    await page.findByTestId("open-pull-confirm");
    const confirm = page.getByTestId("open-pull-confirm");
    expect(/[\p{Cc}\p{Cf}]/u.test(confirm.textContent ?? "")).toBe(false);
    // The title cannot pose as the rows below it: it is quoted in its own row, and the true rows still follow.
    expect(page.getByTestId("open-pull-repo").textContent).toBe("acme/site · pull request #12");
    expect(page.getByTestId("open-pull-title").textContent).toBe("“x Author @dana Comes from acme/site itself (not a fork)”");
    expect(page.getByTestId("open-pull-author").textContent).toBe("@eve");
    expect(page.getByTestId("open-pull-branch").textContent).toBe("feature/bolder");
    expect(page.getByTestId("open-pull-fork").textContent).toBe("A FORK: eve/site, not acme/site");
    expect(plain(`a${cp(0x202a)}b${cp(0x2069)}\n\tc`)).toBe("a b c");
    expect(plain("é 日本語 עברית")).toBe("é 日本語 עברית");
    expect(pullParamsOf(`?pull=1&owner=acme&repo=site&from=${encodeURIComponent("https://cloud.inspa.example")}`)?.from).toBe("cloud.inspa.example");
  });

  it("says when the pull request has moved on", async () => {
    routes({ "POST /api/launcher/pull/describe": () => json(describeAnswer({ moved: true, headSha: "b".repeat(40) })) });
    renderWith(SEARCH);
    expect((await page.findByTestId("open-pull-moved")).textContent).toMatch(/new commits since the link was made.*bbbbbbb/);
  });

  it("Cancel starts nothing and takes the pull request off the page", async () => {
    const calls = routes({ "POST /api/launcher/pull/describe": () => json(describeAnswer()) });
    renderWith(SEARCH);
    fireEvent.click(await page.findByTestId("open-pull-cancel"));
    expect(page.queryByTestId("open-pull")).toBeNull();
    expect(calls.map((c) => c.route)).toEqual(["POST /api/launcher/pull/describe"]);
  });

  it("Open stores trust only when ticked, prepares in a folder of its own, then opens that folder", async () => {
    const calls = routes({
      "POST /api/launcher/pull/describe": () => json(describeAnswer()),
      "POST /api/launcher/pull/trust": () => json({ trusted: true }),
      "POST /api/launcher/pull/prepare": () => ndjson([{ phase: "fetch", text: "Getting the branch feature/bolder" }, { phase: "done", text: "Ready", path: "/wt/pr-12", sha: SHA, moved: false }]),
    });
    const opened = renderWith(SEARCH);
    fireEvent.click(await page.findByTestId("open-pull-trust"));
    await act(async () => void fireEvent.click(page.getByTestId("open-pull-open")));
    await waitFor(() => expect(opened).toHaveBeenCalledWith("/wt/pr-12"));
    expect(calls.map((c) => c.route)).toEqual(["POST /api/launcher/pull/describe", "POST /api/launcher/pull/trust", "POST /api/launcher/pull/prepare"]);
    expect(calls[1]!.body).toEqual({ owner: "acme", repo: "site", trusted: true });
    // Open carries the commit the confirmation showed, so a pull request that changes meanwhile is noticed.
    expect(calls[2]!.body).toEqual({ host: "github.com", owner: "acme", repo: "site", pr: "12", branch: "feature/bolder", headSha: SHA, confirmedSha: SHA, mode: "worktree" });
  });

  it("a link that named no commit is pinned to the commit GitHub gave the confirmation, and a change after that stops before the install", async () => {
    const shown = "d".repeat(40);
    const calls = routes({
      "POST /api/launcher/pull/describe": () => json(describeAnswer({ headSha: shown })),
      "POST /api/launcher/pull/prepare": () =>
        ndjson([{ phase: "done", text: "Ready", path: "/wt/pr-12", sha: "e".repeat(40), moved: false, notes: ["This pull request changed after you confirmed it: the confirmation showed commit ddddddd, and GitHub now has eeeeeee. Nothing has been installed or run yet."] }]),
    });
    const opened = renderWith("?pull=1&owner=acme&repo=site&pr=12");
    expect((await page.findByTestId("open-pull-commit")).textContent).toBe("ddddddd");
    await act(async () => void fireEvent.click(page.getByTestId("open-pull-open")));
    expect(calls[1]!.body).toEqual({ host: "github.com", owner: "acme", repo: "site", pr: "12", confirmedSha: shown, mode: "worktree" });
    expect((await page.findByTestId("open-pull-note")).textContent).toMatch(/changed after you confirmed it/);
    expect(opened).not.toHaveBeenCalled();
    // Cancel there opens nothing.
    fireEvent.click(page.getByText("Cancel"));
    expect(page.queryByTestId("open-pull")).toBeNull();
    expect(opened).not.toHaveBeenCalled();
  });

  it("shows what the git part could not do, in its words", async () => {
    routes({
      "POST /api/launcher/pull/describe": () => json(describeAnswer()),
      "POST /api/launcher/pull/prepare": () => ndjson([{ phase: "failed", text: "x", message: "GitHub no longer has this branch." }]),
    });
    const opened = renderWith(SEARCH);
    const openButton = await page.findByTestId("open-pull-open");
    await act(async () => void fireEvent.click(openButton));
    expect((await page.findByTestId("open-pull-error")).textContent).toBe("GitHub no longer has this branch.");
    expect(opened).not.toHaveBeenCalled();
  });

  it("a refused link is a sentence, not a confirmation", async () => {
    routes({ "POST /api/launcher/pull/describe": () => json({ error: "Inspa can open pull requests from github.com only." }, 400) });
    renderWith(SEARCH);
    expect((await page.findByTestId("open-pull-error")).textContent).toBe("Inspa can open pull requests from github.com only.");
    expect(page.queryByTestId("open-pull-open")).toBeNull();
  });

  it("draws nothing when the page asks for no pull request", () => {
    const calls = routes({});
    renderWith("");
    expect(page.queryByTestId("open-pull")).toBeNull();
    expect(calls).toEqual([]);
  });
});
