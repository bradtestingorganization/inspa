// The Decisions panel on ⌘7 (#687, master doc › E15 › PN-10): it reads /api/decisions through the host, sends the
// search per key, filters by screen or component from `about`, shows the chosen take and why, the losers with a
// Rejected chip and their reasons, the criteria and the votes, and links to the draft, explore draft and step.
import { Editor, createDocStore, createSessionStore, createViewStore, type DecisionQuery, type EditorCommands } from "@inspa/editor";
import type { Decision } from "@inspa/protocol";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { decisionsCommands, decisionsPath } from "./decisionsHost.js";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const PICK: Decision = {
  id: "draft:pill",
  kind: "draft",
  name: "Status pill",
  when: "2026-11-22T10:00:00Z",
  who: { person: "Maya" },
  about: { screen: "/invoices", component: "StatusPill" },
  chosen: { letter: "A", summary: "tinted row", why: "scans fastest on a long list" },
  losers: [
    { letter: "B", summary: "pill only", reasons: ["too quiet"], lives: { kind: "explore-draft", id: "pill-b", session: "s1" } },
    { letter: "C", summary: "grouped", reasons: [], lives: { kind: "draft", draft: "pill", letter: "C" } },
  ],
  criteria: ["scannability", "fewer clicks"],
  votes: [
    { letter: "A", who: "Maya", reason: "reads at a glance" },
    { letter: "A", who: "Sam" },
  ],
  links: { draft: "pill", step: 3, session: "s1" },
};

const OTHER: Decision = {
  ...PICK,
  id: "pick:s1:onboarding",
  kind: "flow",
  name: "Onboarding",
  about: { screen: "/welcome" },
  chosen: { letter: "B", summary: "one step", why: "shorter" },
  losers: [],
  criteria: [],
  votes: [],
  links: {},
};

/** A fake daemon: searches the words like the index does, and narrows by screen or component. */
function fakeLoad(all: Decision[]) {
  return vi.fn(async (q: DecisionQuery) =>
    all.filter(
      (d) =>
        (!q.q || JSON.stringify(d).toLowerCase().includes(q.q.toLowerCase())) &&
        (!q.screen || d.about.screen === q.screen) &&
        (!q.component || d.about.component === q.component),
    ),
  );
}

async function mount(commands: EditorCommands) {
  const session = createSessionStore({ project: "Ledgerly", app: { state: "running", url: "http://localhost:5173" } });
  const view = createViewStore({ reducedMotion: true, depth: "repo" });
  render(<Editor session={session} view={view} doc={createDocStore({ frames: [], loaded: true })} commands={commands} />);
  await act(async () => {
    fireEvent.keyDown(document.body, { code: "Digit7", key: "7", metaKey: true, bubbles: true });
  });
  return screen.getByTestId("editor-panel");
}

