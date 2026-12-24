import { describe, expect, it } from "vitest";
import { createDocStore, type Frame } from "../doc.js";
import { createSessionStore, type Step } from "../session.js";
import { undoableFrames, undoableNotes } from "./undoable.js";
import { createUndoRouter, MAX_CHANGES } from "./undoRouter.js";

const tick = () => new Promise((r) => setTimeout(r, 0));

/** A router over a session whose daemon answers a moment later, as the real one does. */
function setup(before: Step[] = []) {
  const session = createSessionStore();
  let steps: Step[] = before;
  let cur = before.length;
  let clock = 1000;
  const mirror = () => session.getState().mirror({ steps, cur });
  mirror();
  const asked: string[] = [];
  const router = createUndoRouter(() => clock);
  let refuses = false;
  const move = (what: string, by: number) => async () => {
    asked.push(what);
    await tick();
    if (!refuses) cur += by;
    mirror();
  };
  const detach = router.attach(session, () => ({ undo: move("undo", -1), redo: move("redo", 1) }));
  return {
    router,
    asked,
    detach,
    session,
    refuse: () => (refuses = true),
    cur: () => cur,
    land(kind = "prompt", extra: Partial<Step> = {}) {
      const undone = steps.filter((s) => s.n > cur).map((s) => s.n);
      if (undone.length) steps = [...steps, { n: steps.length + 1, label: "back", kind: "revert", back: cur, reverts: undone, at: ++clock }];
      steps = [...steps, { n: steps.length + 1, label: kind, kind, at: ++clock, ...extra }];
      cur = steps.length;
      mirror();
    },
  };
}

/** A change of the canvas that keeps a list of what is there. */
function canvas(router: ReturnType<typeof createUndoRouter>) {
  const there: string[] = [];
  return {
    there,
    do(name: string) {
      there.push(name);
      return router.add({ undo: () => there.splice(there.indexOf(name), 1), redo: () => there.push(name) });
    },
  };
}

describe("one Undo", () => {
  it("takes back the last thing done, on the canvas or in the code, and Redo brings each back", async () => {
    const t = setup();
    const c = canvas(t.router);
    c.do("moved");
    t.land("inspector", { direct: true });
    c.do("drawn");
    t.land();
    const at = () => [t.cur(), ...c.there].join(" ");
    const seen = [at()];
    for (let i = 0; i < 4; i++) {
      t.router.undo();
      await tick();
      seen.push(at());
    }
    expect(seen).toEqual(["2 moved drawn", "1 moved drawn", "1 moved", "0 moved", "0"]);
    const back = [];
    for (let i = 0; i < 4; i++) {
      t.router.redo();
      await tick();
      back.push(at());
    }
    expect(back).toEqual(["0 moved", "1 moved", "1 moved drawn", "2 moved drawn"]);
  });

  it("orders a hand edit by when it was made, not by when it reached the code", async () => {
    const t = setup();
    const c = canvas(t.router);
    t.router.saving(Promise.resolve());
    c.do("moved");
    t.land("inspector");
    t.router.undo();
    expect([c.there, t.asked]).toEqual([[], []]);
    t.router.undo();
    await tick();
    expect(t.cur()).toBe(0);
  });

  it("takes back a hand edit that is still being saved, and Redo brings it back", async () => {
    const session = createSessionStore();
    const router = createUndoRouter(() => 0);
    const c = canvas(router);
    const step: Step = { n: 1, label: "Bold", kind: "inspector", at: 5 };
    let land!: () => void;
    const saved = new Promise<void>((r) => (land = r));
    const asked: string[] = [];
    router.attach(session, () => ({
      undo: () =>
        saved.then(() => {
          asked.push("undo");
          session.getState().mirror({ cur: 0 });
        }),
      redo: async () => session.getState().mirror({ cur: 1 }),
    }));
    c.do("moved");
    router.saving(saved);
    router.undo();
    expect(c.there).toEqual(["moved"]);
    session.getState().mirror({ steps: [step], cur: 1 });
    land();
    await tick();
    expect(asked).toEqual(["undo"]);
    router.redo();
    await tick();
    expect(session.getState().cur).toBe(1);
    expect(c.there).toEqual(["moved"]);
  });

  it("keeps a step that could not be undone as the next one to undo", async () => {
    const t = setup();
    const c = canvas(t.router);
    c.do("moved");
    t.land();
    t.refuse();
    t.router.undo();
    await tick();
    t.router.undo();
    await tick();
    expect(t.asked).toEqual(["undo", "undo"]);
    expect(c.there).toEqual(["moved"]);
  });

  it("two quick presses take back two steps, and Redo brings both back", async () => {
    const t = setup();
    t.land();
    t.land();
    t.router.undo();
    t.router.undo();
    await tick();
    await tick();
    expect(t.cur()).toBe(0);
    t.router.redo();
    await tick();
    t.router.redo();
    await tick();
    expect(t.cur()).toBe(2);
  });

  it("goes on with the steps from before the page was opened", async () => {
    const t = setup([{ n: 1, label: "Old", kind: "prompt", at: 10 }]);
    const c = canvas(t.router);
    c.do("moved");
    t.router.undo();
    t.router.undo();
    await tick();
    expect([c.there, t.cur()]).toEqual([[], 0]);
  });

  it("does not count what was saved outside Inspa as something you did", () => {
    const t = setup();
    const c = canvas(t.router);
    c.do("moved");
    t.land("manual", { summary: "Edits made outside Inspa" });
    t.router.undo();
    expect(c.there).toEqual([]);
    expect(t.asked).toEqual([]);
  });

  it("skips a step that is not in the files any more", async () => {
    const t = setup();
    const c = canvas(t.router);
    c.do("moved");
    t.land();
    t.session.getState().mirror({ cur: 0 });
    t.router.undo();
    expect(c.there).toEqual([]);
  });

  it("a toast's own Undo works once, and not after ⌘Z", () => {
    const { router } = setup();
    const c = canvas(router);
    c.do("a");
    const b = c.do("b");
    let gone = 0;
    expect(router.whenUndone(b, () => gone++)).toBe(true);
    expect(
      router.whenUndone(
        () => undefined,
        () => undefined,
      ),
    ).toBe(false);
    router.undo();
    b();
    expect([c.there, gone]).toEqual([["a"], 1]);
  });

  it("a step's own Undo is plain Undo while it is the newest, and takes only that step back later", async () => {
    const t = setup();
    const reverted: number[] = [];
    const undo = (n: number) => t.router.ofStep(n, () => reverted.push(n))();
    undo(1); // made, but this page has not read it yet
    expect(reverted).toEqual([1]);
    t.land();
    t.land();
    undo(1);
    expect([reverted, t.asked]).toEqual([[1, 1], []]);
    undo(2);
    await tick();
    undo(2);
    expect([reverted, t.asked, t.cur()]).toEqual([[1, 1], ["undo"], 1]);
  });

  it("makes one change of several, and drops what can no longer be undone", () => {
    const { router } = setup();
    const c = canvas(router);
    c.do("a");
    router.asOne(() => {
      c.do("b");
      c.do("c");
    });
    router.add({ can: () => false, undo: () => c.there.push("never") });
    router.undo();
    expect(c.there).toEqual(["a"]);
    router.redo();
    expect(c.there).toEqual(["a", "b", "c"]);
  });

  it(`keeps the last ${MAX_CHANGES} changes`, () => {
    const { router } = setup();
    const c = canvas(router);
    for (let i = 0; i < MAX_CHANGES + 5; i++) c.do(String(i));
    for (let i = 0; i < MAX_CHANGES + 5; i++) router.undo();
    expect(c.there).toHaveLength(5);
  });
});

