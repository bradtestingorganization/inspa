// The new editor's IN-5 Props (#547, master doc › E09 Inspector) under jsdom, on the host's real commands
// (hostProps.ts) over a fake API: an enum is a menu, a boolean a toggle, a string text, a number a stepper, a slot
// reads "2 children", code reads "set in code", + variant is disabled, and a failed write springs back with a note.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PropsPanel } from "@inspa/editor";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CallSiteProps, InstanceSlots, PropEditRequest, TextEditResponse } from "../api.js";
import type { CatalogDetail } from "../components.js";
import { propsCommands, propValueOf, readInstanceProps } from "./hostProps.js";

const DETAIL: CatalogDetail = {
  name: "Badge",
  file: "src/Badge.tsx",
  line: 1,
  folder: "src",
  shared: false,
  extends: [],
  uses: 1,
  props: [
    { name: "tone", type: '"info" | "danger"', optional: true, values: ["info", "danger"], default: "info" },
    { name: "pill", type: "boolean", optional: true, default: "false" },
    { name: "label", type: "string", optional: false },
    { name: "count", type: "number", optional: true },
    { name: "status", type: "string", optional: false },
    { name: "icon", type: "ReactNode", optional: true, slot: "node" as const },
  ],
  callSites: [{ tag: "Badge", file: "src/App.tsx", line: 9, column: 7, src: "src/App.tsx:9:7", props: [], spreads: [], text: "" }],
};

const SITE: CallSiteProps = {
  tag: "Badge",
  src: "src/App.tsx:9:7",
  spreads: [],
  props: [
    { name: "tone", kind: "string", value: "danger", line: 9 },
    { name: "label", kind: "string", value: "New", line: 9 },
    { name: "status", kind: "expression", value: "row.status", line: 9 },
  ],
};

const SLOTS: InstanceSlots = {
  tag: "Badge",
  src: "src/App.tsx:9:7",
  slots: [
    {
      name: "children",
      kind: "children",
      render: false,
      declared: true,
      required: false,
      written: "jsx",
      items: [
        { kind: "text", text: "a" },
        { kind: "element", tag: "b" },
      ],
      editable: true,
    },
  ],
};

type EditProp = (req: PropEditRequest) => Promise<TextEditResponse>;

function fakeApi(editProp = vi.fn<EditProp>(async () => ({ file: "src/App.tsx", src: "src/App.tsx:9:7", files: [], message: "Set" }))) {
  return {
    getComponent: vi.fn(async (_id: string): Promise<CatalogDetail> => DETAIL),
    readProps: vi.fn(async (_src: string) => SITE),
    readSlots: vi.fn(async (_src: string) => SLOTS),
    editProp,
  };
}

const EL = { name: "Badge", src: "src/Badge.tsx:3:10", usage: "src/App.tsx:9:7" };

async function mount(api = fakeApi()) {
  const c = propsCommands(api);
  render(<PropsPanel el={EL} route="/" getProps={c.getProps} setProp={c.setProp} />);
  await screen.findByTestId("editor-props-variant");
  return api;
}

const row = (name: string) => document.querySelector(`[data-prop="${name}"]`) as HTMLElement;

afterEach(() => cleanup());

