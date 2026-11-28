// The Inspa logo is exposed as an image named "Inspa" (#1001): a bare <span aria-label> has no
// role, so axe flags aria-prohibited-attr and screen readers may skip the name.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InspaApi } from "./api.js";
import { App } from "./App.js";
import { defaultDoc } from "./canvasModel.js";
import { Home } from "./Home.js";

afterEach(cleanup);

const api = (): InspaApi => ({
  getConfig: vi.fn(async () => ({ appUrl: "http://localhost:5173" })),
  edit: vi.fn(),
  getWorkspace: vi.fn(async () => ({ workspace: defaultDoc() })),
  saveWorkspace: vi.fn(async (d) => d),
});

describe("Inspa logo (#1001)", () => {
  it("is an img named Inspa in the editor's top bar", async () => {
    const { container } = render(<App api={api()} />);
    expect(await screen.findByRole("img", { name: "Inspa" })).toBeTruthy();
    for (const el of container.querySelectorAll(".ip-logo")) expect(el.getAttribute("role")).toBe("img");
  });

  it("is an img named Inspa on the canvas home", async () => {
    const { container } = render(<Home api={api()} search="" />);
    await screen.findAllByTestId("canvas-screen");
    expect(screen.getByRole("img", { name: "Inspa" })).toBeTruthy();
    for (const el of container.querySelectorAll(".ip-logo")) expect(el.getAttribute("role")).toBe("img");
  });
});