describe("the canvas commands", () => {
  const frame = { id: "s1", name: "Home", route: "/", src: null, x: 0, y: 0, w: 800, h: 600 } as Frame;

  it("puts a page's place, size and name back", () => {
    const { router } = setup();
    const doc = createDocStore({ frames: [frame] });
    const set = (id: string, f: Partial<Frame>) => doc.getState().mirror({ frames: doc.getState().frames.map((x) => (x.id === id ? { ...x, ...f } : x)) });
    const cmds = undoableFrames(
      { move: (id, x, y) => set(id, { x, y }), resize: (id, w, h) => set(id, { w, h }), rename: (id, name) => set(id, { name }) },
      doc,
      router,
    );
    cmds.move!("s1", 50, 60);
    cmds.resize!("s1", 400, 300);
    cmds.rename!("s1", "Start");
    const now = () => doc.getState().frames[0]!;
    router.undo();
    expect(now()).toMatchObject({ name: "Home", w: 400 });
    router.undo();
    router.undo();
    expect(now()).toEqual(frame);
    router.redo();
    expect(now()).toMatchObject({ x: 50, y: 60, w: 800 });
    doc.getState().mirror({ frames: [] });
    router.undo(); // the page is gone: nothing to put back
    expect(doc.getState().frames).toEqual([]);
  });

  it("brings a removed note back with its words, and leaves a blank one alone", () => {
    const { router } = setup();
    const doc = createDocStore();
    const notes = () => doc.getState().notes;
    const cmds = undoableNotes(
      {
        addNote: (n) => doc.getState().mirror({ notes: [...notes(), n] }),
        editNote: (id, text) => doc.getState().mirror({ notes: notes().map((n) => (n.id === id ? { ...n, text } : n)) }),
        removeNote: (id) => doc.getState().mirror({ notes: notes().filter((n) => n.id !== id) }),
      },
      doc,
      router,
    );
    cmds.addNote!({ id: "n1", x: 0, y: 0, w: 240, text: "" });
    cmds.editNote!("n1", "Hello");
    cmds.removeNote!("n1");
    router.undo();
    expect(notes().map((n) => n.text)).toEqual(["Hello"]);
    router.undo();
    expect(notes()).toEqual([]);
    router.redo();
    expect(notes().map((n) => n.text)).toEqual(["Hello"]);
    cmds.addNote!({ id: "n2", x: 0, y: 0, w: 240, text: "" });
    cmds.removeNote!("n2");
    router.undo();
    expect(notes()).toEqual([]);
  });
});