describe("the Decisions panel (PN-10)", () => {
  it("opens on ⌘7 and shows every pick from the route, newest first, with its parts", async () => {
    const load = fakeLoad([PICK, OTHER]);
    const panel = await mount({ loadDecisions: load });
    expect(panel.getAttribute("data-panel")).toBe("decisions");
    const rows = await within(panel).findAllByTestId("decision-row");
    expect(rows.map((r) => r.dataset.id)).toEqual(["draft:pill", "pick:s1:onboarding"]);
    const row = rows[0]!;
    expect(row.textContent).toContain("Status pill · A · tinted row");
    expect(within(row).getByTestId("decision-why").textContent).toBe("scans fastest on a long list");
    expect(
      within(row)
        .getAllByTestId("decision-loser")
        .map((b) => b.textContent),
    ).toEqual(["B · pill only", "C · grouped"]);
    expect(within(row).getAllByTestId("decision-rejected")).toHaveLength(2);
    expect(within(row).getByTestId("decision-loser-reason").textContent).toBe("too quiet");
    expect(within(row).getByTestId("decision-criteria").textContent).toBe("Picked for: scannability, fewer clicks");
    expect(within(row).getByTestId("decision-votes").textContent).toContain('A · Maya: "reads at a glance"');
    expect(within(row).getByTestId("decision-meta").textContent).toBe("StatusPill · Maya · 22 Nov");
    expect(screen.getByTestId("editor-panel-count").textContent).toBe("2");
  });

  it("sends the search per key and finds a week-old pick by a word from its reason", async () => {
    const load = fakeLoad([PICK, OTHER]);
    const panel = await mount({ loadDecisions: load });
    await within(panel).findAllByTestId("decision-row");
    await act(async () => {
      fireEvent.change(screen.getByTestId("decisions-search"), { target: { value: "scan" } });
    });
    expect(load).toHaveBeenLastCalledWith({ q: "scan" });
    expect(
      within(panel)
        .getAllByTestId("decision-row")
        .map((r) => r.dataset.id),
    ).toEqual(["draft:pill"]);
    await act(async () => {
      fireEvent.change(screen.getByTestId("decisions-search"), { target: { value: "zebra" } });
    });
    expect(within(panel).getByTestId("decisions-empty").textContent).toContain("No picks match");
  });

  it("filters by the screens and components the picks are about", async () => {
    const load = fakeLoad([PICK, OTHER]);
    const panel = await mount({ loadDecisions: load });
    await within(panel).findAllByTestId("decision-row");
    const screens = screen.getByTestId("decisions-screen") as HTMLSelectElement;
    expect([...screens.options].map((o) => o.value)).toEqual(["", "/invoices", "/welcome"]);
    expect([...(screen.getByTestId("decisions-component") as HTMLSelectElement).options].map((o) => o.value)).toEqual(["", "StatusPill"]);
    await act(async () => {
      fireEvent.change(screens, { target: { value: "/welcome" } });
    });
    expect(load).toHaveBeenLastCalledWith({ screen: "/welcome" });
    expect(
      within(panel)
        .getAllByTestId("decision-row")
        .map((r) => r.dataset.id),
    ).toEqual(["pick:s1:onboarding"]);
  });

  it("links each row to its draft, a loser's explore draft and the History step", async () => {
    const open = vi.fn();
    const panel = await mount({ loadDecisions: fakeLoad([PICK]), openDecision: open });
    const row = (await within(panel).findAllByTestId("decision-row"))[0]!;
    fireEvent.click(within(row).getAllByTestId("decision-loser")[0]!);
    expect(open).toHaveBeenLastCalledWith({ kind: "explore-draft", id: "pill-b" }, PICK);
    fireEvent.click(within(row).getAllByTestId("decision-loser")[1]!);
    expect(open).toHaveBeenLastCalledWith({ kind: "draft", draft: "pill", letter: "C" }, PICK);
    fireEvent.click(within(row).getByTestId("decision-open-draft"));
    expect(open).toHaveBeenLastCalledWith({ kind: "draft", draft: "pill" }, PICK);
    fireEvent.click(within(row).getByTestId("decision-open-step"));
    expect(open).toHaveBeenLastCalledWith({ kind: "step", step: 3, session: "s1" }, PICK);
  });

  it("names the row's controls as its menu names their items (E12 SF-3)", async () => {
    const panel = await mount({ loadDecisions: fakeLoad([PICK]), openDecision: vi.fn() });
    const row = (await within(panel).findAllByTestId("decision-row"))[0]!;
    const names = [
      within(row).getByTestId("decision-open-draft").getAttribute("aria-label"),
      within(row).getByTestId("decision-open-step").getAttribute("aria-label"),
      ...within(row)
        .getAllByTestId("decision-loser")
        .map((b) => b.getAttribute("data-tip")),
    ];
    expect(names).toEqual(["Open the draft", "Open step 3", "Open option B", "Open option C"]);
    expect(within(row).getByTestId("decision-open-draft").getAttribute("data-tip")).toBe("Open the draft");
  });

  it("shows the empty state, and the route's refusal with Try again", async () => {
    let fail = true;
    const load = vi.fn(async () => {
      if (fail) throw new Error("decisions-failed");
      return [] as Decision[];
    });
    const panel = await mount({ loadDecisions: load });
    expect((await within(panel).findByTestId("decisions-error")).textContent).toContain("decisions-failed");
    fail = false;
    await act(async () => {
      fireEvent.click(within(panel).getByText("Try again"));
    });
    expect(within(panel).getByTestId("decisions-empty").textContent).toContain("No picks yet");
  });

  it("has no git words in the panel", async () => {
    const panel = await mount({ loadDecisions: fakeLoad([PICK, OTHER]) });
    await within(panel).findAllByTestId("decision-row");
    expect(panel.textContent).not.toMatch(/\b(PR|MR|branch|commit|pull|push|merge|rebase|diff)\b/i);
  });
});

describe("decisionsHost", () => {
  it("builds the route's query with only the parts that are set", () => {
    expect(decisionsPath({})).toBe("/api/decisions");
    expect(decisionsPath({ q: "scan fast", screen: "/invoices" })).toBe("/api/decisions?q=scan+fast&screen=%2Finvoices");
  });

  it("reads `decisions` from the reply and throws the route's reason on a refusal", async () => {
    const ok = vi.fn(async () => new Response(JSON.stringify({ decisions: [PICK] }), { status: 200 }));
    await expect(decisionsCommands(ok as unknown as typeof fetch).loadDecisions!({ component: "StatusPill" })).resolves.toEqual([PICK]);
    expect(ok).toHaveBeenCalledWith("/api/decisions?component=StatusPill");
    const bad = vi.fn(async () => new Response(JSON.stringify({ ok: false, error: "decisions-failed" }), { status: 500 }));
    await expect(decisionsCommands(bad as unknown as typeof fetch).loadDecisions!({})).rejects.toThrow("decisions-failed");
  });
});
