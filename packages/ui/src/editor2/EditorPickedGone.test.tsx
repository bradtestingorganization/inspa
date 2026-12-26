// Keeping one of three versions takes the other two off the canvas, one of them picked: it must not stay picked.
import { act, cleanup, render } from "@testing-library/react";
import { createDocStore, createSessionStore, createViewStore, Editor, NO_SNAPSHOTS, type Frame } from "@inspa/editor";
import { afterEach, expect, it } from "vitest";

afterEach(cleanup);

const page = (id: string, x: number): Frame => ({ id, name: id, route: "/", x, y: 0, w: 900, h: 400, src: null });

it("a picked page that leaves the canvas is no longer picked, so no outline stays on it", async () => {
  const doc = createDocStore({ frames: [page("home", 0), page("option-b", 1000)], loaded: true });
  const view = createViewStore({ reducedMotion: true, placed: true });
  render(
    <Editor
      session={createSessionStore({ app: { state: "running", url: "http://localhost:5173" } })}
      doc={doc}
      view={view}
      commands={{}}
      snapshots={NO_SNAPSHOTS}
    />,
  );
  act(() => view.getState().selectMany(["home", "option-b"]));
  act(() => view.getState().select("option-b"));
  await act(async () => doc.getState().mirror({ frames: [page("home", 0)] }));
  expect(view.getState().selection).toEqual([]);
  act(() => view.getState().select("home"));
  await act(async () => doc.getState().mirror({ frames: [page("home", 40)] }));
  expect(view.getState().selection).toEqual(["home"]);
});
