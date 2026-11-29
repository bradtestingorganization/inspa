// Settings › New editor (#312): the switch reflects this browser's setting, and turning it on or off keeps the
// choice and loads the page again without ?editor=, so the editor picked opens.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NEW_EDITOR_KEY } from "./flag.js";
import { NewEditorSetting } from "./NewEditorSetting.js";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("Settings › New editor", () => {
  it("is off until turned on; turning it on keeps it and opens the new editor", () => {
    const go = vi.fn();
    render(<NewEditorSetting go={go} />);
    const box = screen.getByRole("checkbox", { name: /New editor/ }) as HTMLInputElement;
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    expect(localStorage.getItem(NEW_EDITOR_KEY)).toBe("2");
    expect(box.checked).toBe(true);
    expect(go).toHaveBeenCalledTimes(1);
    expect(String(go.mock.calls[0]![0])).not.toContain("editor=");
  });

  it("shows the setting when it is on, and turning it off keeps that", () => {
    localStorage.setItem(NEW_EDITOR_KEY, "2");
    const go = vi.fn();
    render(<NewEditorSetting go={go} />);
    const box = screen.getByTestId("settings-new-editor") as HTMLInputElement;
    expect(box.checked).toBe(true);
    fireEvent.click(box);
    expect(localStorage.getItem(NEW_EDITOR_KEY)).toBe("1");
    expect(go).toHaveBeenCalledTimes(1);
  });
});
