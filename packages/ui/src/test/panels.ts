// One place UI tests find and open the workspace panels (#951).
// Since Three Levels (ui-revamp §10): the left panel has two tabs, Layers and System (tokens and components, with
// the Library as its second view), and Pages opens from the breadcrumb's page button; the right panel has three tabs
// (Ink v8), Design, Changes and Review (the notes), and the composer is in the canvas dock. The old names still work
// here so tests read the same.
import { fireEvent, screen, within } from "@testing-library/react";

/** The panels a test can ask for, by the name of what they hold. */
export type PanelName =
  | "Layers"
  | "Components"
  | "Library"
  | "Pages"
  | "Prompt"
  | "Inspector"
  | "History"
  | "Notes";

const TAB: Record<Exclude<PanelName, "Pages">, string> = {
  Layers: "Layers",
  Components: "System",
  Library: "System",
  Prompt: "Changes",
  Inspector: "Design",
  History: "Changes",
  Notes: "Review",
};

/** The control that opens a panel: its tab, or for Pages the breadcrumb's page button. */
export function panelTab(name: PanelName): HTMLElement {
  if (name === "Pages") return screen.getByTestId("current-route");
  return screen.getByRole("tab", { name: TAB[name] });
}

/** Opens a panel the way a user would: click its control (and, inside System, the view). */
export function openPanel(name: PanelName): void {
  fireEvent.click(panelTab(name));
  const views = () => within(screen.getByRole("group", { name: "System view" }));
  if (name === "Components") fireEvent.click(views().getByRole("button", { name: "System" }));
  if (name === "Library") fireEvent.click(views().getByRole("button", { name: "Library" }));
}
