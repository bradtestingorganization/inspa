// The canvas home's top bar puts the client this project runs under in front of the project (#278), like the editor's.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Canvas } from "./Canvas.js";
import { defaultDoc } from "./canvasModel.js";
import { ViewScope } from "./stores/viewStore.js";

afterEach(cleanup);

function renderCanvas(extra: { client?: string }) {
  return render(
    <ViewScope init={{ camera: { x: 0, y: 0, zoom: 0.5 } }}>
      <Canvas appUrl="http://localhost:5173/" doc={defaultDoc()} onChange={() => {}} routes={[]} onOpen={() => {}} mainUrl={null} project="Ledgerly" sessionName="Invoices" {...extra} />
    </ViewScope>,
  );
}

describe("the canvas home's client crumb (#278)", () => {
  const crumbs = () => screen.getByRole("navigation", { name: "Where you are" }).textContent;

  it("shows the client before the project", () => {
    renderCanvas({ client: "Acme" });
    expect(screen.getByTestId("client-name").textContent).toBe("Acme");
    expect(crumbs()).toMatch(/^Acme·Ledgerly\/Invoices/);
  });

  it("shows only the project without a client", () => {
    renderCanvas({});
    expect(screen.queryByTestId("client-name")).toBeNull();
    expect(crumbs()).toMatch(/^Ledgerly\//);
  });
});
