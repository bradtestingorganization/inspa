import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InspaApi } from "./api.js";
import { App } from "./App.js";
import { PROTOCOL_VERSION, type SelectMessage } from "./protocol.js";
import type { CreateVariantsRequest, HandoffResponse, VariantInfo, VariantsClient } from "./variantsApi.js";

afterEach(cleanup);

const APP = "http://localhost:5173";

const selectMsg: SelectMessage = {
  type: "inspa:select",
  version: PROTOCOL_VERSION,
  src: "src/components/StatusPill.tsx:12:5",
  source: { file: "src/components/StatusPill.tsx", line: 12, column: 5 },
  component: "StatusPill",
  tag: "span",
  props: { status: "paid" },
  rect: { x: 0, y: 0, width: 10, height: 10 },
  label: "<StatusPill> src/components/StatusPill.tsx:12",
  text: "Paid",
};

function variantsFor(slug: string, n: number): VariantInfo[] {
  return Array.from({ length: n }, (_, i) => {
    const l = String.fromCharCode(97 + i);
    return {
      id: `${slug}-${l}`,
      letter: l,
      branch: `inspa/${slug}-${l}`,
      url: `http://localhost:${5180 + i}/`,
    };
  });
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((ok, fail) => ((resolve = ok), (reject = fail)));
  return { promise, resolve, reject };
}

function mockClient(over: Partial<VariantsClient> = {}) {
  return {
    create: vi.fn(async (req: CreateVariantsRequest) => variantsFor(req.slug!, req.n!)),
    list: vi.fn(async () => []),
    handoff: vi.fn(
      async (req): Promise<HandoffResponse> => ({
        kept: `inspa/${req.id}`,
        handoff: {
          branch: `inspa/${req.id}`,
          prUrl: "https://github.test/acme/app/pull/7",
          screenshots: [],
        },
      }),
    ),
    ...over,
  } satisfies VariantsClient;
}

const api = (): InspaApi => ({
  getConfig: vi.fn(async () => ({ appUrl: APP })),
  edit: vi.fn(),
});

async function renderSelected(client: VariantsClient, inspaApi = api()) {
  render(<App api={inspaApi} variantsClient={client} search="" />);
  await screen.findByTitle("Your app");
  await act(async () => {});
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data: selectMsg, origin: APP }));
  });
  return inspaApi;
}

const input = () => screen.getByLabelText("Describe the change") as HTMLInputElement;
// Ink v8: ×3 replaces the options select; its count is in data-value.
const optionsSelect = () => screen.getByTestId("options-x3") as HTMLButtonElement;

