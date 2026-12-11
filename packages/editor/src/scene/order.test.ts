// WF-1 (DR-1b): order keys sort between their neighbours, stay short when appending, and never run out in practice.
import { describe, expect, it } from "vitest";
import { isOrderKey, keyBetween, keysBetween } from "./order.js";

describe("order keys", () => {
  it("a key sorts strictly between its bounds, either side open", () => {
    expect(keyBetween(null, null)).toBe("a0");
    const a = keyBetween(null, null);
    const before = keyBetween(null, a);
    const after = keyBetween(a, null);
    const mid = keyBetween(a, after);
    expect(before < a && a < mid && mid < after).toBe(true);
    for (const k of [a, before, after, mid]) expect(isOrderKey(k)).toBe(true);
    expect(() => keyBetween(a, a)).toThrow();
    expect(() => keyBetween(after, a)).toThrow();
  });

  it("2,000 appends and 2,000 prepends stay short and sorted", () => {
    const up = keysBetween(null, null, 2000);
    expect([...up].sort()).toEqual(up);
    expect(Math.max(...up.map((k) => k.length))).toBeLessThan(4);
    const down: string[] = [];
    let first: string | null = null;
    for (let i = 0; i < 2000; i++) down.unshift((first = keyBetween(null, first)));
    expect([...down].sort()).toEqual(down);
    expect(Math.max(...down.map((k) => k.length))).toBeLessThan(4);
  });

  it("random inserts keep a list sorted and every key valid", () => {
    let seed = 7;
    const rand = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    const list: string[] = [];
    for (let n = 0; n < 3000; n++) {
      const i = Math.floor(rand() * (list.length + 1));
      const k = keyBetween(list[i - 1] ?? null, list[i] ?? null);
      expect(isOrderKey(k)).toBe(true);
      list.splice(i, 0, k);
    }
    expect([...list].sort()).toEqual(list);
    expect(new Set(list).size).toBe(list.length);
  });

  it("repeated inserts at one spot grow keys slowly", () => {
    let lo = keyBetween(null, null);
    const hi = keyBetween(lo, null);
    for (let i = 0; i < 500; i++) lo = keyBetween(lo, hi);
    expect(lo.length).toBeLessThan(500);
    expect(lo < hi).toBe(true);
  });
});
