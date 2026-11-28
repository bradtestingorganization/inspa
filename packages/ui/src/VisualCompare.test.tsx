import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApi, type InspaApi, type SessionShots } from "./api.js";
import { App } from "./App.js";
import { PROTOCOL_VERSION } from "./protocol.js";
import { COMPARE_MODE_KEY, sessionCompareView, stepCompare, VisualCompare, type CompareView } from "./VisualCompare.js";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

const U = "/api/session/shots/s-1/";
const SHOTS: SessionShots = {
  session: "s-1",
  cur: 2,
  steps: [
    {
      n: 1,
      before: { page: `${U}1-before-page.png`, element: `${U}1-before-element.png` },
      after: { page: `${U}1-after-page.png`, element: `${U}1-after-element.png` },
      conditions: { width: 834, height: 1112, theme: "dark", route: "/invoices?state=empty" },
    },
    { n: 2, before: { page: `${U}2-before-page.png` }, after: { page: `${U}2-after-page.png` } },
  ],
  compare: { before: `${U}1-before-page.png`, fromStep: 1, after: `${U}2-after-page.png`, toStep: 2 },
};

const VIEW: CompareView = stepCompare(SHOTS, 1);

const img = (alt: string) => screen.getByAltText(alt) as HTMLImageElement;

describe("stepCompare / sessionCompareView", () => {
  it("pairs the element and screen shots of a step, the element first (#1369)", () => {
    expect(VIEW).toEqual({
      title: "Step 1: before / after",
      pairs: [
        { label: "Element", before: `${U}1-before-element.png`, after: `${U}1-after-element.png` },
        { label: "Screen", before: `${U}1-before-page.png`, after: `${U}1-after-page.png` },
      ],
      conditions: "834 × 1112 · dark theme · /invoices?state=empty",
    });
    // A change with no selection has only the screen, and no conditions when none were recorded.
    expect(stepCompare(SHOTS, 2)).toEqual({
      title: "Step 2: before / after",
      pairs: [{ label: "Screen", before: `${U}2-before-page.png`, after: `${U}2-after-page.png` }],
    });
  });

  it("says why a step has no shots", () => {
    const off: SessionShots = {
      ...SHOTS,
      steps: [{ n: 1, before: { skipped: "no screenshot browser (offline)" }, after: { skipped: "no screenshot browser (offline)" } }],
      compare: {},
    };
    expect(stepCompare(off, 1)).toMatchObject({ pairs: [], reason: "no screenshot browser (offline)" });
    expect(stepCompare(SHOTS, 3).reason).toMatch(/no screenshots were taken for this step/);
    expect(stepCompare({ ...SHOTS, steps: [{ n: 1, pending: true }] }, 1).reason).toBe("the after shot is still being taken");
    expect(sessionCompareView(off)).toMatchObject({ pairs: [], reason: "no screenshot browser (offline)" });
    expect(sessionCompareView({ session: null, cur: 0, steps: [], compare: {} }).reason).toMatch(/no step/);
  });

  it("session view: base vs. final, titled by where it starts", () => {
    expect(sessionCompareView(SHOTS)).toEqual({
      title: "Session: start / now",
      pairs: [{ label: "Screen", before: `${U}1-before-page.png`, after: `${U}2-after-page.png` }],
    });
    expect(sessionCompareView({ ...SHOTS, compare: { ...SHOTS.compare, fromStep: 2 } }).title).toBe("Session: before step 2 / now");
  });
});

