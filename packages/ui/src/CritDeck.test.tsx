/** Crit deck sheet (P1-6): reorder, untick, download the review page, paste comments back as notes. */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CritDeck, critFilename } from "./CritDeck.js";
import { buildCritDeck, critCommentsMarkdown, type CritDeck as CritDeckType } from "./critDeckModel.js";

afterEach(cleanup);

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const deck = buildCritDeck({
  title: "Overdue polish",
  screens: [
    { id: "a", route: "/invoices", label: "Invoices" },
    { id: "b", route: "/invoices/42", label: "Invoice" },
    { id: "c", route: "/customers", label: "Customers" },
  ],
  options: { a: { prompt: "louder", options: [{ letter: "A", name: "Warm", state: "ready" }, { letter: "B", name: "Bold", state: "ready" }] } },
});

const titles = () => Array.from(screen.getByTestId("crit-slides").querySelectorAll("li")).map((li) => li.textContent);

describe("CritDeck", () => {
  it("lists the slides, reorders with drag or the arrows, and downloads only the ticked ones", async () => {
    const onDownload = vi.fn();
    const loadShots = vi.fn(async (_d: CritDeckType) => ({ a: PNG, b: PNG }));
    render(<CritDeck deck={deck} loadShots={loadShots} onDownload={onDownload} onClose={() => {}} />);
    expect(screen.getByText("4 of 4 slides. Drag to reorder, untick to leave one out.")).toBeTruthy();

    fireEvent.click(screen.getByLabelText("Move Customers up"));
    expect(titles()[2]).toContain("Customers");
    // Drag Invoice onto the first row.
    fireEvent.dragStart(screen.getByTestId("crit-slide-b"));
    fireEvent.drop(screen.getByTestId("crit-slide-a"));
    expect(titles()[0]).toContain("Invoice");
    expect(titles()[1]).toContain("Invoices");

    fireEvent.click(screen.getByLabelText("Include Customers"));
    fireEvent.change(screen.getByLabelText("What I want feedback on: Invoice"), { target: { value: "Is the total clear?" } });
    fireEvent.change(screen.getByTestId("crit-title"), { target: { value: "Overdue polish v2" } });
    fireEvent.click(screen.getByTestId("crit-download"));

    await waitFor(() => expect(onDownload).toHaveBeenCalledTimes(1));
    const [html, name] = onDownload.mock.calls[0] as [string, string];
    expect(name).toBe("overdue-polish-v2-crit.html");
    expect(loadShots.mock.calls[0]![0].slides.map((s) => s.title)).toEqual(["Invoice", "Invoices", "Invoices · options"]);
    for (const t of ["Invoice", "Invoices", "Invoices · options"]) expect(html).toContain(`<h2>${t}</h2>`);
    expect(html).not.toContain("<h2>Customers</h2>");
    expect(html).toContain('<img src="data:');
    expect(html).toContain("Is the total clear?");
  });

  it("pastes the reviewer's comments back as notes on the right screens", async () => {
    const onPasteBack = vi.fn(async (n: unknown[]) => n.length);
    render(<CritDeck deck={deck} onDownload={() => {}} onPasteBack={onPasteBack} onClose={() => {}} />);
    const md = critCommentsMarkdown(deck.title, [
      { title: "Invoices · options", text: "B, but calmer." },
      { title: "Customers", text: "Fine as is." },
    ]);
    fireEvent.change(screen.getByTestId("crit-paste"), { target: { value: md } });
    fireEvent.click(screen.getByTestId("crit-paste-add"));
    await waitFor(() => expect(screen.getByTestId("crit-paste-result").textContent).toBe("Added 2 notes."));
    expect(onPasteBack).toHaveBeenCalledWith([
      { screenId: "a", route: "/invoices", slideTitle: "Invoices · options", text: "B, but calmer." },
      { screenId: "c", route: "/customers", slideTitle: "Customers", text: "Fine as is." },
    ]);
  });

  it("says so when the pasted text has no comments for this deck", () => {
    const onPasteBack = vi.fn(async () => 0);
    render(<CritDeck deck={deck} onDownload={() => {}} onPasteBack={onPasteBack} onClose={() => {}} />);
    fireEvent.change(screen.getByTestId("crit-paste"), { target: { value: "## Elsewhere\n\nhi" } });
    fireEvent.click(screen.getByTestId("crit-paste-add"));
    expect(screen.getByTestId("crit-paste-result").textContent).toBe("No slide here is called “Elsewhere”.");
    expect(onPasteBack).not.toHaveBeenCalled();
  });

  it("names the file after the deck", () => {
    expect(critFilename("Crit: 3 screens")).toBe("crit-3-screens-crit.html");
    expect(critFilename("!!!")).toBe("crit-crit.html");
  });
});
