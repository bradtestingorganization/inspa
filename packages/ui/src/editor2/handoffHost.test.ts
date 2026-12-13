// Push in the Send to dev sheet (#722 acceptance 3, #1067): "I ship code"'s Push asks the daemon for a push-only
// hand-off and says "Branch pushed" with the pull request one click away; the primary action still opens one.
import type { SessionStore } from "@inspa/editor";
import { describe, expect, it, vi } from "vitest";
import type { InspaApi } from "../api.js";
import { handoffCommands } from "./handoffHost.js";

function fakeApi(handoff: Record<string, unknown>) {
  const sessionHandoff = vi.fn(async () => ({ handoff: { branch: "inspa/s1", ...handoff }, kept: "inspa/s1" }));
  const api = { getSession: vi.fn(async () => null), sessionHandoff } as unknown as InspaApi;
  return { api, sessionHandoff };
}
const store = { getState: () => ({ project: "ledgerly", session: "s1" }) } as unknown as SessionStore;

describe("handoffCommands › sendHandoff", () => {
  it("Push sends push: true and answers Branch pushed with Open pull request one click away", async () => {
    const { api, sessionHandoff } = fakeApi({ pushed: true, prUrl: null, compareUrl: "https://example.test/compare/inspa/s1" });
    const r = await handoffCommands(api, store).sendHandoff!({ exclude: [2], notes: "For QA", kind: "push" });
    expect(sessionHandoff).toHaveBeenCalledWith({ exclude: [2], notes: "For QA", push: true });
    expect(r).toEqual({ text: "Branch pushed: inspa/s1", url: "https://example.test/compare/inspa/s1", urlLabel: "Open pull request" });
  });

  it("a Push that couldn't reach the remote shows the manual steps", async () => {
    const { api } = fakeApi({ manualReason: "The push didn't go through", manualSteps: "git push origin inspa/s1" });
    const r = await handoffCommands(api, store).sendHandoff!({ exclude: [], notes: "", kind: "push" });
    expect(r).toEqual({ text: "The push didn't go through", manual: "git push origin inspa/s1" });
  });

  it("Open pull request (kind pr) never asks for a push-only hand-off", async () => {
    const { api, sessionHandoff } = fakeApi({ prUrl: "https://example.test/pull/7" });
    const r = await handoffCommands(api, store).sendHandoff!({ exclude: [], notes: "", kind: "pr" });
    expect(sessionHandoff).toHaveBeenCalledWith({ exclude: [] });
    expect(r).toMatchObject({ text: "Sent to dev", url: "https://example.test/pull/7" });
  });

  it("Send to dev's results carry no git words (it is seen without I ship code)", async () => {
    const GIT = /\b(PR|MR|branch|commit|pull|push|merge|rebase|diff)\b/i;
    for (const handoff of [{ prUrl: "https://example.test/pull/7" }, { prUrl: null, compareUrl: "https://example.test/compare/x" }]) {
      const { api } = fakeApi(handoff);
      const r = await handoffCommands(api, store).sendHandoff!({ exclude: [], notes: "", kind: "pr" });
      expect(`${r.text} ${r.urlLabel ?? ""}`).not.toMatch(GIT);
    }
  });
});
