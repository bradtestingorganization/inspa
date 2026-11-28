import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InspaApi, SetupInfo } from "../api.js";
import { useSetup } from "./useSetup.js";

const DOWNLOADING = "Downloading the screenshot browser, one time, up to 120 MB...";

describe("useSetup (#184, #1451)", () => {
  afterEach(() => void vi.restoreAllMocks());

  it("keeps asking while the browser is unknown, shows the download line while it runs, and stops once it is settled", async () => {
    // The 3 s between polls, shortened; every other timer is left alone.
    const realSetTimeout = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) =>
      realSetTimeout(fn, ms === 3000 ? 5 : ms, ...rest)) as typeof setTimeout);
    // Nothing is resolved at startup: the first screenshot starts the download later.
    const states: SetupInfo["browser"][] = [
      { state: "unknown" },
      { state: "unknown" },
      { state: "downloading", message: DOWNLOADING },
      { state: "ready", browser: "Playwright's Chromium" },
    ];
    const seen: Array<ReturnType<typeof useSetup>["notices"]> = [];
    let calls = 0;
    const getSetup = vi.fn(async (): Promise<SetupInfo> => ({ agent: "fake", signIn: null, browser: states[Math.min(calls++, states.length - 1)]! }));
    const api = { getSetup } as unknown as InspaApi;
    const { result } = renderHook(() => {
      const s = useSetup(api);
      if (s.setup) seen.push(s.notices);
      return s;
    });

    await waitFor(() => expect(result.current.setup?.browser.state).toBe("ready"));
    // Unknown showed nothing, the download showed its line, and ready cleared it.
    expect(seen[0]).toEqual([]);
    expect(seen).toContainEqual([{ kind: "info", text: DOWNLOADING }]);
    expect(result.current.notices).toEqual([]);
    // Settled: no more polls.
    await new Promise((r) => realSetTimeout(r, 60));
    expect(getSetup).toHaveBeenCalledTimes(4);
  });
});
