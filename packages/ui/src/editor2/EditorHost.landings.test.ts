import { createRunsStore, type Run } from "@inspa/editor";
import { describe, expect, it, vi } from "vitest";
import { watchLandings } from "./EditorHost.js";

const run = (id: string, state: Run["state"]): Run => ({ id, prompt: `prompt ${id}`, state, by: "me", at: 1000 });

// #1147 (T-PAR-03 landed): the session's steps are read the moment a run lands, so History's count and Send to dev
// change with the Landed card instead of up to one poll (SESSION_POLL_MS) later.
describe("watchLandings", () => {
  it("calls back once per run that lands, not for runs that had landed before it started", () => {
    const store = createRunsStore({ runs: [run("old", "landed"), run("a", "running"), run("b", "queued")] });
    const onLand = vi.fn();
    const stop = watchLandings(store, onLand);

    store.getState().patch("a", { activity: "Editing" });
    expect(onLand).not.toHaveBeenCalled();

    store.getState().patch("a", { state: "landed" });
    expect(onLand).toHaveBeenCalledTimes(1);

    // Later changes to a landed run (its History step arriving) are not a second landing.
    store.getState().patch("a", { stepN: 3 });
    expect(onLand).toHaveBeenCalledTimes(1);

    store.getState().patch("b", { state: "failed" });
    expect(onLand).toHaveBeenCalledTimes(1);

    stop();
    store.getState().patch("b", { state: "landed" });
    expect(onLand).toHaveBeenCalledTimes(1);
  });
});