describe("<VisualCompare> (#214)", () => {
  it("opens on the element when the change had a selection, with one switch to the screen (#1369)", () => {
    render(<VisualCompare view={VIEW} onClose={() => {}} />);
    expect(screen.getByRole("button", { name: "Element" }).getAttribute("aria-pressed")).toBe("true");
    expect(img("Element after").getAttribute("src")).toBe(`${U}1-after-element.png`);
    fireEvent.click(screen.getByRole("button", { name: "Screen" }));
    expect(img("Screen before").getAttribute("src")).toBe(`${U}1-before-page.png`);
    expect(img("Screen after").getAttribute("src")).toBe(`${U}1-after-page.png`);
  });

  it("slider: after over before, clipped at the slider position", () => {
    render(<VisualCompare view={VIEW} onClose={() => {}} />);
    expect(screen.getByTestId("compare-slider")).toBeTruthy();
    expect(img("Element before").getAttribute("src")).toBe(`${U}1-before-element.png`);
    expect(img("Element after").style.clipPath).toBe("inset(0 0 0 50%)");
    fireEvent.change(screen.getByLabelText("Slider position"), { target: { value: "20" } });
    expect(img("Element after").style.clipPath).toBe("inset(0 0 0 20%)");
  });

  it("side by side: both shots, labelled", () => {
    render(<VisualCompare view={VIEW} onClose={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Side by side" }));
    const side = screen.getByTestId("compare-side");
    expect(side.textContent).toContain("Before");
    expect(side.textContent).toContain("After");
    expect(img("Element after").style.clipPath).toBe("");
    expect(screen.queryByLabelText("Slider position")).toBeNull();
  });

  it("onion skin: after at adjustable opacity", () => {
    render(<VisualCompare view={VIEW} onClose={() => {}} initialMode="onion" />);
    expect(screen.getByTestId("compare-onion")).toBeTruthy();
    expect(img("Element after").style.opacity).toBe("0.5");
    fireEvent.change(screen.getByLabelText("After opacity"), { target: { value: "80" } });
    expect(img("Element after").style.opacity).toBe("0.8");
  });

  it("remembers the last mode for the next compare (#1369)", () => {
    const first = render(<VisualCompare view={VIEW} onClose={() => {}} />);
    expect(screen.getByTestId("compare-slider")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Onion skin" }));
    expect(window.localStorage.getItem(COMPARE_MODE_KEY)).toBe("onion");
    first.unmount();
    render(<VisualCompare view={stepCompare(SHOTS, 2)} onClose={() => {}} />);
    expect(screen.getByTestId("compare-onion")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Onion skin" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("says under the images what both sides were shot in (#1369)", () => {
    render(<VisualCompare view={VIEW} onClose={() => {}} />);
    expect(screen.getByTestId("compare-conditions").textContent).toBe(
      "Before and after were both shot at 834 × 1112 · dark theme · /invoices?state=empty.",
    );
    cleanup();
    render(<VisualCompare view={stepCompare(SHOTS, 2)} onClose={() => {}} />);
    expect(screen.queryByTestId("compare-conditions")).toBeNull();
  });

  it("without screenshots: 'No screenshots (why)', no mode buttons", () => {
    render(<VisualCompare view={{ title: "Step 1", pairs: [], reason: "no screenshot browser (offline)" }} onClose={() => {}} />);
    expect(screen.getByTestId("compare-empty").textContent).toBe("No screenshots (no screenshot browser (offline)).");
    expect(screen.queryByRole("button", { name: "Slider" })).toBeNull();
  });

  it("closes on Escape, the close button and the backdrop", () => {
    const onClose = vi.fn();
    const { container } = render(<VisualCompare view={VIEW} onClose={onClose} />);
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.click(screen.getByLabelText("Close compare"));
    fireEvent.click(screen.getByTestId("visual-compare")); // inside: no close
    fireEvent.click(container.querySelector(".ip-compare-backdrop")!);
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});

describe("createApi().sessionShots", () => {
  const respond = (body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } }));

  it("parses the response and prefixes image URLs with the base", async () => {
    const fetchImpl = respond(SHOTS);
    const shots = await createApi("http://ui", fetchImpl as unknown as typeof fetch).sessionShots!();
    expect(fetchImpl).toHaveBeenCalledWith("http://ui/api/session/shots", undefined);
    expect(shots.steps[0]!.before!.page).toBe(`http://ui${U}1-before-page.png`);
    expect(shots.steps[0]!.conditions).toEqual({ width: 834, height: 1112, theme: "dark", route: "/invoices?state=empty" });
    expect(shots.compare).toEqual({ before: `http://ui${U}1-before-page.png`, fromStep: 1, after: `http://ui${U}2-after-page.png`, toStep: 2 });
  });

  it("asks not to wait, and reads pending steps and the fix (#1369)", async () => {
    const fetchImpl = respond({ session: "s-1", cur: 1, steps: [{ n: 1, pending: true, conditions: { width: "wide" } }], compare: {}, fix: "Install a browser." });
    const shots = await createApi("http://ui", fetchImpl as unknown as typeof fetch).sessionShots!({ wait: false });
    expect(fetchImpl).toHaveBeenCalledWith("http://ui/api/session/shots?wait=0", undefined);
    expect(shots.steps).toEqual([{ n: 1, pending: true }]);
    expect(shots.fix).toBe("Install a browser.");
  });

  it("warms the screenshot page for the screen on the canvas (#1369)", async () => {
    const fetchImpl = respond({ ok: true, warming: true });
    await createApi("http://ui", fetchImpl as unknown as typeof fetch).warmShots!({ route: "/invoices", view: { width: 1280, height: 800 } });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://ui/api/session/shots/warm");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ route: "/invoices", view: { width: 1280, height: 800 } });
  });
});

describe("App: compare after an edit", () => {
  const APP = "http://localhost:5173";
  function select() {
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: APP,
          data: {
            type: "inspa:select",
            version: PROTOCOL_VERSION,
            src: "src/App.tsx:3:5",
            source: { file: "src/App.tsx", line: 3, column: 5 },
            component: "App",
            tag: "div",
            props: {},
            rect: { x: 0, y: 0, width: 1, height: 1 },
            label: "<App> src/App.tsx:3",
            text: "",
          },
        }),
      );
    });
  }
  async function runEdit(prompt: string) {
    select();
    fireEvent.change(screen.getByLabelText("Describe the change"), { target: { value: prompt } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /apply/i }));
    });
  }

  it("opens the latest step's compare, and the session compare after two edits", async () => {
    let n = 0;
    const api: InspaApi = {
      getConfig: async () => ({ appUrl: APP }),
      edit: async () => ({ ok: true, message: `edit ${++n}`, files: ["src/App.tsx"] }),
      sessionShots: vi.fn(async () => ({ ...SHOTS, cur: n })),
    };
    render(<App api={api} search="" />);
    await screen.findByTitle("Your app");
    await act(async () => {});
    await runEdit("bigger");
    expect(screen.queryByTestId("compare-session")).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByTestId("compare-step"));
    });
    expect(screen.getByTestId("visual-compare").getAttribute("aria-label")).toBe("Step 1: before / after");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("visual-compare")).toBeNull();

    await runEdit("a bit less");
    await act(async () => {
      fireEvent.click(screen.getByTestId("compare-session"));
    });
    expect(screen.getByTestId("visual-compare").getAttribute("aria-label")).toBe("Session: start / now");
  });

  it("hides the compare buttons when the server has no shots API", async () => {
    const api: InspaApi = {
      getConfig: async () => ({ appUrl: APP }),
      edit: async () => ({ ok: true, message: "done", files: ["src/App.tsx"] }),
    };
    render(<App api={api} search="" />);
    await screen.findByTitle("Your app");
    await act(async () => {});
    await runEdit("bigger");
    expect(screen.queryByTestId("compare-step")).toBeNull();
  });
});
