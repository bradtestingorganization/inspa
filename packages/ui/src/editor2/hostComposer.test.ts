import { createDocStore, createRunsStore, type ComposerPrompt } from "@inspa/editor";
import { describe, expect, it, vi } from "vitest";
import type { AppRoute } from "../api.js";
import { agentConnected, composerAgentOf, createPrompt, hostMentionables, promptContext, routeSrc } from "./hostComposer.js";
import type { PromptDetail } from "./hostRuns.js";

const ROUTES: AppRoute[] = [
  {
    path: "/",
    label: "Home",
    dynamic: false,
    source: "router",
    file: "src/App.tsx",
    line: 12,
  },
  {
    path: "/invoices",
    label: "Invoices",
    dynamic: false,
    source: "router",
    file: "src/App.tsx",
    line: 14,
  },
];

function setup() {
  const doc = createDocStore();
  doc.setState({
    frames: [
      {
        id: "a",
        name: "Invoices",
        route: "/invoices",
        x: 0,
        y: 0,
        w: 100,
        h: 100,
        src: "http://x/invoices",
      },
      {
        id: "b",
        name: "Home",
        route: "/",
        x: 0,
        y: 0,
        w: 100,
        h: 100,
        src: "http://x/",
      },
      {
        id: "c",
        name: "Settings",
        route: "/settings",
        x: 0,
        y: 0,
        w: 100,
        h: 100,
        src: "http://x/settings",
      },
      {
        id: "d",
        name: "New screen",
        route: "",
        x: 0,
        y: 0,
        w: 100,
        h: 100,
        src: null,
        draft: true,
      },
    ],
  });
  const runs = { store: createRunsStore() };
  const sent: PromptDetail[] = [];
  const getRoutes = vi.fn(async () => ({
    router: "react-router" as const,
    routes: ROUTES,
  }));
  const prompt = createPrompt({
    api: { getRoutes },
    doc,
    runs,
    dispatch: (d) => sent.push(d),
  });
  return { prompt, sent, runs, getRoutes };
}

const p = (frameId: string | null, extra: Partial<ComposerPrompt> = {}): ComposerPrompt => ({
  text: "Overdue rows louder",
  target: { frameId, name: "" },
  mode: "visual",
  x3: false,
  agent: "claude",
  mentions: [],
  ...extra,
});

describe("hostComposer", () => {
  it("counts the fake agent and a signed-in agent as connected, not a signed-out one", () => {
    expect(agentConnected({ agent: "fake", signIn: null })).toBe(true);
    expect(agentConnected({ agent: "claude", signIn: { signedIn: true } })).toBe(true);
    expect(agentConnected({ agent: "claude", signIn: { signedIn: false } })).toBe(false);
    expect(agentConnected(null)).toBe(false);
    expect(composerAgentOf("openai")).toBe("codex");
    expect(composerAgentOf("fake")).toBeUndefined();
  });

  it("resolves a frame's route to where it is declared, exact match only", () => {
    expect(routeSrc(ROUTES, "/invoices")).toBe("src/App.tsx:14");
    expect(routeSrc(ROUTES, "/invoices/1")).toBeNull();
  });

  it("sends one prompt per target with the route's source, fetching the routes once", async () => {
    const { prompt, sent, getRoutes } = setup();
    await prompt(p("a"));
    await prompt(p("b"));
    expect(sent.map((d) => ({ ...d, selection: d.selection.src }))).toEqual([
      { prompt: "Overdue rows louder", selection: "src/App.tsx:14", context: "Screen: Invoices (/invoices)", route: "/invoices" },
      { prompt: "Overdue rows louder", selection: "src/App.tsx:12", context: "Screen: Home (/)", route: "/" },
    ]);
    expect(sent[0]!.selection).toMatchObject({ label: "Invoices", rect: { width: 100, height: 100 } });
    expect(getRoutes).toHaveBeenCalledTimes(1);
  });

  it("takes the route's declaration, never a link to it", () => {
    const link: AppRoute = { path: "/invoices", label: "Invoices", dynamic: false, source: "link", file: "src/Sidebar.tsx", line: 3 };
    expect(routeSrc([link, ...ROUTES], "/invoices")).toBe("src/App.tsx:14");
    expect(routeSrc([link], "/invoices")).toBeNull();
  });

  it("carries the screen and the mentions as context the card doesn't show, not @agent", async () => {
    const { prompt, sent } = setup();
    const mentions = [
      { kind: "token" as const, id: "color.danger", label: "color.danger" },
      { kind: "agent" as const, id: "codex", label: "Codex" },
    ];
    await prompt(p("a", { mentions }));
    expect(sent[0]!.prompt).toBe("Overdue rows louder");
    expect(sent[0]!.context).toBe("Screen: Invoices (/invoices)\nContext: token color.danger");
    expect(promptContext({ name: "Home", route: "/" }, [])).toBe("Screen: Home (/)");
  });

  it("fails visibly, never with a made-up location: no target, a draft, an unknown route, ×3", async () => {
    const { prompt, sent, runs } = setup();
    await prompt(p(null));
    await prompt(p("d"));
    await prompt(p("c"));
    await prompt(p("a", { x3: true }));
    expect(sent).toEqual([]);
    const cards = runs.store.getState().runs;
    expect(cards.map((r) => r.state)).toEqual(["failed", "failed", "failed", "failed"]);
    expect(cards.map((r) => r.error)).toEqual([
      "Select a screen to change first.",
      "New screen isn't in the app yet, so there's no code to change.",
      "Couldn't tell which file draws Settings (/settings), so nothing was changed.",
      "Three options aren't available from the composer yet. Turn ×3 off to send one.",
    ]);
  });

  it("offers the project's tokens and components to the @ list", async () => {
    const m = await hostMentionables({
      getTokens: async () =>
        ({
          files: [],
          tokens: [{ name: "color.danger", value: "#c00" }],
        }) as never,
      getComponents: async () => [{ name: "StatusPill" }] as never,
    });
    expect(m).toEqual([
      { kind: "token", id: "color.danger", label: "color.danger" },
      { kind: "component", id: "StatusPill", label: "StatusPill" },
    ]);
  });
});
