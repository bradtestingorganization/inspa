// @vitest-environment jsdom
import { toasts } from "@inspa/editor";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BY_HAND_NOTE } from "@inspa/editor";
import { ApiError } from "../api.js";
import type { MotionReadResponse } from "../api/motion.js";
import { motionApi } from "../api/motion.js";
import { afterEdits, codeChanged, inTurn, inspectorCommands, motionPrompt, watchProgress, writeDesign } from "./hostInspector.js";
import { PROMPT_EVENT } from "./hostRuns.js";

const read: MotionReadResponse = {
  enter: { preset: "fade", duration: 400, easing: "ease-out", delay: 0, writable: true },
  exit: {
    preset: "none",
    duration: 0,
    easing: "ease",
    delay: 0,
    writable: false,
    supported: false,
    reason: "Nothing on this page hides this, so it never leaves.",
  },
  hover: { preset: "none", others: true },
  transition: [
    {
      property: "background-color",
      durationMs: 200,
      easing: "ease-out",
      delayMs: 0,
    },
  ],
  states: {
    hover: [{ prop: "background-color", value: "var(--color-accent)" }],
  },
  source: "src/layout/Sidebar.css:58",
  system: "css",
  writable: true,
};

afterEach(() => vi.restoreAllMocks());

describe("MO-1 host: the Motion section over /api/motion", () => {
  it("reads with GET ?sel= and writes the patch with POST, answering the motion as it now reads", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({ url, ...(init ? { init } : {}) });
      const body =
        init?.method === "POST"
          ? {
              ok: true,
              files: ["src/layout/Sidebar.css"],
              message: "Motion",
              step: 3,
              motion: read,
            }
          : { ok: true, ...read };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    const api = motionApi({ base: "", fetchImpl } as never);
    const out = inspectorCommands(api as never);
    expect(await out.readMotion!({ src: "src/layout/Sidebar.tsx:53:9" })).toEqual(read);
    expect(calls[0]!.url).toBe("/api/motion?sel=src%2Flayout%2FSidebar.tsx%3A53%3A9");
    const patch = { states: { active: [{ prop: "scale", value: "0.97" }] } };
    expect(
      await out.writeMotion!({
        src: "src/layout/Sidebar.tsx:53:9",
        patch,
        route: "/",
      }),
    ).toEqual(read);
    expect(JSON.parse(String(calls[1]!.init!.body))).toEqual({
      sel: "src/layout/Sidebar.tsx:53:9",
      patch,
      route: "/",
    });
  });

  it("sends a refusal the agent can do to the agent as a motion prompt, and rejects the others", async () => {
    let reason = "no-rule";
    const api = {
      motionRead: async () => read,
      motionWrite: async () => {
        throw new ApiError("no rule", 422, reason);
      },
    };
    const out = inspectorCommands(api as never);
    const seen: string[] = [];
    const on = (e: Event) =>
      seen.push((e as CustomEvent<{ prompt: string; context: string }>).detail.prompt, (e as CustomEvent<{ prompt: string; context: string }>).detail.context);
    window.addEventListener(PROMPT_EVENT, on);
    const req = {
      src: "src/A.tsx:1:1",
      name: "button",
      patch: {
        transition: [
          {
            property: "opacity",
            durationMs: 120,
            easing: "ease-out",
            delayMs: 0,
          },
        ],
      },
    };
    expect(await out.writeMotion!(req)).toBeNull();
    // The chat shows a title; what the agent reads stays out of it.
    expect(seen).toEqual(["button · Motion", `${BY_HAND_NOTE}${motionPrompt("button", req.patch)}`]);
    reason = "library";
    await expect(out.writeMotion!(req)).rejects.toThrow("no rule");
    window.removeEventListener(PROMPT_EVENT, on);
  });

  it("words the prompt plainly, with reduced motion in it", () => {
    expect(
      motionPrompt("Button", {
        transition: [
          {
            property: "transform",
            durationMs: 140,
            easing: "ease-out",
            delayMs: 20,
          },
        ],
        states: {
          active: [{ prop: "scale", value: "0.97" }],
          hover: [{ prop: "color", value: "" }],
        },
      }),
    ).toBe(
      "Give <Button> a transition on transform of 140 ms, easing ease-out, delay 20 ms; scale: 0.97 while pressed; no color on hover. Write it in the styling this element already uses (its CSS rule, CSS module or Tailwind classes), and respect prefers-reduced-motion.",
    );
  });
});

