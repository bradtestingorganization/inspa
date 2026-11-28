import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Board, PREVIEW_VIEWPORT, previewScale, VariantChanges } from "./Board.js";
import { createVariantsClient, type VariantInfo } from "./variantsApi.js";

afterEach(cleanup);

const three: VariantInfo[] = ["a", "b", "c"].map((l, i) => ({
  id: `dense-pill-${l}`,
  letter: l,
  branch: `inspa/dense-pill-${l}`,
  url: `http://localhost:${5201 + i}/`,
  changedFiles: ["src/components/StatusPill.tsx"],
  summary: `Option ${l.toUpperCase()}`,
}));

type Route = (body: unknown) => { status?: number; json: unknown } | Promise<{ status?: number; json: unknown }>;

/** A mocked fetch for `/api/handoff` (and `/api/variants`), recording request bodies. */
function mockFetch(routes: Record<string, Route>) {
  const calls: { path: string; body: unknown }[] = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ path, body });
    const route = routes[`${init?.method ?? "GET"} ${path}`];
    if (!route) return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    const r = await route(body);
    return new Response(JSON.stringify(r.json), { status: r.status ?? 200 });
  });
  return { client: createVariantsClient("", fetchImpl as typeof fetch), calls, fetchImpl };
}

const tile = (id: string) => screen.getByTestId(`variant-${id}`);
const pickButtons = () => screen.getAllByRole("button", { name: /^pick|handing off/i }) as HTMLButtonElement[];

