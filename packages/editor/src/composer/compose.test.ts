import { expect, it } from "vitest";
import { beforeCompose, compose, onCompose } from "./compose.js";

it("the chat is put on screen before its composer hears what to write, also one that mounts for it", () => {
  const heard: string[] = [];
  let off = () => {};
  const gone = beforeCompose((r) => {
    heard.push(`chat ${r.newChat}`);
    off = onCompose((q) => void heard.push(`composer ${q.where}`));
  });
  expect(compose({ where: "prototype", newChat: true })).toBe(true);
  expect(heard).toEqual(["chat true", "composer prototype"]);
  gone();
  off();
  expect(compose({ text: "x" })).toBe(false);
});
