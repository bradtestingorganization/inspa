import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDepthStore, type Depth } from "./depth.js";
import { EXPLORE_PROJECT_COPY, ExploreProject, type ExploreDesignSystemSummary } from "./ExploreProject.js";
import { gitWordsIn } from "./shell.js";

function store(depth: Depth) {
  const s = createDepthStore(undefined);
  s.set(depth);
  return s;
}

const repo: ExploreDesignSystemSummary = {
  source: "repo",
  components: ["Button", "Card", "Badge", "Table", "Tabs", "Avatar", "Dialog", "Field"].map((name) => ({ name })),
  tokens: [{ name: "--color-accent" }, { name: "--space-4" }],
};
const starter: ExploreDesignSystemSummary = { source: "starter", components: [], tokens: [] };

describe("ExploreProject (#448)", () => {
  afterEach(cleanup);

  it("in Simple starts from the repo's components, with no route or git words", () => {
    render(<ExploreProject designSystem={repo} store={store("simple")} />);
    const card = screen.getByTestId("explore-project");
    expect(card.getAttribute("data-source")).toBe("repo");
    expect(screen.getByTestId("explore-project-from").textContent).toBe("8 components from your design system");
    const items = [...screen.getByTestId("explore-project-components").querySelectorAll("li")].map((li) => li.textContent);
    expect(items).toEqual(["Button", "Card", "Badge", "Table", "Tabs", "Avatar", "and 2 more"]);
    expect(screen.getByTestId("explore-project-empty").textContent).toBe("No pages found yet");
    const text = card.textContent ?? "";
    expect(gitWordsIn(text)).toEqual([]);
    expect(text).not.toMatch(/route|token|working tree|harness/i);
    expect(text).toContain("Make it real");
  });

  it("in Simple falls back to the inspa starter kit when the repo has no components", () => {
    render(<ExploreProject designSystem={starter} store={store("simple")} />);
    expect(screen.getByTestId("explore-project").getAttribute("data-source")).toBe("starter");
    expect(screen.getByTestId("explore-project-from").textContent).toBe(EXPLORE_PROJECT_COPY.simple.fromStarter);
    expect(screen.queryByTestId("explore-project-components")).toBeNull();
    const text = screen.getByTestId("explore-project").textContent ?? "";
    expect(gitWordsIn(text)).toEqual([]);
    expect(text).not.toMatch(/route|token/i);
  });

  it("in Pro names components, tokens and routes", () => {
    render(<ExploreProject designSystem={repo} store={store("pro")} />);
    expect(screen.getByTestId("explore-project-from").textContent).toBe("The repo's design system: 8 components, 2 tokens");
    expect(screen.getByTestId("explore-project-empty").textContent).toBe("No routes yet");
    expect(screen.getByTestId("explore-project").textContent).toContain("drafts harness");
  });

  it("hides the empty line once there are drafts, and starts exploring on click", () => {
    const onStart = vi.fn();
    render(<ExploreProject designSystem={repo} draftCount={2} onStart={onStart} store={store("simple")} />);
    expect(screen.queryByTestId("explore-project-empty")).toBeNull();
    fireEvent.click(screen.getByTestId("explore-project-start"));
    expect(onStart).toHaveBeenCalledTimes(1);
  });
});