describe("IN-5 Props", () => {
  it("draws each prop by its type: menu, toggle, text, stepper, code, slot", async () => {
    await mount();
    expect(row("tone").dataset.kind).toBe("select");
    expect((screen.getByRole("combobox", { name: "tone" }) as HTMLSelectElement).value).toBe("danger");
    expect(screen.getByRole("switch", { name: "pill" }).getAttribute("aria-checked")).toBe("false");
    expect((screen.getByRole("textbox", { name: "label" }) as HTMLInputElement).value).toBe("New");
    expect(row("count").dataset.kind).toBe("number");
    expect(row("status").getAttribute("aria-readonly")).toBe("true");
    expect(row("status").textContent).toContain("row.status");
    expect(row("status").textContent).toContain("set in code");
    expect(row("children").textContent).toContain("2 children");
    // A JSX-typed prop is a slot, not a code row.
    expect(row("icon")).toBeNull();
    expect((screen.getByTestId("editor-props-variant") as HTMLButtonElement).disabled).toBe(true);
  });

  it("writes a menu pick, a toggle and a text commit at the call site, with what the designer saw", async () => {
    const api = await mount();
    fireEvent.change(screen.getByRole("combobox", { name: "tone" }), { target: { value: "info" } });
    await waitFor(() => expect(api.editProp).toHaveBeenCalledTimes(1));
    expect(api.editProp).toHaveBeenLastCalledWith({
      src: "src/App.tsx:9:7",
      name: "tone",
      value: { kind: "string", value: "info" },
      expect: "danger",
      route: "/",
    });
    await screen.findByTestId("editor-props-variant");
    fireEvent.click(screen.getByRole("switch", { name: "pill" }));
    await waitFor(() => expect(api.editProp).toHaveBeenCalledTimes(2));
    expect(api.editProp).toHaveBeenLastCalledWith(expect.objectContaining({ name: "pill", value: { kind: "boolean", value: true }, expect: null }));
    await screen.findByTestId("editor-props-variant");
    const label = screen.getByRole("textbox", { name: "label" });
    fireEvent.change(label, { target: { value: "Fresh" } });
    fireEvent.keyDown(label, { key: "Enter" });
    await waitFor(() => expect(api.editProp).toHaveBeenCalledTimes(3));
    expect(api.editProp).toHaveBeenLastCalledWith(expect.objectContaining({ name: "label", value: { kind: "string", value: "Fresh" }, expect: "New" }));
  });

  it("a number steps on ↑ ↓ (⇧ by 10); Esc reverts without writing", async () => {
    const api = await mount();
    const count = screen.getByRole("textbox", { name: "count" }) as HTMLInputElement;
    fireEvent.keyDown(count, { key: "ArrowUp" });
    expect(count.value).toBe("1");
    fireEvent.keyDown(count, { key: "ArrowUp", shiftKey: true });
    expect(count.value).toBe("11");
    fireEvent.keyDown(count, { key: "Escape" });
    expect(count.value).toBe("");
    fireEvent.blur(count);
    expect(api.editProp).not.toHaveBeenCalled();
    fireEvent.keyDown(count, { key: "ArrowDown" });
    fireEvent.keyDown(count, { key: "Enter" });
    await waitFor(() => expect(api.editProp).toHaveBeenCalledWith(expect.objectContaining({ name: "count", value: { kind: "number", value: -1 } })));
  });

  it("a failed write springs back with a note", async () => {
    const api = fakeApi(vi.fn<EditProp>(async () => Promise.reject(new Error("stale"))));
    await mount(api);
    const tone = screen.getByRole("combobox", { name: "tone" }) as HTMLSelectElement;
    await act(async () => {
      fireEvent.change(tone, { target: { value: "info" } });
    });
    expect((await screen.findByTestId("editor-props-note")).textContent).toBe("Couldn't save that. It's back as it was.");
    expect(tone.value).toBe("danger");
  });
});

describe("hostProps", () => {
  it("falls back to the component's only call site when the page stamps no usage", async () => {
    const api = fakeApi();
    const read = await readInstanceProps(api, "Badge");
    expect(read.site).toBe("src/App.tsx:9:7");
    expect(api.readProps).toHaveBeenCalledWith("src/App.tsx:9:7");
  });

  it("with several call sites and no usage, the site isn't known and nothing is read", async () => {
    const api = fakeApi();
    api.getComponent.mockResolvedValue({ ...DETAIL, callSites: [DETAIL.callSites[0]!, { ...DETAIL.callSites[0]!, src: "src/B.tsx:2:3" }] });
    const read = await readInstanceProps(api, "Badge");
    expect(read.site).toBeNull();
    expect(api.readProps).not.toHaveBeenCalled();
    expect(read.props.map((p) => p.name)).toEqual(["tone", "pill", "label", "count", "status"]);
  });

  it("an input that changes nothing writes nothing", () => {
    const tone = {
      name: "tone",
      kind: "select" as const,
      type: "",
      values: ["info"],
      current: { name: "tone", kind: "string" as const, value: "info", line: 1 },
    };
    expect(propValueOf(tone, { kind: "select", choice: "info" })).toBeNull();
    expect(propValueOf({ name: "n", kind: "number", type: "number" }, { kind: "number", text: "x" })).toBeNull();
  });
});
