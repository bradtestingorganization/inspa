// @vitest-environment jsdom
import { expect, it } from "vitest";
import { typeAhead } from "./typeAhead.js";

const press = (key: string, init: KeyboardEventInit = {}) => {
  const e = new KeyboardEvent("keydown", { key, cancelable: true, bubbles: true, ...init });
  document.body.dispatchEvent(e);
  return e.defaultPrevented;
};

it("keeps every letter in order, with Backspace, select all and Enter, and none is left for a shortcut", () => {
  const keys = typeAhead(() => true);
  for (const k of "Nope") expect(press(k)).toBe(true);
  press("a", { ctrlKey: true });
  for (const k of "My taskz") press(k);
  press("Backspace");
  press("s");
  press("Enter");
  press("x");
  expect(keys.stop()).toEqual({ typed: "My tasks", done: true });
  expect(press("m")).toBe(false);
});

it("takes nothing once another element is picked, and leaves other shortcuts and Esc alone", () => {
  let wanted = true;
  const keys = typeAhead(() => wanted);
  expect(press("z", { metaKey: true })).toBe(false);
  expect(press("Escape")).toBe(false);
  wanted = false;
  expect(press("m")).toBe(false);
  expect(keys.stop()).toEqual({});
});
