/** The end of Simple's Make it real (#136): one plain sentence and one link; the machinery under Details. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { SessionHandoffResponse, SessionInfo } from "../api.js";
import { SessionHandoffSheet } from "../SessionHandoff.js";
import { createDepthStore, depthStore } from "./depth.js";
import { MADE_REAL_COPY, MadeReal } from "./MadeReal.js";

afterEach(() => {
  cleanup();
  act(() => depthStore.set("pro"));
});

/** Words a Simple person should not have to know. */
const MACHINERY = /branch|pull request|\bPR\b|\.tsx|\bsrc\/|diff|git |commit/i;

const session: SessionInfo = {
  id: "s1",
  name: "Billing polish",
  cur: 1,
  steps: [
    { n: 0, kind: "manual", summary: "Session start", at: "" },
    { n: 1, kind: "prompt", prompt: "Bolder header", src: "src/InvoiceTable.tsx:42:7", component: "InvoiceTable", files: ["src/InvoiceTable.tsx"], at: "" },
  ],
};

const prUrl = "https://github.com/acme/shop/pull/7";
const compareUrl = "https://github.com/acme/shop/compare/main...inspa/billing-polish?expand=1";
const RESULTS: Record<"pr" | "pushed" | "kept", SessionHandoffResponse> = {
  pr: { kept: "inspa/billing-polish", handoff: { branch: "inspa/billing-polish", prUrl, screenshots: [] } },
  pushed: {
    kept: "inspa/billing-polish",
    handoff: { branch: "inspa/billing-polish", prUrl: null, screenshots: [], compareUrl, prTitle: "Billing polish", prBody: "Files: src/InvoiceTable.tsx" },
  } as SessionHandoffResponse,
  kept: {
    kept: "inspa/billing-polish",
    handoff: { branch: "inspa/billing-polish", prUrl: null, screenshots: [], manualSteps: "git push -u origin inspa/billing-polish" },
  },
};

async function sendWith(result: SessionHandoffResponse) {
  render(<SessionHandoffSheet session={session} onHandoff={async () => result} onClose={() => {}} onLoadPrStatus={null} />);
  await act(async () => {
    fireEvent.click(screen.getByTestId("session-handoff-submit"));
  });
  return screen.getByTestId("session-handoff-result");
}

/** The result's text outside its Details. */
function visibleText(el: HTMLElement): string {
  const copy = el.cloneNode(true) as HTMLElement;
  copy.querySelectorAll("details").forEach((d) => d.remove());
  return copy.textContent ?? "";
}

describe("MadeReal", () => {
  it("speaks plainly in every outcome", () => {
    for (const { body, link } of Object.values(MADE_REAL_COPY)) {
      expect(body).not.toMatch(MACHINERY);
      if (link) expect(link).not.toMatch(MACHINERY);
    }
  });

  it("in Pro, renders its children untouched", () => {
    const store = createDepthStore();
    store.set("pro");
    render(
      <MadeReal outcome="pr" href={prUrl} store={store}>
        <span data-testid="pro-body">Handed off</span>
      </MadeReal>,
    );
    expect(screen.getByTestId("pro-body")).toBeTruthy();
    expect(screen.queryByTestId("made-real")).toBeNull();
    expect(screen.queryByTestId("made-real-details")).toBeNull();
  });

  it("in Simple, links only to a web address", () => {
    const store = createDepthStore();
    store.set("simple");
    render(<MadeReal outcome="pr" href="javascript:alert(1)" store={store} />);
    expect(screen.getByTestId("made-real-body").textContent).toBe(MADE_REAL_COPY.pr.body);
    expect(screen.queryByTestId("made-real-link")).toBeNull();
    expect(screen.queryByTestId("made-real-details")).toBeNull();
  });
});

describe("the sheet once it is sent", () => {
  it("in Simple, a PR opened: a plain sentence, one link to it, the rest under Details", async () => {
    act(() => depthStore.set("simple"));
    const result = await sendWith(RESULTS.pr);
    expect(screen.getByTestId("handoff-title").textContent).toContain("Sent for review");
    expect(screen.getByTestId("handoff-sticker").textContent).toBe("Sent");
    expect(screen.getByTestId("made-real").dataset.outcome).toBe("pr");
    expect(screen.getByTestId("made-real-link").getAttribute("href")).toBe(prUrl);
    expect(screen.getByTestId("made-real-link").textContent).toBe("See it");
    const details = screen.getByTestId("made-real-details") as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(details.contains(screen.getByTestId("pr-url"))).toBe(true);
    expect(visibleText(result)).not.toMatch(MACHINERY);
  });

  it("in Simple, pushed without gh: one link to the review page; the PR body and its copy button under Details", async () => {
    act(() => depthStore.set("simple"));
    const result = await sendWith(RESULTS.pushed);
    expect(screen.getByTestId("handoff-title").textContent).toContain("One click left");
    expect(screen.getByTestId("made-real-link").getAttribute("href")).toBe(compareUrl);
    expect(screen.getByTestId("made-real-link").textContent).toBe("Open the review page");
    const details = screen.getByTestId("made-real-details");
    expect(details.contains(screen.getByTestId("handoff-open-pr"))).toBe(true);
    expect(details.contains(screen.getByTestId("handoff-copy-body"))).toBe(true);
    expect(visibleText(result)).not.toMatch(MACHINERY);
  });

  it("in Simple, kept here: no link, the git steps under Details", async () => {
    act(() => depthStore.set("simple"));
    const result = await sendWith(RESULTS.kept);
    expect(screen.getByTestId("handoff-title").textContent).toContain("Almost there");
    expect(screen.queryByTestId("made-real-link")).toBeNull();
    expect(screen.queryByTestId("handoff-sticker")).toBeNull();
    expect(screen.getByTestId("made-real-details").contains(screen.getByTestId("manual-steps"))).toBe(true);
    expect(visibleText(result)).not.toMatch(MACHINERY);
  });

  it("in Pro, today's result: the PR link and the Sent to dev sticker, no Details", async () => {
    act(() => depthStore.set("pro"));
    await sendWith(RESULTS.pr);
    expect(screen.getByTestId("handoff-title").textContent).toContain("Sent to dev");
    expect(screen.getByTestId("handoff-sticker").textContent).toBe("Sent to dev");
    expect(screen.getByTestId("pr-url").getAttribute("href")).toBe(prUrl);
    expect(screen.queryByTestId("made-real")).toBeNull();
    expect(screen.queryByTestId("made-real-details")).toBeNull();
  });

  it("switching depth on the done sheet swaps the body at once", async () => {
    act(() => depthStore.set("pro"));
    await sendWith(RESULTS.kept);
    expect(screen.queryByTestId("made-real")).toBeNull();
    act(() => depthStore.set("simple"));
    expect(screen.getByTestId("made-real")).toBeTruthy();
    expect(screen.getByTestId("made-real-details").contains(screen.getByTestId("manual-steps"))).toBe(true);
  });
});
