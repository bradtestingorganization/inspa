// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { composeFeedback, diagnosticsOf, doingOf, offerCrash, readCrashReports, writeCrashReports, CRASH_TOAST, CRASH_TOAST_ACTION } from "./feedback.js";

const BODY = [
  "### What I was doing",
  "<what you were doing, what you expected, what happened>",
  "",
  "### Setup",
  "- inspa: 0.9.0",
  "- OS: Darwin 24.1.0 arm64",
  "",
  "### inspa doctor",
  "```",
  "ok node",
  "```",
].join("\n");

describe("feedback text (FB-2)", () => {
  it("splits a daemon report into the person's words and the diagnostics", () => {
    expect(doingOf(BODY)).toBe("");
    expect(diagnosticsOf(BODY)).toMatch(/^### Setup\n- inspa: 0.9.0/);
    expect(diagnosticsOf(BODY)).toContain("### inspa doctor");
    expect(doingOf(BODY.replace("<what you were doing, what you expected, what happened>", "Dragging a frame"))).toBe("Dragging a frame");
  });

  it("composes the issue from what happened and the (edited) diagnostics", () => {
    const d = diagnosticsOf(BODY);
    const on = composeFeedback("feedback", { title: "x" }, "The canvas froze\nafter a drag", d, true);
    expect(on.title).toBe("Feedback: The canvas froze");
    expect(on.body).toBe(`### What I was doing\nThe canvas froze\nafter a drag\n\n${d}`);
    const off = composeFeedback("feedback", { title: "x" }, "froze", d, false);
    expect(off.body).toBe("### What I was doing\nfroze");
    const crash = composeFeedback("crash", { title: "Crash (daemon): boom" }, "", "edited by me", true);
    expect(crash.title).toBe("Crash (daemon): boom");
    expect(crash.body).toContain("edited by me");
  });
});

describe("crash reports: Ask or Never (FB-2)", () => {
  beforeEach(() => localStorage.clear());

  it("defaults to Ask and remembers Never", () => {
    expect(readCrashReports()).toBe("ask");
    writeCrashReports("never");
    expect(readCrashReports()).toBe("never");
    writeCrashReports("ask");
    expect(readCrashReports()).toBe("ask");
  });

  it("Ask: one toast whose Send report opens the sheet on the crash; nothing is sent", async () => {
    const crash = { title: "Crash (daemon): boom", body: BODY, url: "https://example.test/issues/new" };
    const show = vi.fn();
    const open = vi.fn();
    expect(await offerCrash(async () => crash, show, open, "ask")).toBe(true);
    expect(show).toHaveBeenCalledTimes(1);
    const [text, action] = show.mock.calls[0]!;
    expect(text).toBe(CRASH_TOAST);
    expect(action.label).toBe(CRASH_TOAST_ACTION);
    expect(open).not.toHaveBeenCalled();
    action.run();
    expect(open).toHaveBeenCalledWith({ crash });
  });

  it("Never: no toast, and the daemon is not even asked", async () => {
    const load = vi.fn(async () => ({ title: "t", body: "b", url: "u" }));
    const show = vi.fn();
    expect(await offerCrash(load, show, vi.fn(), "never")).toBe(false);
    expect(load).not.toHaveBeenCalled();
    expect(show).not.toHaveBeenCalled();
  });

  it("no crash to offer, or the daemon fails: no toast", async () => {
    const show = vi.fn();
    expect(await offerCrash(async () => null, show, vi.fn(), "ask")).toBe(false);
    expect(await offerCrash(async () => Promise.reject(new Error("gone")), show, vi.fn(), "ask")).toBe(false);
    expect(show).not.toHaveBeenCalled();
  });
});
