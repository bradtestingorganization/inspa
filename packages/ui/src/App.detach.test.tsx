/** Detach instance in the UI (#495): Instance props → Detach instance → one no-agent step; also in ⌘K. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type InspaApi } from "./api.js";
import { App } from "./App.js";
import type { CatalogDetail } from "./components.js";
import { PROTOCOL_VERSION } from "./protocol.js";

afterEach(cleanup);

const APP = "http://localhost:5173";
const DEF = "src/components/StateMessage.tsx:13:5";
const USE = "src/billing/InvoicesPage.tsx:46:11";

const detail: CatalogDetail = {
  name: "StateMessage",
  file: "src/components/StateMessage.tsx",
  line: 12,
  folder: "src/components",
  shared: true,
  props: [{ name: "title", type: "string", optional: false }],
  extends: [],
  uses: 2,
  callSites: [],
};

function fromApp(data: Record<string, unknown>) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { origin: APP, data: { version: PROTOCOL_VERSION, ...data } }));
  });
}

async function setup(detach: InspaApi["detachInstance"]) {
  const api = {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    edit: vi.fn(async () => ({ ok: true, files: [] })),
    undo: vi.fn(async () => ({ files: [] })),
    usages: vi.fn(async () => 2),
    getComponent: vi.fn(async () => detail),
    readProps: vi.fn(async (src: string) => ({ tag: "StateMessage", props: [{ name: "title", kind: "string" as const, value: "No invoices yet", line: 47 }], spreads: [], src })),
    editProp: vi.fn(async () => ({ file: "", src: USE, files: [], message: "" })),
    detachInstance: vi.fn(detach),
  } satisfies InspaApi;
  render(<App api={api} search="" />);
  await screen.findByTitle("Your app");
  await act(async () => {});
  fromApp({
    type: "inspa:select",
    src: DEF,
    source: { file: "src/components/StateMessage.tsx", line: 13, column: 5 },
    component: "StateMessage",
    usage: USE,
    tag: "div",
    props: {},
    rect: { x: 0, y: 0, width: 10, height: 10 },
    label: "<StateMessage> src/components/StateMessage.tsx:13",
    text: "No invoices yet",
  });
  fireEvent.click(screen.getByRole("tab", { name: "Design" }));
  await act(async () => {});
  return api;
}

describe("detach instance (#495)", () => {
  it("the Instance props button detaches the instance at its call site with no agent, as one step", async () => {
    const api = await setup(async () => ({
      file: "src/billing/InvoicesPage.tsx",
      src: USE,
      files: ["src/billing/InvoicesPage.tsx"],
      message: "Detach <StateMessage>",
      step: 1,
      tag: "StateMessage",
      dropped: [],
    }));
    fireEvent.click(await screen.findByTestId("detach-instance"));
    await act(async () => {});
    expect(api.detachInstance).toHaveBeenCalledWith({ src: USE });
    expect(api.edit).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Detach <StateMessage>");
  });

  it("a refusal shows its reason", async () => {
    await setup(async () => {
      throw new ApiError("<StateMessage> (src/components/StateMessage.tsx) uses the hook useState(). Prompt the agent to detach it instead.", 422, "hooks");
    });
    fireEvent.click(await screen.findByTestId("detach-instance"));
    await act(async () => {});
    expect(document.body.textContent).toContain("Couldn't detach: <StateMessage> (src/components/StateMessage.tsx) uses the hook useState().");
  });

  it("no button without server support", async () => {
    const bare = {
      getConfig: vi.fn(async () => ({ appUrl: APP })),
      edit: vi.fn(async () => ({ ok: true, files: [] })),
      usages: vi.fn(async () => 2),
      getComponent: vi.fn(async () => detail),
      readProps: vi.fn(async (src: string) => ({ tag: "StateMessage", props: [], spreads: [], src })),
      editProp: vi.fn(async () => ({ file: "", src: USE, files: [], message: "" })),
    } satisfies InspaApi;
    render(<App api={bare} search="" />);
    await screen.findByTitle("Your app");
    await act(async () => {});
    fromApp({ type: "inspa:select", src: DEF, component: "StateMessage", usage: USE, tag: "div", props: {}, rect: { x: 0, y: 0, width: 1, height: 1 }, label: "<StateMessage>" });
    fireEvent.click(screen.getByRole("tab", { name: "Design" }));
    await act(async () => {});
    await screen.findByTestId("instance-props");
    expect(screen.queryByTestId("detach-instance")).toBeNull();
  });
});