describe("<Board>", () => {
  it("tiles 3 live previews with chips, states, notes and Pick buttons", async () => {
    const { client } = mockFetch({});
    render(<Board variants={three} client={client} />);

    const frames = screen.getAllByTitle(/^Variant [ABC] preview$/) as HTMLIFrameElement[];
    expect(frames.map((f) => f.getAttribute("src"))).toEqual(three.map((v) => v.url));
    expect(within(tile("dense-pill-a")).getByTitle("inspa/dense-pill-a").textContent).toBe("A · inspa/dense-pill-a");
    expect(screen.getByLabelText("Notes for B")).toBeTruthy();
    expect(screen.getAllByTestId(/^pick-/).map((b) => b.textContent)).toEqual(["Pick A", "Pick B", "Pick C"]);
    expect(screen.getAllByTestId(/^handoff-/).map((b) => b.textContent)).toEqual(Array(3).fill("Pick and hand off"));

    // No server state: "starting" until the preview loads, then "ready".
    expect(screen.getByTestId("state-dense-pill-b").textContent).toBe("Starting");
    fireEvent.load(frames[1]!);
    await waitFor(() => expect(screen.getByTestId("state-dense-pill-b").textContent).toBe("Ready"));
    expect(screen.getByTestId("state-dense-pill-a").textContent).toBe("Starting");
  });

  it("shows a failed variant's error instead of a preview and disables its Pick", () => {
    const { client } = mockFetch({});
    const variants = [three[0]!, { ...three[1]!, state: "failed" as const, error: "vite exited with code 1" }, three[2]!];
    render(<Board variants={variants} client={client} />);

    const b = tile("dense-pill-b");
    expect(b.getAttribute("data-state")).toBe("failed");
    expect(within(b).getByRole("alert").textContent).toBe("vite exited with code 1");
    expect(within(b).queryByTitle(/preview/)).toBeNull();
    expect(within(b).getByTestId("state-dense-pill-b").textContent).toBe("Failed");
    expect((within(b).getByRole("button", { name: "Pick B" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Pick A" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("Pick and hand off → handoff with notes and prompt, disables buttons while running, then shows the PR URL", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { client, calls } = mockFetch({
      "POST /api/handoff": async () => {
        await gate;
        return {
          json: {
            kept: "inspa/dense-pill-b",
            handoff: { branch: "inspa/dense-pill-b", prUrl: "https://github.com/acme/app/pull/7", screenshots: ["a.png"] },
          },
        };
      },
    });
    const onPick = vi.fn();
    render(<Board variants={three} client={client} prompt="Make the pills denser" onPick={onPick} />);

    fireEvent.change(screen.getByLabelText("Notes for B"), { target: { value: "B reads best" } });
    fireEvent.click(screen.getByTestId("handoff-dense-pill-b"));

    await waitFor(() => expect(screen.getByRole("button", { name: "Handing off…" })).toBeTruthy());
    expect(pickButtons().every((b) => b.disabled)).toBe(true);
    expect(screen.getByRole("status").textContent).toMatch(/opening a draft PR/);

    release();
    const link = await screen.findByTestId("pr-url");
    expect(link.getAttribute("href")).toBe("https://github.com/acme/app/pull/7");
    expect(calls).toEqual([{ path: "/api/handoff", body: { id: "dense-pill-b", notes: "B reads best", prompt: "Make the pills denser" } }]);
    expect(onPick).toHaveBeenCalledWith(three[1], expect.objectContaining({ kept: "inspa/dense-pill-b" }));
    expect(pickButtons().every((b) => b.disabled)).toBe(true);
    expect(tile("dense-pill-b").getAttribute("data-picked")).toBe("true");
  });

  it("Pick → shows the manual steps when gh isn't available", async () => {
    const steps = "git push -u origin inspa/dense-pill-a\ngh pr create --draft --head inspa/dense-pill-a";
    const { client } = mockFetch({
      "POST /api/handoff": () => ({
        json: { kept: "inspa/dense-pill-a", handoff: { branch: "inspa/dense-pill-a", prUrl: null, screenshots: [], manualSteps: steps } },
      }),
    });
    render(<Board variants={three} client={client} />);
    fireEvent.click(screen.getByTestId("handoff-dense-pill-a"));

    const pre = await screen.findByTestId("manual-steps");
    expect(pre.textContent).toBe(steps);
    expect(screen.queryByTestId("pr-url")).toBeNull();
    expect(screen.getByRole("status").textContent).toMatch(/No PR was opened/);
  });

  it("Pick → leads with the steps, then the reason; raw errors sit in a collapsed Details (#192)", async () => {
    const steps = "1. Push the branch:  git push -u origin inspa/dense-pill-a\n2. Open a draft PR:  https://x/compare";
    const { client } = mockFetch({
      "POST /api/handoff": () => ({
        json: {
          kept: "inspa/dense-pill-a",
          uncommittedNote: "Your uncommitted changes in 2 files are not included (variants start from HEAD).",
          handoff: {
            branch: "inspa/dense-pill-a",
            prUrl: null,
            screenshots: [],
            manualSteps: steps,
            manualReason: "gh isn't signed in, so nothing was pushed.",
            manualDetails: "You are not logged into any GitHub hosts.",
          },
        },
      }),
    });
    render(<Board variants={three} client={client} />);
    fireEvent.click(screen.getByTestId("handoff-dense-pill-a"));

    const pre = await screen.findByTestId("manual-steps");
    expect(pre.textContent).toBe(steps);
    const reason = screen.getByTestId("manual-reason");
    expect(reason.textContent).toBe("gh isn't signed in, so nothing was pushed.");
    const details = screen.getByTestId("manual-details") as HTMLDetailsElement;
    expect(details.tagName).toBe("DETAILS");
    expect(details.open).toBe(false);
    expect(within(details).getByText("Details").tagName).toBe("SUMMARY");
    expect(details.textContent).toContain("not logged into");
    // Order: steps, then the reason, then the collapsed details.
    expect(pre.compareDocumentPosition(reason) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(reason.compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(pre.textContent).not.toContain("not logged into");
    expect(screen.getByTestId("handoff-uncommitted").textContent).toContain("2 files are not included");
    expect(screen.queryByTestId("handoff-warning")).toBeNull();
  });

  it("Pick → warns loudly when a branch was pushed but no PR was opened (#192)", async () => {
    const warning = "Branch `inspa/dense-pill-a` was pushed but NO PR was opened. Delete it with `git push origin --delete inspa/dense-pill-a`.";
    const { client } = mockFetch({
      "POST /api/handoff": () => ({
        json: {
          kept: "inspa/dense-pill-a",
          handoff: { branch: "inspa/dense-pill-a", prUrl: null, screenshots: [], manualSteps: "1. Open a draft PR", warning },
        },
      }),
    });
    render(<Board variants={three} client={client} />);
    fireEvent.click(screen.getByTestId("handoff-dense-pill-a"));
    const alert = await screen.findByTestId("handoff-warning");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toBe(warning);
  });

  it("shows the uncommitted-changes note above the tiles (#192)", () => {
    const { client } = mockFetch({});
    render(
      <Board
        variants={three}
        client={client}
        uncommittedNote="Your uncommitted changes in 3 files are not included (variants start from HEAD)."
      />,
    );
    expect(screen.getByTestId("uncommitted-note").textContent).toBe(
      "Your uncommitted changes in 3 files are not included (variants start from HEAD).",
    );
  });

  it("Pick → says the screenshots were skipped, and why, when the handoff had none (#184)", async () => {
    const { client } = mockFetch({
      "POST /api/handoff": () => ({
        json: {
          kept: "inspa/dense-pill-a",
          handoff: {
            branch: "inspa/dense-pill-a",
            prUrl: "https://github.com/acme/app/pull/8",
            screenshots: [],
            screenshotsSkipped: "downloading the screenshot browser failed (offline)",
          },
        },
      }),
    });
    render(<Board variants={three} client={client} />);
    fireEvent.click(screen.getByTestId("handoff-dense-pill-a"));
    expect((await screen.findByTestId("pr-url")).getAttribute("href")).toBe("https://github.com/acme/app/pull/8");
    expect(screen.getByTestId("screenshots-skipped").textContent).toBe(
      "Screenshots were skipped: downloading the screenshot browser failed (offline). The PR says so too.",
    );
  });

  it("shows a handoff error and re-enables Pick and hand off", async () => {
    const { client } = mockFetch({
      "POST /api/handoff": () => ({ status: 409, json: { error: "Another variants or handoff request is still running" } }),
    });
    render(<Board variants={three} client={client} />);
    fireEvent.click(screen.getByTestId("handoff-dense-pill-c"));

    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Handoff failed: Another variants or handoff request is still running"));
    expect(pickButtons().every((b) => !b.disabled)).toBe(true);
  });

  it("is keyboard accessible: Pick is a native button reachable by Tab", () => {
    const { client } = mockFetch({});
    render(<Board variants={three.slice(0, 1)} client={client} />);
    const pick = screen.getByRole("button", { name: "Pick A" });
    expect(pick.tagName).toBe("BUTTON");
    expect(pick.getAttribute("tabindex")).toBeNull();
    expect(pick.getAttribute("type")).toBe("button");
  });

  it("renders an empty state with no variants", () => {
    render(<Board variants={[]} client={mockFetch({}).client} />);
    expect(screen.getByText(/No variants yet/)).toBeTruthy();
  });
});

describe("<Board> Pick applies to the session (#208, #335)", () => {
  it("applies the option, then hands control back with the step", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { client, calls } = mockFetch({
      "POST /api/variants/continue": async () => {
        await gate;
        return {
          json: {
            ok: true,
            step: { n: 1, kind: "variant", prompt: "dense", summary: "option B" },
            session: { cur: 1, steps: [{ n: 0 }, { n: 1 }] },
          },
        };
      },
    });
    const onContinue = vi.fn();
    render(<Board variants={three} client={client} onContinue={onContinue} />);

    fireEvent.change(screen.getByLabelText("Notes for B"), { target: { value: " B reads best " } });
    fireEvent.click(screen.getByRole("button", { name: "Pick B" }));
    await waitFor(() => expect(screen.getByTestId("pick-dense-pill-b").textContent).toBe("Applying…"));
    expect(pickButtons().every((b) => b.disabled)).toBe(true);
    expect((screen.getByTestId("handoff-dense-pill-a") as HTMLButtonElement).disabled).toBe(true);
    await act(async () => release());

    await waitFor(() => expect(onContinue).toHaveBeenCalledTimes(1));
    // No push, no PR: only the continue call, with the tile's notes for the session.
    expect(calls).toEqual([{ path: "/api/variants/continue", body: { id: "dense-pill-b", notes: "B reads best" } }]);
    expect(onContinue.mock.calls[0]![0]).toMatchObject({ id: "dense-pill-b" });
    expect(onContinue.mock.calls[0]![1]).toEqual({ step: { n: 1, kind: "variant", prompt: "dense", summary: "option B" }, steps: 1 });
  });

  it("shows a conflict and keeps every option available", async () => {
    const { client } = mockFetch({
      "POST /api/variants/continue": () => ({
        status: 409,
        json: { ok: false, reason: "conflict", files: ["src/App.tsx"], error: "Can't apply it: src/App.tsx changed. Nothing was changed." },
      }),
    });
    const onContinue = vi.fn();
    render(<Board variants={three} client={client} onContinue={onContinue} />);
    fireEvent.click(screen.getByTestId("pick-dense-pill-a"));
    const alert = await screen.findByTestId("continue-error");
    expect(alert.textContent).toBe("Couldn't pick A: Can't apply it: src/App.tsx changed. Nothing was changed.");
    expect(onContinue).not.toHaveBeenCalled();
    expect(pickButtons().every((b) => !b.disabled)).toBe(true);
    expect((screen.getByTestId("pick-dense-pill-a") as HTMLButtonElement).disabled).toBe(false);
  });

  it("without continue support, Pick hands off and there's no separate Pick and hand off", async () => {
    const { client, calls } = mockFetch({
      "POST /api/handoff": () => ({ json: { kept: "inspa/dense-pill-a", handoff: { branch: "inspa/dense-pill-a", prUrl: "https://x/pr/1", screenshots: [] } } }),
    });
    render(<Board variants={three} client={{ ...client, continueWith: undefined }} />);
    expect(screen.queryByTestId("handoff-dense-pill-a")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Pick A" }));
    await screen.findByTestId("pr-url");
    expect(calls.map((c) => c.path)).toEqual(["/api/handoff"]);
  });
});

describe("picked on the canvas (Ink v8, B9)", () => {
  it("picks the option named by pickLetter once the board is up, once", async () => {
    const continueWith = vi.fn(async () => ({ step: { n: 1, summary: "B" }, noteKept: false }));
    const onContinue = vi.fn();
    const { rerender } = render(<Board variants={three} client={{ ...createVariantsClient(), continueWith } as never} pickLetter="B" onContinue={onContinue} />);
    await waitFor(() => expect(onContinue).toHaveBeenCalledTimes(1));
    expect(continueWith).toHaveBeenCalledWith("dense-pill-b", undefined);
    rerender(<Board variants={three} client={{ ...createVariantsClient(), continueWith } as never} pickLetter="B" onContinue={onContinue} />);
    expect(continueWith).toHaveBeenCalledTimes(1);
  });
});

describe("createVariantsClient", () => {
  it("POST /api/variants and GET /api/variants return typed variants", async () => {
    const { client, calls } = mockFetch({
      "POST /api/variants": () => ({ json: { variants: three } }),
      "GET /api/variants": () => ({ json: { variants: [three[0], { bogus: true }] } }),
    });
    const ctx = { target: { file: "src/components/StatusPill.tsx", line: 12 } };
    expect(await client.create({ prompt: "denser", context: ctx, n: 3 })).toEqual(three);
    expect(calls[0]).toEqual({ path: "/api/variants", body: { prompt: "denser", context: ctx, n: 3 } });
    expect(await client.list()).toEqual([three[0]]);
  });

  it("throws ApiError with the server message", async () => {
    const { client } = mockFetch({ "POST /api/handoff": () => ({ status: 404, json: { error: 'No live variant "x".' } }) });
    await expect(client.handoff({ id: "x" })).rejects.toMatchObject({ name: "ApiError", status: 404, message: 'No live variant "x".' });
  });

  it("renders each preview at a 1280px desktop viewport, scaled down to fit its tile (#154)", async () => {
    const observers: { cb: ResizeObserverCallback }[] = [];
    class FakeRO {
      constructor(public cb: ResizeObserverCallback) {
        observers.push(this);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", FakeRO);
    let width = 384;
    const spy = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("ip-tile-viewport") ? width : 0;
    });
    try {
      const { client } = mockFetch({});
      render(<Board variants={three} client={client} />);
      const frames = screen.getAllByTitle(/^Variant [ABC] preview$/) as HTMLIFrameElement[];
      for (const f of frames) {
        expect(f.style.width).toBe("1280px");
        expect(f.style.height).toBe("960px");
        expect(f.style.transform).toBe("scale(0.3)");
        expect(f.parentElement?.getAttribute("data-scale")).toBe("0.300");
      }
      // The tile resizes (e.g. the window grows): the scale follows.
      width = 640;
      act(() => observers.forEach((o) => o.cb([], o as unknown as ResizeObserver)));
      await waitFor(() => expect(frames[0]!.style.transform).toBe("scale(0.5)"));
    } finally {
      spy.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("previewScale fits 1280px into the tile and never upscales", () => {
    expect(PREVIEW_VIEWPORT).toEqual({ width: 1280, height: 960 });
    expect(previewScale(320)).toBe(0.25);
    expect(previewScale(2560)).toBe(1);
    expect(previewScale(0)).toBe(1);
  });
});

describe("<Board> what each option changed (#188)", () => {
  const withPlan: VariantInfo[] = three.map((v, i) => ({
    ...v,
    direction: { name: ["Compact", "Zebra", "Airy"][i]!, changes: [`change ${i + 1}`, "header 14px semibold"] },
    outsideScope: i === 1 ? ["src/tokens.css"] : [],
    diffs: [
      { file: "src/components/StatusPill.tsx", status: "modified", diff: "@@ -1 +1 @@\n-a\n+b", added: 1, removed: 1, line: 1 },
    ],
    findings: [],
  }));
  const inspect = { src: "src/components/StatusPill.tsx:5:3", component: "StatusPill", tag: "span" };
  const before = { "background-color": "rgba(0, 0, 0, 0)", "font-size": "12px" };

  it("shows the direction, its planned changes, outside-scope files, diffs and guardrail per tile", () => {
    const { client } = mockFetch({});
    render(<Board variants={withPlan} client={client} planNote="Couldn't plan distinct directions (x)" />);
    expect(screen.getByTestId("plan-note").textContent).toMatch(/Couldn't plan/);
    expect(screen.getByTestId("direction-dense-pill-a").textContent).toBe("Compact");
    expect(within(screen.getByTestId("plan-dense-pill-b")).getAllByRole("listitem").map((l) => l.textContent)).toEqual([
      "change 2",
      "header 14px semibold",
    ]);
    expect(screen.getByTestId("outside-dense-pill-b").textContent).toContain("also changed: src/tokens.css");
    expect(screen.queryByTestId("outside-dense-pill-a")).toBeNull();
    const result = screen.getByTestId("result-dense-pill-a");
    expect(result.textContent).toContain("Changed 1 file");
    expect(result.textContent).toContain("+1");
    expect(within(result).getByTestId("guardrail").textContent).toContain("on-system");
    // No inspect target: no style section.
    expect(screen.queryByTestId("styles-dense-pill-a")).toBeNull();
  });

  it("opens each tile's changes in the diff viewer (#213)", () => {
    const { client } = mockFetch({});
    const variants = withPlan.map((v, i) =>
      i === 1
        ? {
            ...v,
            diffs: [{ ...v.diffs![0]!, diff: "@@ -1 +1 @@\n-a\n+b-option-b" }],
            findings: [{ file: "src/components/StatusPill.tsx", line: 1, kind: "color", value: "#f00" }],
          }
        : v,
    );
    render(<Board variants={variants} client={client} />);
    expect(screen.queryByTestId("diff-dialog")).toBeNull();
    fireEvent.click(within(screen.getByTestId("result-dense-pill-b")).getByRole("button", { name: "View changes" }));
    const dialog = screen.getByRole("dialog", { name: "Changes" });
    const table = within(dialog).getByLabelText("Diff of src/components/StatusPill.tsx");
    expect(table.textContent).toContain("b-option-b");
    expect(within(dialog).getByTestId("dv-finding").textContent).toContain("raw colour #f00");
    fireEvent.click(within(dialog).getByRole("button", { name: "Close changes" }));
    expect(screen.queryByTestId("diff-dialog")).toBeNull();
  });

  it("asks each preview for the selected element's styles and shows before → after", async () => {
    const { client } = mockFetch({});
    render(<Board variants={withPlan} client={client} inspect={inspect} beforeStyles={before} />);
    const frames = screen.getAllByTitle(/^Variant [ABC] preview$/) as HTMLIFrameElement[];
    const win = frames[0]!.contentWindow!;
    const sent: unknown[] = [];
    const spy = vi.spyOn(win, "postMessage").mockImplementation((msg: unknown, origin?: unknown) => {
      // The tile's edit outline (#168) is covered by its own test.
      if ((msg as { type?: string }).type === "inspa:inspect") sent.push({ msg, origin });
    });
    expect(screen.getByTestId("styles-dense-pill-a").textContent).toContain("Reading styles…");

    fireEvent.load(frames[0]!);
    expect(sent).toEqual([
      {
        msg: { type: "inspa:inspect", version: 1, requestId: "dense-pill-a", ...inspect },
        origin: "http://localhost:5201",
      },
    ]);

    const reply = (data: unknown, origin = "http://localhost:5201") =>
      act(() => {
        window.dispatchEvent(new MessageEvent("message", { data, origin, source: win }));
      });
    const styles = { "background-color": "rgb(253, 230, 138)", "font-size": "12px" };
    // Wrong origin: ignored.
    reply({ type: "inspa:styles", version: 1, requestId: "dense-pill-a", found: true, styles }, "http://evil.test");
    expect(screen.getByTestId("styles-dense-pill-a").textContent).toContain("Reading styles…");
    reply({ type: "inspa:styles", version: 1, requestId: "dense-pill-a", found: true, styles });
    const box = screen.getByTestId("styles-dense-pill-a");
    expect(box.textContent).toContain("background-color rgba(0, 0, 0, 0) → rgb(253, 230, 138)");
    expect(box.textContent).not.toContain("font-size");

    // A reload of the preview (inspa:ready) asks again.
    reply({ type: "inspa:ready", version: 1, url: "http://localhost:5201/" });
    expect(sent).toHaveLength(2);
    spy.mockRestore();
  });

  it("outlines what each option changed in its tile and scrolls to it (#168), without an inspect target too", () => {
    const { client } = mockFetch({});
    const variants = [withPlan[0]!, { ...withPlan[1]!, diffs: [] }];
    render(<Board variants={variants} client={client} />);
    const frames = screen.getAllByTitle(/^Variant [AB] preview$/) as HTMLIFrameElement[];
    const sent: Array<{ i: number; msg: unknown; origin: unknown }> = [];
    const spies = frames.map((f, i) =>
      vi.spyOn(f.contentWindow!, "postMessage").mockImplementation((msg: unknown, origin?: unknown) => {
        sent.push({ i, msg, origin });
      }),
    );
    fireEvent.load(frames[0]!);
    fireEvent.load(frames[1]!);
    // Only the option with a diff is marked (B has nothing to outline); no inspect without a target.
    expect(sent).toEqual([
      {
        i: 0,
        msg: {
          type: "inspa:mark-edits",
          version: 1,
          requestId: "tile:dense-pill-a",
          marks: [{ file: "src/components/StatusPill.tsx", lines: [[1, 1]] }],
          scroll: true,
        },
        origin: "http://localhost:5201",
      },
    ]);
    // The overlay saying ready (a reload, hot reload of the page) marks again; other origins are ignored.
    const ready = (origin: string) =>
      act(() => {
        window.dispatchEvent(
          new MessageEvent("message", { data: { type: "inspa:ready", version: 1, url: origin + "/" }, origin, source: frames[0]!.contentWindow! }),
        );
      });
    ready("http://evil.test");
    expect(sent).toHaveLength(1);
    ready("http://localhost:5201");
    expect(sent).toHaveLength(2);
    expect((sent[1]!.msg as { type: string }).type).toBe("inspa:mark-edits");
    for (const s of spies) s.mockRestore();
  });

  it("says when the element isn't on the option's page, or nothing changed on it", () => {
    const { client } = mockFetch({});
    render(<Board variants={withPlan} client={client} inspect={inspect} beforeStyles={before} />);
    const frames = screen.getAllByTitle(/^Variant [ABC] preview$/) as HTMLIFrameElement[];
    const send = (i: number, data: unknown) =>
      act(() => {
        window.dispatchEvent(
          new MessageEvent("message", { data, origin: `http://localhost:${5201 + i}`, source: frames[i]!.contentWindow! }),
        );
      });
    send(1, { type: "inspa:styles", version: 1, requestId: "dense-pill-b", found: false });
    send(2, { type: "inspa:styles", version: 1, requestId: "dense-pill-c", found: true, styles: before });
    expect(screen.getByTestId("styles-dense-pill-b").textContent).toContain("isn't on this option's page");
    expect(screen.getByTestId("styles-dense-pill-c").textContent).toContain("No style changes");
  });

  it("full screen (#187) shows the option's direction and what it changed in a side panel", () => {
    const { client } = mockFetch({});
    render(<Board variants={withPlan} client={client} />);
    fireEvent.click(screen.getByRole("button", { name: "Open B full screen" }));
    const fs = screen.getByTestId("variant-fullscreen");
    expect(within(fs).getByTestId("fullscreen-direction").textContent).toBe("Zebra");
    // Closed by default, so the option shows at real size.
    expect(within(fs).queryByTestId("fullscreen-details")).toBeNull();
    fireEvent.click(within(fs).getByRole("button", { name: "View more" }));
    const details = within(fs).getByTestId("fullscreen-details");
    expect(within(details).getByTestId("plan-dense-pill-b").textContent).toContain("change 2");
    expect(within(details).getByTestId("outside-dense-pill-b").textContent).toContain("src/tokens.css");
    expect(within(details).getByTestId("result-dense-pill-b").textContent).toContain("Changed 1 file");
  });
});

describe("variant contrast guardrail (#281)", () => {
  const facts = {
    color: "rgb(255, 255, 255)",
    backgrounds: ["rgb(43, 89, 255)"],
    fontSize: "14px",
    fontWeight: "500",
    name: "Pay",
    nameFrom: "contents",
    role: "button",
    missingLabel: false,
    focusable: true,
    tabIndex: 0,
  };
  const v = { id: "a", url: "http://localhost:5174", branch: "inspa/x-a", changedFiles: ["src/A.tsx"] } as VariantInfo;

  it("warns on an option whose selected element now fails contrast", () => {
    render(
      <VariantChanges
        v={v}
        beforeA11y={facts}
        after={{ kind: "found", styles: {}, a11y: { ...facts, color: "rgb(43, 89, 255)" } }}
        inspecting
      />,
    );
    expect(screen.getByTestId("contrast-guard").textContent).toContain("now fails WCAG AA");
  });

  it("stays quiet when the option keeps contrast", () => {
    render(<VariantChanges v={v} beforeA11y={facts} after={{ kind: "found", styles: {}, a11y: facts }} inspecting />);
    expect(screen.queryByTestId("contrast-guard")).toBeNull();
  });
});

describe("<Board> Retry / More like this (#444)", () => {
  it("Retry swaps only that tile, shows it busy meanwhile, and the rest of the board stays usable", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const retried: VariantInfo = { ...three[1]!, id: "dense-pill-retry-b", branch: "inspa/dense-pill-retry-b", url: "http://localhost:5301/", summary: "Option B again", attempt: 2 };
    const { client, calls } = mockFetch({
      "POST /api/variants/regenerate": async () => {
        await gate;
        return { json: { variants: [three[0], retried, three[2]], replaced: { "dense-pill-b": retried.id }, failures: [] } };
      },
      "POST /api/variants/continue": () => ({ json: { ok: true, step: { n: 1, kind: "variant", summary: "option B" }, session: { steps: [{}, {}] } } }),
    });
    const onContinue = vi.fn();
    render(<Board variants={three} client={client} onContinue={onContinue} />);

    fireEvent.click(screen.getByRole("button", { name: "Retry B" }));
    expect(calls.at(-1)).toEqual({ path: "/api/variants/regenerate", body: { id: "dense-pill-b", mode: "retry" } });
    await waitFor(() => expect(tile("dense-pill-b").getAttribute("data-regenerating")).toBe("retry"));
    expect(within(tile("dense-pill-b")).getByTestId("regen-dense-pill-b").textContent).toBe("Retrying B…");
    expect((screen.getByRole("button", { name: "Retrying… B" }) as HTMLButtonElement).disabled).toBe(true);
    // Other tiles: can still be retried, opened and annotated; Pick waits for the retry.
    expect((screen.getByRole("button", { name: "Retry A" }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole("button", { name: "Open A full screen" }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByLabelText("Notes for A") as HTMLTextAreaElement).disabled).toBe(false);
    expect((screen.getByRole("button", { name: "Pick A" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "More like this: A" }) as HTMLButtonElement).disabled).toBe(true);
    const aFrame = screen.getByTitle("Variant A preview");

    await act(async () => release());
    await waitFor(() => expect(screen.getByTestId("variant-dense-pill-retry-b")).toBeTruthy());
    expect(screen.queryByTestId("variant-dense-pill-b")).toBeNull();
    expect(screen.getByTitle("Variant B preview").getAttribute("src")).toBe("http://localhost:5301/");
    expect(screen.getByTestId("attempt-dense-pill-retry-b").textContent).toBe("try 2");
    // A is the same iframe (not reloaded).
    expect(screen.getByTitle("Variant A preview")).toBe(aFrame);
    expect(screen.getAllByTestId(/^pick-/).map((b) => b.textContent)).toEqual(["Pick A", "Pick B", "Pick C"]);

    // Pick works on the retried option exactly as on an original one.
    fireEvent.click(screen.getByRole("button", { name: "Pick B" }));
    await waitFor(() => expect(onContinue).toHaveBeenCalled());
    expect(calls.at(-1)).toEqual({ path: "/api/variants/continue", body: { id: "dense-pill-retry-b" } });
    expect(onContinue.mock.calls[0]![0]).toMatchObject({ id: "dense-pill-retry-b" });
  });

  it("More like this keeps the tile and replaces the others", async () => {
    const like = (l: string): VariantInfo => ({
      id: `dense-pill-like-b-${l}`,
      letter: l,
      branch: `inspa/dense-pill-like-b-${l}`,
      url: `http://localhost:54${l === "a" ? "01" : "03"}/`,
      basedOn: "b",
      direction: { name: `Like B #${l === "a" ? 1 : 2}`, changes: [] },
    });
    const { client, calls } = mockFetch({
      "POST /api/variants/regenerate": () => ({
        json: {
          variants: [like("a"), three[1], like("c")],
          replaced: { "dense-pill-a": "dense-pill-like-b-a", "dense-pill-c": "dense-pill-like-b-c" },
          failures: [],
        },
      }),
    });
    render(<Board variants={three} client={client} />);
    fireEvent.click(screen.getByRole("button", { name: "More like this: B" }));
    expect(calls.at(-1)).toEqual({ path: "/api/variants/regenerate", body: { id: "dense-pill-b", mode: "more" } });
    await waitFor(() => expect(screen.getByTestId("variant-dense-pill-like-b-a")).toBeTruthy());
    expect(screen.getByTestId("variant-dense-pill-b")).toBeTruthy();
    expect(screen.getByTestId("direction-dense-pill-like-b-c").textContent).toBe("Like B #2");
    expect(screen.queryByTestId("variant-dense-pill-a")).toBeNull();
  });

  it("shows a failed retry on its tile and keeps the old option", async () => {
    const { client } = mockFetch({
      "POST /api/variants/regenerate": () => ({ status: 500, json: { error: "Retry of option C failed: agent exploded" } }),
    });
    render(<Board variants={three} client={client} />);
    fireEvent.click(screen.getByRole("button", { name: "Retry C" }));
    await waitFor(() => expect(screen.getByTestId("regen-error-dense-pill-c").textContent).toMatch(/agent exploded/));
    expect(screen.getByTestId("variant-dense-pill-c").getAttribute("data-regenerating")).toBeNull();
    expect((screen.getByRole("button", { name: "Pick C" }) as HTMLButtonElement).disabled).toBe(false);
  });
});
