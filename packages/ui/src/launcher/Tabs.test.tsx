import { act, cleanup, fireEvent, render, screen as page } from "@testing-library/react";
import { useReducer } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { DESKTOP_TAB, type FromTab } from "../shell/tabLink.js";
import { TabsWindow } from "./Tabs.js";
import { NO_TABS, tabsReducer, type Tabs } from "./openTabs.js";

afterEach(() => {
  cleanup();
  localStorage.clear();
  document.documentElement.removeAttribute("data-theme");
});

const ORIGIN = "http://127.0.0.1:4555";
const tab = (id: string) => ({
  id,
  root: `/work/${id}`,
  url: `${ORIGIN}/?tab=${id}`,
  loads: 0,
  project: id,
  slug: null,
  name: null,
  working: false,
  news: false,
});

function draw(first: Tabs = { tabs: [tab("shop"), tab("bank")], active: "shop" }) {
  const onGo = vi.fn();
  function Window() {
    const [state, dispatch] = useReducer(tabsReducer, first);
    return (
      <TabsWindow state={state} dispatch={dispatch} onGo={onGo} end={<button type="button">Help</button>}>
        <p>Projects</p>
      </TabsWindow>
    );
  }
  render(<Window />);
  const frame = (n: number) => page.getAllByTestId<HTMLIFrameElement>("tab-frame")[n]!;
  const told = [0, 1].map((n) => vi.spyOn(frame(n).contentWindow!, "postMessage").mockImplementation(() => undefined));
  const says = (n: number, data: FromTab, origin = ORIGIN) =>
    act(() => void window.dispatchEvent(new MessageEvent("message", { data, origin, source: frame(n).contentWindow })));
  return { onGo, frame, told, says };
}
const front = () => page.getAllByRole("tab").find((t) => t.getAttribute("aria-selected") === "true")!.textContent;

it("keeps every canvas, shows one, and has Help and Settings only on Home", () => {
  const { frame } = draw({ ...NO_TABS, tabs: [tab("shop"), tab("bank")] });
  expect(front()).toBe("Home");
  expect(page.getByText("Help")).toBeTruthy();
  const shop = frame(0);
  fireEvent.click(page.getByRole("tab", { name: "shop, shop" }));
  expect(page.queryByText("Help")).toBeNull();
  expect([frame(0).hasAttribute("data-active"), frame(1).hasAttribute("data-active")]).toEqual([true, false]);
  expect(frame(0)).toBe(shop);
});

it("takes a tab's word for its label, and nobody else's", () => {
  const { says, onGo } = draw();
  const about = { project: "Shop", slug: "calm", name: "Calmer", working: true };
  says(1, { type: "inspa:tab-about", about }, "https://example.com");
  expect(page.queryByText("Calmer")).toBeNull();
  says(1, { type: "inspa:tab-about", about });
  expect(page.getByRole("tab", { name: "Calmer, Shop, an agent is working" })).toBeTruthy();
  says(1, { type: "inspa:tab-about", about: { ...about, working: false } });
  expect(page.getByRole("tab", { name: "Calmer, Shop, an agent finished" })).toBeTruthy();
  says(0, { type: "inspa:tab-go", target: { to: "home" } });
  expect(onGo).toHaveBeenCalledWith(expect.objectContaining({ id: "shop" }), { to: "home" }, expect.any(Function));
});

it("closes a tab once it has written its last change, or after a while when it doesn't answer", () => {
  vi.useFakeTimers();
  try {
    const { says, told } = draw();
    fireEvent.click(page.getByRole("button", { name: "Close shop" }));
    expect(told[0]).toHaveBeenCalledWith({ type: "inspa:window-close" }, ORIGIN);
    expect(page.getAllByTestId("tab")).toHaveLength(2);
    says(0, { type: "inspa:tab-ready-to-close" });
    expect(page.getAllByTestId("tab")).toHaveLength(1);
    expect(front()).toBe("bank");
    fireEvent.click(page.getByRole("button", { name: "Close bank" }));
    act(() => void vi.advanceTimersByTime(3000));
    expect(front()).toBe("Home");
  } finally {
    vi.useRealTimers();
  }
});

it("a theme picked in one tab or on Home is the whole window's", async () => {
  const { says, told } = draw();
  says(0, { type: "inspa:tab-theme", theme: "dark" });
  expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  await vi.waitFor(() => expect(told[1]).toHaveBeenCalledWith({ type: "inspa:window-theme", theme: "dark" }, ORIGIN));
  // As Settings on Home does it.
  document.documentElement.setAttribute("data-theme", "light");
  localStorage.setItem("inspa:chrome-theme", "light");
  await vi.waitFor(() => expect(told[0]).toHaveBeenCalledWith({ type: "inspa:window-theme", theme: "light" }, ORIGIN));
});

it("in the desktop app, opens the computer's folder dialog for a tab, and says when it can't", async () => {
  const open = vi.fn(async (): Promise<string | null> => "/work/out");
  vi.stubGlobal("__TAURI__", { dialog: { open } });
  try {
    const { says, told, frame } = draw();
    expect(frame(0).name).toBe(DESKTOP_TAB);
    says(1, { type: "inspa:tab-pick-folder", title: "Pick where it goes" });
    await vi.waitFor(() => expect(told[1]).toHaveBeenLastCalledWith({ type: "inspa:window-folder", folder: "/work/out" }, ORIGIN));
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ title: "Pick where it goes" }));
    open.mockRejectedValueOnce(new Error("refused"));
    says(1, { type: "inspa:tab-pick-folder", title: "Pick where it goes" });
    await vi.waitFor(() => expect(told[1]).toHaveBeenLastCalledWith({ type: "inspa:window-folder", folder: undefined }, ORIGIN));
  } finally {
    vi.unstubAllGlobals();
  }
  cleanup();
  expect(draw().frame(0).name).toBe("");
});
