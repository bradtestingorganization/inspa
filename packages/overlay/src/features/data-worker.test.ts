import { SLOW_EVENT } from "@inspa/data";
import { expect, it } from "vitest";
import type { OverlayContext } from "../context.js";
import { installDataWorker } from "./data-worker.js";

const page = (framed: boolean, slow?: string) => {
  const registered: string[] = [];
  const told: unknown[] = [];
  const kept = new Map(slow ? [[SLOW_EVENT, slow]] : []);
  const win = {
    __INSPA__: { dataWorker: "/__inspa/data/sw.js?t=x" },
    navigator: {
      serviceWorker: { register: (u: string) => (registered.push(u), new Promise(() => {})), controller: { postMessage: (m: unknown) => told.push(m) } },
    },
    sessionStorage: {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => kept.set(k, v),
      removeItem: (k: string) => kept.delete(k),
    },
  } as unknown as Window & { parent: unknown };
  win.parent = framed ? {} : win;
  return { registered, told, kept, feature: installDataWorker({ win } as unknown as OverlayContext) };
};

it("registers the worker inside a frame only", () => {
  expect(page(true).registered).toEqual(["/__inspa/data/sw.js?t=x"]);
  expect(page(false).registered).toEqual([]);
});

it("tells the worker Slow, now and again after a reload", () => {
  const p = page(true);
  p.feature.onMessage!["inspa:data-slow"]!({ type: "inspa:data-slow", version: 1, on: true } as never, {} as never);
  expect(p.told).toEqual([{ type: SLOW_EVENT, on: true }]);
  expect(page(true, "1").told).toEqual([{ type: SLOW_EVENT, on: true }]);
});