describe("writeDesign's call site (#995)", () => {
  const change = [{ prop: "width", value: "156px", from: "116px" }];
  const sent = async (req: Parameters<typeof writeDesign>[2]) => {
    const styleEdit = vi.fn(async () => ({ files: [], message: "ok" }));
    expect(await writeDesign({ styleEdit }, null, req)).toBe(true);
    return (styleEdit.mock.calls[0] as unknown as [Record<string, unknown>])[0];
  };

  it("sends an overlay resize's instance write with its call site", async () => {
    expect(await sent({ src: "Button.tsx:10:10", usage: "InvoicesPage.tsx:33:13", callSite: true, changes: change })).toMatchObject({
      src: "Button.tsx:10:10",
      usage: "InvoicesPage.tsx:33:13",
    });
  });

  it("never sends it for an inspector edit, which names the element only (Component is the definition's)", async () => {
    expect(await sent({ src: "Button.tsx:10:10", usage: "InvoicesPage.tsx:33:13", appliesTo: "component", changes: change })).not.toHaveProperty("usage");
    expect(await sent({ src: "Button.tsx:10:10", usage: "InvoicesPage.tsx:33:13", changes: change })).not.toHaveProperty("usage");
  });
});

it("writes a second edit after the first one is done, and still after a refused one", async () => {
  const log: string[] = [];
  const styleEdit = vi.fn(async (r: { changes: { prop: string }[] }) => {
    const p = r.changes[0]!.prop;
    log.push(`start ${p}`);
    await new Promise((d) => setTimeout(d, 5));
    log.push(`end ${p}`);
    if (p === "color") throw new Error("no");
    return {};
  });
  const write = (prop: string) =>
    writeDesign({ styleEdit } as never, null, { src: "a.tsx:1:1", changes: [{ prop, value: "1", from: "" }], name: "p", isComponent: false });
  const r = await Promise.allSettled([write("color"), write("width")]);
  expect(r.map((x) => x.status)).toEqual(["rejected", "fulfilled"]);
  expect(log).toEqual(["start color", "end color", "start width", "end width"]);
});

it("a change that can't be saved says so, and why when the page is behind the file", async () => {
  const styleEdit = vi.fn().mockRejectedValue(new ApiError("Wait a moment, then try again.", 409, "stale-source"));
  const req = { src: "a.tsx:1:1", changes: [{ prop: "color", value: "red", from: "" }], name: "p", isComponent: false };
  await expect(writeDesign({ styleEdit } as never, null, req)).rejects.toThrow();
  expect(toasts.list().at(-1)?.text).toBe("Couldn't save that change. Wait a moment, then try again");
});

it("a change whose new design can't start says how to start it, without the command's output", async () => {
  const words =
    "`npm run dev` exited (code 1).\nWhat happened: A setting is missing.\nFix: Add `DATABASE_URL` to `.env.local`, then start again. Ask a developer.\n\nFrom its output:\n  Error: x";
  const styleEdit = vi.fn().mockRejectedValue(new ApiError(words, 502, "not-started"));
  const req = { src: "a.tsx:1:1", changes: [{ prop: "color", value: "red", from: "" }], name: "p", isComponent: false };
  await expect(writeDesign({ styleEdit } as never, null, req)).rejects.toThrow();
  expect(toasts.list().at(-1)?.text).toBe("Couldn't save that change. The new design's app can't start. Add DATABASE_URL to .env.local, then start again");
});

describe("how far a change by hand is", () => {
  const page = () => window.dispatchEvent(new MessageEvent("message", { data: { type: "inspa:redrawn" }, source: null }));
  const follow = () => {
    const said: unknown[] = [];
    return { said, off: watchProgress((now) => said.push(now)) };
  };

  it("is on its way to the code until the last write ends, then to the page until one takes new code", async () => {
    const { said, off } = follow();
    await Promise.all([inTurn(async () => 1), inTurn(async () => 2)]);
    await vi.waitFor(() => expect(said).toEqual(["code", "page"]));
    page();
    expect(said).toEqual(["code", "page", null]);
    off();
  });

  it("waits for no page after a refusal, a step back with nothing to take back, or a page that was faster", async () => {
    const { said, off } = follow();
    await expect(inTurn(() => Promise.reject(new Error("no")))).rejects.toThrow("no");
    await vi.waitFor(() => expect(said).toEqual(["code", null]));
    await afterEdits(async () => undefined);
    await vi.waitFor(() => expect(said).toEqual(["code", null, "code", null]));
    await afterEdits(async () => (codeChanged(), page()));
    await vi.waitFor(() => expect(said).toEqual(["code", null, "code", null, "code", null]));
    off();
  });

  it("stops saying so when no page shows the change", async () => {
    vi.useFakeTimers();
    const { said, off } = follow();
    await inTurn(async () => 1);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(said).toEqual(["code", "page", null]);
    off();
    vi.useRealTimers();
  });
});
