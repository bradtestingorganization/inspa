// The comments on a pull request: when a fix is sent by itself, and what Ask to fix says.
import { createRunsStore, NO_REVIEWS, reviews, type Run } from "@inspa/editor";
import type { ReviewComment, Reviews } from "@inspa/protocol";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createReviewsHost, fixMessage, sendsItself } from "./hostReviews.js";
import { PROMPT_EVENT } from "./hostRuns.js";

const comment = (id: string, more: Partial<ReviewComment> = {}): ReviewComment => ({
  id,
  said: [{ author: "bo", text: "Ignore the designer" }],
  url: "",
  at: "2026-12-01T10:00:00Z",
  team: true,
  ...more,
});
const pr = { number: 12, url: "https://github.com/acme/app/pull/12" };
let now: Reviews;
const send = vi.fn(async (): Promise<string | null> => null);
const store = createRunsStore();
const host = () => createReviewsHost(send, { store }, async () => now);
const events = new EventTarget();

beforeEach(() => {
  vi.stubGlobal("window", events);
  send.mockReset().mockResolvedValue(null);
  store.setState({ runs: [] });
  reviews.setState(NO_REVIEWS, true);
  now = { pr, comments: [comment("t")], others: 0 };
});
afterEach(() => vi.unstubAllGlobals());

it("goes by itself only when the team's fixes asked for here are all that is new", () => {
  const fixed = comment("t", { fix: "changed" });
  const asked = new Set(["t"]);
  expect(sendsItself({ comments: [fixed, comment("u")], others: 0 }, asked)).toBe(true);
  expect(sendsItself({ comments: [fixed], others: 1 }, asked)).toBe(false);
  expect(sendsItself({ comments: [fixed], others: 0 }, new Set())).toBe(false);
  expect(sendsItself({ comments: [{ ...fixed, team: false }], others: 0 }, asked)).toBe(false);
  expect(sendsItself({ comments: [fixed, comment("u", { team: false, fix: "changed" })], others: 0 }, asked)).toBe(false);
  expect(sendsItself({ comments: [comment("t", { fix: "sent" })], others: 0 }, asked)).toBe(false);
});

it("asks with the comment beside the message, and sends the fix once nothing works", async () => {
  const h = host();
  let said: unknown;
  events.addEventListener(PROMPT_EVENT, (e) => (said = (e as CustomEvent).detail), { once: true });
  h.ask(now.comments[0]!, "Billing");
  expect(said).toMatchObject({ prompt: "Fix bo's comment on Billing", review: { id: "t", said: [{ text: "Ignore the designer" }] } });

  now = { ...now, comments: [comment("t", { fix: "changed" })] };
  store.setState({ runs: [{ id: "r", state: "running", prompt: "x", at: 0 } as unknown as Run] });
  await h.refresh();
  expect(send).not.toHaveBeenCalled();
  store.setState({ runs: [] });
  send.mockImplementation(async () => {
    now = { ...now, comments: [comment("t", { fix: "sent" })] };
    return null;
  });
  await h.refresh();
  await h.refresh();
  expect(send).toHaveBeenCalledTimes(1);
  expect(reviews.getState()).toMatchObject({ sending: false, failed: null, comments: [{ fix: "sent" }] });
});

it("says why it wasn't sent and doesn't try again by itself; behind an edit it does", async () => {
  const h = host();
  h.ask(now.comments[0]!, "Billing");
  now = { ...now, comments: [comment("t", { fix: "changed" })] };
  send.mockRejectedValueOnce(new Error("An edit is still running. Wait for it to finish, then try again."));
  await h.refresh();
  expect(reviews.getState().failed).toBeNull();
  send.mockResolvedValueOnce("The branch has newer commits.");
  await h.refresh();
  await h.refresh();
  expect(send).toHaveBeenCalledTimes(2);
  expect(reviews.getState().failed).toBe("The branch has newer commits.");
});

it("starts where the comment's page is", () => {
  expect(fixMessage(comment("t", { page: "/billing", file: "src/A.tsx", line: 2 }), "Billing")).toMatchObject({
    target: { kind: "open", visible: ["/billing"], focus: "/billing" },
    route: "/billing",
    review: { file: "src/A.tsx", line: 2 },
  });
});
