import { expect, it } from "vitest";
import { keyText } from "./keyText.js";

it("names the keys of the computer it runs on", () => {
  expect(keyText("⌘⇧Z", false)).toBe("Ctrl+Shift+Z");
  expect(keyText("Send · new line ⇧↵ · three versions ⌘↵", false)).toBe("Send · new line Shift+↵ · three versions Ctrl+↵");
  expect(keyText("⇧ Click", false)).toBe("Shift+Click");
  expect(keyText("⌃⌥H", false)).toBe("Ctrl+Alt+H");
  expect(keyText("⌘⇧Z", true)).toBe("⌘⇧Z");
});
