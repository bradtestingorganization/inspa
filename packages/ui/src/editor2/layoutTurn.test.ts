// Two parts of the editor that change the canvas layout at the same moment: both changes are kept.
import { createDocStore } from "@inspa/editor";
import { expect, it } from "vitest";
import type { InspaApi } from "../api.js";
import type { WorkspaceDoc } from "../canvasModel.js";
import { layoutTurn } from "./layoutTurn.js";
import { notesCommands } from "./hostNotes.js";

function slowLayout() {
  let ws = { schemaVersion: 2, screens: [{ id: "s1", route: "/", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }] } as WorkspaceDoc;
  const later = () => new Promise((r) => setTimeout(r, 5));
  const api = {
    getWorkspace: async () => {
      const workspace = ws;
      await later();
      return { workspace };
    },
    saveWorkspace: async (next: WorkspaceDoc) => {
      await later();
      return (ws = next);
    },
  } as unknown as InspaApi;
  return { api, now: () => ws };
}

it("a page added while a note is saved keeps both", async () => {
  const { api, now } = slowLayout();
  notesCommands(api, createDocStore()).addNote!({ id: "n1", text: "Hi", x: 0, y: 900, w: 200 } as never);
  await layoutTurn(api, async () => {
    const { workspace } = await api.getWorkspace!();
    await api.saveWorkspace!({ ...workspace, screens: [...workspace.screens, { ...workspace.screens[0]!, id: "s2", route: "/pricing" }] });
  });
  expect(now().screens.map((s) => s.id)).toEqual(["s1", "s2"]);
  expect(JSON.stringify(now())).toContain('"n1"');
});

it("a change that fails does not stop the next one", async () => {
  const { api } = slowLayout();
  await expect(layoutTurn(api, () => Promise.reject(new Error("offline")))).rejects.toThrow("offline");
  await expect(layoutTurn(api, async () => "saved")).resolves.toBe("saved");
});
