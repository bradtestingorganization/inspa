import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type IconAtInfo, type IconCatalogInfo, type IconSwapRequest } from "./api.js";
import { filterIcons, IconPicker, isCurrentIcon, useIconSwap } from "./IconPicker.js";

afterEach(cleanup);

const TARGET = "src/layout/Sidebar.tsx:55:11";
const CURRENT: IconAtInfo = { name: "HelpIcon", from: "../components/icons/HelpIcon.js", wrapped: false, src: TARGET };
const CATALOG: IconCatalogInfo = {
  sources: [
    { kind: "local", label: "src/components/icons", count: 2 },
    { kind: "lucide-react", label: "lucide-react", count: 2, partial: true },
  ],
  icons: [
    { name: "HelpIcon", from: "src/components/icons/HelpIcon.tsx", source: "local", preview: true },
    { name: "InfoIcon", from: "src/components/icons/InfoIcon.tsx", source: "local", preview: true },
    { name: "ArrowDown", from: "lucide-react", source: "lucide-react" },
    { name: "Download", from: "lucide-react", source: "lucide-react" },
  ],
};

function setup() {
  const listIcons = vi.fn(() => Promise.resolve(CATALOG));
  const swapIcon = vi.fn((req: IconSwapRequest) => Promise.resolve({ file: "src/layout/Sidebar.tsx", src: req.target, files: ["src/layout/Sidebar.tsx"], message: `Swapped icon HelpIcon → ${req.icon.name}`, step: 2 }));
  const onApplied = vi.fn();
  const onClose = vi.fn();
  render(
    <IconPicker
      target={TARGET}
      current={CURRENT}
      listIcons={listIcons}
      previewUrl={(i) => `/api/icons/preview?name=${i.name}`}
      swapIcon={swapIcon}
      route={() => ({ route: "/" })}
      onApplied={onApplied}
      onClose={onClose}
    />,
  );
  return { listIcons, swapIcon, onApplied, onClose };
}

describe("IconPicker (#473)", () => {
  it("lists the repo's icons with live previews for local ones (current disabled), searches, and swaps in one request", async () => {
    const { swapIcon, onApplied } = setup();
    expect(screen.getByTestId("icon-picker-current").textContent).toBe("<HelpIcon> from ../components/icons/HelpIcon.js");
    await waitFor(() => expect(screen.getAllByTestId("icon-picker-choice")).toHaveLength(4));
    const choices = screen.getAllByTestId("icon-picker-choice");
    expect(choices.map((c) => c.textContent)).toEqual(["current", "InfoIcon", "ArArrowDown", "DoDownload"]);
    expect((choices[0] as HTMLButtonElement).disabled).toBe(true);
    expect(choices[1]!.querySelector("img")!.getAttribute("src")).toBe("/api/icons/preview?name=InfoIcon");
    expect(choices[2]!.querySelector("img")).toBeNull();
    expect(screen.getByTestId("icon-picker-sources").textContent).toContain("lucide-react (2, common subset: not installed)");

    fireEvent.change(screen.getByRole("searchbox", { name: "Search icons" }), { target: { value: "down" } });
    expect(screen.getAllByTestId("icon-picker-choice").map((c) => c.title)).toEqual(["ArrowDown from lucide-react", "Download from lucide-react"]);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search icons" }), { target: { value: "zzz" } });
    expect(screen.getByText("No icons match “zzz”.")).toBeTruthy();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search icons" }), { target: { value: "info" } });
    fireEvent.click(screen.getByTestId("icon-picker-choice"));
    await waitFor(() => expect(onApplied).toHaveBeenCalledTimes(1));
    expect(swapIcon).toHaveBeenCalledWith({ target: TARGET, icon: { name: "InfoIcon", from: "src/components/icons/InfoIcon.tsx" }, route: "/" });
  });

  it("shows a refusal from the server and stays open; Escape closes", async () => {
    const { swapIcon, onApplied, onClose } = setup();
    swapIcon.mockRejectedValueOnce(new ApiError("src/layout/Sidebar.tsx already declares its own `Download`", 422, "name-clash"));
    await waitFor(() => expect(screen.getAllByTestId("icon-picker-choice")).toHaveLength(4));
    fireEvent.click(screen.getAllByTestId("icon-picker-choice")[3]!);
    await waitFor(() => expect(screen.getByTestId("icon-picker-error").textContent).toMatch(/Couldn't swap the icon: .*declares its own/));
    expect(onApplied).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });

  it("helpers: current icon across specifier styles, multi-word search", () => {
    const file = "src/layout/Sidebar.tsx";
    expect(isCurrentIcon(CATALOG.icons[0]!, CURRENT, file)).toBe(true);
    expect(isCurrentIcon(CATALOG.icons[0]!, { ...CURRENT, from: "../components/icons" }, file)).toBe(true);
    expect(isCurrentIcon(CATALOG.icons[1]!, CURRENT, file)).toBe(false);
    expect(isCurrentIcon(CATALOG.icons[3]!, { ...CURRENT, name: "Download", from: "lucide-react" }, file)).toBe(true);
    expect(filterIcons(CATALOG.icons, "arrow down").map((i) => i.name)).toEqual(["ArrowDown"]);
  });
});

describe("useIconSwap (#473)", () => {
  const api = (iconAt: (t: string) => Promise<IconAtInfo>) => ({
    iconAt: vi.fn(iconAt),
    listIcons: () => Promise.resolve(CATALOG),
    swapIcon: vi.fn(() => Promise.resolve({ file: "", src: TARGET, files: [], message: "x" })),
  });

  it("offers Swap icon… and an enabled command when the selection is an icon; opening renders the picker", async () => {
    const a = api(() => Promise.resolve(CURRENT));
    const { result } = renderHook(() => useIconSwap({ target: TARGET, api: a, stamp: "1", busy: false, route: () => ({}), onApplied: () => {} }));
    await waitFor(() => expect(result.current.action).not.toBeNull());
    expect(a.iconAt).toHaveBeenCalledWith(TARGET);
    expect(result.current.command).toMatchObject({ id: "swap-icon", title: "Swap icon", disabled: false });
    expect(result.current.picker).toBeNull();
    act(() => result.current.command.run());
    expect(result.current.picker).not.toBeNull();
  });

  it("disables the command with the server's reason when the selection isn't an icon", async () => {
    const a = api(() => Promise.reject(new ApiError("<p> isn't an icon from the repo's icon set", 422, "not-icon")));
    const { result } = renderHook(() => useIconSwap({ target: TARGET, api: a, stamp: "1", busy: false, route: () => ({}), onApplied: () => {} }));
    await waitFor(() => expect(result.current.command.reason).toBe("<p> isn't an icon from the repo's icon set"));
    expect(result.current.command.disabled).toBe(true);
    expect(result.current.action).toBeNull();
    const none = renderHook(() => useIconSwap({ target: null, api: a, stamp: "1", busy: false, route: () => ({}), onApplied: () => {} }));
    expect(none.result.current.command.reason).toBe("Select an icon first");
  });
});
