import { act, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { SessionActionResult, SessionInfo, SessionSummary } from "../api.js";
import { ApiError } from "../api.js";
import type { Selection } from "../protocol.js";
import type { ThreadEntry } from "../threadModel.js";
import * as publicStores from "./index.js";
import { SessionScope, useSession, useSessionApi, useSessionCommands } from "./session.js";
import { createSessionCommands, type SessionCommandsApi } from "./sessionCommands.js";
import { createSessionStore, SESSION_DEFAULTS } from "./sessionStore.js";

const session = (cur: number, id = "s1"): SessionInfo => ({
  id,
  name: "Session",
  cur,
  steps: [{ n: 0, kind: "base", text: "Session start" } as unknown as SessionInfo["steps"][number], ...Array.from({ length: cur }, (_, i) => ({ n: i + 1, kind: "edit", text: `step ${i + 1}`, prompt: `p${i + 1}` }) as unknown as SessionInfo["steps"][number])],
});
const sel = (src: string): Selection => ({ src, tag: "div", text: "" }) as unknown as Selection;
const entry = (id: string, status: ThreadEntry["status"] = "done"): ThreadEntry => ({ id, prompt: id, selection: { src: "a.tsx:1" }, status, progress: [], files: [] });

describe("createSessionStore", () => {
  it("starts empty: no session, no runs, nothing selected", () => {
    const { store } = createSessionStore();
    expect(store.getState()).toEqual(SESSION_DEFAULTS);
    expect(store.getState().runs.entries).toEqual([]);
  });

  it("hands components a read-only handle: no setState, no setters in the state", () => {
    const { store } = createSessionStore();
    expect(Object.keys(store).sort()).toEqual(["getInitialState", "getState", "subscribe"]);
    expect(Object.values(store.getState()).some((v) => typeof v === "function")).toBe(false);
  });

  it("the writer bails out on the same value, as useState does, so subscribers aren't told", () => {
    const { store, write } = createSessionStore();
    const told = vi.fn();
    store.subscribe(told);
    write.set("session", null);
    write.set("selectionLost", (l) => l);
    write.merge({ selection: null, selectionLost: false });
    expect(told).not.toHaveBeenCalled();
    const s = session(1);
    write.set("session", s);
    write.set("session", s);
    expect(told).toHaveBeenCalledTimes(1);
    expect(store.getState().session).toBe(s);
  });

  it("runs events through the thread reducer, as the editor's useReducer did", () => {
    const { store, write } = createSessionStore();
    write.run({ type: "load", entries: [entry("t1")] });
    write.run({ type: "start", id: "local-1", prompt: "Make it blue", selection: { src: "a.tsx:2" } });
    const ids = store.getState().runs.entries.map((e) => e.id);
    expect(ids).toContain("t1");
    expect(ids).toContain("local-1");
    write.run({ type: "progress", id: "local-1", line: "Reading a.tsx" });
    expect(store.getState().runs.entries.find((e) => e.id === "local-1")?.progress).toEqual(["Reading a.tsx"]);
  });
});

function fakeApi(over: Partial<SessionCommandsApi> = {}): SessionCommandsApi {
  return {
    getSession: vi.fn(async () => session(1)),
    listSessions: vi.fn(async () => [{ id: "s1" } as SessionSummary]),
    getThread: vi.fn(async () => [entry("t1")]),
    sessionAction: vi.fn(async (): Promise<SessionActionResult> => ({ session: session(0), files: ["a.tsx"] })),
    undo: vi.fn(async () => ({ files: ["a.tsx"] })),
    ...over,
  };
}

describe("createSessionCommands", () => {
  it("says whether the server has the session API", () => {
    const { write } = createSessionStore();
    expect(createSessionCommands(fakeApi(), write).available).toBe(true);
    expect(createSessionCommands({}, write).available).toBe(false);
  });

  it("refreshes the session, the sessions and the runs from today's endpoints", async () => {
    const { store, write } = createSessionStore();
    const c = createSessionCommands(fakeApi(), write);
    await expect(c.refreshSession()).resolves.toEqual(session(1));
    await c.refreshSessions();
    await c.refreshThread();
    expect(store.getState().session?.cur).toBe(1);
    expect(store.getState().sessions).toEqual([{ id: "s1" }]);
    expect(store.getState().runs.entries.map((e) => e.id)).toEqual(["t1"]);
  });

  it("a failed or missing read keeps what the store had", async () => {
    const { store, write } = createSessionStore({ session: session(2), sessions: [{ id: "s0" } as SessionSummary] });
    const boom = () => Promise.reject(new Error("down"));
    const c = createSessionCommands(fakeApi({ getSession: boom, listSessions: boom, getThread: boom }), write);
    await expect(c.refreshSession()).resolves.toBeUndefined();
    await c.refreshSessions();
    await c.refreshThread();
    expect(store.getState().session?.cur).toBe(2);
    expect(store.getState().sessions).toEqual([{ id: "s0" }]);
    await expect(createSessionCommands({}, write).refreshSession()).resolves.toBeUndefined();
    expect(store.getState().session?.cur).toBe(2);
  });

  it("drops a sessions list that is no longer wanted when it arrives", async () => {
    const { store, write } = createSessionStore();
    await createSessionCommands(fakeApi(), write).refreshSessions(() => false);
    expect(store.getState().sessions).toEqual([]);
  });

  it("act calls the daemon and mirrors the session it leaves; a failure changes nothing", async () => {
    const { store, write } = createSessionStore({ session: session(1) });
    const api = fakeApi();
    const c = createSessionCommands(api, write);
    const res = await c.act("undo");
    expect(api.sessionAction).toHaveBeenCalledWith("undo", undefined);
    expect(res.files).toEqual(["a.tsx"]);
    expect(store.getState().session?.cur).toBe(0);

    const failing = createSessionCommands(fakeApi({ sessionAction: () => Promise.reject(new ApiError("busy", 409, "busy")) }), write);
    await expect(failing.act("redo")).rejects.toThrow("busy");
    expect(store.getState().session?.cur).toBe(0);
    await expect(createSessionCommands({}, write).act("undo")).rejects.toThrow("History isn't available.");
  });

  it("send leaves the mirror alone until the caller mirrors the result", async () => {
    const { store, write } = createSessionStore({ session: session(1) });
    const c = createSessionCommands(fakeApi(), write);
    const res = await c.send("fork", { n: 1 });
    expect(store.getState().session?.cur).toBe(1);
    c.mirror(res.session);
    expect(store.getState().session?.cur).toBe(0);
  });

  it("feeds the selection the overlay reports, with its multi-select and lost flag", () => {
    const { store, write } = createSessionStore();
    const c = createSessionCommands({}, write);
    c.selected(sel("b.tsx:2"), [sel("a.tsx:1"), sel("b.tsx:2")]);
    expect(store.getState().selection?.src).toBe("b.tsx:2");
    expect(store.getState().multi.map((s) => s.src)).toEqual(["a.tsx:1", "b.tsx:2"]);
    c.deselected(true);
    expect(store.getState()).toMatchObject({ selection: null, multi: [], selectionLost: true });
    c.setSelection(sel("c.tsx:3"));
    c.setSelectionLost(false);
    expect(store.getState()).toMatchObject({ selection: { src: "c.tsx:3" }, selectionLost: false });
  });
});

describe("SessionScope", () => {
  function Step() {
    return <span data-testid="cur">{useSession((s) => s.session?.cur ?? "none")}</span>;
  }

  it("gives each scope its own store, read through useSession, changed through the commands", async () => {
    const api = fakeApi();
    let commands: ReturnType<typeof useSessionCommands> | null = null;
    function Driver() {
      commands = useSessionCommands(api);
      return null;
    }
    render(
      <SessionScope>
        <Driver />
        <Step />
      </SessionScope>,
    );
    expect(screen.getByTestId("cur").textContent).toBe("none");
    await act(async () => {
      await commands!.refreshSession();
    });
    expect(screen.getByTestId("cur").textContent).toBe("1");
  });

  it("re-renders only the components whose slice changed", () => {
    const scope = createSessionStore();
    let stepRenders = 0;
    function Counted() {
      stepRenders++;
      return <Step />;
    }
    function Lost() {
      return <span data-testid="lost">{String(useSession((s) => s.selectionLost))}</span>;
    }
    render(
      <SessionScope scope={scope}>
        <Counted />
        <Lost />
      </SessionScope>,
    );
    const before = stepRenders;
    act(() => scope.write.set("selectionLost", true));
    expect(screen.getByTestId("lost").textContent).toBe("true");
    expect(stepRenders).toBe(before);
  });

  it("the read-only handle reaches the scope's state outside render", () => {
    const scope = createSessionStore({ session: session(3) });
    let read: number | undefined;
    function Reader() {
      read = useSessionApi().getState().session?.cur;
      return null;
    }
    render(
      <SessionScope scope={scope}>
        <Reader />
      </SessionScope>,
    );
    expect(read).toBe(3);
  });

  it("is exported for other packages (@inspa/ui/stores)", () => {
    expect(Object.keys(publicStores).sort()).toEqual(
      ["SESSION_DEFAULTS", "SessionScope", "createSessionCommands", "createSessionStore", "useSession", "useSessionApi", "useSessionCommands"].sort(),
    );
  });
});
