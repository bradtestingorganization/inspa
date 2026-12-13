import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InvoicesPage } from "./billing/InvoicesPage.js";
import { invoices } from "./data/invoices.js";

// jsdom has no showModal()/close(): enough of them to drive the `open` attribute and the close event.
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
    this.removeAttribute("open");
    this.dispatchEvent(new Event("close"));
  };
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const dialog = () => document.querySelector("dialog.invoice-dialog") as HTMLDialogElement;
const toast = () => document.querySelector(".toast") as HTMLElement;

describe("Invoice dialog and toasts (#1888)", () => {
  it("is a closed <dialog> in the page and a hidden (not unmounted) toast before anything happens", () => {
    render(<InvoicesPage invoices={invoices} />);
    expect(dialog()).toBeTruthy();
    expect(dialog().hasAttribute("open")).toBe(false);
    expect(toast()).toBeTruthy();
    expect(toast().hidden).toBe(true);
    expect(toast().textContent).toBe("Saved");
    expect(document.querySelector(".copied-toast")).toBeNull();
  });

  it("opens on a row click with that invoice, and Close closes it", () => {
    render(<InvoicesPage invoices={invoices} />);
    fireEvent.click(screen.getByText("Acme Robotics").closest("tr")!);
    expect(dialog().hasAttribute("open")).toBe(true);
    const d = within(dialog());
    expect(d.getByRole("heading", { level: 2 }).textContent).toBe("Acme Robotics");
    expect(d.getByText("INV-1043")).toBeTruthy();
    expect(d.getByText("$4,820.50")).toBeTruthy();
    fireEvent.click(d.getByRole("button", { name: "Close" }));
    expect(dialog().hasAttribute("open")).toBe(false);
    expect(dialog().textContent).toBe("");
  });

  it("Save closes the dialog and shows the Saved toast, which hides itself again", () => {
    vi.useFakeTimers();
    render(<InvoicesPage invoices={invoices} />);
    fireEvent.click(screen.getByText("Initech").closest("tr")!);
    fireEvent.click(within(dialog()).getByRole("button", { name: "Save" }));
    expect(dialog().hasAttribute("open")).toBe(false);
    expect(toast().hidden).toBe(false);
    act(() => vi.advanceTimersByTime(3000));
    expect(toast().hidden).toBe(true);
    expect(toast().isConnected).toBe(true);
  });

  it("Copy link mounts the Link copied toast and unmounts it when it ends", () => {
    vi.useFakeTimers();
    render(<InvoicesPage invoices={invoices} />);
    fireEvent.click(screen.getByText("Initech").closest("tr")!);
    fireEvent.click(within(dialog()).getByRole("button", { name: "Copy link" }));
    expect(document.querySelector(".copied-toast")?.textContent).toBe("Link copied");
    act(() => vi.advanceTimersByTime(3000));
    expect(document.querySelector(".copied-toast")).toBeNull();
  });

  it("Escape (the dialog's close event) clears it", () => {
    render(<InvoicesPage invoices={invoices} />);
    fireEvent.click(screen.getByText("Initech").closest("tr")!);
    act(() => dialog().close());
    expect(dialog().textContent).toBe("");
  });
});