describe("variant board in the App (#10)", () => {
  it("detects “3 options” in the prompt, POSTs /api/variants with the selection, and tiles the previews", async () => {
    const client = mockClient();
    const inspaApi = await renderSelected(client);

    fireEvent.change(input(), {
      target: { value: "Dense pill, give me 3 options" },
    });
    expect(optionsSelect().dataset.value).toBe("3");
    expect(optionsSelect().disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Create 3" }));

    await screen.findByTestId("variant-dense-pill-a");
    expect(client.create).toHaveBeenCalledTimes(1);
    const req = vi.mocked(client.create).mock.calls[0]![0];
    expect(req).toMatchObject({
      prompt: "Dense pill, give me 3 options",
      n: 3,
      slug: "dense-pill",
      selection: {
        src: "src/components/StatusPill.tsx:12:5",
        component: "StatusPill",
      },
    });
    expect(inspaApi.edit).not.toHaveBeenCalled();

    const view = screen.getByTestId("board-view");
    const frames = within(view).getAllByTitle(/Variant [ABC] preview/);
    expect(frames.map((f) => f.getAttribute("src"))).toEqual([
      "http://localhost:5180/",
      "http://localhost:5181/",
      "http://localhost:5182/",
    ]);
    expect(
      within(view).getByText("inspa/dense-pill-a", {
        exact: false,
      }),
    ).toBeTruthy();
    // The app iframe stays mounted (hidden) so the selection survives.
    expect(screen.getByTitle("Your app").closest("main")!.hidden).toBe(true);
  });

  it("uses the options control, and shows a running tile per variant with its branch chip", async () => {
    const pending = deferred<VariantInfo[]>();
    const client = mockClient({ create: vi.fn(() => pending.promise) });
    await renderSelected(client);

    fireEvent.click(optionsSelect());
    fireEvent.change(input(), { target: { value: "Dense pill" } });
    fireEvent.click(screen.getByRole("button", { name: "Create 3" }));

    const a = await screen.findByTestId("pending-a");
    expect(a.textContent).toContain("A · inspa/dense-pill-a");
    expect(a.textContent).toContain("Running");
    expect(screen.getByTestId("pending-b").textContent).toContain("B · inspa/dense-pill-b");
    expect(input().disabled).toBe(true);
    expect(screen.getByRole("button", { name: "Creating…" })).toBeTruthy();

    await act(async () => pending.resolve(variantsFor("dense-pill", 3)));
    expect(await screen.findByTestId("variant-dense-pill-b")).toBeTruthy();
    expect(screen.queryByTestId("pending-a")).toBeNull();
    expect(input().value).toBe("");
  });

  it("Pick sends notes + prompt to /api/handoff and shows the PR URL", async () => {
    const client = mockClient();
    await renderSelected(client);
    fireEvent.change(input(), { target: { value: "Dense pill, 2 variants" } });
    fireEvent.click(screen.getByRole("button", { name: "Create 2" }));
    await screen.findByTestId("variant-dense-pill-b");

    fireEvent.change(screen.getByLabelText("Notes for B"), {
      target: { value: "B reads best" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Pick B" }));
    const link = await screen.findByTestId("pr-url");
    expect(link.getAttribute("href")).toBe("https://github.test/acme/app/pull/7");
    expect(client.handoff).toHaveBeenCalledWith({
      id: "dense-pill-b",
      notes: "B reads best",
      prompt: "Dense pill, 2 variants",
    });
  });

  it("Pick (#208, #335) returns to the app with the change and the same selection, no PR, ready for the next prompt", async () => {
    const continueWith = vi.fn(async () => ({ step: { n: 1, kind: "variant", summary: "option B" }, steps: 1, noteKept: true }));
    const client = mockClient({ continueWith });
    await renderSelected(client);
    fireEvent.change(input(), { target: { value: "Dense pill, give me 3 options" } });
    fireEvent.click(screen.getByRole("button", { name: "Create 3" }));
    fireEvent.change(await screen.findByLabelText("Notes for B"), { target: { value: "B reads best" } });
    fireEvent.click(screen.getByRole("button", { name: "Pick B" }));

    await waitFor(() => expect(screen.queryByTestId("board-view")).toBeNull());
    expect(continueWith).toHaveBeenCalledWith("dense-pill-b", { notes: "B reads best" });
    expect(client.handoff).not.toHaveBeenCalled();
    expect(screen.getByTitle("Your app").closest("main")!.hidden).toBe(false);
    expect(screen.getByTestId("selection-chip").textContent).toContain("StatusPill");
    expect(screen.getByTestId("undo-note").textContent).toContain("Picked option B (step 1, your note is kept for the PR)");
    expect(screen.queryByTestId("board-toggle")).toBeNull();
    expect(input().disabled).toBe(false);
  });

  it("toggles between the board and the app", async () => {
    await renderSelected(mockClient());
    fireEvent.change(input(), { target: { value: "x, 2 options" } });
    fireEvent.click(screen.getByRole("button", { name: "Create 2" }));
    await screen.findByTestId("variant-x-a");

    fireEvent.click(screen.getByRole("button", { name: "Live" }));
    expect(screen.queryByTestId("board-view")).toBeNull();
    expect(screen.getByTitle("Your app").closest("main")!.hidden).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Options (2)" }));
    expect(screen.getByTestId("board-view")).toBeTruthy();
  });

  it("shows the error and returns to the app when creating variants fails", async () => {
    const client = mockClient({
      create: vi.fn(async () => Promise.reject(new Error("Another variants request is running"))),
    });
    await renderSelected(client);
    fireEvent.change(input(), { target: { value: "Dense pill, 3 options" } });
    fireEvent.click(screen.getByRole("button", { name: "Create 3" }));

    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toContain("Another variants request is running"),
    );
    expect(screen.queryByTestId("board-view")).toBeNull();
    expect(screen.queryByTestId("board-toggle")).toBeNull();
    expect(input().value).toBe("Dense pill, 3 options");
  });

  it("a single edit (1 option) still goes through /api/edit", async () => {
    const client = mockClient();
    const inspaApi = await renderSelected(client);
    fireEvent.change(input(), { target: { value: "make it blue" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(inspaApi.edit).toHaveBeenCalledTimes(1));
    expect(client.create).not.toHaveBeenCalled();
  });
});
