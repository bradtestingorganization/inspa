/** Review (Ink v8): a note can be made a task, resolved and reopened. */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { NotesSection } from "./Notes.js";

const NOTE = { id: "a", n: 1, src: "src/App.tsx:3:5", component: "Header", route: "/", text: "Make the title bigger" };
const base = { tool: false, draft: null, busy: false, error: null, onAdd: async () => true, onCancel: () => {}, onUpdate: async () => true, onDelete: () => {}, currentRoute: "/" };

describe("Review: notes as tasks", () => {
  it("Make it a task hands the note over; Resolve and Reopen flip it", () => {
    const onTask = vi.fn();
    const onResolve = vi.fn();
    const { rerender } = render(<NotesSection {...base} notes={[NOTE]} onTask={onTask} onResolve={onResolve} />);
    fireEvent.click(screen.getByRole("button", { name: "Make note 1 a task" }));
    expect(onTask).toHaveBeenCalledWith(NOTE);
    fireEvent.click(screen.getByRole("button", { name: "Resolve note 1" }));
    expect(onResolve).toHaveBeenCalledWith("a", true);

    rerender(<NotesSection {...base} notes={[{ ...NOTE, resolved: true }]} onTask={onTask} onResolve={onResolve} />);
    expect(screen.getByTestId("note-1").dataset.resolved).toBe("true");
    expect(screen.queryByRole("button", { name: "Make note 1 a task" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Reopen note 1" }));
    expect(onResolve).toHaveBeenLastCalledWith("a", false);
  });
});
