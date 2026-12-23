// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { arrived } from "./arrivals.js";

const el = (cls: string, ...children: HTMLElement[]) => {
  const e = document.createElement("div");
  e.className = cls;
  e.append(...children);
  document.body.append(e);
  return e;
};
const change = (added: Node[], removed: Node[] = []) => [{ addedNodes: added, removedNodes: removed }] as unknown as MutationRecord[];

describe("what arrives in the chat moves once", () => {
  it("a new message, as one piece", () => {
    const said = el("ed-said");
    const entry = el("ed-entry", said);
    expect(arrived(change([entry, said]))).toEqual([entry]);
  });
  it("a card that joins a message", () => {
    const card = el("ed-changes");
    el("ed-entry", card);
    expect(arrived(change([card]))).toEqual([card]);
  });
  it("not a whole chat, nor a message that only took its saved form", () => {
    expect(arrived(change([el("ed-entry"), el("ed-entry")]))).toEqual([]);
    expect(arrived(change([el("ed-entry")], [el("ed-entry")]))).toEqual([]);
  });
});
