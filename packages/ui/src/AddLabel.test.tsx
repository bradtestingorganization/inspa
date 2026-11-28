import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Accessibility } from "./Accessibility.js";
import { AddLabel, labelAttr, labelTarget, type AddLabelTarget } from "./AddLabel.js";
import { ApiError, type AttrInfoResponse, type SetAttrRequest } from "./api.js";
import type { A11yFacts } from "./protocol.js";

afterEach(cleanup);

const BUTTON: AddLabelTarget = { src: "src/layout/Sidebar.tsx:27:9", tag: "button", component: "Sidebar" };

function setup(info: Partial<AttrInfoResponse> = {}, element: AddLabelTarget = BUTTON, opts: { reject?: Error } = {}) {
  const attrInfo = vi.fn((_t: string, name: "alt" | "aria-label") =>
    Promise.resolve({ tag: element.tag, name, editable: true, file: "src/layout/Sidebar.tsx", suggestion: "Delete", ...info } as AttrInfoResponse),
  );
  const setAttr = vi.fn((req: SetAttrRequest) =>
    opts.reject ? Promise.reject(opts.reject) : Promise.resolve({ file: "src/layout/Sidebar.tsx", src: req.target, files: ["src/layout/Sidebar.tsx"], message: `Added ${req.name} "${req.value}" to <${element.tag}>`, step: 2, name: req.name, value: req.value }),
  );
  const onApplied = vi.fn();
  render(<AddLabel element={element} scope="instance" attrInfo={attrInfo} setAttr={setAttr} route={() => ({ route: "/invoices" })} onApplied={onApplied} />);
  return { attrInfo, setAttr, onApplied };
}

describe("labelAttr / labelTarget", () => {
  it("alt for images, aria-label otherwise", () => {
    expect(labelAttr("img")).toBe("alt");
    expect(labelAttr("button")).toBe("aria-label");
    expect(labelAttr("a")).toBe("aria-label");
  });

  it("says which file changes: the element, this instance, or the component", () => {
    expect(labelTarget(BUTTON, "instance")).toEqual({ target: BUTTON.src, where: "src/layout/Sidebar.tsx:27" });
    const shared: AddLabelTarget = { src: "src/components/IconButton.tsx:5:10", tag: "button", component: "IconButton", usage: "src/billing/InvoicesPage.tsx:33:13" };
    expect(labelTarget(shared, "instance")).toEqual({ target: shared.usage, where: "This instance (InvoicesPage.tsx:33): <IconButton> must pass it to its element" });
    expect(labelTarget(shared, "component", 3)).toEqual({ target: shared.src, where: "The <IconButton> component (IconButton.tsx:5), shared component, affects 3 uses" });
    // A dependency's element is never the target: the call site is.
    const dep = { ...shared, src: "node_modules/ui/dist/IconButton.js:5:10" };
    expect(labelTarget(dep, "component").target).toBe(shared.usage);
  });
});

describe("AddLabel (#505)", () => {
  it("opens with the suggestion, says where, and applies aria-label as one request", async () => {
    const { attrInfo, setAttr, onApplied } = setup();
    fireEvent.click(screen.getByTestId("add-label-open"));
    expect(attrInfo).toHaveBeenCalledWith(BUTTON.src, "aria-label");
    const input = screen.getByTestId("add-label-input") as HTMLInputElement;
    await waitFor(() => expect(input.value).toBe("Delete"));
    expect(screen.getByTestId("add-label-where").textContent).toBe("Changes src/layout/Sidebar.tsx:27");
    fireEvent.change(input, { target: { value: "Delete invoice" } });
    fireEvent.click(screen.getByTestId("add-label-apply"));
    await waitFor(() => expect(onApplied).toHaveBeenCalledTimes(1));
    expect(setAttr).toHaveBeenCalledWith({ target: BUTTON.src, name: "aria-label", value: "Delete invoice", expect: null, route: "/invoices" });
    // Closed again after the edit.
    expect(screen.queryByTestId("add-label")).toBeNull();
  });

  it("writes alt on an image and replaces an existing literal (expect = what it was)", async () => {
    const img: AddLabelTarget = { src: "src/Header.tsx:4:7", tag: "img", component: "Header" };
    const { attrInfo, setAttr } = setup({ current: { kind: "string", value: "" }, suggestion: "Logo" }, img);
    fireEvent.click(screen.getByTestId("add-label-open"));
    expect(attrInfo).toHaveBeenCalledWith(img.src, "alt");
    await waitFor(() => expect((screen.getByTestId("add-label-input") as HTMLInputElement).value).toBe("Logo"));
    fireEvent.submit(screen.getByTestId("add-label"));
    await waitFor(() => expect(setAttr).toHaveBeenCalledWith(expect.objectContaining({ name: "alt", value: "Logo", expect: "" })));
  });

  it("disables Apply with the reason when the attribute is an expression", async () => {
    setup({ editable: false, current: { kind: "expression", value: 't("x")' }, reason: "aria-label is computed in the code" });
    fireEvent.click(screen.getByTestId("add-label-open"));
    await waitFor(() => expect(screen.getByTestId("add-label-blocked").textContent).toBe("aria-label is computed in the code"));
    expect((screen.getByTestId("add-label-apply") as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows a refusal and keeps the form open", async () => {
    const { onApplied } = setup({}, BUTTON, { reject: new ApiError("aria-label in the code no longer matches the page", 422, "stale") });
    fireEvent.click(screen.getByTestId("add-label-open"));
    await waitFor(() => expect((screen.getByTestId("add-label-input") as HTMLInputElement).value).toBe("Delete"));
    fireEvent.click(screen.getByTestId("add-label-apply"));
    await waitFor(() => expect(screen.getByTestId("add-label-error").textContent).toContain("no longer matches"));
    expect(onApplied).not.toHaveBeenCalled();
    expect(screen.getByTestId("add-label")).toBeTruthy();
  });

  it("is offered by the Accessibility section only when the label is missing", () => {
    const facts: A11yFacts = { color: "rgb(0,0,0)", backgrounds: ["rgb(255,255,255)"], fontSize: "14px", fontWeight: "400", name: "", nameFrom: "none", role: "button", missingLabel: true, focusable: true, tabIndex: 0 };
    const { rerender } = render(<Accessibility facts={facts} tokens={[]} onSet={() => {}} addLabel={<span data-testid="fix">fix</span>} />);
    expect(screen.getByTestId("fix")).toBeTruthy();
    rerender(<Accessibility facts={{ ...facts, name: "Delete", nameFrom: "aria-label", missingLabel: false }} tokens={[]} onSet={() => {}} addLabel={<span data-testid="fix">fix</span>} />);
    expect(screen.queryByTestId("fix")).toBeNull();
  });
});
