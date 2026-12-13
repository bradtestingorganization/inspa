// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api.js";
import type { MotionReadResponse } from "../api/motion.js";
import { motionApi } from "../api/motion.js";
import { inspectorCommands, motionPrompt } from "./hostInspector.js";
import { PROMPT_EVENT } from "./hostRuns.js";

const read: MotionReadResponse = {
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
    expect(await out.readMotion!("src/layout/Sidebar.tsx:53:9")).toEqual(read);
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
    const on = (e: Event) => seen.push((e as CustomEvent<{ prompt: string }>).detail.prompt);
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
    expect(seen).toEqual([motionPrompt("button", req.patch)]);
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

describe("MO-3 enter and exit in the agent prompt (#1754)", () => {
  it("names the enter preset and its timing", () => {
    expect(motionPrompt("Dialog", { enter: { preset: "rise", duration: 220, easing: "ease-out", delay: 0 } })).toContain(
      "an enter animation (rise) of 220 ms, easing ease-out",
    );
    expect(motionPrompt("Dialog", { exit: { from: { opacity: 0 }, duration: 160, easing: "ease-in", delay: 40 } })).toContain(
      "an exit animation (from opacity 0) of 160 ms, easing ease-in, delay 40 ms",
    );
  });
});
