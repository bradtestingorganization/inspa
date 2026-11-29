import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/http.js";
import { EXPLORE_API_PATH, exploreApi } from "./explore-api.js";

const answer = (status: number, body: unknown) =>
  vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));

describe("exploreApi (#448)", () => {
  it("GETs /api/explore and returns the repo's design system", async () => {
    const fetchImpl = answer(200, {
      designSystem: {
        source: "repo",
        components: [{ name: "Button", file: "src/components/Button.tsx", line: 1 }],
        tokens: [{ name: "--space-4", value: "16px", file: "src/tokens.css" }],
      },
    });
    const ds = await exploreApi({ base: "http://127.0.0.1:1", fetchImpl }).exploreDesignSystem();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0]?.[0]).toBe(`http://127.0.0.1:1${EXPLORE_API_PATH}`);
    expect(fetchImpl.mock.calls[0]?.[1]?.method).toBeUndefined();
    expect(ds).toEqual({
      source: "repo",
      components: [{ name: "Button", file: "src/components/Button.tsx", line: 1 }],
      tokens: [{ name: "--space-4", value: "16px", file: "src/tokens.css" }],
    });
  });

  it("keeps the starter kit id", async () => {
    const designSystem = { source: "starter", starterKit: "kit", components: [], tokens: [{ name: "--y", value: "1px", file: "a.css" }] };
    const ds = await exploreApi({ base: "", fetchImpl: answer(200, { designSystem }) }).exploreDesignSystem();
    expect(ds).toEqual(designSystem);
  });

  it("rejects an answer that doesn't match the protocol's schema", async () => {
    const malformed = { source: "starter", starterKit: "kit", components: [{ name: 3 }, null], tokens: [{ name: "--x" }] };
    const err = await exploreApi({ base: "", fetchImpl: answer(200, { designSystem: malformed }) })
      .exploreDesignSystem()
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(500);
  });

  it("rejects with the server's error and reason", async () => {
    const fetchImpl = answer(500, { ok: false, error: "could not read", reason: "explore-failed" });
    const err = await exploreApi({ base: "", fetchImpl })
      .exploreDesignSystem()
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(500);
    expect((err as ApiError).reason).toBe("explore-failed");
    expect((err as ApiError).message).toBe("could not read");
  });

  it("rejects an answer with no design system", async () => {
    const fetchImpl = answer(200, { designSystem: { source: "elsewhere" } });
    await expect(exploreApi({ base: "", fetchImpl }).exploreDesignSystem()).rejects.toBeInstanceOf(ApiError);
  });
});
