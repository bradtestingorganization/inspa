import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Board } from "./Board.js";
import { ThreadView } from "./Thread.js";
import type { VariantInfo } from "./variantsApi.js";
import { createVariantsClient } from "./variantsApi.js";
import { headlineOf, MAX_HEADLINE, ViewMore } from "./ViewMore.js";

beforeEach(() => sessionStorage.clear());
afterEach(cleanup);

const details = (id: string) => screen.getByTestId(id) as HTMLDetailsElement;

describe("headlineOf (#334)", () => {
  it("prefers the agent's headline, else the summary's first sentence, cut to ~90 characters", () => {
    expect(headlineOf("Long technical text.", "Bolder header")).toBe("Bolder header");
    expect(headlineOf("Made it bigger. Edited src/App.tsx:4.")).toBe("Made it bigger");
    const s = headlineOf("x ".repeat(100));
    expect(s.length).toBeLessThanOrEqual(MAX_HEADLINE);
    expect(s.endsWith("…")).toBe(true);
  });
});

describe("<ViewMore> (#334)", () => {
  it("is collapsed by default and remembers being opened for the session", () => {
    const { unmount } = render(<ViewMore testId="m">technical</ViewMore>);
    expect(details("m").open).toBe(false);
    expect(within(details("m")).getByText("View more")).toBeTruthy();
    details("m").open = true;
    fireEvent(details("m"), new Event("toggle"));
    expect(within(details("m")).getByText("View less")).toBeTruthy();
    unmount();
    render(<ViewMore testId="m">technical</ViewMore>);
    expect(details("m").open).toBe(true);
    details("m").open = false;
    fireEvent(details("m"), new Event("toggle"));
    expect(sessionStorage.getItem("inspa:view-more")).toBe("0");
  });
});

const option: VariantInfo = {
  id: "bolder-a",
  letter: "a",
  branch: "inspa/bolder-a",
  url: "http://localhost:5301/",
  changedFiles: ["src/layout/PageHeader.tsx"],
  summary: "Warm: FakeAgent set data-inspa-edit=\"a\" and backgroundColor var(--inspa-fake-a) on <h1> at src/layout/PageHeader.tsx:5",
  headline: "Warm: new background colour on the selected element",
  direction: { name: "Warm", changes: ["background var(--inspa-fake-a)"] },
  outsideScope: [],
  diffs: [{ file: "src/layout/PageHeader.tsx", status: "modified", diff: "@@ -1 +1 @@\n-a\n+b", added: 1, removed: 1, line: 1 }],
  findings: [],
};

describe("variant tiles (#334)", () => {
  it("show the headline first and keep files, plan and diff behind View more", () => {
    render(<Board variants={[option]} client={createVariantsClient("", (async () => new Response("{}")) as typeof fetch)} />);
    expect(screen.getByTestId("headline-bolder-a").textContent).toBe("Warm: new background colour on the selected element");
    const more = details("more-bolder-a");
    expect(more.open).toBe(false);
    expect(more.contains(screen.getByTestId("plan-bolder-a"))).toBe(true);
    expect(more.contains(screen.getByTestId("result-bolder-a"))).toBe(true);
    expect(within(more).getByText(/FakeAgent set/)).toBeTruthy();
    // The headline itself never names a file.
    expect(screen.getByTestId("headline-bolder-a").textContent).not.toContain(".tsx");
  });

  it("full screen shows the headline; View more opens the details with the full summary", () => {
    render(<Board variants={[option]} client={createVariantsClient("", (async () => new Response("{}")) as typeof fetch)} />);
    fireEvent.click(screen.getByRole("button", { name: "Open A full screen" }));
    const fs = screen.getByTestId("variant-fullscreen");
    expect(within(fs).getByTestId("fullscreen-summary").textContent).toContain("Warm: new background colour");
    expect(within(fs).getByTestId("fullscreen-summary").textContent).not.toContain("PageHeader.tsx");
    fireEvent.click(within(fs).getByRole("button", { name: "View more" }));
    expect(within(fs).getByTestId("fullscreen-details").textContent).toContain("FakeAgent set");
    expect(within(fs).getByRole("button", { name: "View less" })).toBeTruthy();
  });
});

describe("prompt thread (#334)", () => {
  it("shows the headline in the status and the summary and files behind View more", () => {
    render(
      <ThreadView
        entries={[
          {
            id: "t1",
            prompt: "warmer",
            selection: { src: "src/App.tsx:3" },
            status: "done",
            progress: [],
            summary: "FakeAgent set data-inspa-edit on <h1> at src/App.tsx:3",
            headline: "New background colour on the selected element",
            files: ["src/App.tsx"],
          },
        ]}
        busy={false}
        onRetry={() => {}}
        onEditRerun={() => {}}
      />,
    );
    expect(screen.getByTestId("thread-status").textContent).toContain("New background colour on the selected element");
    expect(screen.getByTestId("thread-status").textContent).not.toContain("src/App.tsx");
    const more = details("thread-more");
    expect(more.open).toBe(false);
    expect(more.contains(screen.getByTestId("thread-files"))).toBe(true);
    expect(screen.getByTestId("thread-summary").textContent).toContain("src/App.tsx:3");
  });
});
